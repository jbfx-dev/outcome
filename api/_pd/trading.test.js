// Unit tests for the Snowflake trading route and client. No framework, no
// dependencies, no network:
//
//   node api/_pd/trading.test.js
//
// Exits non-zero on any failure so it can gate a deploy.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const SF = require('../_lib/snowflake.js');
const route = require('./trading.js');
const T = route._test;

let passed = 0;
const failures = [];
// Async tests run one after another: some swap SF.query for a stub.
let chain = Promise.resolve();
function test(name, fn) {
  chain = chain.then(async () => {
    try {
      await fn();
      passed++;
    } catch (err) {
      failures.push({ name, err });
    }
  });
}

const NOW = new Date('2026-12-10T09:00:00Z');

// ---------------------------------------------------------------- windows --

test('V3 daily window runs from 12 Nov 14:00 to the start of today', () => {
  assert.deepEqual(T.dailyWindow('v3', NOW), { from: '2026-11-12 14:00:00', to: '2026-12-10 00:00:00' });
});

test('PD daily window is closed at the V3 hand-over', () => {
  assert.deepEqual(T.dailyWindow('pd', NOW), { from: '2026-08-28 00:00:00', to: '2026-11-12 14:00:00' });
});

test('weekEnd is the Monday of the current week, so the current week is left out', () => {
  assert.equal(T.weekEnd(NOW), '2026-12-07');
  assert.equal(T.weekEnd(new Date('2026-12-07T00:00:01Z')), '2026-12-07');
  assert.equal(T.weekEnd(new Date('2026-12-06T23:59:59Z')), '2026-11-30');
});

test('daysBetween lists each UTC day in the window', () => {
  const d = T.daysBetween(T.dailyWindow('v3', NOW));
  assert.equal(d[0], '2026-11-12');
  assert.equal(d[d.length - 1], '2026-12-09');
  assert.equal(d.length, 28);
});

test('weeksBetween runs from the launch week to the last full week', () => {
  const w = T.weeksBetween('2026-08-31', '2026-12-07');
  assert.equal(w[0], '2026-08-31');
  assert.equal(w[w.length - 1], '2026-11-30');
  assert.equal(w.length, 14);
});

// --------------------------------------------------------------------- SQL --

test('generated SQL holds the Outcome builder, trades only, and the window', () => {
  const sql = T.SQL.category(T.dailyWindow('v3', NOW));
  assert.match(sql, /0xab5dbc057628bc18523c4cdfc0e1e2ebdbecb704/);
  assert.match(sql, /dir in \('Buy','Sell'\)/);
  assert.match(sql, /'2026-11-12 14:00:00'/);
  assert.match(sql, /px::float\*sz::float\/2/);
});

test('a window that is not a plain timestamp is refused before it reaches SQL', () => {
  assert.throws(() => T.SQL.category({ from: "2026-11-12' or 1=1 --", to: '2026-12-10 00:00:00' }));
});

// ------------------------------------------------------------- eventLabel --

test('eventLabel names a match and dates it', () => {
  const e = T.eventLabel('sportsContestWinner',
    'competition:NFL|contestType:Match|participantA:Tampa Bay Buccaneers|participantB:Carolina Panthers|scheduledStart:20261201T0115Z', 'NFL');
  assert.deepEqual(e, { label: 'Tampa Bay Buccaneers vs Carolina Panthers', sub: 'NFL · 1 Dec' });
});

test('eventLabel names season futures', () => {
  assert.equal(T.eventLabel('sportsTournamentParticipant', 'competition:UEFA Champions League|officialSource:UEFA', 'Soccer').label, 'Champions League winner');
  assert.equal(T.eventLabel('sportsTournamentParticipant', 'competition:NBA |officialSource:NBA', 'NBA').label, 'NBA champion');
  assert.equal(T.eventLabel('sportsTournamentParticipant', 'competition:English Premier League', 'Soccer').label, 'Premier League winner');
});

test('eventLabel names a Tradfi price market', () => {
  assert.deepEqual(T.eventLabel('binaryPriceExternal', 'perp:xyz:CL|threshold:95', 'Tradfi'), { label: 'Crude oil 95', sub: 'Tradfi price' });
});

// ---------------------------------------------------------------- Snowflake --

test('config is null until every required variable is set', () => {
  assert.equal(SF.config({}), null);
  assert.equal(SF.config({ SNOWFLAKE_ACCOUNT: 'a', SNOWFLAKE_USER: 'u', SNOWFLAKE_WAREHOUSE: 'w' }), null);
});

test('config accepts a key with literal \\n and builds the default host', () => {
  const c = SF.config({
    SNOWFLAKE_ACCOUNT: 'KKMZNFK-DS97350', SNOWFLAKE_USER: 'dash', SNOWFLAKE_WAREHOUSE: 'WH',
    SNOWFLAKE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
  });
  assert.ok(c.key.includes('\n'));
  assert.equal(c.host, 'kkmznfk-ds97350.snowflakecomputing.com');
});

test('makeJwt signs RS256 with the public key fingerprint', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwt = SF.makeJwt({ account: 'kkmznfk-ds97350', user: 'dash', key: pem }, 1765357200);
  const [h, p, s] = jwt.split('.');
  const head = JSON.parse(Buffer.from(h, 'base64url'));
  const body = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(head.alg, 'RS256');
  const fp = 'SHA256:' + crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  assert.equal(body.iss, 'KKMZNFK-DS97350.DASH.' + fp);
  assert.equal(body.sub, 'KKMZNFK-DS97350.DASH');
  assert.ok(body.exp - body.iat <= 3600);
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), publicKey, Buffer.from(s, 'base64url')));
});

// ----------------------------------------------------------------- handler --

function fakeRes() {
  const res = { statusCode: 0, headers: {}, body: '' };
  res.status = (c) => { res.statusCode = c; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.end = (b) => { res.body = b || ''; };
  res.json = (o) => { res.body = JSON.stringify(o); };
  res.send = (b) => { res.body = typeof b === 'string' ? b : JSON.stringify(b); };
  return res;
}

test('an unknown chart is a 400', async () => {
  const res = fakeRes();
  await route({ query: { chart: 'nope' } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).error, 'unknown_chart');
});

test('without Snowflake credentials the route answers 503 snowflake_not_configured', async () => {
  const keep = {};
  ['SNOWFLAKE_ACCOUNT', 'SNOWFLAKE_USER', 'SNOWFLAKE_PRIVATE_KEY', 'SNOWFLAKE_WAREHOUSE'].forEach((k) => { keep[k] = process.env[k]; delete process.env[k]; });
  try {
    const res = fakeRes();
    await route({ query: { chart: 'wallets', c: 'v3' } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(JSON.parse(res.body).error, 'snowflake_not_configured');
  } finally {
    Object.keys(keep).forEach((k) => { if (keep[k] !== undefined) process.env[k] = keep[k]; });
  }
});


// ---------------------------------------------------------- builder volume --

test('builder volume returns the packed daily shape the page reads', async () => {
  const BV = require('../_lib/builder-volume.js');
  const keep = SF.query;
  SF.query = async () => [['2026-11-13', '18070160', '800000', '19370160']];
  try {
    const D = require('../../dashboards/pd/pd.js');
    const a = await BV.daily('2026-11-12', new Date('2026-11-14T03:00:00Z'));
    assert.deepEqual(a.dates, ['2026-11-12', '2026-11-13', '2026-11-14']);
    const d = D.volumeByDay(a)[1];
    assert.equal(d.outcome, 18070160);
    assert.equal(d.hlFrontend, 800000);
    assert.equal(d.total, 19370160);
    assert.equal(d.other, 500000);
    await assert.rejects(() => BV.daily("2026-11-12' or 1=1"));
  } finally { SF.query = keep; }
});

test('builder hourly fills every hour in the window, newest last', async () => {
  const BV = require('../_lib/builder-volume.js');
  const keep = SF.query;
  SF.query = async () => [['2026-12-11T10:00:00Z', '5', '2', '9']];
  try {
    const h = await BV.hourly('hl', 48, new Date('2026-12-11T12:30:00Z'));
    assert.equal(h.hours.length, 48);
    assert.equal(h.endHour, '2026-12-11T12:00:00Z');
    assert.equal(h.series.volume[h.hours.indexOf('2026-12-11T10:00:00Z')], 2);
  } finally { SF.query = keep; }
});

// ------------------------------------------------------------------ report --

chain.then(() => {
  failures.forEach((f) => console.error('FAIL ' + f.name + '\n  ' + (f.err && f.err.message)));
  console.log(passed + ' passed, ' + failures.length + ' failed');
  process.exit(failures.length ? 1 : 0);
});
