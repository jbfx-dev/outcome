// Upstream data for Hyperliquid Wrapped. One adapter, two providers:
//   default      api.hyperliquid.xyz  - public, capped at the 10,000 most recent fills
//   Hydromancer  set HYDROMANCER_API_KEY - same request shapes, no fill cap
// Only fills switch provider. Portfolio, funding and metadata always come from
// Hyperliquid itself, so headline numbers match what the trader sees there.

const HL = process.env.HYPERLIQUID_API_BASE || 'https://api.hyperliquid.xyz';
const HYDRO = process.env.HYDROMANCER_API_BASE || 'https://api.hydromancer.xyz';
const HYDRO_KEY = process.env.HYDROMANCER_API_KEY || '';
const PUBLIC_FILL_CAP = 10000;
// Observed: a capped wallet returns slightly under 10,000 after de-duplication.
const CAP_SIGNAL = 9500;
const PAGE = 2000;

class UpstreamError extends Error {
  constructor(message, status) { super(message); this.name = 'UpstreamError'; this.status = status || 502; }
}

async function post(base, body, { timeout = 20000, headers = {} } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  let r;
  try {
    r = await fetch(`${base}/info`, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json' }, headers),
      body: JSON.stringify(body), signal: ctl.signal,
    });
  } catch (err) { throw new UpstreamError('upstream_unreachable', 502); } finally { clearTimeout(timer); }
  if (r.status === 429) throw new UpstreamError('upstream_rate_limited', 429);
  if (!r.ok) throw new UpstreamError(`upstream_${r.status}`, 502);
  try { return await r.json(); } catch (err) { throw new UpstreamError('upstream_unparseable', 502); }
}
const hl = (body, opts) => post(HL, body, opts);

const cache = new Map();
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = Promise.resolve().then(fn).catch((e) => { cache.delete(key); throw e; });
  cache.set(key, { value, expires: Date.now() + ttlMs });
  if (cache.size > 300) for (const [k, v] of cache) if (v.expires <= Date.now()) cache.delete(k);
  return value;
}

// Walk forward from startMs. userFillsByTime returns the oldest fills in the
// window first, 2,000 at a time. Returns chronological fills.
async function fills(address, startMs, endMs, deadline) {
  const useHydro = Boolean(HYDRO_KEY);
  const base = useHydro ? HYDRO : HL;
  const headers = useHydro ? { Authorization: `Bearer ${HYDRO_KEY}` } : {};
  const maxPages = useHydro ? 100 : PUBLIC_FILL_CAP / PAGE;
  const out = []; const seen = new Set();
  let cursor = startMs; let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    if (Date.now() > deadline) { truncated = true; break; }
    const batch = await post(base, { type: 'userFillsByTime', user: address, startTime: cursor, endTime: endMs, aggregateByTime: false }, { headers });
    if (!Array.isArray(batch) || !batch.length) break;
    let added = 0;
    for (const f of batch) {
      const k = `${f.tid}:${f.oid}:${f.time}:${f.coin}:${f.sz}:${f.side}`;
      if (seen.has(k)) continue; seen.add(k); out.push(f); added++;
    }
    const last = batch[batch.length - 1].time;
    if (batch.length < PAGE || !added) break;
    cursor = last; // same-millisecond fills straddling a page are de-duplicated above
  }
  // The public API holds only the newest 10,000 fills. Reaching that count
  // means older fills in the year may be missing.
  const capped = truncated || (!useHydro && out.length >= CAP_SIGNAL);
  return { fills: out, capped, source: useHydro ? 'hydromancer' : 'hyperliquid' };
}

async function funding(address, startMs, endMs, deadline) {
  const out = []; let cursor = startMs;
  for (let page = 0; page < 40 && Date.now() < deadline; page++) {
    const batch = await hl({ type: 'userFunding', user: address, startTime: cursor, endTime: endMs });
    if (!Array.isArray(batch) || !batch.length) break;
    out.push(...batch);
    if (batch.length < 500) break;
    cursor = batch[batch.length - 1].time + 1;
  }
  return out;
}

// Hyperliquid's own PnL for the window, from the portfolio "allTime" series
// (cumulative). Null when the series is missing, so the caller can fall back.
async function pnlBetween(address, startMs, endMs) {
  let rows;
  try { rows = await hl({ type: 'portfolio', user: address }); } catch (e) { return null; }
  const all = Array.isArray(rows) ? rows.find((r) => r[0] === 'allTime') : null;
  const hist = all && all[1] && all[1].pnlHistory;
  if (!Array.isArray(hist) || !hist.length) return null;
  let base = 0; let end = null;
  for (const [t, v] of hist) {
    if (t <= startMs) base = Number(v);
    if (t <= endMs) end = Number(v);
  }
  if (end == null || !Number.isFinite(end)) return null;
  return end - base;
}

// "@107" -> "HYPE". Spot pairs are indexed, not named, in fills.
function spotNames() {
  return cached('spotMeta', 6 * 3600e3, async () => {
    const meta = await hl({ type: 'spotMeta' });
    const tokens = {}; for (const t of meta.tokens || []) tokens[t.index] = t.name;
    const names = {};
    for (const u of meta.universe || []) names[u.name] = tokens[u.tokens[0]] || u.name;
    return names;
  }).catch(() => ({}));
}

function wallet(address, startMs, endMs) {
  const hourBucket = Math.floor(Date.now() / 3600e3);
  return cached(`w:${address}:${startMs}:${hourBucket}`, 3600e3, async () => {
    const deadline = Date.now() + 40000;
    const [f, fund, pnlYear] = await Promise.all([
      fills(address, startMs, endMs, deadline),
      funding(address, startMs, endMs, deadline).catch(() => []),
      pnlBetween(address, startMs, endMs),
    ]);
    return { address, fills: f.fills, capped: f.capped, source: f.source, funding: fund, pnlYear };
  });
}

module.exports = { wallet, spotNames, fills, funding, pnlBetween, UpstreamError, HL };
