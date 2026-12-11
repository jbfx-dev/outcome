// GET /api/pd/volume?startDate=YYYY-MM-DD[&c=pd|v3][&clip=0]
//
// `c` fits the days to that campaign's window: days outside it are dropped and
// the PD/V3 hand-over day (12 Nov, 14:00 UTC) is split using the hand-over row
// in the PD tracker. `clip=0` returns whole UTC days untouched, which is what
// the volume-vs-plan card wants - the plan is a company number, not a campaign
// one.
//
// Builder volume from Snowflake (api/_lib/builder-volume.js), collapsed to one
// row per day. Replaced stats.outcome.xyz, which was sunset in Dec 2026; the
// counting convention is unchanged, so plan targets still compare.
//
// Collapsing here rather than in the browser is deliberate: the raw packed
// response is ~100 builders x N days, and the page only ever renders Outcome,
// HL Frontend, the total and the remainder.

const L = require('../_lib/pd.js');
const BV = require('../_lib/builder-volume.js');
const D = L.D;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

module.exports = async (req, res) => {
  try {
    const q = req.query || {};
    const campaign = L.campaignOf(req);
    const clip = String(q.clip || '') !== '0';
    const startDate = ISO.test(String(q.startDate || ''))
      ? q.startDate : D.CAMPAIGNS[campaign].start;

    const api = await L.cached('vol:' + startDate, 5 * 60000, () => BV.daily(startDate));
    let days = D.volumeByDay(api);
    let boundary = null;
    if (clip) {
      boundary = await L.boundary();
      days = D.clipVolumeDays(days, campaign, boundary);
    }

    L.send(
      res, 200,
      {
        ok: true,
        campaign,
        clipped: clip,
        boundary,
        startDate: api.startDate || startDate,
        endDate: api.endDate || null,
        builderCount: (api.builders || []).length,
        days,
        fetchedAt: new Date().toISOString(),
      },
      's-maxage=300, stale-while-revalidate=900'
    );
  } catch (err) {
    L.fail(res, err);
  }
};
