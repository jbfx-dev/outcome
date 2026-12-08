#!/usr/bin/env node
// Hyperliquid Wrapped reply bot.
//
// Trigger: a post that tags the Outcome account and contains a Hyperliquid
// address. Reply: the wrap link, the share card and one line from the written
// bank in wrapped/derive.js. No generated text.
//
//   node wrapped/bot/bot.js --file wrapped/bot/sample-mentions.json   dry-run on sample posts
//   node wrapped/bot/bot.js                                            dry-run against live mentions (needs X_BEARER_TOKEN)
//   node wrapped/bot/bot.js --live                                     posts replies (needs the OAuth keys below)
//
// Env: WRAPPED_BASE_URL (site the wrap API and cards are served from),
//      X_BEARER_TOKEN, X_USER_ID (the Outcome account id),
//      X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET (live posting),
//      BOT_STATE_FILE, BOT_HOURLY_CAP.
// Run it on a schedule (every minute or two). Each run is one pass.
//
// NOTE: the X calls in x.js are written from the public API docs and have not
// been run against X. Verify them with real credentials before going live.

const fs = require('fs'); const path = require('path');
const C = require('./core.js'); const X = require('./x.js');

const args = process.argv.slice(2);
const LIVE = args.includes('--live');
const FILE = args.includes('--file') ? args[args.indexOf('--file') + 1] : null;
const BASE = (process.env.WRAPPED_BASE_URL || 'http://localhost:4173').replace(/\/$/, '');
const STATE_FILE = process.env.BOT_STATE_FILE || path.join(__dirname, 'state.json');
const OPTS = { hourlyCap: parseInt(process.env.BOT_HOURLY_CAP || '60', 10), selfId: process.env.X_USER_ID || null };

const loadState = () => { try { return Object.assign(C.emptyState(), JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))); } catch (e) { return C.emptyState(); } };
const saveState = (s) => fs.writeFileSync(STATE_FILE, JSON.stringify(s));

async function getWrap(wallets) {
  const r = await fetch(`${BASE}/api/wrapped/wrap?w=${wallets.join(',')}`);
  const j = await r.json(); if (!j.ok) throw new Error(j.error || 'wrap_failed'); return j;
}
async function getCard(wallets) {
  const r = await fetch(`${BASE}/api/wrapped-card?w=${wallets.join(',')}&fmt=feed`);
  if (!r.ok) throw new Error('card_' + r.status); return Buffer.from(await r.arrayBuffer());
}

(async () => {
  const state = loadState();
  const mentions = FILE ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : await X.fetchMentions(state.sinceId);
  let replied = 0, skipped = 0;
  for (const m of mentions.slice().reverse()) { // oldest first
    const d = C.decide(m, state, Date.now(), OPTS);
    if (d.action === 'skip') { skipped++; console.log(`skip ${m.id}: ${d.reason}`); if (!FILE) state.replied[m.id] = true; continue; }
    try {
      const wrap = await getWrap(d.wallets);
      const text = C.composeReply(wrap, `${BASE}/wrapped/s/${d.wallets.join('_')}`);
      if (LIVE) {
        const png = wrap.empty ? null : await getCard(d.wallets);
        await X.reply(m.id, text, png);
      }
      console.log(`${LIVE ? 'REPLIED' : 'DRY-RUN'} ${m.id} -> ${d.wallets.join(',')}\n${text}\n`);
      if (LIVE || FILE) C.record(state, m, d);
      replied++;
    } catch (e) { console.error(`error ${m.id}: ${e.message}`); } // not recorded, retried next pass
    if (m.id && (!state.sinceId || BigInt(m.id) > BigInt(state.sinceId))) state.sinceId = m.id;
  }
  if (LIVE) saveState(state); // dry runs leave no trace
  console.log(`${replied} ${LIVE ? 'replied' : 'would reply'}, ${skipped} skipped`);
})().catch((e) => { console.error(e); process.exit(1); });
