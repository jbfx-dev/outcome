#!/usr/bin/env node
// Local stand-in for Vercel: static files, the Node routes and the Python card
// function, with the same URLs. No password gate.
//   node wrapped/dev-server.js [port]     then open http://localhost:4173/wrapped/
const http = require('http'); const fs = require('fs'); const path = require('path'); const { execFile } = require('child_process');
const ROOT = path.join(__dirname, '..'); const PORT = parseInt(process.argv[2] || process.env.PORT || '4173', 10);
const wrapped = require('../api/wrapped.js'); const D = require('./derive.js'); const { compute } = require('../api/_wrapped/wrap.js');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.otf': 'font/otf', '.css': 'text/css' };

async function card(q, res) {
  const wallets = String(q.w || q.slug || '').split(/[,_\s]+/).filter(Boolean).map((a) => a.toLowerCase());
  if (!wallets.length || wallets.length > 5 || !wallets.every(D.isAddress)) { res.statusCode = 400; return res.end('bad_address'); }
  const w = await compute(wallets.sort(), parseInt(q.tz, 10) || 0);
  const c = Object.assign({}, q.hide === '1' ? D.cardModel(w, { hideDollars: true }) : w.card, { seed: w.wallets.join(',') });
  const out = path.join(require('os').tmpdir(), 'wrapped-dev-' + Date.now() + '.jpg');
  // Try python3, then python. On failure, say why in the terminal and in the response.
  const args = [path.join(ROOT, 'api/_kit_wrapped/render.py'), JSON.stringify(c), out, q.fmt === 'feed' ? 'feed' : 'story'];
  const run = (bins) => execFile(bins[0], args, (err, stdout, stderr) => {
    if (err && err.code === 'ENOENT' && bins.length > 1) return run(bins.slice(1));
    if (err) {
      const why = err.code === 'ENOENT' ? 'Python 3 was not found on this machine. Install it from python.org.'
        : /No module named '?(PIL|numpy)/.test(stderr) ? 'Python is missing the image libraries. Run: ' + bins[0] + ' -m pip install pillow numpy'
        : (stderr || String(err)).trim().split('\n').slice(-3).join(' | ');
      console.error('\n[card renderer failed] ' + why + '\n' + (stderr || ''));
      res.statusCode = 500; res.setHeader('Content-Type', 'text/plain'); return res.end(why);
    }
    res.setHeader('Content-Type', 'image/jpeg'); res.setHeader('Cache-Control', 'public, max-age=600'); fs.createReadStream(out).pipe(res);
  });
  run(['python3', 'python']);
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const q = Object.fromEntries(u.searchParams); let m;
  try {
    if ((m = /^\/api\/wrapped\/([a-z-]+)$/.exec(u.pathname))) { req.query = Object.assign(q, { _r: m[1] }); return wrapped(req, res); }
    if ((m = /^\/wrapped\/s\/(.+)$/.exec(u.pathname))) { req.query = { _r: 'share', w: m[1] }; process.env.PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'http://' + req.headers.host; return wrapped(req, res); }
    if (u.pathname === '/api/wrapped-card') return card(q, res);
    if ((m = /^\/wrapped-card\/(.+)\.(?:jpg|png)$/.exec(u.pathname))) return card(Object.assign(q, { slug: m[1] }), res);
    let file = path.join(ROOT, decodeURIComponent(u.pathname)); if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream'); fs.createReadStream(file).pipe(res);
  } catch (e) { console.error(e); res.statusCode = 500; res.end('error'); }
}).listen(PORT, () => console.log('Hyperliquid Wrapped dev server: http://localhost:' + PORT + '/wrapped/'));
