// Reply-bot decisions. Pure: no network, no clock of its own. Tested in
// wrapped/test/bot.test.js. bot.js wires this to X and to the wrap API.

const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;
const MAX_WALLETS = 5;
const DEFAULTS = { hourlyCap: 60, perAuthorWalletPerDay: 1 };

// Every distinct Hyperliquid address in a post. Several addresses mean a merge.
function extractWallets(text) {
  const found = String(text || '').match(ADDRESS) || [];
  return [...new Set(found.map((a) => a.toLowerCase()))].slice(0, MAX_WALLETS).sort();
}

function emptyState() { return { replied: {}, pairs: {}, hours: {}, sinceId: null }; }

// mention: { id, authorId, text, isRetweet }. Returns { action: 'reply', wallets } or { action: 'skip', reason }.
function decide(mention, state, now, opts) {
  const o = Object.assign({}, DEFAULTS, opts);
  if (state.replied[mention.id]) return { action: 'skip', reason: 'already_replied' };
  if (mention.isRetweet) return { action: 'skip', reason: 'retweet' };
  if (o.selfId && mention.authorId === o.selfId) return { action: 'skip', reason: 'own_post' };
  const wallets = extractWallets(mention.text);
  if (!wallets.length) return { action: 'skip', reason: 'no_wallet' };
  const day = new Date(now).toISOString().slice(0, 10);
  const pair = `${mention.authorId}:${wallets.join(',')}:${day}`;
  if ((state.pairs[pair] || 0) >= o.perAuthorWalletPerDay) return { action: 'skip', reason: 'author_wallet_daily_limit' };
  const hour = new Date(now).toISOString().slice(0, 13);
  if ((state.hours[hour] || 0) >= o.hourlyCap) return { action: 'skip', reason: 'hourly_cap' };
  return { action: 'reply', wallets, pair, hour };
}

function record(state, mention, decision) {
  state.replied[mention.id] = true;
  if (decision.pair) state.pairs[decision.pair] = (state.pairs[decision.pair] || 0) + 1;
  if (decision.hour) state.hours[decision.hour] = (state.hours[decision.hour] || 0) + 1;
  for (const h of Object.keys(state.hours)) if (h < decision.hour) delete state.hours[h]; // keep the file small
  return state;
}

// The reply: the funny line from the written bank (wrap.roast), then the link.
// X counts any link as 23 characters; keep the text well inside 280.
function composeReply(wrap, url) {
  if (wrap.empty) return `Nothing to wrap. That wallet sat 2026 out on Hyperliquid. Try another: ${url}`;
  const head = `${wrap.label}: ${wrap.archetype.name}.`;
  const tail = wrap.outcomes && wrap.outcomes.traded ? '' : ' Next year, put your money where your mouth is.';
  let text = `${wrap.roast}\n\n${head}${tail}`;
  if (text.length > 250) text = `${wrap.roast}\n\n${head}`;
  if (text.length > 250) text = text.slice(0, 247) + '...';
  return `${text}\n${url}`;
}

module.exports = { extractWallets, decide, record, composeReply, emptyState, DEFAULTS };
