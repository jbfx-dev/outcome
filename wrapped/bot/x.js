// X API adapter. UNTESTED against X: written from the public v2 docs.
// Reading mentions uses the app bearer token. Posting uses OAuth 1.0a user
// context for the Outcome account. Swap this file if the team uses a client
// library or a different auth flow; bot.js only needs these two functions.
const crypto = require('crypto');
const API = 'https://api.x.com';

async function fetchMentions(sinceId) {
  const id = process.env.X_USER_ID; const token = process.env.X_BEARER_TOKEN;
  if (!id || !token) throw new Error('X_USER_ID and X_BEARER_TOKEN are required to read mentions (or pass --file)');
  const u = new URL(`${API}/2/users/${id}/mentions`);
  u.searchParams.set('max_results', '100'); u.searchParams.set('tweet.fields', 'author_id,referenced_tweets');
  if (sinceId) u.searchParams.set('since_id', sinceId);
  const r = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error('mentions_' + r.status);
  const j = await r.json();
  return (j.data || []).map((t) => ({ id: t.id, authorId: t.author_id, text: t.text, isRetweet: (t.referenced_tweets || []).some((x) => x.type === 'retweeted') }));
}

const enc = (s) => encodeURIComponent(s).replace(/[!*'()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
function oauthHeader(method, url, extra) {
  const p = Object.assign({
    oauth_consumer_key: process.env.X_API_KEY, oauth_nonce: crypto.randomBytes(16).toString('hex'), oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_token: process.env.X_ACCESS_TOKEN, oauth_version: '1.0',
  }, extra || {});
  const base = [method, enc(url), enc(Object.keys(p).sort().map((k) => `${enc(k)}=${enc(p[k])}`).join('&'))].join('&');
  const key = `${enc(process.env.X_API_SECRET)}&${enc(process.env.X_ACCESS_SECRET)}`;
  p.oauth_signature = crypto.createHmac('sha1', key).update(base).digest('base64');
  return 'OAuth ' + Object.keys(p).filter((k) => k.startsWith('oauth_')).sort().map((k) => `${enc(k)}="${enc(p[k])}"`).join(', ');
}

async function uploadPng(png) {
  const url = 'https://upload.twitter.com/1.1/media/upload.json';
  const form = new FormData(); form.append('media', new Blob([png], { type: 'image/png' }), 'wrapped.png');
  const r = await fetch(url, { method: 'POST', headers: { Authorization: oauthHeader('POST', url) }, body: form });
  if (!r.ok) throw new Error('media_' + r.status);
  return (await r.json()).media_id_string;
}

async function reply(tweetId, text, png) {
  for (const k of ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_SECRET']) if (!process.env[k]) throw new Error(k + ' is required for --live');
  const body = { text, reply: { in_reply_to_tweet_id: tweetId } };
  if (png) body.media = { media_ids: [await uploadPng(png)] };
  const url = `${API}/2/tweets`;
  const r = await fetch(url, { method: 'POST', headers: { Authorization: oauthHeader('POST', url), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('post_' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.json();
}

module.exports = { fetchMentions, reply };
