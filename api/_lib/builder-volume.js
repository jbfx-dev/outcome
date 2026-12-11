// Builder volume from Snowflake (Hydromancer fills), in the shapes the
// dashboard used to get from stats.outcome.xyz before it was sunset.
//
// Convention: matches stats.outcome.xyz, so plan targets and the tracker
// sheet stay comparable. Trades only (buys and sells), and every fill row
// counts its full value px*sz, so each trade is counted from both sides.
// The trading charts (api/_pd/trading.js) count each trade once, so their
// figures are half of these.
//
// Builders: Outcome's code, "null" (fills with no builder, HL's own
// frontend), and everything else rolled into "other".

const L = require('./pd.js');
const SF = require('./snowflake.js');

const OUT = '0xab5dbc057628bc18523c4cdfc0e1e2ebdbecb704';
const FILLS = 'MAINNET_PSA.HYDROMANCER.HYDROMANCER_FILLS';
const UTC = "convert_timezone('UTC',event_time)::timestamp_ntz";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:00:00$/;
const BUILDERS = [OUT, 'null', 'other'];

function cols(bucket) {
  return `${bucket} k,
    sum(iff(lower(builder)='${OUT}', px::float*sz::float, 0)) o,
    sum(iff(coalesce(builder,'')='', px::float*sz::float, 0)) h,
    sum(px::float*sz::float) t`;
}

async function run(sql) {
  try {
    return await SF.query(sql, { budgetMs: 25000 });
  } catch (err) {
    if (err && err.name === 'UpstreamError' && !(err instanceof L.UpstreamError)) {
      throw new L.UpstreamError(err.message, err.status);
    }
    throw err;
  }
}

function pad2(n) { return String(n).padStart(2, '0'); }

// Packed daily response, as stats.outcome.xyz /api/builder/volume-daily sent
// it: builders x dates, values as numbers.
async function daily(startDate, now) {
  if (!DAY.test(startDate)) throw new L.UpstreamError('bad_start_date', 400);
  const rows = await run(`select ${cols(`to_char(to_date(${UTC}),'YYYY-MM-DD')`)}
    from ${FILLS} where dir in ('Buy','Sell') and ${UTC} >= '${startDate} 00:00:00'
    group by 1 order by 1`);
  const by = {};
  rows.forEach((r) => { by[r[0]] = r; });
  const dates = [];
  const end = (now || new Date()).toISOString().slice(0, 10);
  for (let d = new Date(startDate + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    dates.push(d.toISOString().slice(0, 10));
  }
  const volume = [[], [], []];
  dates.forEach((d) => {
    const r = by[d];
    const o = r ? Number(r[1]) : 0, h = r ? Number(r[2]) : 0, t = r ? Number(r[3]) : 0;
    volume[0].push(o); volume[1].push(h); volume[2].push(Math.max(0, t - o - h));
  });
  return { startDate, endDate: dates[dates.length - 1] || null, builders: BUILDERS, dates, series: { volume } };
}

// Hourly response, as stats.outcome.xyz /api/builder/hourly sent it for one
// builder: hours (UTC, "YYYY-MM-DDTHH:00:00Z") and series.volume.
async function hourly(key, hours, now) {
  const t = now || new Date();
  const endHour = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), t.getUTCHours()));
  const start = new Date(endHour.getTime() - (hours - 1) * 3600000);
  const from = start.toISOString().slice(0, 13).replace('T', ' ') + ':00:00';
  if (!STAMP.test(from)) throw new L.UpstreamError('bad_window', 500);
  const rows = await run(`select ${cols(`to_char(date_trunc('hour', ${UTC}),'YYYY-MM-DD"T"HH24":00:00Z"')`)}
    from ${FILLS} where dir in ('Buy','Sell') and ${UTC} >= '${from}'
    group by 1 order by 1`);
  const col = key === 'hl' ? 2 : 1;
  const by = {};
  rows.forEach((r) => { by[r[0]] = Number(r[col]) || 0; });
  const list = [];
  const volume = [];
  for (let i = 0; i < hours; i++) {
    const d = new Date(start.getTime() + i * 3600000);
    const s = d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) + 'T' + pad2(d.getUTCHours()) + ':00:00Z';
    list.push(s);
    volume.push(by[s] || 0);
  }
  return { startHour: list[0], endHour: list[list.length - 1], hours: list, series: { volume } };
}

module.exports = { daily, hourly, BUILDERS, _test: { cols } };
