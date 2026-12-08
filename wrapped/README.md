# Hyperliquid Wrapped

Paste a Hyperliquid wallet, get a 2026 recap and a share card. Built and tested
here (dev.jbfx.me), intended to ship at wrapped.outcome.xyz.

Design: `DESIGN.md`. Build plan and status: `PLAN.md`.

## Run it locally

```
node wrapped/dev-server.js          # http://localhost:4173/wrapped/
node --test wrapped/test/*.test.js  # 21 tests
node wrapped/bot/bot.js --file wrapped/bot/sample-mentions.json   # bot dry-run (dev server running)
```

Needs Node 20+ and Python 3 with `pillow` and `numpy` (already in `requirements.txt`).

## What is where

| Path | Job |
|---|---|
| `wrapped/index.html` | Page: input, loader, seven story slides, card, share |
| `wrapped/derive.js` | Stats engine. Pure, shared by Node and the browser. Archetypes and the bot line bank live here |
| `api/wrapped.js` + `api/_wrapped/` | Routes: `wrap`, `whales`, `share` |
| `api/_wrapped/source.js` | Data adapter: Hyperliquid public API, or Hydromancer for fills when a key is set |
| `api/wrapped-card.py` + `api/_kit_wrapped/render.py` | JPEG card, 1080x1920 (`fmt=story`) and 1080x1350 (`fmt=feed`) |
| `wrapped/bot/` | Reply bot. `core.js` rules (tested), `x.js` X adapter (untested), `bot.js` runner |
| `wrapped/whales.json`, `wrapped/scripts/build-whales.js` | Curated whale list and pre-build for social |
| `wrapped/scripts/build-dist.js` -> `wrapped/vol-dist.json` | Volume bands for "Top X%" |

## URLs

- `/wrapped/?w=0x..,0x..` the page. One to five wallets, merged.
- `/api/wrapped/wrap?w=..&tz=<minutes east of UTC>[&hide=1]` JSON.
- `/api/wrapped-card?w=..&fmt=story|feed[&hide=1]` JPEG. Figures always come from the wrap route, never the query string.
- `/wrapped/s/<w1>_<w2>` share link with per-wallet og tags, then forwards to the page.

## Environment

| Var | Use |
|---|---|
| `HYDROMANCER_API_KEY` | Uncapped fill history. Without it, wallets near 10,000 fills are labelled "partial history" |
| `PUBLIC_BASE_URL` | Absolute base for share links and og tags, e.g. `https://wrapped.outcome.xyz` |
| `WRAPPED_YEAR` | Default 2026 |
| `WRAPPED_BASE_URL`, `X_*`, `BOT_*` | Bot only. See the header of `wrapped/bot/bot.js` |

## How the numbers are made

- **PnL** is Hyperliquid's own portfolio figure for the year (cumulative all-time PnL now, minus its value on 1 Jan). Derived PnL (realised minus fees plus funding) is the fallback only.
- **Volume, trades, win rate, markets** come from fills. A trade is one round trip: position leaves zero and returns to zero or flips. Outcome positions count as trades too.
- **Liquidations** count only fills where this wallet is the liquidated user, once per event.
- **Outcome stats** reuse `leaderboard/derive.js` so a wrap agrees with the leaderboard.
- **Top X%** is an estimate against all-time volume of Hyperliquid's ranked accounts. It understates, and is shown only at 25% or better. Replace `vol-dist.json` with a real 2026 distribution when bulk data is available.

## Known limits (read before launch)

1. **Fill cap.** Hyperliquid's public API serves only the newest 10,000 fills per wallet. Active wallets hit this often: 3 of 6 test wallets did. Their volume and trade counts are a floor and the card shows "+" and "partial history". Hydromancer removes this. The Hydromancer path is written to their documented request shape and has not been run with a key.
2. **Bot X calls are untested.** `bot/core.js` is tested and the dry-run works end to end. `bot/x.js` has never talked to X.
3. **Subaccount detection is untested.** The page asks Hyperliquid for `subAccounts` and offers a merge. No test wallet had subaccounts.
4. **Market titles for outcome calls** are not resolved. The best call shows as "Outcome market".
5. **No rarity figure on archetypes.** That needs a population-wide run.
6. **Archetype art is a drawn icon.** Drop a PNG at `api/_kit_wrapped/art/<icon>.png` (whale, shield, moon, ring, compass, sprout, target, gear, camera, eye, bolt) and the card uses it.
7. **Caching is per warm function plus CDN headers.** No database. A viral day needs a real cache in front of the wrap route, and Hyperliquid rate limits apply per IP.

## Moving to wrapped.outcome.xyz

1. Copy `wrapped/`, `api/wrapped.js`, `api/_wrapped/`, `api/wrapped-card.py`, `api/_kit_wrapped/`, `leaderboard/derive.js` and `fonts/`.
2. Carry over the three rewrites and two function entries from `vercel.json`. Rewrite `/` to `/wrapped/` on the subdomain.
3. Set `PUBLIC_BASE_URL` and `HYDROMANCER_API_KEY`.
4. On this dev site the page sits behind the password gate. The gate does not exist on the Outcome domain. If it is opened here first, add `wrapped|wrapped-card` to the gate exemption in `vercel.json`.
5. Host the bot somewhere that can run a script every minute. It cannot run on Vercel Hobby.
