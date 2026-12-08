// Pure stats engine for Hyperliquid Wrapped. No I/O.
//
// Loaded by Node (api/_wrapped/wrap.js, the bot, the tests) and by the browser
// (wrapped/index.html). Do not reference process, fetch, window or document.
//
// Input:  buildWrap({ wallets, year, now, tzOffsetMin, coinNames, volDist, outcomePositions })
//   wallets: [{ address, fills, funding, pnlYear, capped }]
//     fills    Hyperliquid fill objects, chronological (oldest first)
//     funding  userFunding rows for the year
//     pnlYear  number | null. Hyperliquid's own portfolio PnL for the year
//     capped   true when the fill history hit the public API's 10,000 cap
// Output: the wrap object consumed by the page, the card renderer and the bot.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WrappedDerive = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const EPS = 1e-9;
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const round = (n, dp = 2) => { const f = Math.pow(10, dp); return Math.round(num(n) * f) / f; };
  const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(String(s || '').trim());
  // Shown on the card, slides and link previews. Deliberately too short to identify a wallet.
  const short = (a) => a.slice(0, 3) + '...' + a.slice(-2);

  // "#1239001" outcome market, "@107" or "PURR/USDC" spot, "xyz:AAPL" HIP-3 perp, "BTC" perp.
  function kind(coin) {
    if (/^#\d+$/.test(coin)) return 'outcome';
    if (/^@\d+$/.test(coin) || coin.indexOf('/') > 0) return 'spot';
    if (coin.indexOf(':') > 0) return 'hip3';
    return 'perp';
  }
  function label(coin, names) {
    if (names && names[coin]) return names[coin];
    const k = kind(coin);
    if (k === 'hip3') return coin.split(':')[1];
    if (k === 'spot' && coin.indexOf('/') > 0) return coin.split('/')[0];
    return coin;
  }

  // ---------------------------------------------------------- formatting ----
  function compactUsd(n) {
    const a = Math.abs(num(n)); const s = n < 0 ? '-' : '';
    if (a >= 1e12) return s + '$' + trim(a / 1e12) + 'T';
    if (a >= 1e9) return s + '$' + trim(a / 1e9) + 'B';
    if (a >= 1e6) return s + '$' + trim(a / 1e6) + 'M';
    if (a >= 1e3) return s + '$' + trim(a / 1e3) + 'K';
    return s + '$' + Math.round(a);
  }
  function trim(x) { return x >= 100 ? String(Math.round(x)) : x >= 10 ? x.toFixed(1).replace(/\.0$/, '') : x.toFixed(2).replace(/\.?0+$/, ''); }
  function compactNum(n) {
    const a = Math.abs(num(n));
    if (a >= 1e6) return trim(a / 1e6) + 'M';
    if (a >= 1e4) return trim(a / 1e3) + 'K';
    return Math.round(a).toLocaleString('en-US');
  }
  const signedUsd = (n) => (n >= 0 ? '+' : '-') + compactUsd(Math.abs(n));

  // ----------------------------------------------------------- episodes ----
  // A perp "trade" is one round trip: position leaves zero, returns to zero
  // (or flips sign). Built from startPosition, which Hyperliquid stamps on
  // every fill, so no price history is needed.
  function buildEpisodes(fills) {
    const open = new Map(); const done = [];
    for (const f of fills) {
      const k = kind(f.coin);
      if (k !== 'perp' && k !== 'hip3') continue;
      const sz = num(f.sz); if (sz <= 0) continue;
      const start = num(f.startPosition);
      const delta = f.side === 'B' ? sz : -sz;
      const end = start + delta;
      let ep = open.get(f.coin);
      if (!ep) {
        const dirLong = Math.abs(start) > EPS ? start > 0 : delta > 0;
        ep = { coin: f.coin, openedAt: f.time, closedAt: null, long: dirLong, pnl: 0, fees: 0, notional: 0, fills: 0, known: Math.abs(start) <= EPS };
        open.set(f.coin, ep);
      }
      ep.pnl += num(f.closedPnl); ep.fees += num(f.fee); ep.notional += num(f.px) * sz; ep.fills++;
      const flipped = Math.abs(start) > EPS && Math.abs(end) > EPS && (start > 0) !== (end > 0);
      if (Math.abs(end) <= EPS || flipped) {
        ep.closedAt = f.time; done.push(ep); open.delete(f.coin);
        if (flipped) open.set(f.coin, { coin: f.coin, openedAt: f.time, closedAt: null, long: end > 0, pnl: 0, fees: 0, notional: 0, fills: 0, known: true });
      }
    }
    return { closed: done, open: [...open.values()] };
  }

  // ---------------------------------------------------------- percentile ----
  // volDist: [{ top: 0.1, min: 5e9 }, ...] sorted by top ascending. Returns the
  // smallest "top X%" band the volume clears, or null.
  function percentile(volume, volDist) {
    if (!Array.isArray(volDist)) return null;
    for (const b of volDist) if (volume >= b.min) return b.top;
    return null;
  }

  // ---------------------------------------------------------- archetypes ----
  const ARCHETYPES = {
    whale: { name: 'The Whale', icon: 'whale', line: 'Moves size. Moves markets.' },
    survivor: { name: 'The Survivor', icon: 'shield', line: 'Liquidated. Still here.' },
    degen: { name: 'The 3AM Degen', icon: 'moon', line: 'Sleep is for the unlevered.' },
    monogamist: { name: 'The Monogamist', icon: 'ring', line: 'One market. All year.' },
    explorer: { name: 'The Explorer', icon: 'compass', line: 'If it lists, it gets traded.' },
    farmer: { name: 'The Funding Farmer', icon: 'sprout', line: 'Paid to wait.' },
    sniper: { name: 'The Sniper', icon: 'target', line: 'Few shots. Most land.' },
    grinder: { name: 'The Grinder', icon: 'gear', line: 'Thousands of fills. No days off.' },
    tourist: { name: 'The Tourist', icon: 'camera', line: 'Came, clicked, left.' },
    oracle: { name: 'The Oracle', icon: 'eye', line: 'Calls it before it happens.' },
    operator: { name: 'The Operator', icon: 'bolt', line: 'Shows up. Takes the trade.' },
  };
  function pickArchetype(s) {
    if (s.fills < 30) return 'tourist';
    if (s.volume >= 1e8) return 'whale';
    if (s.outcomeShare >= 30 && s.outcomeCalls >= 20) return 'oracle';
    if (s.liquidations >= 3) return 'survivor';
    if (s.nightPct >= 40 && s.fills >= 100) return 'degen';
    if (s.topShare >= 70 && s.fills >= 50) return 'monogamist';
    if (s.marketCount >= 25 || s.hip3Markets >= 8) return 'explorer';
    if (s.netFunding > 500 && s.netFunding > Math.abs(s.realized) * 0.5) return 'farmer';
    if (s.closed >= 10 && s.closed <= 80 && s.winRate >= 65) return 'sniper';
    if (s.fills >= 3000 || (s.makerPct >= 70 && s.fills >= 500)) return 'grinder';
    return 'operator';
  }

  // Reply-bot and final-slide lines. {x} tokens are filled from the wrap.
  // Written bank, never generated. Keep every line safe to post from the brand.
  const LINES = {
    whale: ['{volume} in volume. The order book knows your name.', 'You are the liquidity other people complain about.'],
    survivor: ['Liquidated {liqs} times and still logging in. Respect.', '{liqs} liquidations. Zero lessons. Infinite heart.'],
    degen: ['{night}% of your trades came after midnight. Who hurt you?', 'Your best ideas arrive at 3am. So do your worst.'],
    monogamist: ['{share}% of your volume was {top}. Have you considered seeing other markets?', '{top} and you. A love story in {fills} fills.'],
    explorer: ['{markets} different markets. Commitment is not your thing.', 'You traded {markets} markets. Some of them on purpose.'],
    farmer: ['You made {funding} just from funding. Patience pays, apparently.', 'Everyone else paid funding. You collected it.'],
    sniper: ['{winrate}% win rate on {closed} trades. Annoyingly disciplined.', 'You barely trade and mostly win. We checked twice.'],
    grinder: ['{fills} fills this year. Your mouse wants a word.', '{fills} fills. That is a job, not a hobby.'],
    tourist: ['{fills} fills all year. You were basically sightseeing.', 'You stopped by. Hyperliquid noticed. Barely.'],
    oracle: ['{calls} calls made, {hit}% right. The crystal ball has a track record.', '{calls} markets called. You do not guess. You forecast.'],
    operator: ['{closed} trades, {winrate}% winners. Solid year at the desk.', '{volume} traded. No drama. Suspicious.'],
  };
  function hashInt(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function pickLine(id, seed, vars) {
    const bank = LINES[id] || LINES.operator;
    const line = bank[hashInt(seed) % bank.length];
    return line.replace(/\{(\w+)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));
  }

  // ------------------------------------------------------------ outcomes ----
  // positions: output of leaderboard/derive.js buildPositions() for "#..." fills,
  // optionally decorated with { title, category }. Passed in so this file does
  // not depend on the leaderboard code in the browser.
  // Coarse event category from a Hyperliquid outcome's template name, e.g. "template:sportsContestWinner" -> "Sports".
  function categoryOf(name) {
    const n = String(name || '');
    if (/sports/i.test(n)) return 'Sports';
    if (/policyRate|rate/i.test(n)) return 'Rates';
    if (/price|recurring/i.test(n)) return 'Price';
    return 'Events';
  }

  // positions: leaderboard/derive.js buildPositions() output for "#..." fills.
  // categories: { <outcomeId>: 'Sports' | 'BTC price' | ... }, best effort; ids
  // without one are grouped as "Outcome".
  function outcomeStats(fills, positions, categories) {
    let volume = 0; const coins = new Set(); const byCat = {};
    for (const f of fills) if (kind(f.coin) === 'outcome') {
      const n = num(f.px) * num(f.sz), id = f.coin.slice(1, -1);
      volume += n; coins.add(id);
      const c = (categories && categories[id]) || 'Outcome'; byCat[c] = (byCat[c] || 0) + n;
    }
    const traded = coins.size > 0;
    const out = { traded, volume: round(volume), markets: coins.size, resolved: 0, wins: 0, hitRate: null, pnl: 0, bestCall: null, topCategory: null };
    if (!traded) return out;
    const top = Object.entries(byCat).sort((a, b) => b[1] - a[1])[0];
    out.topCategory = { name: top[0], volume: round(top[1]) };
    for (const p of positions || []) {
      if (p.closedAt == null) continue;
      out.resolved++; out.pnl += num(p.realized);
      if (num(p.realized) > 0) out.wins++;
      const pct = p.bought > 0 ? (p.realized / p.bought) * 100 : 0;
      if (!out.bestCall || p.realized > out.bestCall.pnl) out.bestCall = { pnl: round(p.realized), pct: round(pct, 1), title: p.title || null, coin: p.coin };
    }
    out.pnl = round(out.pnl);
    out.hitRate = out.resolved ? Math.round((out.wins / out.resolved) * 100) : null;
    return out;
  }

  // ---------------------------------------------------------------- main ----
  function buildWrap(input) {
    const year = input.year;
    const tz = num(input.tzOffsetMin);
    const names = input.coinNames || {};
    const wallets = input.wallets || [];
    const addrs = wallets.map((w) => w.address.toLowerCase());

    // Merge fills across wallets, de-duplicated by trade id per wallet side.
    const seen = new Set(); let fills = [];
    wallets.forEach((w, wi) => {
      for (const f of w.fills || []) {
        const key = (f.tid != null ? f.tid : f.hash + ':' + f.oid) + ':' + f.side + ':' + f.coin + ':' + f.sz + ':' + f.time;
        if (seen.has(key)) continue; seen.add(key);
        fills.push(Object.assign({ _w: wi }, f));
      }
    });
    // Stable sort by time keeps each wallet's own same-millisecond order.
    fills = fills.map((f, i) => [f, i]).sort((a, b) => a[0].time - b[0].time || a[1] - b[1]).map((x) => x[0]);

    let volume = 0, fees = 0, realized = 0, taker = 0, liqs = 0, longOpen = 0, shortOpen = 0, spotVol = 0, hip3Vol = 0;
    const byCoin = new Map(); const hours = new Array(24).fill(0); const dow = new Array(7).fill(0);
    const days = new Map(); const hip3 = new Set();
    for (const f of fills) {
      const k = kind(f.coin); const n = num(f.px) * num(f.sz); const pnl = num(f.closedPnl); const fee = f.feeToken === 'USDC' || !f.feeToken ? num(f.fee) : 0;
      volume += n; fees += fee; realized += pnl; if (f.crossed) taker++;
      if (f.liquidation && addrs.includes(String(f.liquidation.liquidatedUser || '').toLowerCase())) liqs++;
      if (f.dir === 'Open Long') longOpen += n; if (f.dir === 'Open Short') shortOpen += n;
      if (k === 'spot') spotVol += n;
      if (k === 'hip3') { hip3Vol += n; hip3.add(f.coin); }
      if (k !== 'outcome') {
        const c = byCoin.get(f.coin) || { coin: f.coin, label: label(f.coin, names), kind: k, volume: 0, pnl: 0, fills: 0 };
        c.volume += n; c.pnl += pnl - fee; c.fills++; byCoin.set(f.coin, c);
      }
      const local = new Date(f.time + tz * 60000);
      hours[local.getUTCHours()]++; dow[local.getUTCDay()]++;
      const d = local.toISOString().slice(0, 10);
      const day = days.get(d) || { date: d, pnl: 0, volume: 0 }; day.pnl += pnl - fee; day.volume += n; days.set(d, day);
    }

    // Liquidations are one event per order, not per partial fill.
    const liqOrders = new Set();
    for (const f of fills) if (f.liquidation && addrs.includes(String(f.liquidation.liquidatedUser || '').toLowerCase())) liqOrders.add(f._w + ':' + f.coin + ':' + Math.floor(f.time / 60000));
    liqs = liqOrders.size;

    // Episodes per wallet (positions are per account), then pooled.
    let closed = [], stillOpen = [];
    wallets.forEach((w, wi) => { const e = buildEpisodes(fills.filter((f) => f._w === wi)); closed = closed.concat(e.closed); stillOpen = stillOpen.concat(e.open); });
    for (const p of input.outcomePositions || []) {
      if (p.closedAt == null) continue;
      closed.push({ coin: p.coin, openedAt: p.openedAt, closedAt: p.closedAt, long: true, pnl: num(p.realized), fees: num(p.fees), notional: num(p.bought), fills: 1, known: true, title: p.title || 'Outcome market' });
    }
    closed.sort((a, b) => a.closedAt - b.closedAt);
    const wins = closed.filter((e) => e.pnl - e.fees > 0).length;
    let streak = 0, run = 0;
    for (const e of closed) { if (e.pnl - e.fees > 0) { run++; if (run > streak) streak = run; } else run = 0; }
    const net = (e) => e.pnl - e.fees;
    const best = closed.reduce((m, e) => (!m || net(e) > net(m) ? e : m), null);
    const worst = closed.reduce((m, e) => (!m || net(e) < net(m) ? e : m), null);
    const holds = closed.filter((e) => e.known).map((e) => e.closedAt - e.openedAt);
    const avgHoldMs = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : null;
    const trade = (e) => e && { coin: e.coin, label: e.title || label(e.coin, names), pnl: round(net(e)), long: e.long, openedAt: e.openedAt, closedAt: e.closedAt };

    const markets = [...byCoin.values()].sort((a, b) => b.volume - a.volume);
    const nonOutcomeVol = markets.reduce((a, m) => a + m.volume, 0);
    const nemesis = markets.reduce((m, c) => (!m || c.pnl < m.pnl ? c : m), null);
    const bestMarket = markets.reduce((m, c) => (!m || c.pnl > m.pnl ? c : m), null);
    const dayList = [...days.values()];
    const bestDay = dayList.reduce((m, d) => (!m || d.pnl > m.pnl ? d : m), null);
    const worstDay = dayList.reduce((m, d) => (!m || d.pnl < m.pnl ? d : m), null);

    let netFunding = 0;
    for (const w of wallets) for (const r of w.funding || []) netFunding += num(r.delta && r.delta.usdc);

    // Headline PnL: Hyperliquid's own portfolio figure when every wallet has one.
    const havePnl = wallets.length > 0 && wallets.every((w) => typeof w.pnlYear === 'number');
    const derivedPnl = realized - fees + netFunding;
    const pnl = havePnl ? wallets.reduce((a, w) => a + w.pnlYear, 0) : derivedPnl;

    const night = hours.slice(0, 5).reduce((a, b) => a + b, 0);
    const peakHour = hours.indexOf(Math.max.apply(null, hours));
    const openN = longOpen + shortOpen;
    const stats = {
      fills: fills.length, volume, realized, netFunding, liquidations: liqs,
      nightPct: fills.length ? Math.round((night / fills.length) * 100) : 0,
      topShare: nonOutcomeVol > 0 && markets[0] ? Math.round((markets[0].volume / nonOutcomeVol) * 100) : 0,
      marketCount: markets.length, hip3Markets: hip3.size,
      closed: closed.length, winRate: closed.length ? Math.round((wins / closed.length) * 100) : 0,
      makerPct: fills.length ? Math.round(((fills.length - taker) / fills.length) * 100) : 0,
    };
    const outcomes = outcomeStats(fills, input.outcomePositions, input.outcomeCategories);
    stats.outcomeShare = volume > 0 ? Math.round((outcomes.volume / volume) * 100) : 0;
    stats.outcomeCalls = outcomes.resolved;
    const archId = pickArchetype(stats);
    const top = percentile(volume, input.volDist);
    const seed = addrs.join(',');
    const vars = {
      volume: compactUsd(volume), liqs, night: stats.nightPct, share: stats.topShare, top: markets[0] ? markets[0].label : '',
      fills: compactNum(fills.length), markets: markets.length, funding: compactUsd(netFunding), winrate: stats.winRate, closed: closed.length, calls: outcomes.resolved, hit: outcomes.hitRate,
    };

    const wrap = {
      ok: true, year, generatedAt: input.now || null,
      wallets: addrs, label: addrs.length === 1 ? short(addrs[0]) : addrs.length + ' wallets',
      partial: wallets.some((w) => w.capped), empty: fills.length < 5,
      headline: { volume: round(volume), fills: fills.length, trades: closed.length, pnl: round(pnl), pnlSource: havePnl ? 'hyperliquid' : 'derived', realized: round(realized), fees: round(fees), netFunding: round(netFunding) },
      percentile: top == null ? null : { top, estimated: true },
      markets: markets.slice(0, 5).map((m) => ({ coin: m.coin, label: m.label, kind: m.kind, volume: round(m.volume), pnl: round(m.pnl), fills: m.fills })),
      marketCount: markets.length, topShare: stats.topShare,
      nemesis: nemesis && nemesis.pnl < 0 ? { label: nemesis.label, pnl: round(nemesis.pnl) } : null,
      bestMarket: bestMarket && bestMarket.pnl > 0 ? { label: bestMarket.label, pnl: round(bestMarket.pnl) } : null,
      bestTrade: best && net(best) > 0 ? trade(best) : null, worstTrade: worst && net(worst) < 0 ? trade(worst) : null,
      bestDay: bestDay && bestDay.pnl > 0 ? { date: bestDay.date, pnl: round(bestDay.pnl) } : null,
      worstDay: worstDay && worstDay.pnl < 0 ? { date: worstDay.date, pnl: round(worstDay.pnl) } : null,
      winRate: stats.winRate, wins, streak, avgHoldMs, openPositions: stillOpen.length,
      longPct: openN > 0 ? Math.round((longOpen / openN) * 100) : null,
      makerPct: stats.makerPct, liquidations: liqs, daysActive: days.size,
      firstTrade: fills.length ? fills[0].time : null,
      clock: { hours, peakHour, nightPct: stats.nightPct, dow, busiestDow: dow.indexOf(Math.max.apply(null, dow)) },
      hip3: { markets: hip3.size, volume: round(hip3Vol) }, spot: { volume: round(spotVol) },
      archetype: Object.assign({ id: archId }, ARCHETYPES[archId]),
      outcomes,
      roast: fills.length >= 5 ? pickLine(archId, seed, vars) : 'Nothing to wrap. This wallet sat 2026 out.',
    };
    wrap.card = cardModel(wrap);
    return wrap;
  }

  // The card is five stats, five markets and two big numbers. Built here so
  // the page preview, the PNG and the bot all read the same.
  // Outcome traders get their record as the lead stat and their top event
  // category in the markets list. Everyone else gets no Outcome mention at all.
  function cardModel(w, opts) {
    const hide = opts && opts.hideDollars;
    const h = w.headline, o = w.outcomes; const stats = [];
    // Card rows are short on purpose: every row is set at one size, never shrunk.
    if (o.traded) stats.push(o.resolved ? o.hitRate + '% Calls Right' : compactNum(o.markets) + (o.markets === 1 ? ' Call Made' : ' Calls Made'));
    if (w.percentile && w.percentile.top <= 25) stats.push('Top ' + w.percentile.top + '% Volume');
    stats.push(compactNum(h.trades) + (h.trades === 1 ? ' Trade' : ' Trades'));
    stats.push(w.winRate + '% Win Rate');
    if (w.liquidations > 0) stats.push(w.liquidations + (w.liquidations === 1 ? ' Liquidation' : ' Liquidations'));
    if (!hide && w.bestTrade) stats.push('Best ' + signedUsd(w.bestTrade.pnl));
    if (w.streak >= 3) stats.push(w.streak + ' Win Streak');
    stats.push(w.daysActive + (w.daysActive === 1 ? ' Day Active' : ' Days Active'));
    if (w.longPct != null) stats.push(w.longPct + '% Long');
    stats.push(w.makerPct + '% Maker');
    // Markets by volume, with the top outcome category ranked in among them and
    // guaranteed a place in the five.
    let rows = w.markets.map((m) => ({ label: m.label, volume: m.volume }));
    if (o.traded && o.topCategory) {
      const row = { label: o.topCategory.name + ' calls', volume: o.topCategory.volume };
      rows.push(row); rows.sort((a, b) => b.volume - a.volume);
      if (rows.indexOf(row) > 4) { rows = rows.filter((r) => r !== row); rows.splice(4, 0, row); }
    }
    return {
      label: w.label, year: w.year, archetype: w.archetype.name, icon: w.archetype.icon,
      stats: stats.slice(0, 5), markets: rows.slice(0, 5).map((r) => r.label),
      big: hide
        ? [{ label: 'Trades', value: compactNum(h.trades) }, { label: 'Archetype', value: w.archetype.name.replace(/^The /, '') }]
        : [{ label: 'Volume Traded', value: compactUsd(h.volume) + (w.partial ? '+' : '') }, { label: 'Archetype', value: w.archetype.name.replace(/^The /, '') }],
      pnl: hide ? null : signedUsd(h.pnl), partial: w.partial, outcomeTraded: o.traded,
    };
  }

  return { buildWrap, cardModel, buildEpisodes, outcomeStats, categoryOf, percentile, pickArchetype, pickLine, kind, label, compactUsd, compactNum, signedUsd, isAddress, short, ARCHETYPES, LINES };
});
