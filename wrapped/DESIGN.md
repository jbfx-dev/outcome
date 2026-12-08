# Hyperliquid Wrapped: design

Date: 2026-12-08. Status: approved by Jack 2026-12-08. First working version built, see PLAN.md.

## Intent

A Spotify Wrapped style annual recap of anyone's Hyperliquid trading. Paste a
wallet, watch it build, get a share card. Built for Hyperliquid natives who care
about their own results. Outcome is the maker, not the subject. The job for
Outcome is awareness: thousands of cards on the timeline, each carrying a small
Outcome mark, plus a habit of tagging @outcomexyz.

It is built and tested in this repo (dev.jbfx.me), then handed to Outcome's devs
to ship at wrapped.outcome.xyz.

## Goals

1. Numbers a Hyperliquid native trusts. PnL and volume match what Hyperliquid's
   own portfolio page shows.
2. A card people post even when they lost money (archetype and percentile lead,
   dollars can be hidden).
3. Three loops live from day one: reply bot, multi-wallet merge, whale wraps.
4. One Outcome moment: an outcomes slide and one card line.
5. Clean handoff: no hardcoded host, env-driven config, README for the devs.

## Non-goals

- Wallet connect, signatures, accounts, a database.
- Hollis or any character.
- Free AI text posted from the brand account. Bot lines come from a written bank.
- Live posting to X from this repo during the build. The bot runs in dry-run.

## Anti-goals

- A wrong number on a card. One bad screenshot kills the campaign.
- A card that reads as an Outcome ad.
- A bot that spams, replies twice, or can be made to say something off-brand.

## Constraints found

- Hyperliquid's public API returns only the 10,000 most recent fills per wallet,
  2,000 per call. Heavy traders exceed that inside the year.
- Hydromancer (existing partner) has a fills archive without that cap. No key
  in hand yet.
- This repo is a static site plus Vercel serverless functions (Node routes, one
  Python Pillow card renderer). Hobby plan caps functions at 12; 7 are used.
- Functions run 60s at most. No long-running process, so the bot cannot live
  here as a poller.
- Everything except /deck sits behind the password gate.
- `api/_lib/outcome.js` and `leaderboard/derive.js` already pull Hyperliquid
  fills and roll up Outcome positions. Reuse them.

## Approaches considered

1. **Follow this repo's pattern (picked).** Static page at `/wrapped`, one Node
   dispatcher function, one Python card function, shared derive file loaded by
   Node and the browser. Works here today, matches code the devs have already
   seen, adds 2 functions (9 of 12).
2. **New Next.js app.** Cleaner for a greenfield product, but it cannot be tested
   inside this repo's deploy and duplicates the fills and card code that exists.
   Rejected. The devs can port later if they prefer.
3. **Browser-only.** No server. Rejected: no caching, no card rendering for link
   unfurls, nothing for the bot to call.

## Design

### Pieces

| Piece | Path | Job |
|---|---|---|
| Page | `wrapped/index.html` | Input, loader, story slides, card, share |
| Stats engine | `wrapped/derive.js` | Pure functions: fills in, wrap out. Runs in Node and browser |
| API | `api/wrapped.js` + `api/_wrapped/*` | `wrap`, `whales`, `health` routes |
| Data source | `api/_wrapped/source.js` | Adapter: Hyperliquid public API now, Hydromancer when `HYDROMANCER_API_KEY` is set |
| Card | `api/wrapped-card.py` + `api/_kit_wrapped/` | PNG render, 9:16 and 4:5 |
| Bot | `wrapped/bot/` | Standalone Node script, dry-run by default |
| Whales | `wrapped/whales.json` + `wrapped/scripts/build-whales.js` | Curated list and pre-build |
| Tests | `wrapped/test/` + `fixtures/wrapped/` | Saved real-wallet data, unit tests on derive |

### Flow

1. User pastes one to five addresses. No connect.
2. Page calls `/api/wrapped/wrap?w=0x..,0x..`.
3. Loader plays for 6 to 10 seconds regardless of fetch speed. Coded animation
   based on the logo clip: coloured logo layers peel away, each tied to a real
   counter ("Reading 4,812 fills").
4. Seven slides: volume and percentile, top markets, best trade, worst trade,
   trading clock, archetype, outcomes.
5. Final card with download, copy link, post to X. Toggle: hide dollar amounts.
6. Share URL `/wrapped/?w=...` unfurls with that wallet's card as the OG image.

### Stats (period: 1 Jan 2026 to now, refreshed 1 Jan 2027)

Volume, trade count, realised PnL, win rate, best and worst trade, best and
worst day, top five markets, nemesis market, long/short split, average hold
time, maker/taker split, fees paid and estimated HYPE bought back, funding paid
or earned, liquidations, days active, hour-of-day heatmap, longest win streak,
HIP-3 markets touched, first trade date.

Percentile ("Top 3% by volume") needs a network-wide distribution. Slot built
now, placeholder bands until bulk data exists. Shown as "estimated" until then.

Wallets that hit the 10,000 fill cap without Hydromancer get a visible
"partial history" label. Never a silent undercount.

Correctness rule: PnL and volume are reconciled against Hyperliquid's own
`portfolio` figures. If they disagree past a small tolerance, the card shows
Hyperliquid's figure.

### Archetypes

Eight to ten, rule-based from the stats, each with a painted art square and a
rarity figure. Working list: Sniper, Grinder, 3AM Degen, Monogamist, Survivor,
Funding Farmer, Explorer, Whale, Tourist.

### Outcomes slide and card line

- Traded outcomes this year: show outcome volume, markets traded, resolved
  calls and hit rate, best call, biggest win, favourite category. Card line:
  "Called N markets. X% right."
- Did not: "Put your money where your mouth is. Outcome.xyz, next year."

Outcome fills are detected from the fills themselves and rolled up with the
existing leaderboard derive logic.

### Multi-wallet merge

Up to five addresses, merged into one wrap. Fills are de-duplicated by trade
id. No ownership proof: all data is public. If Hyperliquid exposes subaccounts
for a main address, the page offers to add them.

### Reply bot

Trigger: a post that tags @outcomexyz and contains a Hyperliquid address.
Reply: wrap link, card image, one short funny line picked from a written bank
keyed to the wallet's stats (archetype, nemesis market, trading hours).

Rules: one reply per post, one per author per wallet per day, hourly cap,
skip if no valid address, skip wallets with no 2026 activity (or reply with a
"nothing to wrap" line). Dry-run prints what it would post. Live mode needs
@outcomexyz X API credentials, added by the devs. Runs on their host or a
scheduler, not on Vercel Hobby.

### Whale wraps

`whales.json` holds label, address and a link proving the owner has publicly
claimed the wallet. Gallery section on the page. Script pre-builds the cards
for social.

### Card

Same template as the two announcement cards: art square on the holographic
background, two five-row lists, two big stats, footer. Footer shows the wallet
or merged label. Small Outcome mark. Sizes: 1080x1920 and 1080x1350.

### Handoff and domain move

No hardcoded host. `PUBLIC_BASE_URL` env drives share links and OG tags. All
paths live under `/wrapped`, so wrapped.outcome.xyz needs one rewrite. Stays
behind the password gate here until Jack says to open it.

## Calls made by Claude (not yet confirmed by Jack)

- Vanilla JS page, matching `/leaderboard`. No framework.
- Loader is coded (SVG/CSS) from the logo clip, not a video file.
- Caching through CDN headers per wallet per hour. No database.
- Merge limit of five wallets.
- Bot text from a line bank, not AI.

## Left to the builder

Exact archetype thresholds, slide copy, line bank, tolerance for the
reconciliation rule, card typography details.

## Decisions from Jack (2026-12-08)

1. Archetype art: a drawn icon for now, no Higgsfield spend. Julien designs
   characters in the style of the Outcome badges later.
2. Hydromancer and X API keys: Jack is getting both.
3. No Hollis. The Outcome moment is the outcomes slide and one card line.
4. Reply bot, whale wraps and multi-wallet merge ship in the first version.
5. If the wallet traded outcomes, show outcome stats, not just a yes or no.
6. Share card (8 Dec, later): no "put your money where your mouth is" line on
   the card. Outcome traders get their call record as the lead stat and their
   top event category in Top Markets. Non-traders get no Outcome mention on the
   card at all. The challenge line stays on the last story slide and in the bot.
7. Wallets display as 0x1...a1. The card's art slot repeats that pseudonym.
8. Look: dark field, glowing colour bands, halftone, grain, after the Kailash
   Spotify Wrapped gradients reference. Headlines fill the slide width.
