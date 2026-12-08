// node --test wrapped/test
const test = require('node:test');
const assert = require('node:assert');
const D = require('../derive.js');

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
let tid = 1;
function fill(o) {
  return Object.assign({ coin: 'BTC', px: '100', sz: '1', side: 'B', time: Date.UTC(2026, 2, 1, 12), startPosition: '0', dir: 'Open Long', closedPnl: '0', fee: '0.1', feeToken: 'USDC', crossed: true, oid: tid, tid: tid++, hash: '0x1' }, o);
}
// Long 1 BTC at 100, closed at 110: +10 gross, 0.2 fees.
const roundTrip = (t0, pnl = '10', coin = 'BTC') => [
  fill({ coin, time: t0 }),
  fill({ coin, time: t0 + 3600e3, side: 'A', px: '110', startPosition: '1', dir: 'Close Long', closedPnl: pnl }),
];
const wrapOf = (wallets, extra) => D.buildWrap(Object.assign({ wallets, year: 2026, now: 0 }, extra));

test('one round trip is one trade with volume, pnl and hold time', () => {
  const w = wrapOf([{ address: A, fills: roundTrip(Date.UTC(2026, 0, 5)), funding: [], pnlYear: null }]);
  assert.strictEqual(w.headline.trades, 1);
  assert.strictEqual(w.headline.volume, 210);
  assert.strictEqual(w.headline.fees, 0.2);
  assert.strictEqual(w.winRate, 100);
  assert.strictEqual(w.bestTrade.pnl, 9.8);
  assert.strictEqual(w.avgHoldMs, 3600e3);
  assert.strictEqual(w.headline.pnlSource, 'derived');
  assert.strictEqual(w.headline.pnl, 9.8);
});

test("Hyperliquid's own PnL wins over the derived figure", () => {
  const w = wrapOf([{ address: A, fills: roundTrip(Date.UTC(2026, 0, 5)), funding: [], pnlYear: 42 }]);
  assert.strictEqual(w.headline.pnl, 42);
  assert.strictEqual(w.headline.pnlSource, 'hyperliquid');
});

test('merge sums wallets and drops duplicate fills', () => {
  const fa = roundTrip(Date.UTC(2026, 0, 5));
  const fb = roundTrip(Date.UTC(2026, 0, 6), '-30', 'ETH');
  const w = wrapOf([{ address: A, fills: fa.concat(fa), funding: [], pnlYear: 5 }, { address: B, fills: fb, funding: [], pnlYear: -40 }]);
  assert.strictEqual(w.headline.fills, 4);
  assert.strictEqual(w.headline.trades, 2);
  assert.strictEqual(w.headline.pnl, -35);
  assert.strictEqual(w.label, '2 wallets');
  assert.strictEqual(w.nemesis.label, 'ETH');
});

test('a flip through zero closes one trade and opens the next', () => {
  const t = Date.UTC(2026, 0, 5);
  const fills = [
    fill({ time: t }),
    fill({ time: t + 1000, side: 'A', sz: '2', startPosition: '1', dir: 'Long > Short', closedPnl: '5' }),
    fill({ time: t + 2000, side: 'B', sz: '1', startPosition: '-1', dir: 'Close Short', closedPnl: '-3' }),
  ];
  const e = D.buildEpisodes(fills);
  assert.strictEqual(e.closed.length, 2);
  assert.strictEqual(e.closed[0].long, true);
  assert.strictEqual(e.closed[1].long, false);
  assert.strictEqual(e.open.length, 0);
});

test('only liquidations of this wallet count, once per event', () => {
  const t = Date.UTC(2026, 0, 5);
  const liq = (user, dt) => fill({ time: t + dt, side: 'A', startPosition: '1', dir: 'Close Long', liquidation: { liquidatedUser: user } });
  const w = wrapOf([{ address: A, fills: [fill({ time: t }), liq(A, 10), liq(A, 20), liq(B, 30)], funding: [], pnlYear: null }]);
  assert.strictEqual(w.liquidations, 1);
});

test('capped history is flagged and marked on the card', () => {
  const w = wrapOf([{ address: A, fills: roundTrip(Date.UTC(2026, 0, 5)), funding: [], pnlYear: null, capped: true }]);
  assert.strictEqual(w.partial, true);
  assert.ok(w.card.big[0].value.endsWith('+'));
});

test('no outcome trades means no Outcome mention on the card', () => {
  const w = wrapOf([{ address: A, fills: roundTrip(Date.UTC(2026, 0, 5)), funding: [], pnlYear: null }]);
  assert.strictEqual(w.outcomes.traded, false);
  assert.ok(!/outcome|call/i.test(JSON.stringify([w.card.stats, w.card.markets, w.card.big])));
  assert.deepStrictEqual(w.card.markets, ['BTC']);
});

test('outcome trades lead the stats and put the top category in the markets', () => {
  const t = Date.UTC(2026, 5, 1);
  const fills = roundTrip(Date.UTC(2026, 0, 5)).concat([
    fill({ coin: '#12340', px: '0.4', sz: '100', time: t, dir: 'Buy' }),
    fill({ coin: '#12340', px: '1', sz: '100', time: t + 1, side: 'A', dir: 'Settlement', closedPnl: '60' }),
    fill({ coin: '#99990', px: '0.5', sz: '10', time: t + 2, dir: 'Buy' }),
  ]);
  const positions = [{ coin: '#12340', openedAt: t, closedAt: t + 1, realized: 60, fees: 0, bought: 40 }, { coin: '#99990', openedAt: t, closedAt: t + 1, realized: -10, fees: 0, bought: 10 }];
  const w = wrapOf([{ address: A, fills, funding: [], pnlYear: null }], { outcomePositions: positions, outcomeCategories: { 1234: 'Sports', 9999: 'Price' } });
  assert.strictEqual(w.outcomes.hitRate, 50);
  assert.strictEqual(w.outcomes.bestCall.pct, 150);
  assert.strictEqual(w.outcomes.topCategory.name, 'Sports');
  assert.strictEqual(w.card.stats[0], '50% Calls Right');
  assert.ok(w.card.markets.includes('Sports calls'));
});

test('top outcome category keeps its place even behind five bigger markets', () => {
  let fills = [];
  ['BTC', 'ETH', 'SOL', 'HYPE', 'DOGE', 'XRP'].forEach((c, i) => { fills = fills.concat(roundTrip(Date.UTC(2026, 0, 5 + i), '1', c)); });
  fills.push(fill({ coin: '#12340', px: '0.5', sz: '2', time: Date.UTC(2026, 5, 1), dir: 'Buy' }));
  const w = wrapOf([{ address: A, fills, funding: [], pnlYear: null }], { outcomePositions: [] });
  assert.strictEqual(w.card.markets.length, 5);
  assert.strictEqual(w.card.markets[4], 'Outcome calls');
  assert.strictEqual(w.card.stats[0], '1 Call Made');
});

test('categories from template names', () => {
  assert.strictEqual(D.categoryOf('template:sportsContestWinner', ''), 'Sports');
  assert.strictEqual(D.categoryOf('template:priceTouch'), 'Price');
  assert.strictEqual(D.categoryOf('Recurring'), 'Price');
  assert.strictEqual(D.categoryOf('template:policyRateNoChange', ''), 'Rates');
});

test('hide dollars removes every dollar figure from the card', () => {
  const w = wrapOf([{ address: A, fills: roundTrip(Date.UTC(2026, 0, 5)), funding: [], pnlYear: 99 }]);
  const c = D.cardModel(w, { hideDollars: true });
  assert.strictEqual(c.pnl, null);
  assert.ok(!JSON.stringify([c.stats, c.big]).includes('$'));
});

test('empty wallet does not crash and says so', () => {
  const w = wrapOf([{ address: A, fills: [], funding: [], pnlYear: null }]);
  assert.strictEqual(w.empty, true);
  assert.strictEqual(w.headline.volume, 0);
  assert.match(w.roast, /Nothing to wrap/);
});

test('timezone shifts the trading clock', () => {
  const t = Date.UTC(2026, 0, 5, 20); // 20:00 UTC = 03:00 Bangkok
  const w = wrapOf([{ address: A, fills: roundTrip(t).slice(0, 1), funding: [], pnlYear: null }], { tzOffsetMin: 420 });
  assert.strictEqual(w.clock.peakHour, 3);
});

test('percentile picks the tightest band cleared', () => {
  const bands = [{ top: 1, min: 1000 }, { top: 10, min: 100 }];
  assert.strictEqual(D.percentile(5000, bands), 1);
  assert.strictEqual(D.percentile(150, bands), 10);
  assert.strictEqual(D.percentile(5, bands), null);
});

test('address validation', () => {
  assert.ok(D.isAddress(A));
  assert.ok(!D.isAddress('0x123'));
  assert.ok(!D.isAddress(A + '0'));
});

test('bot lines never leave an unfilled token', () => {
  for (const id of Object.keys(D.LINES)) for (const line of D.LINES[id]) {
    const out = line.replace(/\{(\w+)\}/g, (_, k) => ({ volume: '$1M', liqs: 3, night: 50, share: 80, top: 'BTC', fills: '1K', markets: 30, funding: '$1K', winrate: 60, closed: 20, calls: 40, hit: 55 })[k] ?? '{MISSING}');
    assert.ok(!out.includes('{'), line);
    assert.ok(out.length <= 200);
  }
});
