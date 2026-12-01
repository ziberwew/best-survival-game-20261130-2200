// ASHEN ISLE — headless playthrough self-test (Node, no DOM).
// Drives the pure simulation (game/js/sim.js) through scripted inputs and
// proves two complete runs: a WIN (build + light the Signal Pyre on night 5)
// and a LOSE (stand in the dark, starve/freeze, die to wolves).
// Usage: node tests/sim-test.mjs   (exit 0 only if both runs reach their outcome)

import { createGame, step } from '../game/js/sim.js';

const DT = 1 / 30; // 30 ticks per second, like the browser loop
const NOOP = { move: null, gather: false, attack: false, craft: null, place: null,
  eat: null, sleep: false, lightPyre: false, feedFox: false, useBandage: false };

function nearest(state, list) {
  let best = null, bd = Infinity;
  for (const n of list) {
    const d = Math.hypot(n.x - state.player.x, n.y - state.player.y);
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

// Walk toward (tx,ty) until within `dist`, one step() at a time.
function walkTo(state, tx, ty, dist = 40) {
  let guard = 0;
  while (Math.hypot(tx - state.player.x, ty - state.player.y) > dist && guard++ < 20000) {
    const dx = tx - state.player.x, dy = ty - state.player.y;
    const len = Math.hypot(dx, dy) || 1;
    step(state, { ...NOOP, move: { x: dx / len, y: dy / len } }, DT);
    if (state.outcome) return state.outcome;
  }
  return state.outcome;
}

// Gather from a node until it is depleted (or the player dies).
function harvest(state, node, kind) {
  let guard = 0;
  while (node.hp > 0 && guard++ < 20000) {
    step(state, { ...NOOP, gather: true }, DT);
    if (state.outcome) return state.outcome;
  }
  return state.outcome;
}

// Wait `seconds` of game time (optionally doing something each tick).
function wait(state, seconds, fn = null) {
  const ticks = Math.round(seconds / DT);
  for (let i = 0; i < ticks; i++) {
    step(state, fn ? fn(state) : NOOP, DT);
    if (state.outcome) return state.outcome;
  }
  return state.outcome;
}

function tryCraft(state, id) {
  step(state, { ...NOOP, craft: id }, DT);
  return state.outcome;
}

// ---------- WIN RUN ----------
// Strategy: gather wood/stone/fiber, craft axe + campfire + shelter + spear,
// cook fish, tame the fox, build the pyre (base + 8 fuel), survive to night 5
// and light it. Wolves are fought with the spear; vitals are topped up.
function runWin() {
  const state = createGame(1337);
  const log = [];
  const say = (m) => log.push(`day ${state.day} ${state.phase} t=${state.time.toFixed(0)}: ${m}`);

  // Phase 1 — gather basics: wood x20, stone x10, fiber x8, berries.
  let rounds = 0;
  while ((state.player.inv.wood ?? 0) < 20 && rounds++ < 40) {
    const t = nearest(state, state.world.trees.filter((n) => n.hp > 0));
    if (!t) break;
    if (walkTo(state, t.x, t.y)) break;
    if (harvest(state, t, 'tree')) break;
  }
  say(`wood=${state.player.inv.wood ?? 0}`);
  rounds = 0;
  while ((state.player.inv.stone ?? 0) < 12 && rounds++ < 40) {
    const r = nearest(state, state.world.rocks.filter((n) => n.hp > 0));
    if (!r) break;
    if (walkTo(state, r.x, r.y)) break;
    if (harvest(state, r, 'rock')) break;
  }
  say(`stone=${state.player.inv.stone ?? 0}`);
  rounds = 0;
  while ((state.player.inv.fiber ?? 0) < 10 && rounds++ < 40) {
    const s = nearest(state, state.world.shrubs.filter((n) => n.hp > 0));
    if (!s) break;
    if (walkTo(state, s.x, s.y)) break;
    if (harvest(state, s, 'shrub')) break;
  }
  say(`fiber=${state.player.inv.fiber ?? 0} ember=${state.player.inv.ember ?? 0}`);

  // Phase 2 — craft axe, campfire (place it), spear, shelter.
  tryCraft(state, 'axe');
  tryCraft(state, 'campfire');
  step(state, { ...NOOP, place: 'campfire' }, DT);
  tryCraft(state, 'spear');
  tryCraft(state, 'shelter');
  step(state, { ...NOOP, place: 'shelter' }, DT);
  say(`tool=${state.player.tool} campfire=${!!state.structures.campfire} shelter=${!!state.structures.shelter}`);

  // Phase 3 — fish, cook, eat, tame fox; fight wolves when they come.
  // Loop until the dawn of day 5: keep vitals up, gather top-ups, cook at campfire.
  let guard = 0;
  while (!(state.day === 5 && state.phase === 'day') && guard++ < 400000) {
    // Eat when hungry.
    if (state.player.hunger < 55) {
      if ((state.player.inv.cookedFish ?? 0) > 0) step(state, { ...NOOP, eat: 'cookedFish' }, DT);
      else if ((state.player.inv.berry ?? 0) > 0) step(state, { ...NOOP, eat: 'berry' }, DT);
      else if ((state.player.inv.rawFish ?? 0) > 0) step(state, { ...NOOP, eat: 'rawFish' }, DT);
    }
    if (state.player.hp < 60 && (state.player.inv.fiber ?? 0) >= 2) {
      tryCraft(state, 'bandage');
    }
    if (state.player.hp < 55 && (state.player.inv.bandage ?? 0) > 0) {
      step(state, { ...NOOP, useBandage: true }, DT);
    }
    // Fight nearby wolves.
    const w = nearest(state, state.wolves);
    if (w && Math.hypot(w.x - state.player.x, w.y - state.player.y) < 220) {
      walkTo(state, w.x, w.y, 55);
      let g = 0;
      while (state.wolves.includes(w) && g++ < 600) {
        step(state, { ...NOOP, attack: true }, DT);
        if (state.outcome) break;
      }
      continue;
    }
    // Fish when near shore and low on food.
    const food = (state.player.inv.cookedFish ?? 0) + (state.player.inv.rawFish ?? 0) + (state.player.inv.berry ?? 0);
    if (food < 3) {
      const spot = nearest(state, state.world.fishSpots);
      if (spot) {
        walkTo(state, spot.x, spot.y, 44);
        if (!state.outcome) {
          let g = 0;
          while ((state.player.inv.rawFish ?? 0) < 3 && g++ < 3000) {
            step(state, { ...NOOP, gather: true }, DT);
            if (state.outcome) break;
          }
        }
      }
    }
    // Cook at the campfire.
    if (state.structures.campfire && (state.player.inv.rawFish ?? 0) > 0) {
      walkTo(state, state.structures.campfire.x, state.structures.campfire.y, 60);
      tryCraft(state, 'cookedFish');
      tryCraft(state, 'cookedMeat');
    }
    // Feed the fox once we have cooked fish.
    if (!state.fox.tamed && (state.player.inv.cookedFish ?? 0) > 0) {
      walkTo(state, state.fox.x, state.fox.y, 50);
      step(state, { ...NOOP, feedFox: true }, DT);
      if (state.fox.tamed) say('fox tamed!');
    }
    // Top up wood for pyre fuel when running low.
    if ((state.player.inv.wood ?? 0) < 40 && state.phase === 'day') {
      const t = nearest(state, state.world.trees.filter((n) => n.hp > 0));
      if (t) { walkTo(state, t.x, t.y); harvest(state, t, 'tree'); }
    }
    // Sleep at shelter at night once the pyre is built (skip to dawn, heal).
    if (state.phase === 'night' && state.structures.shelter && state.day < 5) {
      walkTo(state, state.structures.shelter.x, state.structures.shelter.y, 50);
      step(state, { ...NOOP, sleep: true }, DT);
      say(`slept -> day ${state.day}`);
      continue;
    }
    // No shelter yet at night: hold by the campfire (warmth + light).
    if (state.phase === 'night' && !state.structures.shelter && state.structures.campfire) {
      walkTo(state, state.structures.campfire.x, state.structures.campfire.y, 60);
    }
    wait(state, 1);
    if (state.outcome) break;
  }
  say(`reached day 5 dawn: day=${state.day} phase=${state.phase} outcome=${state.outcome}`);

  // Phase 4 — build the pyre during day 5 (base + 8 fuel + flare).
  if (!state.outcome) {
    // Gather more wood/stone if short.
    let g = 0;
    while (((state.player.inv.wood ?? 0) < 42 || (state.player.inv.stone ?? 0) < 6) && g++ < 30) {
      const t = nearest(state, state.world.trees.filter((n) => n.hp > 0));
      if (t) { walkTo(state, t.x, t.y); harvest(state, t, 'tree'); }
      const r = nearest(state, state.world.rocks.filter((n) => n.hp > 0));
      if (r && (state.player.inv.stone ?? 0) < 6) { walkTo(state, r.x, r.y); harvest(state, r, 'rock'); }
      if (state.outcome) break;
    }
    tryCraft(state, 'pyreBase');
    step(state, { ...NOOP, place: 'pyreBase' }, DT);
    say(`pyre placed: stage=${state.structures.pyreStage}`);
    for (let i = 0; i < 8; i++) {
      tryCraft(state, 'pyreFuel');
      if (state.structures.pyre) walkTo(state, state.structures.pyre.x, state.structures.pyre.y, 60);
      step(state, { ...NOOP, place: 'pyreFuel' }, DT);
    }
    say(`pyre fuel=${state.structures.pyreFuel} stage=${state.structures.pyreStage}`);
    // Flare needs 1 ember + 1 fiber. Shrubs yield ember only 40% of the
    // time, and fiber gets spent on bandages, so keep harvesting (shrubs,
    // then storm-dropped ember shards) until BOTH are in hand — a single
    // shrub was a coin flip.
    let f = 0;
    while (((state.player.inv.ember ?? 0) < 1 || (state.player.inv.fiber ?? 0) < 1) && f++ < 15 && !state.outcome) {
      const s = nearest(state, state.world.shrubs.filter((n) => n.hp > 0));
      if (s) { walkTo(state, s.x, s.y); harvest(state, s, 'shrub'); continue; }
      const e = nearest(state, state.world.embers.filter((n) => n.hp > 0));
      if (!e) break;
      walkTo(state, e.x, e.y);
      harvest(state, e, 'ember');
    }
    tryCraft(state, 'flare');
    if (state.structures.pyre) walkTo(state, state.structures.pyre.x, state.structures.pyre.y, 60);
    step(state, { ...NOOP, place: 'flare' }, DT);
    say(`pyre stage=${state.structures.pyreStage} fuel=${state.structures.pyreFuel}`);
  }

  // Phase 5 — wait for night 5 ACTIVELY (eat, fight, stay warm), then light.
  if (!state.outcome) {
    let g = 0;
    while (!(state.day === 5 && state.phase === 'night') && g++ < 10000) {
      if (state.player.hunger < 55) {
        if ((state.player.inv.cookedFish ?? 0) > 0) step(state, { ...NOOP, eat: 'cookedFish' }, DT);
        else if ((state.player.inv.cookedMeat ?? 0) > 0) step(state, { ...NOOP, eat: 'cookedMeat' }, DT);
        else if ((state.player.inv.berry ?? 0) > 0) step(state, { ...NOOP, eat: 'berry' }, DT);
      }
      if (state.player.hp < 60 && (state.player.inv.fiber ?? 0) >= 2) tryCraft(state, 'bandage');
      if (state.player.hp < 55 && (state.player.inv.bandage ?? 0) > 0) {
        step(state, { ...NOOP, useBandage: true }, DT);
      }
      const w = nearest(state, state.wolves);
      if (w && Math.hypot(w.x - state.player.x, w.y - state.player.y) < 220) {
        walkTo(state, w.x, w.y, 55);
        let k = 0;
        while (state.wolves.includes(w) && k++ < 600) {
          step(state, { ...NOOP, attack: true }, DT);
          if (state.outcome) break;
        }
        continue;
      }
      if (state.player.warmth < 50 && state.structures.campfire) {
        const c = state.structures.campfire;
        if (Math.hypot(c.x - state.player.x, c.y - state.player.y) > 80) {
          walkTo(state, c.x, c.y, 60);
        }
      }
      wait(state, 1);
      if (state.outcome) break;
    }
    say(`night 5: day=${state.day} phase=${state.phase} hp=${Math.round(state.player.hp)}`);
    if (!state.outcome) {
      if (state.structures.pyre) walkTo(state, state.structures.pyre.x, state.structures.pyre.y, 80);
      step(state, { ...NOOP, lightPyre: true }, DT);
      wait(state, 5);
    }
  }
  return { state, log };
}

// ---------- LOSE RUN ----------
// Do nothing: stand still, starve and freeze; wolves finish the job.
function runLose() {
  const state = createGame(777);
  wait(state, 1200); // 20 minutes of game time, far past death
  return state;
}

// ---------- RUN ----------
const win = runWin();
console.log('--- WIN RUN ---');
for (const line of win.log) console.log(' ', line);
console.log(' outcome:', win.state.outcome, '| day:', win.state.day, '| phase:', win.state.phase,
  '| hp:', Math.round(win.state.player.hp), '| stats:', JSON.stringify(win.state.stats));

const lose = runLose();
console.log('--- LOSE RUN ---');
console.log(' outcome:', lose.outcome, '| day:', lose.day, '| hp:', Math.round(lose.player.hp),
  '| hunger:', Math.round(lose.player.hunger), '| warmth:', Math.round(lose.player.warmth));

const winOk = win.state.outcome === 'win';
const loseOk = lose.outcome === 'lose';
console.log(`RESULT: win-run ${winOk ? 'PASS' : 'FAIL'} | lose-run ${loseOk ? 'PASS' : 'FAIL'}`);
process.exit(winOk && loseOk ? 0 : 1);
