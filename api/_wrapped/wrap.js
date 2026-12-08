// GET /api/wrapped/wrap?w=0x..[,0x..]&tz=<minutes east of UTC>
// One to five addresses, merged into a single wrap. Read-only, public data.

const path = require('path');
const fs = require('fs');
const S = require('./source.js');
const D = require('../../wrapped/derive.js');
const LB = require('../../leaderboard/derive.js');

const YEAR = parseInt(process.env.WRAPPED_YEAR || '2026', 10);
const MAX_WALLETS = 5;

let volDist = null;
try { volDist = JSON.parse(fs.readFileSync(path.join(__dirname, '../../wrapped/vol-dist.json'), 'utf8')).bands; } catch (e) { volDist = null; }

function parseWallets(raw) {
  const list = String(raw || '').split(/[,\s+]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const uniq = [...new Set(list)];
  if (!uniq.length) return { error: 'missing_wallet' };
  if (uniq.length > MAX_WALLETS) return { error: 'too_many_wallets' };
  if (!uniq.every(D.isAddress)) return { error: 'bad_address' };
  return { wallets: uniq.sort() };
}

// Outcome positions from "#..." fills, using the leaderboard's own roll-up so
// a wrap agrees with the leaderboard for the same trader.
function outcomePositions(walletData) {
  let out = [];
  for (const w of walletData) {
    const mine = w.fills.filter((f) => D.kind(f.coin) === 'outcome');
    if (mine.length) out = out.concat(LB.buildPositions([...mine].reverse()));
  }
  return out;
}

// Metadata for outcome ids, best effort. Outcome's API knows settled markets
// but blocks some datacenter egress; Hyperliquid's outcomeMeta is always
// reachable but lists live markets only. Whatever is found is used.
const O1 = process.env.OUTCOME_API_BASE || 'https://o1.outcome.xyz';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const metaCache = new Map();
async function outcomeInfo(ids) {
  const missing = ids.filter((id) => !metaCache.has(id));
  for (let i = 0; i < missing.length && i < 400; i += 50) {
    const batch = missing.slice(i, i + 50);
    try {
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 6000);
      const r = await fetch(`${O1}/api/v1/markets/lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify({ outcome_ids: batch }), signal: ctl.signal });
      clearTimeout(timer);
      const j = await r.json();
      const found = (j && j.success && j.data && j.data.markets) || {};
      for (const id of batch) { const e = found[String(id)]; if (e && e.outcome) metaCache.set(id, { name: e.outcome.name, description: e.outcome.description, entry: e }); }
    } catch (e) { break; } // blocked or down: fall through to Hyperliquid
  }
  if (ids.some((id) => !metaCache.has(id))) {
    try {
      const r = await fetch(`${S.HL}/info`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'outcomeMeta' }) });
      for (const o of (await r.json()).outcomes || []) if (!metaCache.has(o.outcome)) metaCache.set(o.outcome, { name: o.name, description: o.description, entry: null });
    } catch (e) { /* categories stay unknown */ }
  }
  const out = {};
  for (const id of ids) if (metaCache.has(id)) out[id] = metaCache.get(id);
  return out;
}

async function compute(wallets, tzOffsetMin) {
  const start = Date.UTC(YEAR, 0, 1);
  const end = Math.min(Date.now(), Date.UTC(YEAR + 1, 0, 1) - 1);
  const [data, coinNames] = await Promise.all([
    Promise.all(wallets.map((a) => S.wallet(a, start, end))),
    S.spotNames(),
  ]);
  const positions = outcomePositions(data);
  const ids = [...new Set(positions.map((p) => p.outcomeId))];
  const info = ids.length ? await outcomeInfo(ids) : {};
  const outcomeCategories = {};
  for (const id of ids) if (info[id]) outcomeCategories[id] = D.categoryOf(info[id].name, info[id].description);
  for (const p of positions) {
    const e = info[p.outcomeId] && info[p.outcomeId].entry;
    if (e) { try { p.title = LB.marketTitle(e) || null; } catch (err) { p.title = null; } }
  }
  const wrap = D.buildWrap({
    wallets: data, year: YEAR, now: Date.now(), tzOffsetMin, coinNames, volDist,
    outcomePositions: positions, outcomeCategories,
  });
  wrap.source = data.some((w) => w.source === 'hydromancer') ? 'hydromancer' : 'hyperliquid';
  return wrap;
}

function send(res, status, body, cacheControl) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  res.end(JSON.stringify(body));
}

async function handler(req, res) {
  const q = req.query || {};
  const parsed = parseWallets(q.w);
  if (parsed.error) return send(res, 400, { ok: false, error: parsed.error });
  const hide = q.hide === "1";
  const tz = Math.max(-720, Math.min(840, parseInt(q.tz, 10) || 0));
  try {
    const wrap = await compute(parsed.wallets, tz);
    if (hide) wrap.card = D.cardModel(wrap, { hideDollars: true });
    return send(res, 200, wrap, 'public, s-maxage=3600, stale-while-revalidate=86400');
  } catch (err) {
    const known = err instanceof S.UpstreamError;
    if (!known) console.error(err);
    return send(res, known ? err.status : 500, { ok: false, error: known ? err.message : 'internal_error' });
  }
}

module.exports = handler;
module.exports.compute = compute;
module.exports.parseWallets = parseWallets;
module.exports.send = send;
module.exports.YEAR = YEAR;
