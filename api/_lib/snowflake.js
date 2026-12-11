// Minimal Snowflake SQL API client for the dashboard routes.
// Not a route: Vercel skips files under api/ whose path segment starts with "_".
//
// Auth is key-pair JWT, so no password lives anywhere. The service user is
// read-only (SELECT on MAINNET_PSA.HYDROMANCER only) and the route never
// builds SQL from request input: every statement is a fixed string with dates
// taken from the campaign config.
//
// Env (set in Vercel, never in a file):
//   SNOWFLAKE_ACCOUNT      org-account identifier, e.g. KKMZNFK-DS97350
//   SNOWFLAKE_USER         service user, e.g. DASHBOARD_READER
//   SNOWFLAKE_PRIVATE_KEY  PKCS#8 PEM, unencrypted. Literal "\n" sequences are
//                          accepted, since Vercel's env UI flattens newlines.
//   SNOWFLAKE_WAREHOUSE    e.g. MAINNET_ANALYST_WH
//   SNOWFLAKE_ROLE         optional, e.g. DASHBOARD_READONLY
//
// No dependencies: JWT signing uses node:crypto, HTTP uses global fetch.

const crypto = require('node:crypto');

class SnowflakeError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'UpstreamError'; // L.fail() treats it like any upstream error
    this.status = status || 502;
  }
}

function config(env) {
  const e = env || process.env;
  const account = String(e.SNOWFLAKE_ACCOUNT || '').trim();
  const user = String(e.SNOWFLAKE_USER || '').trim();
  const key = String(e.SNOWFLAKE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (!account || !user || !key) return null;
  return {
    account,
    user,
    key,
    warehouse: String(e.SNOWFLAKE_WAREHOUSE || '').trim() || null,
    role: String(e.SNOWFLAKE_ROLE || '').trim() || null,
    host: String(e.SNOWFLAKE_HOST || '').trim() || account.toLowerCase() + '.snowflakecomputing.com',
  };
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// Snowflake's key-pair JWT. The account part drops any region suffix from a
// locator ("xy12345.eu-west-1" -> "XY12345"); org-account identifiers keep
// their hyphen. The fingerprint is SHA-256 of the DER public key.
function makeJwt(cfg, nowSec) {
  const priv = crypto.createPrivateKey(cfg.key);
  const pubDer = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' });
  const fp = 'SHA256:' + crypto.createHash('sha256').update(pubDer).digest('base64');
  const acct = cfg.account.split('.')[0].toUpperCase();
  const qualified = acct + '.' + cfg.user.toUpperCase();
  const iat = nowSec || Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iss: qualified + '.' + fp, sub: qualified, iat, exp: iat + 3540 }));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), priv);
  return head + '.' + body + '.' + b64url(sig);
}

let jwtCache = null; // { token, until }
function token(cfg) {
  const now = Math.floor(Date.now() / 1000);
  if (jwtCache && jwtCache.until > now + 60 && jwtCache.user === cfg.user) return jwtCache.token;
  const t = makeJwt(cfg, now);
  jwtCache = { token: t, until: now + 3540, user: cfg.user };
  return t;
}

async function call(cfg, method, path, body, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let r;
  try {
    r = await fetch('https://' + cfg.host + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token(cfg),
        'X-Snowflake-Authorization-Token-Type': 'KEYPAIR_JWT',
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'outcome-dashboard/1.0',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
  } catch (err) {
    throw new SnowflakeError('snowflake_unreachable', 502);
  } finally {
    clearTimeout(timer);
  }
  let j = null;
  try { j = await r.json(); } catch (err) { j = null; }
  if (r.status === 401 || r.status === 403) throw new SnowflakeError('snowflake_auth_' + r.status, 500);
  if (r.status !== 200 && r.status !== 202) {
    const code = j && j.code ? '_' + j.code : '';
    throw new SnowflakeError('snowflake_' + r.status + code, 502);
  }
  return { status: r.status, json: j || {} };
}

// Runs one statement and returns rows as arrays of strings (or null), all
// partitions joined. Waits up to `budgetMs` for a long statement to finish.
async function query(sql, opts) {
  const o = opts || {};
  const cfg = o.config || config();
  if (!cfg) throw new SnowflakeError('snowflake_not_configured', 503);
  const deadline = Date.now() + (o.budgetMs || 45000);
  const body = { statement: sql, timeout: Math.ceil((o.budgetMs || 45000) / 1000) };
  if (cfg.warehouse) body.warehouse = cfg.warehouse;
  if (cfg.role) body.role = cfg.role;

  let res = await call(cfg, 'POST', '/api/v2/statements?requestId=' + crypto.randomUUID(), body, 30000);
  const handle = res.json.statementHandle;
  while (res.status === 202) {
    if (Date.now() > deadline) throw new SnowflakeError('snowflake_timeout', 504);
    await new Promise((r) => setTimeout(r, 700));
    res = await call(cfg, 'GET', '/api/v2/statements/' + encodeURIComponent(handle), null, 15000);
  }

  const meta = res.json.resultSetMetaData || {};
  let rows = res.json.data || [];
  const parts = meta.partitionInfo || [];
  for (let i = 1; i < parts.length; i++) {
    const p = await call(cfg, 'GET', '/api/v2/statements/' + encodeURIComponent(res.json.statementHandle || handle) + '?partition=' + i, null, 15000);
    rows = rows.concat(p.json.data || []);
  }
  return rows;
}

module.exports = { query, config, makeJwt, SnowflakeError };
