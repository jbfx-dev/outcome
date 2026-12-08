// GET /api/wrapped/<route>  ->  one function for every Hyperliquid Wrapped route.
// Same shape as api/lb.js: handlers live in api/_wrapped/ so they do not count
// against the function budget. Rewrite in vercel.json supplies _r.

const ROUTES = {
  wrap: require('./_wrapped/wrap.js'),
  whales: require('./_wrapped/whales.js'),
  share: require('./_wrapped/share.js'),
};

module.exports = async (req, res) => {
  const q = req.query || {};
  let key = q._r;
  if (!key) { const m = /\/api\/wrapped\/([a-z-]+)/i.exec(req.url || ''); key = m && m[1]; }
  const handler = ROUTES[String(key || '').toLowerCase()];
  if (!handler) {
    res.statusCode = 404; res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: false, error: 'unknown_route', routes: Object.keys(ROUTES) }));
  }
  return handler(req, res);
};
