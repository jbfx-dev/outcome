// GET /wrapped/s/<wallets>  (rewrite -> /api/wrapped/share?w=...)
// A static page cannot carry per-wallet link previews, so share links land here:
// crawlers read the og tags, people are sent on to the page.
const D = require('../../wrapped/derive.js');
const { parseWallets } = require('./wrap.js');

module.exports = (req, res) => {
  const q = req.query || {};
  const parsed = parseWallets(String(q.w || '').replace(/_/g, ','));
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const base = (process.env.PUBLIC_BASE_URL || `https://${host}`).replace(/\/$/, '');
  if (parsed.error) { res.statusCode = 302; res.setHeader('Location', `${base}/wrapped/`); return res.end(); }
  const w = parsed.wallets.join(',');
  const label = parsed.wallets.length === 1 ? D.short(parsed.wallets[0]) : parsed.wallets.length + ' wallets';
  const page = `${base}/wrapped/?w=${w}`;
  const img = `${base}/wrapped-card/${parsed.wallets.join('_')}.png?fmt=feed`;
  const title = `${label}: Hyperliquid Wrapped 2026`;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=3600');
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<meta property="og:title" content="${title}"><meta property="og:description" content="A year of Hyperliquid trading, wrapped. Get yours.">
<meta property="og:image" content="${img}"><meta property="og:url" content="${base}/wrapped/s/${parsed.wallets.join('_')}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${img}">
<meta http-equiv="refresh" content="0;url=${page}"></head><body><a href="${page}">Open the wrap</a></body></html>`);
};
