#!/usr/bin/env node
// Builds wrapped/vol-dist.json: volume thresholds for "Top X% by volume".
//
// Source: Hyperliquid's public stats leaderboard (all-time volume per ranked
// account). This is an ESTIMATE: it ranks a wallet's year volume against
// all-time volumes of ranked accounts, which understates the percentile.
// Replace with a true 2026 distribution once bulk fills are available.
//
// Usage: node wrapped/scripts/build-dist.js
const fs = require('fs'); const path = require('path');
const URL_ = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';
const BANDS = [0.1, 0.5, 1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50];
(async () => {
  const r = await fetch(URL_); if (!r.ok) throw new Error('leaderboard ' + r.status);
  const rows = (await r.json()).leaderboardRows || [];
  const vols = rows.map((x) => { const a = (x.windowPerformances || []).find((w) => w[0] === 'allTime'); return a ? Number(a[1].vlm) : 0; })
    .filter((v) => v > 0).sort((a, b) => b - a);
  const bands = BANDS.map((top) => ({ top, min: Math.round(vols[Math.max(0, Math.ceil((top / 100) * vols.length) - 1)]) }));
  const out = { builtAt: new Date().toISOString(), source: URL_, basis: 'all-time volume of ranked accounts (estimate)', accounts: vols.length, bands };
  fs.writeFileSync(path.join(__dirname, '..', 'vol-dist.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(out);
})().catch((e) => { console.error(e); process.exit(1); });
