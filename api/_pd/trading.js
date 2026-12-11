// GET /api/pd/trading?chart=interface|category|events|wallets[&c=pd|v3]
//
// Trading charts from Snowflake (Hydromancer fills in MAINNET_PSA) plus the
// interface numbers from PostHog. One chart per call, so each card loads and
// caches on its own.
//
// Definitions (agreed on the mockup, 10 Dec 2026):
//   Volume     buys and sells only (no settlements, merges, splits). Each fill
//              side carries half the trade's value, so totals count each trade
//              once. The market share chart above counts both sides.
//   Outcome    fills carrying Outcome's builder code.
//   Daily      campaign window: from its start instant to the end of
//              yesterday (UTC), or to its end if it has ended.
//   Weekly     Monday weeks from launch (29-30 Aug fold into 31 Aug) to the
//              last full week. A wallet's history starts at its first fill
//              with Outcome's code (19 May), so pre-launch traders are not new.
//   Retention  cohort = wallets whose first-ever week traded at least $100;
//              week k counts any trade with Outcome's code in that week.
//
// SQL is fixed text. The only values put into it are dates computed here from
// the campaign config, checked against an ISO pattern first.

const L = require('../_lib/pd.js');
const SF = require('../_lib/snowflake.js');
const D = L.D;

const OUT = '0xab5dbc057628bc18523c4cdfc0e1e2ebdbecb704';
const FILLS = 'MAINNET_PSA.HYDROMANCER.HYDROMANCER_FILLS';
const UTC = "convert_timezone('UTC',event_time)::timestamp_ntz";
const LAUNCH = '2026-08-29';
const FIRST_WEEK = '2026-08-31';
const TOP_EVENTS = 400;

const PH_HOST = (process.env.POSTHOG_HOST || 'https://us.posthog.com').replace(/\/+$/, '');
const PH_PROJECT = process.env.POSTHOG_PROJECT_ID || '407955';
const PH_KEY = process.env.POSTHOG_API_KEY || '';

const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ------------------------------------------------------------- windows ----

function startOfDayUTC(d) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
function stamp(d) {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
function isoDay(d) {
  return d.toISOString().slice(0, 10);
}

// [from, to) for the daily charts: campaign start to the end of yesterday.
function dailyWindow(campaign, now) {
  const c = D.CAMPAIGNS[campaign];
  const from = new Date(D.campaignStartInstant(c));
  let to = startOfDayUTC(now);
  const end = D.campaignEndInstant(c);
  if (end && new Date(end) < to) to = new Date(end);
  return { from: stamp(from), to: stamp(to) };
}

// Weekly charts end at the start of the current Monday week.
function weekEnd(now) {
  const d = startOfDayUTC(now);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return isoDay(d);
}

function checkStamp(s) {
  if (!STAMP.test(s)) throw new L.UpstreamError('bad_window', 500);
  return s;
}
function checkDay(s) {
  if (!DAY.test(s)) throw new L.UpstreamError('bad_window', 500);
  return s;
}

// ----------------------------------------------------------------- SQL ----

// Market dimension: every outcome, its parent question (for match and
// tournament markets the competition lives on the question), and a category.
const DIM = `
q as (select question_id, any_value(description) qd, any_value(named_outcomes_json) no_, any_value(fallback_outcome) fb
      from MAINNET_PSA.HYDROMANCER.OUTCOMES_QUESTIONS_V2 group by 1),
qo as (select q.question_id, q.qd, v.value::number oid from q, lateral flatten(input=>try_parse_json(q.no_)) v
       union all select question_id, qd, fb from q where fb is not null),
o as (select outcome_id, any_value(kind) kind, any_value(split_part(name,':',2)) t, any_value(description) od
      from MAINNET_PSA.HYDROMANCER.OUTCOMES_REGISTERED_V2 group by 1),
dim as (select o.outcome_id, o.kind, o.t, coalesce(any_value(qo.question_id)::text, 'o'||o.outcome_id) ek,
               coalesce(any_value(qo.qd), o.od) d
        from o left join qo on qo.oid=o.outcome_id group by 1,2,3,o.od),
c as (select outcome_id, ek, t, d, case
  when t like 'policyRate%' or t like 'companyIpo%' then 'Macro & IPO'
  when regexp_like(d, '.*competition:[^|]*NFL.*', 'is') then 'NFL'
  when regexp_like(d, '.*competition:[^|]*NBA.*', 'is') then 'NBA'
  when regexp_like(d, '.*competition:(CS2|LoL|League of Legends|Valorant|Dota|Counter|Rocket).*', 'is') then 'Esports'
  when regexp_like(d, '.*sport:(football/soccer|soccer).*', 'is')
    or regexp_like(d, '.*competition:[^|]*(League|Liga|Serie|Bundesliga|Ligue|UEFA|FIFA|Cup|Championship|Eredivisie|Pokal|Coppa)[^|]*[|].*', 'is') then 'Soccer'
  when t like 'sports%' or d ilike 'competition:%' then 'Other sports'
  when d ilike '%perp:xyz:%' then 'Tradfi'
  when kind='price' or t in ('binaryPrice','priceTouch','priceTouch2','binaryPriceExternal') then 'Crypto'
  else 'Other' end cat from dim)`;

function tradesIn(w) {
  return `select to_char(to_date(${UTC}),'YYYY-MM-DD') dy, floor(try_to_number(substr(coin,2))/10) oid,
    px::float*sz::float/2 n, lower(builder)='${OUT}' ob, user
    from ${FILLS} where dir in ('Buy','Sell') and ${UTC} >= '${checkStamp(w.from)}' and ${UTC} < '${checkStamp(w.to)}'`;
}

const SQL = {
  ifaceDaily: (w) => `select to_char(to_date(${UTC}),'YYYY-MM-DD') dy, round(sum(px::float*sz::float)/2)
    from ${FILLS} where lower(builder)='${OUT}' and dir in ('Buy','Sell')
    and ${UTC} >= '${checkStamp(w.from)}' and ${UTC} < '${checkStamp(w.to)}' group by 1 order by 1`,

  weeklyWallets: (we) => `select to_char(greatest(date_trunc('week', ${UTC})::date, '${FIRST_WEEK}'::date),'YYYY-MM-DD') wk,
    count(distinct user) from ${FILLS} where lower(builder)='${OUT}' and dir in ('Buy','Sell')
    and ${UTC} >= '${LAUNCH}' and ${UTC} < '${checkDay(we)}' group by 1 order by 1`,

  category: (w) => `with ${DIM}, f as (${tradesIn(w)})
    select f.dy, coalesce(c.cat,'Other') cat, round(sum(f.n)), round(sum(iff(f.ob,f.n,0)))
    from f left join c on c.outcome_id=f.oid group by 1,2 order by 1,2`,

  eventsMeta: (w) => `with ${DIM}, f as (${tradesIn(w)}),
    j as (select f.dy, coalesce(c.ek,'?') ek, f.n from f left join c on c.outcome_id=f.oid),
    top as (select ek, sum(n) v from j group by 1 order by v desc limit ${TOP_EVENTS}),
    m as (select top.ek, top.v, any_value(c.t) t, any_value(c.d) d, any_value(c.cat) cat
          from top join c on c.ek=top.ek group by 1,2)
    select ek, round(v), t, d, cat from m
    union all select '__count', count(distinct ek), null, null, null from j
    order by 2 desc`,

  eventsDaily: (w) => `with ${DIM}, f as (${tradesIn(w)}),
    j as (select f.dy, coalesce(c.ek,'?') ek, f.n from f left join c on c.outcome_id=f.oid),
    top as (select ek from (select ek, sum(n) v from j group by 1 order by v desc limit ${TOP_EVENTS}))
    select iff(ek in (select ek from top), ek, 'other') k, dy, round(sum(n)) v from j group by 1,2 having v >= 1 order by 2`,

  // Week of each wallet's fills; pre-launch fills keep their real week so
  // they count as history, launch-week fills fold into 31 Aug.
  walletWeeks: () => `select user, iff(${UTC} >= '${LAUNCH}',
      greatest(date_trunc('week', ${UTC})::date, '${FIRST_WEEK}'::date), date_trunc('week', ${UTC})::date) wk,
      sum(px::float*sz::float) v
    from ${FILLS} where lower(builder)='${OUT}' and dir in ('Buy','Sell')`,

  wallets: (we) => `with w as (${SQL.walletWeeks()} and ${UTC} < '${checkDay(we)}' group by 1,2),
    fw as (select user, min(wk) f from w group by 1)
    select to_char(w.wk,'YYYY-MM-DD'), count_if(w.wk=fw.f), count_if(w.wk>fw.f),
      count_if(v<1e3), count_if(v>=1e3 and v<25e3), count_if(v>=25e3 and v<1e6), count_if(v>=1e6),
      round(sum(iff(v<1e3,v,0))), round(sum(iff(v>=1e3 and v<25e3,v,0))), round(sum(iff(v>=25e3 and v<1e6,v,0))), round(sum(iff(v>=1e6,v,0)))
    from w join fw using(user) where w.wk >= '${FIRST_WEEK}' group by 1 order by 1`,

  cohorts: (we) => `with w as (${SQL.walletWeeks()} and ${UTC} < '${checkDay(we)}' group by 1,2),
    fw as (select user, min(wk) f from w group by 1),
    co as (select fw.user, fw.f from fw join w on w.user=fw.user and w.wk=fw.f where w.v>=100 and fw.f >= '${FIRST_WEEK}')
    select to_char(co.f,'YYYY-MM-DD'), count(distinct co.user),
      count(distinct iff(w.wk=dateadd(week,1,co.f),co.user,null)), count(distinct iff(w.wk=dateadd(week,2,co.f),co.user,null)),
      count(distinct iff(w.wk=dateadd(week,3,co.f),co.user,null)), count(distinct iff(w.wk=dateadd(week,4,co.f),co.user,null)),
      count(distinct iff(w.wk=dateadd(week,5,co.f),co.user,null)), count(distinct iff(w.wk=dateadd(week,6,co.f),co.user,null))
    from co join w on w.user=co.user group by 1 order by 1`,
};

// ------------------------------------------------------------- PostHog ----

async function hogql(query) {
  if (!PH_KEY) throw new L.UpstreamError('posthog_not_configured', 503);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  let r;
  try {
    r = await fetch(`${PH_HOST}/api/projects/${encodeURIComponent(PH_PROJECT)}/query/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${PH_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
      signal: ctl.signal,
    });
  } catch (err) {
    throw new L.UpstreamError('posthog_unreachable', 502);
  } finally {
    clearTimeout(timer);
  }
  if (!r.ok) throw new L.UpstreamError(`posthog_${r.status}`, r.status === 401 ? 500 : 502);
  const j = await r.json().catch(() => null);
  if (!j) throw new L.UpstreamError('posthog_unparseable', 502);
  return j.results || [];
}

const PHQ = {
  daily: (w) => `SELECT toString(toDate(timestamp)), sum(toFloat(properties.notionalUsd))
    FROM events WHERE event = 'trade_placed'
    AND timestamp >= toDateTime('${checkStamp(w.from)}', 'UTC') AND timestamp < toDateTime('${checkStamp(w.to)}', 'UTC')
    GROUP BY 1 ORDER BY 1`,
  weekly: (we) => `SELECT toString(greatest(toStartOfWeek(timestamp, 1), toDate('${FIRST_WEEK}'))), uniq(properties.walletAddress)
    FROM events WHERE event = 'trade_placed'
    AND timestamp >= toDateTime('${LAUNCH} 00:00:00', 'UTC') AND timestamp < toDateTime('${checkDay(we)} 00:00:00', 'UTC')
    GROUP BY 1 ORDER BY 1`,
};

// --------------------------------------------------------------- shape ----

const num = (v) => (v == null || v === '' ? 0 : Number(v) || 0);

function daysBetween(w) {
  const out = [];
  const d = new Date(w.from.slice(0, 10) + 'T00:00:00Z');
  const end = new Date(w.to.replace(' ', 'T') + 'Z');
  while (d < end) { out.push(isoDay(d)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}

function weeksBetween(first, we) {
  const out = [];
  const d = new Date(first + 'T00:00:00Z');
  const end = new Date(we + 'T00:00:00Z');
  while (d < end) { out.push(isoDay(d)); d.setUTCDate(d.getUTCDate() + 7); }
  return out;
}

function kv(desc) {
  const out = {};
  String(desc || '').split('|').forEach((part) => {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COMP = [
  [/^English Premier League$/, 'Premier League'], [/^Spanish La Liga$/, 'La Liga'],
  [/^French Ligue 1$/, 'Ligue 1'], [/^Italian Serie A$/, 'Serie A'],
];
function shortComp(s) {
  let out = String(s || '').trim();
  COMP.forEach(([re, to]) => { out = out.replace(re, to); });
  return out;
}

// Readable name and subtitle for an event, from its template and description.
function eventLabel(t, desc, cat) {
  const m = kv(desc);
  const comp = shortComp(m.competition);
  if (m.participantA && m.participantB) {
    const s = /^(\d{4})(\d{2})(\d{2})/.exec(m.scheduledStart || '');
    const date = s ? Number(s[3]) + ' ' + MON[Number(s[2]) - 1] : '';
    return { label: m.participantA + ' vs ' + m.participantB, sub: [comp, date].filter(Boolean).join(' · ') };
  }
  if (/^sportsTournament/.test(t || '')) {
    let label = comp + ' winner';
    if (/NFL/.test(comp)) label = 'NFL champion';
    else if (/^NBA$/.test(comp)) label = 'NBA champion';
    else if (/^UEFA Champions League$/.test(comp)) label = 'Champions League winner';
    return { label, sub: 'Season futures' };
  }
  if (/^companyIpo/.test(t || '')) return { label: (m.company || 'Company') + ' IPO', sub: 'IPO' };
  if (/^policyRate/.test(t || '')) return { label: 'Rate decision', sub: 'Macro' };
  const asset = m.perp || m.underlying;
  if (asset) {
    const name = asset.replace(/^xyz:/, '').replace(/^CL$/, 'Crude oil');
    const target = m.threshold || m.target || m.targetPrice || '';
    return { label: (name + ' ' + target).trim(), sub: cat === 'Tradfi' ? 'Tradfi price' : 'Crypto price' };
  }
  return { label: t || 'Market', sub: cat || '' };
}

// ------------------------------------------------------------- handlers ----

async function interfaceChart(campaign, now) {
  const w = dailyWindow(campaign, now);
  const we = weekEnd(now);
  const [sd, sw, pd, pw] = await Promise.all([
    SF.query(SQL.ifaceDaily(w)), SF.query(SQL.weeklyWallets(we)),
    hogql(PHQ.daily(w)), hogql(PHQ.weekly(we)),
  ]);
  const toMap = (rows) => { const m = {}; rows.forEach((r) => { m[String(r[0]).slice(0, 10)] = num(r[1]); }); return m; };
  const so = toMap(sd), sww = toMap(sw), po = toMap(pd), pww = toMap(pw);
  return {
    days: daysBetween(w).map((d) => ({ date: d, outcome: so[d] || 0, interface: Math.round(po[d] || 0) })),
    weeks: weeksBetween(FIRST_WEEK, we).map((k) => ({ week: k, wallets: sww[k] || 0, interface: pww[k] || 0 })),
  };
}

async function categoryChart(campaign, now) {
  const w = dailyWindow(campaign, now);
  const rows = await SF.query(SQL.category(w));
  const days = daysBetween(w);
  const cats = {};
  rows.forEach((r) => {
    const i = days.indexOf(r[0]);
    if (i < 0 || r[1] === 'Other') return;
    const k = r[1];
    if (!cats[k]) cats[k] = { all: days.map(() => 0), outcome: days.map(() => 0) };
    cats[k].all[i] += num(r[2]);
    cats[k].outcome[i] += num(r[3]);
  });
  return { days, cats };
}

async function eventsChart(campaign, now) {
  const w = dailyWindow(campaign, now);
  const [meta, daily] = await Promise.all([SF.query(SQL.eventsMeta(w)), SF.query(SQL.eventsDaily(w))]);
  const days = daysBetween(w);
  let total = 0;
  const idx = {};
  const events = [];
  meta.forEach((r) => {
    if (r[0] === '__count') { total = num(r[1]); return; }
    const cat = r[4] || 'Other';
    const { label, sub } = eventLabel(r[2], r[3], cat);
    idx[r[0]] = events.length;
    events.push({ label, sub, cat, total: num(r[1]), v: days.map(() => 0) });
  });
  const other = days.map(() => 0);
  daily.forEach((r) => {
    const i = days.indexOf(r[1]);
    if (i < 0) return;
    if (r[0] in idx) events[idx[r[0]]].v[i] += num(r[2]);
    else other[i] += num(r[2]);
  });
  return { days, events, other, eventCount: total };
}

async function walletsChart(campaign, now) {
  const we = weekEnd(now);
  const [wk, co] = await Promise.all([SF.query(SQL.wallets(we)), SF.query(SQL.cohorts(we))]);
  const weeks = wk.map((r) => ({
    week: r[0], new: num(r[1]), returning: num(r[2]),
    bands: [num(r[3]), num(r[4]), num(r[5]), num(r[6])],
    volume: [num(r[7]), num(r[8]), num(r[9]), num(r[10])],
  }));
  const cohorts = co.map((r) => {
    const ret = [];
    for (let k = 1; k <= 6; k++) {
      const wkStart = new Date(r[0] + 'T00:00:00Z');
      wkStart.setUTCDate(wkStart.getUTCDate() + 7 * k);
      ret.push(isoDay(wkStart) < we ? num(r[k + 1]) : null); // null = week not complete yet
    }
    return { week: r[0], size: num(r[1]), ret };
  });
  return { weeks, cohorts, weekEnd: we };
}

const CHARTS = { interface: interfaceChart, category: categoryChart, events: eventsChart, wallets: walletsChart };

module.exports = async (req, res) => {
  try {
    const q = req.query || {};
    const campaign = L.campaignOf(req);
    const chart = String(q.chart || '').toLowerCase();
    const fn = CHARTS[chart];
    if (!fn) return L.send(res, 400, { ok: false, error: 'unknown_chart', charts: Object.keys(CHARTS) });
    const now = new Date();
    // One build per chart per campaign per 10 minutes within a warm instance;
    // the CDN holds it for 15 minutes and serves stale while it rebuilds.
    const key = 'trading:' + chart + ':' + campaign + ':' + isoDay(now) + ':' + Math.floor(now.getUTCMinutes() / 10);
    const data = await L.cached(key, 10 * 60000, () => fn(campaign, now)).catch((err) => {
      if (err && err.name === 'UpstreamError' && !(err instanceof L.UpstreamError)) throw new L.UpstreamError(err.message, err.status);
      throw err;
    });
    L.send(res, 200, Object.assign({ ok: true, campaign, chart, fetchedAt: now.toISOString() }, data),
      's-maxage=900, stale-while-revalidate=3600');
  } catch (err) {
    L.fail(res, err);
  }
};

// Exposed for tests.
module.exports._test = { dailyWindow, weekEnd, daysBetween, weeksBetween, eventLabel, kv, SQL, PHQ };
