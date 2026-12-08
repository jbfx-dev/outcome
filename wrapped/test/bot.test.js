const test = require('node:test');
const assert = require('node:assert');
const C = require('../bot/core.js');
const A = '0x' + 'a'.repeat(40), B = '0x' + 'B'.repeat(40);
const NOW = Date.UTC(2026, 11, 20, 10);
const m = (id, text, extra) => Object.assign({ id, authorId: 'u1', text, isRetweet: false }, extra);

test('finds one address, several, and none', () => {
  assert.deepStrictEqual(C.extractWallets(`@outcomexyz ${A}`), [A]);
  assert.deepStrictEqual(C.extractWallets(`${B} and ${A} and ${A}`), [A, B.toLowerCase()]);
  assert.deepStrictEqual(C.extractWallets('@outcomexyz gm'), []);
});
test('a 64-character hash is not a wallet', () => {
  assert.deepStrictEqual(C.extractWallets('tx 0x' + 'c'.repeat(64)), []);
});
test('skips retweets, own posts and posts without a wallet', () => {
  const s = C.emptyState();
  assert.strictEqual(C.decide(m('1', 'gm'), s, NOW).reason, 'no_wallet');
  assert.strictEqual(C.decide(m('2', A, { isRetweet: true }), s, NOW).reason, 'retweet');
  assert.strictEqual(C.decide(m('3', A, { authorId: 'me' }), s, NOW, { selfId: 'me' }).reason, 'own_post');
});
test('never replies twice to one post, or twice a day to one author and wallet', () => {
  const s = C.emptyState(); const first = m('1', A);
  const d = C.decide(first, s, NOW); assert.strictEqual(d.action, 'reply');
  C.record(s, first, d);
  assert.strictEqual(C.decide(first, s, NOW).reason, 'already_replied');
  assert.strictEqual(C.decide(m('2', A), s, NOW).reason, 'author_wallet_daily_limit');
  assert.strictEqual(C.decide(m('3', A, { authorId: 'u2' }), s, NOW).action, 'reply');
  assert.strictEqual(C.decide(m('4', A), s, NOW + 86400e3).action, 'reply');
});
test('hourly cap stops replies', () => {
  const s = C.emptyState();
  for (let i = 0; i < 2; i++) { const x = m('a' + i, A, { authorId: 'u' + i }); C.record(s, x, C.decide(x, s, NOW, { hourlyCap: 2 })); }
  assert.strictEqual(C.decide(m('z', A, { authorId: 'u9' }), s, NOW, { hourlyCap: 2 }).reason, 'hourly_cap');
});
test('reply fits X and carries the link', () => {
  const wrap = { empty: false, label: '5 wallets', archetype: { name: 'The Funding Farmer' }, roast: 'x'.repeat(240), outcomes: { traded: false } };
  const text = C.composeReply(wrap, 'https://wrapped.outcome.xyz/wrapped/s/abc');
  assert.ok(text.endsWith('https://wrapped.outcome.xyz/wrapped/s/abc'));
  assert.ok(text.split('\n').slice(0, -1).join('\n').length <= 250);
});
test('empty wallet gets the nothing-to-wrap reply', () => {
  assert.match(C.composeReply({ empty: true }, 'u'), /Nothing to wrap/);
});
