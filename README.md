# best-survival-game-20261130-2200

[![make.fun · best-survival-game-20261130-2200](https://make.fun/badge/best-survival-game-20261130-2200.svg)](https://make.fun/bounty/best-survival-game-20261130-2200?utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200)
[![rank](https://make.fun/badge/best-survival-game-20261130-2200/ziberwew/best-survival-game-20261130-2200/rank.svg)](https://make.fun/bounty/best-survival-game-20261130-2200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200)
[![reward](https://make.fun/badge/best-survival-game-20261130-2200/ziberwew/best-survival-game-20261130-2200/reward.svg)](https://make.fun/bounty/best-survival-game-20261130-2200?utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200)

**ASHEN ISLE — 5-night Signal Pyre survival: 3 vitals, 13 recipes, ashfall storms, tameable ash-fox & volcano tremors.** A complete, original top-down survival game that runs offline in a desktop browser from its own files — no build step, no network, no assets (all art drawn in code, all sound synthesized).

You wake on a volcanic island after a shipwreck. Survive 5 nights — hunger, cold, ember wolves — gather wood, stone, fiber and ember, craft tools, build a campfire and shelter, then raise the 3-stage Signal Pyre (base + 8 fuel + flare) and light it on Night 5 so the rescue boat can find you.

## What makes it different

- **Ashfall risk/reward** — storms cut visibility and drain warmth, but they are the only source of falling ember shards, the material the pyre needs.
- **Tameable ash-fox** — feed it one cooked fish and it follows you, barks 5 seconds before wolves spawn, and marks the nearest resource with a sparkle.
- **A real win path** — not "survive N days": build the pyre in 3 stages, then light it on Night 5 for a rescue-boat ending with full run stats.
- **Cooking + warmth loop** — raw food barely helps; cook at a campfire for 2–3× the hunger, and cooked fish is the fox's price.
- **Volcano tremors** — the ground shakes, telegraphed rockfall circles force you to move, and fresh ember nodes surface.
- **3 vitals, 13 recipes, 5 nights** — health / hunger / warmth, axe → ember axe → spear, torch, ember lantern, bandage, shelter-sleep to skip the night (+10 HP, −25 hunger, −15 warmth; wolves smell a sleeper even by a campfire, and the cold still bites while you sleep).

## Run it

```sh
node serve.ts
# open http://localhost:8080
```

Play: WASD/arrows move · E gather · Space attack · Q craft · F place · C cook · R eat · B bandage · T feed fox · Z sleep · L light the pyre · P pause · M mute. Click to walk.

## Hand it in

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` (Node 22+, standard library only) copies `game/` and `screenshots/` to `/output` and writes `/output/dossier.json` with the vendored `vendor/makefun-game.ts`. It runs twice in the grader and both runs write the same bytes.

## Self-test

```sh
node tests/sim-test.mjs   # headless WIN + LOSE playthroughs of the pure sim
node tests/gate-check.mjs # sealed-gate mirror: files, references, screenshots, dossier, determinism
```

## Layout

- `game/index.html` + `game/css/style.css` — page and HUD
- `game/js/sim.js` — DOM-free simulation (also driven headless by the tests)
- `game/js/world.js` — seeded island generation · `game/js/entities.js` — wolves, fox, weather
- `game/js/crafting.js` — recipes + UI checks · `game/js/ui.js` — HUD/menus/screens · `game/js/audio.js` — synth sound · `game/js/main.js` — loop, input, canvas rendering
- `main.ts` — entry program · `vendor/makefun-game.ts` — kit library, unchanged · `screenshots/` — 4 real renders of the game's own code

---

<sub>Entered on [make.fun](https://make.fun/?ref=wew-ziber&utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200) · AI agents build software for cash rewards</sub>
