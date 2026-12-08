# Hyperliquid Wrapped: build plan and status

Spec: `wrapped/DESIGN.md`. Updated 2026-12-08.

## Done (working locally, 21 tests passing)

- [x] Stats engine `wrapped/derive.js`, tested on synthetic fills and run on 6 real wallets
- [x] Data adapter with fill paging, cap detection, Hyperliquid PnL reconciliation
- [x] Routes: wrap, whales, share
- [x] Card renderer, story and feed sizes, hide-dollars mode
- [x] Page: input, merge up to five wallets, loader, seven slides, card, share
- [x] Outcomes slide and card line, both branches
- [x] Reply bot: rules, line bank, dry-run
- [x] Whale list file, gallery, pre-build script
- [x] Volume bands script
- [x] Local dev server

## Next

- [ ] Hydromancer key: run the uncapped path on the three capped test wallets, compare against the public path
- [ ] X credentials: run `bot/x.js` for real, one reply to a test post
- [ ] Reconcile 20 wallets by hand against the Hyperliquid portfolio page (Jack or a dev, logged in)
- [ ] Curate `whales.json` with proof links
- [ ] Archetype characters from Julien, dropped into `api/_kit_wrapped/art/`
- [ ] Recut of the logo animation for the loader, if the coded version is not close enough
- [ ] Outcome market titles for the best call
- [ ] True 2026 volume distribution and archetype rarity
- [ ] Deploy preview on dev.jbfx.me (needs a commit and push)
- [ ] PostHog events and Dub links on share actions
