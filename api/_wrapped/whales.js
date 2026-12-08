// GET /api/wrapped/whales -> the curated whale list for the gallery.
// Only wallets whose owners have publicly claimed them belong in whales.json.
const fs = require('fs'); const path = require('path');
module.exports = (req, res) => {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(path.join(__dirname, '../../wrapped/whales.json'), 'utf8')).whales || []; } catch (e) { list = []; }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=600');
  res.end(JSON.stringify({ ok: true, whales: list }));
};
