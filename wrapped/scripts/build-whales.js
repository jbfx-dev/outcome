#!/usr/bin/env node
// Pre-builds cards and lines for every wallet in wrapped/whales.json, for social.
//   node wrapped/dev-server.js &      then      node wrapped/scripts/build-whales.js
// Output: wrapped/out/whales/<label>-story.png, -feed.png and lines.md
const fs = require('fs'); const path = require('path');
const BASE = (process.env.WRAPPED_BASE_URL || 'http://localhost:4173').replace(/\/$/, '');
const OUT = path.join(__dirname, '..', 'out', 'whales');
(async () => {
  const { whales } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'whales.json'), 'utf8'));
  if (!whales.length) return console.log('whales.json is empty. Add { "label", "address", "proof" } entries first.');
  fs.mkdirSync(OUT, { recursive: true }); const lines = ['# Whale wraps', ''];
  for (const w of whales) {
    const list = [].concat(w.address).map((a) => a.toLowerCase());
    const slug = w.label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const wrap = await (await fetch(`${BASE}/api/wrapped/wrap?w=${list.join(',')}`)).json();
    if (!wrap.ok) { console.error(w.label, wrap.error); continue; }
    for (const fmt of ['story', 'feed']) {
      const r = await fetch(`${BASE}/api/wrapped-card?w=${list.join(',')}&fmt=${fmt}`);
      fs.writeFileSync(path.join(OUT, `${slug}-${fmt}.png`), Buffer.from(await r.arrayBuffer()));
    }
    lines.push(`## ${w.label}`, `- ${wrap.archetype.name}. ${wrap.roast}`, `- Link: ${BASE}/wrapped/s/${list.join('_')}`, `- Proof of ownership: ${w.proof || 'MISSING'}`, '');
    console.log('built', w.label);
  }
  fs.writeFileSync(path.join(OUT, 'lines.md'), lines.join('\n'));
})().catch((e) => { console.error(e); process.exit(1); });
