// ASHEN ISLE — DOM-free simulation: createGame(seed) + step(state, input, dt).
// The browser loop and the Node headless test drive the same code, so a
// playthrough that wins here wins in the browser too. Fixed-step integration
// (dt is clamped to 1/30s slices) keeps every run deterministic: same seed +
// same inputs = same state, byte for byte.
//
// Win: build the Signal Pyre (base + 8 fuel + flare) and light it on night 5.
// Lose: Health reaches 0 — starvation, cold, lava, wolves or rockfall.

import { chance, mulberry32, rngFor } from './rng.js';
import { WORLD_H, WORLD_W, buildWorld, clampLand, distSeg, regrowDawn } from './world.js';
import {
  addLog, dropEmbers, hurtPlayer, killWolf, setupSchedules,
  tickEvents, tickFox, tickWolves,
} from './entities.js';

export const DAY_LEN = 240;      // one full day: 150s daylight + 90s night
export const DAYLIGHT = 150;
export const SLOTS = 12;         // inventory slots
export const STACK = 99;         // max per stack

const EPS = 1e-8;
const MAX_DT = 1 / 30;
const MOVE_SPEED = 145;
const GATHER_RANGE = 46;
const BUILD_RANGE = 100;
const CAMPFIRE_HEAT = 110;      // warmth radius of a campfire
const SHELTER_RANGE = 70;
const FOX_FEED_RANGE = 80;
const HUNGER_DRAIN = 100 / 280; // 100 hunger over 280s
const COLD_DRAIN = 100 / 120;   // 100 warmth over 120s of night/storm
const TORCH_FUEL = 150;         // seconds a torch burns before it gutters out

// Recipes: cost in inventory items. Kits (campfire/shelter/pyreBase) are
// crafted, then placed; pyreFuel/flare are placed at the pyre itself.
export const CRAFT_COSTS = Object.freeze({
  axe: { wood: 3, stone: 2 },
  torch: { wood: 2, fiber: 1 },
  campfire: { wood: 5, stone: 3 },
  shelter: { wood: 8, fiber: 4 },
  spear: { wood: 3, stone: 2, ember: 1 },
  emberAxe: { ember: 3, wood: 2, stone: 1 },
  cookedFish: { rawFish: 1 },
  cookedMeat: { rawMeat: 1 },
  bandage: { fiber: 2 },
  emberLantern: { ember: 2, stone: 1 },
  pyreBase: { wood: 10, stone: 6 },
  pyreFuel: { wood: 4 },
  flare: { ember: 1, fiber: 1 },
});

export const FOOD_VALUES = Object.freeze({
  berry: { hunger: 10, hp: 0 },
  rawFish: { hunger: 10, hp: -2 },
  cookedFish: { hunger: 30, hp: 0 },
  rawMeat: { hunger: 12, hp: -3 },
  cookedMeat: { hunger: 38, hp: 0 },
  bandage: { hunger: 0, hp: 25 },
});

// Gather yields per completed harvest, by node kind.
const GATHER_KINDS = [
  ['trees', 'tree'], ['rocks', 'rock'], ['shrubs', 'shrub'],
  ['berries', 'berry'], ['embers', 'ember'], ['drops', 'drop'],
  ['fishSpots', 'fish'],
];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function slotsUsed(inv) {
  return Object.values(inv).filter((n) => n > 0).length;
}

function takeFrom(inv, item, n) {
  inv[item] -= n;
  if (inv[item] <= 0) delete inv[item];
}

function hasAll(inv, recipe) {
  return Object.entries(recipe).every(([item, n]) => (inv[item] || 0) >= n);
}

function roomFor(inv, item) {
  if (inv[item]) return STACK - inv[item];
  return slotsUsed(inv) >= SLOTS ? 0 : STACK;
}

/** Insert what fits; return the leftover count. */
function putIn(inv, item, n) {
  const add = Math.min(n, roomFor(inv, item));
  if (add > 0) inv[item] = (inv[item] || 0) + add;
  return n - add;
}

function describe(items) {
  return Object.entries(items).map(([k, v]) => `${v} ${k}`).join(', ');
}

function dropOnGround(state, items, x, y) {
  if (!Object.keys(items).length) return;
  state.world.drops.push({ id: `drop-${state.nextEntityId++}`, x, y, items });
}

/** Harvested goods go to the pack; overflow stays on the ground as a drop. */
function receiveHarvest(state, items, x, y) {
  const overflow = {};
  let got = 0;
  for (const [item, n] of Object.entries(items)) {
    const left = putIn(state.player.inv, item, n);
    got += n - left;
    if (left) overflow[item] = left;
  }
  state.stats.gathered += got;
  dropOnGround(state, overflow, x, y);
  addLog(state, `Gathered ${describe(items)}.`);
  if (Object.keys(overflow).length) {
    addLog(state, 'Your pack is full; the excess stays on the ground.');
  }
}

function nearStruct(state, name, radius) {
  const s = state.structures[name];
  return Boolean(s && dist(state.player, s) <= radius);
}

/** Light radius around the player (torch / lantern widen it). */
export function lightRadius(state) {
  const base = state.player.hasTorch ? 220 : 150;
  return state.player.hasLantern ? base * 1.6 : base;
}

function refreshLight(state) {
  state.player.lightRadius = lightRadius(state);
  state.visibilityRadius = state.weather.storm
    ? 140
    : state.phase === 'day' ? WORLD_W : state.player.lightRadius;
}

/** A fresh run: seeded island, player on the south beach, fox nearby. */
export function createGame(seed = 1337) {
  if (!Number.isFinite(seed)) throw new TypeError('seed must be a finite number.');
  const s = seed >>> 0;
  const rng = mulberry32(s);
  const world = buildWorld(rng);
  const start = { x: WORLD_W / 2, y: WORLD_H - 135 };
  const foxAt = clampLand(start.x + 75, start.y - 48, 12);
  const state = {
    seed: s,
    rng: rng.state,
    tick: 0,
    elapsed: 0,
    time: 0,       // seconds into the current day (0..240)
    day: 1,
    phase: 'day',
    player: {
      ...start, hp: 100, hunger: 100, warmth: 100,
      face: -Math.PI / 2, inv: {}, tool: 'none',
      hasLantern: false, hasTorch: false, torchFuel: 0, lightRadius: 150,
      attackCd: 0, gatherCd: 0, gatherTarget: null, onLava: false,
    },
    world,
    wolves: [],
    fox: { ...foxAt, tamed: false, state: 'wild', barkT: 0, markT: 0, mark: null },
    structures: {
      campfire: null, shelter: null, pyre: null,
      pyreStage: 0, // 0 none, 1 base, 2 fueled, 3 flare fitted
      pyreFuel: 0, pyreLit: false,
    },
    weather: { storm: false, stormT: 0, tremor: false, tremorT: 0, rockfalls: [] },
    events: null, // installed by setupSchedules below
    log: [],
    outcome: null, // null | 'win' | 'lose'
    stats: { gathered: 0, crafted: 0, killedWolves: 0, tamedFox: false, mealsCooked: 0, nightsSurvived: 0 },
    nextEntityId: 1,
    rescueT: 0,
    sleeping: false,
    visibilityRadius: WORLD_W,
    inventoryNoticeAt: -100,
  };
  setupSchedules(state);
  addLog(state, 'You wake on Ashen Isle. The volcano is stirring.');
  addLog(state, 'Build and fuel a Signal Pyre, then light it on night five.');
  return state;
}

// ---------- crafting ----------

function craftItem(state, item) {
  if (!Object.prototype.hasOwnProperty.call(CRAFT_COSTS, item)) {
    addLog(state, `Unknown recipe: ${item}.`);
    return false;
  }
  const p = state.player;
  if (item === 'torch' && p.hasTorch) { addLog(state, 'You already carry a burning torch.'); return false; }
  if (item === 'emberLantern' && p.hasLantern) { addLog(state, 'You already carry an ember lantern.'); return false; }
  if ((item === 'cookedFish' || item === 'cookedMeat') && !nearStruct(state, 'campfire', CAMPFIRE_HEAT)) {
    addLog(state, 'Cooking needs a campfire nearby.');
    return false;
  }
  const recipe = CRAFT_COSTS[item];
  if (!hasAll(p.inv, recipe)) {
    addLog(state, `Cannot craft ${item}: need ${describe(recipe)}.`);
    return false;
  }
  // Spend from a copy first, so a full pack can still take equipment.
  const next = { ...p.inv };
  for (const [res, n] of Object.entries(recipe)) takeFrom(next, res, n);
  const gear = item === 'axe' || item === 'spear' || item === 'emberAxe' ||
    item === 'torch' || item === 'emberLantern';
  if (!gear && roomFor(next, item) < 1) {
    addLog(state, 'No room in your pack for that.');
    return false;
  }
  if (!gear) putIn(next, item, 1);
  p.inv = next;
  if (item === 'axe' || item === 'spear' || item === 'emberAxe') p.tool = item;
  if (item === 'torch') { p.hasTorch = true; p.torchFuel = TORCH_FUEL; }
  if (item === 'emberLantern') p.hasLantern = true;
  state.stats.crafted++;
  if (item === 'cookedFish' || item === 'cookedMeat') state.stats.mealsCooked++;
  addLog(state, `Crafted ${item}.`);
  return true;
}

// ---------- building ----------

function onLavaGround(state, pos) {
  return state.world.lava.some((c) => distSeg(pos.x, pos.y, c) < 22 + (c.width || 10) / 2);
}

function placeItem(state, asked) {
  const item = asked === 'pyre' ? 'pyreBase' : asked;
  const st = state.structures;
  const p = state.player;
  if (!['campfire', 'shelter', 'pyreBase', 'pyreFuel', 'flare'].includes(item)) {
    addLog(state, `Cannot place ${asked}.`);
    return false;
  }
  if (!(p.inv[item] > 0)) {
    addLog(state, `Craft ${item} before placing it.`);
    return false;
  }
  if (item === 'pyreFuel' || item === 'flare') {
    if (!nearStruct(state, 'pyre', BUILD_RANGE) || st.pyreStage < 1) {
      addLog(state, 'Stand near the Signal Pyre to finish it.');
      return false;
    }
    if (item === 'pyreFuel') {
      if (st.pyreFuel >= 8) { addLog(state, 'The Signal Pyre already holds all eight fuel bundles.'); return false; }
      takeFrom(p.inv, item, 1);
      st.pyreFuel++;
      if (st.pyreFuel === 8) {
        st.pyreStage = 2;
        addLog(state, 'Signal Pyre stage two complete. Fit a flare.');
      } else {
        addLog(state, `Signal Pyre fuel: ${st.pyreFuel}/8.`);
      }
      return true;
    }
    if (st.pyreFuel !== 8 || st.pyreStage !== 2) {
      addLog(state, 'A flare needs a fully fueled, unfinished Signal Pyre.');
      return false;
    }
    takeFrom(p.inv, 'flare', 1);
    st.pyreStage = 3;
    addLog(state, 'Signal Pyre stage three complete. Light it on night five.');
    return true;
  }
  const key = item === 'pyreBase' ? 'pyre' : item;
  if (st[key] || (key === 'pyre' && st.pyreStage > 0)) {
    addLog(state, `You already placed ${item}.`);
    return false;
  }
  const pos = clampLand(
    p.x + Math.cos(p.face) * 38, p.y + Math.sin(p.face) * 38, 24);
  if (onLavaGround(state, pos)) {
    addLog(state, 'Too close to lava to build here.');
    return false;
  }
  takeFrom(p.inv, item, 1);
  st[key] = pos;
  if (key === 'pyre') st.pyreStage = 1;
  addLog(state, key === 'pyre'
    ? 'Signal Pyre stage one complete. Add eight fuel bundles.'
    : `Placed ${item}.`);
  return true;
}

// ---------- eating, feeding, lighting ----------

// Display names for log lines (never show raw item ids to the player).
const DISPLAY = {
  wood: 'wood', stone: 'stone', fiber: 'fiber', ember: 'ember',
  berry: 'ashberries', rawFish: 'raw fish', cookedFish: 'cooked fish',
  rawMeat: 'raw meat', cookedMeat: 'cooked meat', bandage: 'bandage',
};

function eatItem(state, item) {
  const fx = FOOD_VALUES[item];
  if (!fx) { addLog(state, `You cannot eat ${item}.`); return false; }
  if (!(state.player.inv[item] > 0)) { addLog(state, `You have no ${DISPLAY[item] || item}.`); return false; }
  takeFrom(state.player.inv, item, 1);
  state.player.hunger = clamp(state.player.hunger + fx.hunger, 0, 100);
  if (fx.hp < 0) hurtPlayer(state, -fx.hp, `Eating ${DISPLAY[item] || item}`);
  else state.player.hp = clamp(state.player.hp + fx.hp, 0, 100);
  addLog(state, item === 'bandage' ? 'Used a bandage: +25 health.' : `Ate ${DISPLAY[item] || item}.`);
  return true;
}

function feedFox(state) {
  if (state.fox.tamed) return;
  if (dist(state.player, state.fox) > FOX_FEED_RANGE) {
    addLog(state, 'The ash-fox is too far away to feed.');
    return;
  }
  if (!(state.player.inv.cookedFish > 0)) {
    addLog(state, 'The ash-fox wants one cooked fish.');
    return;
  }
  takeFrom(state.player.inv, 'cookedFish', 1);
  state.fox.tamed = true;
  state.fox.state = 'follow';
  state.fox.markT = 0;
  state.stats.tamedFox = true;
  addLog(state, 'The ash-fox trusts you. It will warn you and mark resources.');
}

function lightPyre(state) {
  const st = state.structures;
  if (st.pyreLit) return;
  if (state.day !== 5 || state.phase !== 'night') {
    addLog(state, 'The rescue boat can only see the Signal Pyre on night five.');
    return;
  }
  if (st.pyreStage !== 3 || st.pyreFuel !== 8) {
    addLog(state, 'Finish all three pyre stages and add eight fuel bundles first.');
    return;
  }
  if (!nearStruct(state, 'pyre', BUILD_RANGE)) {
    addLog(state, 'Stand at the Signal Pyre to light it.');
    return;
  }
  st.pyreLit = true;
  state.rescueT = 3;
  addLog(state, 'The Signal Pyre blazes. A rescue boat is approaching!');
}

// ---------- movement, combat, gathering ----------

function movePlayer(state, input, dt) {
  const m = input.move;
  if (!m || !Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
  const len = Math.hypot(m.x, m.y);
  if (!len) return;
  const dx = m.x / Math.max(1, len);
  const dy = m.y / Math.max(1, len);
  state.player.face = Math.atan2(dy, dx);
  const pos = clampLand(
    state.player.x + dx * MOVE_SPEED * dt,
    state.player.y + dy * MOVE_SPEED * dt, 14);
  state.player.x = pos.x;
  state.player.y = pos.y;
}

function attack(state, held, dt) {
  const p = state.player;
  if (held && p.attackCd <= EPS) {
    const spear = p.tool === 'spear';
    const axe = p.tool === 'axe' || p.tool === 'emberAxe';
    const reach = spear ? 64 : axe ? 48 : 36;
    const dmg = spear || p.tool === 'emberAxe' ? 12 : axe ? 8 : 4;
    let target = null, best = reach + EPS;
    for (const w of state.wolves) {
      const d = dist(p, w);
      if (w.hp > 0 && d < best) { best = d; target = w; }
    }
    p.attackCd = 0.45;
    if (target) {
      target.hp = Math.max(0, target.hp - dmg);
      const dx = target.x - p.x, dy = target.y - p.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = len > EPS ? dx / len : Math.cos(p.face);
      const ny = len > EPS ? dy / len : Math.sin(p.face);
      const pushed = clampLand(target.x + nx * 25, target.y + ny * 25, 16);
      target.x = pushed.x; target.y = pushed.y;
      target.stunT = 0.16;
      if (target.hp <= 0) killWolf(state, target);
    }
  }
  p.attackCd = Math.max(0, p.attackCd - dt);
}

function nearestNode(state) {
  let best = null, bd = GATHER_RANGE;
  for (const [list, kind] of GATHER_KINDS) {
    for (const node of state.world[list]) {
      if ('hp' in node && node.hp <= 0) continue;
      if (kind === 'drop' && !Object.keys(node.items).length) continue;
      const d = dist(state.player, node);
      if (d < bd) { bd = d; best = { list, kind, node }; }
    }
  }
  return best;
}

function gatherTime(p, kind) {
  if (kind === 'fish') return 1.2;
  const speed = p.tool === 'emberAxe' ? 2.2 : p.tool === 'axe' ? 1.6 : 1;
  return 0.9 / speed;
}

function collectDrop(state, node) {
  let got = 0;
  for (const [item, n] of Object.entries(node.items)) {
    const left = putIn(state.player.inv, item, n);
    got += n - left;
    if (left) node.items[item] = left;
    else delete node.items[item];
  }
  state.stats.gathered += got;
  if (got) addLog(state, `Collected ${got} dropped supplies.`);
  else if (state.elapsed - state.inventoryNoticeAt >= 3) {
    state.inventoryNoticeAt = state.elapsed;
    addLog(state, 'Your pack is full.');
  }
  if (!Object.keys(node.items).length) {
    state.world.drops.splice(state.world.drops.indexOf(node), 1);
  }
}

function finishGather(state, target) {
  const { node, kind, list } = target;
  if (kind === 'drop') { collectDrop(state, node); return; }
  let items;
  if (kind === 'tree') items = { wood: 2 };
  else if (kind === 'rock') items = { stone: 2 };
  else if (kind === 'berry') items = { berry: 2 };
  else if (kind === 'fish') items = { rawFish: 1 };
  else if (kind === 'ember') items = { ember: 1 };
  else {
    items = { fiber: 1 };
    if (chance(rngFor(state), 0.4)) items.ember = 1;
  }
  receiveHarvest(state, items, node.x, node.y);
  if ('hp' in node) {
    node.hp--;
    if (node.hp <= 0) state.world[list].splice(state.world[list].indexOf(node), 1);
  }
}

function gather(state, held, dt) {
  const p = state.player;
  const target = held ? nearestNode(state) : null;
  if (!target) { p.gatherCd = 0; p.gatherTarget = null; return; }
  const period = gatherTime(p, target.kind);
  if (p.gatherTarget !== target.node.id) {
    p.gatherTarget = target.node.id;
    p.gatherCd = period;
  }
  p.gatherCd -= dt;
  if (p.gatherCd <= EPS) {
    finishGather(state, target);
    p.gatherCd += period;
    if (!state.world[target.list].includes(target.node)) {
      p.gatherTarget = null;
      p.gatherCd = 0;
    }
  }
}

// ---------- vitals, clock, sleep ----------

function tickVitals(state, dt) {
  const p = state.player;
  const hungerBefore = p.hunger;
  const warmthBefore = p.warmth;
  const nearFire = nearStruct(state, 'campfire', CAMPFIRE_HEAT);
  // A torch or lantern only halves the night cold — it is not a heater.
  // Real warmth comes from a campfire. A torch burns out after TORCH_FUEL
  // seconds of night use; the ember lantern never burns out.
  const cold = state.phase === 'night' || state.weather.storm;
  if (cold && p.hasTorch) {
    p.torchFuel = Math.max(0, p.torchFuel - dt);
    if (p.torchFuel <= 0) {
      p.hasTorch = false;
      addLog(state, 'Your torch gutters out. Craft another, or find the fire.');
    }
  }
  // A sleeping body still burns fuel, at half rate — a skipped night is
  // never free. A campfire still warms the sleeper (its +8/s is unscaled).
  const s = state.sleeping ? 0.5 : 1;
  const hungerDrain = HUNGER_DRAIN * s;
  const drain = cold ? COLD_DRAIN * (p.hasTorch || p.hasLantern ? 0.5 : 1) * s : 0;
  const rate = (nearFire ? 8 : 0) - drain;
  p.hunger = clamp(hungerBefore - hungerDrain * dt, 0, 100);
  p.warmth = clamp(warmthBefore + rate * dt, 0, 100);
  // Damage only for the part of dt spent already empty.
  const starveFor = clamp(dt - hungerBefore / hungerDrain, 0, dt);
  const coldFor = rate < 0
    ? clamp(dt - warmthBefore / -rate, 0, dt)
    : warmthBefore <= 0 && rate === 0 ? dt : 0;
  hurtPlayer(state, starveFor * 2 + coldFor * 3, 'Exposure and starvation');
  if (state.outcome) return;
  // Lava cracks burn.
  p.onLava = state.world.lava.some((c) => distSeg(p.x, p.y, c) <= 14 + (c.width || 10) / 2);
  if (p.onLava) hurtPlayer(state, 5 * dt, 'A lava crack');
  if (state.outcome) return;
  // Slow regen while fed and warm — only in daylight or by a campfire,
  // so a night fight away from the fire cannot be out-healed. Never while
  // asleep: the +10 on waking is the sleeper's only healing. And it caps
  // at 70: wounds linger — a rough night still shows the next morning.
  // Only bandages and sleep heal past the cap.
  if (!state.sleeping && hungerBefore > 60 && warmthBefore > 40 && (state.phase === 'day' || nearFire)) {
    p.hp = Math.min(70, clamp(p.hp + 1 * dt, 0, 100));
  }
}

function tickClock(state, dt) {
  const was = state.phase;
  state.elapsed += dt;
  state.time += dt;
  if (state.time >= DAY_LEN - EPS) {
    state.time = Math.max(0, state.time - DAY_LEN);
    state.day = Math.min(5, state.day + 1);
    state.phase = 'day';
    state.stats.nightsSurvived++;
    // The ember lantern burns one ember per night — eternal light has a price.
    if (state.player.hasLantern) {
      if ((state.player.inv.ember || 0) > 0) {
        takeFrom(state.player.inv, 'ember', 1);
      } else {
        state.player.hasLantern = false;
        if (!state.outcome) addLog(state, 'Your ember lantern dims — it needs an ember each night.');
      }
    }
    if (regrowDawn(state) > 0 && !state.outcome) {
      addLog(state, 'New growth sprouts across the island.');
    }
    if (!state.outcome) addLog(state, `Dawn arrives. Day ${state.day}.`);
    if (state.structures.pyreLit && state.rescueT > 0) {
      state.structures.pyreLit = false;
      state.rescueT = 0;
      addLog(state, 'Dawn hides the signal. Light the pyre again on night five.');
    }
  } else {
    state.phase = state.time >= DAYLIGHT - EPS ? 'night' : 'day';
    if (was === 'day' && state.phase === 'night' && !state.outcome) {
      addLog(state, `Night ${state.day} falls. Ember wolves stir.`);
      // Night 5 climax: the sky darkens for the rescue. One storm, once.
      if (state.day === 5 && !state.events.night5StormDone && !state.weather.storm) {
        state.events.night5StormDone = true;
        state.weather.storm = true;
        state.events.stormEnd = state.elapsed + 35;
        state.weather.stormT = 35;
        state.events.nextStorm = state.elapsed + 9999;
        addLog(state, 'Ashfall darkens the final night. The horizon is listening.');
      }
    }
  }
}

function sleepToDawn(state) {
  if (state.phase !== 'night' || !nearStruct(state, 'shelter', SHELTER_RANGE)) {
    addLog(state, 'You can sleep only beside your shelter at night.');
    return false;
  }
  addLog(state, 'You settle into the shelter and sleep until dawn.');
  // Sleep is not safety: wolves smell a sleeper even by a campfire, a
  // rockfall can strike, and the cold still bites at half rate. A bite or
  // a strike wakes the sleeper — the costs are charged on waking, not upfront.
  state.sleeping = true;
  advanceSim(state, {}, DAY_LEN - state.time);
  const sleptThrough = state.sleeping;
  state.sleeping = false;
  if (!state.outcome) {
    state.player.hunger = clamp(state.player.hunger - 25, 0, 100);
    state.player.warmth = clamp(state.player.warmth - 15, 0, 100);
    if (sleptThrough) {
      state.player.hp = clamp(state.player.hp + 10, 0, 100);
      addLog(state, 'You wake rested: +10 health, -25 hunger, -15 warmth.');
    } else {
      addLog(state, 'Something woke you in the dark. The night is not over.');
    }
  }
  return true;
}

// ---------- the step ----------

/** Advance the world by `duration` seconds at fixed 1/30s slices. */
function advanceSim(state, input, duration) {
  let left = duration;
  const wasSleeping = state.sleeping;
  while (left > EPS && !state.outcome) {
    const dt = Math.min(MAX_DT, left);
    tickEvents(state);
    if (state.outcome) break;
    if (!state.sleeping) {
      movePlayer(state, input, dt);
      attack(state, Boolean(input.attack), dt);
      gather(state, Boolean(input.gather), dt);
    } else {
      state.player.attackCd = Math.max(0, state.player.attackCd - dt);
      state.player.gatherCd = 0;
      state.player.gatherTarget = null;
    }
    tickWolves(state, dt);
    // A bite or a rockfall wakes the sleeper: the sleep ends here, and the
    // player must deal with the rest of the night awake.
    if (wasSleeping && !state.sleeping) break;
    if (!state.outcome) tickFox(state, dt);
    if (!state.outcome) tickVitals(state, dt);
    if (state.structures.pyreLit && state.rescueT > 0) {
      state.rescueT = Math.max(0, state.rescueT - dt);
    }
    tickClock(state, dt);
    if (state.structures.pyreLit && !state.outcome && state.rescueT <= EPS &&
        state.day === 5 && state.phase === 'night') {
      state.outcome = 'win';
      state.rescueT = 0;
      state.stats.nightsSurvived = Math.max(5, state.stats.nightsSurvived);
      addLog(state, 'A rescue boat reaches the island. You survived Ashen Isle!');
    }
    left = Math.max(0, left - dt);
  }
  refreshLight(state);
}

/**
 * Apply one input packet and advance by dt seconds.
 * Terminal states stay frozen; a bad dt throws before any mutation.
 * Input: {move:{x,y}|null, gather, attack, craft, place, eat, sleep,
 *         lightPyre, feedFox, useBandage}
 */
export function step(state, input = {}, dt = 1 / 60) {
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError('dt must be a finite, non-negative number of seconds.');
  }
  if (state.outcome) return state;
  input = input || {};
  state.tick++;
  tickEvents(state);
  if (state.outcome) return state;
  if (typeof input.craft === 'string') craftItem(state, input.craft);
  if (typeof input.place === 'string') placeItem(state, input.place);
  if (typeof input.eat === 'string') eatItem(state, input.eat);
  if (state.outcome) return state;
  if (input.useBandage && input.eat !== 'bandage') eatItem(state, 'bandage');
  if (input.feedFox) feedFox(state);
  if (input.lightPyre) lightPyre(state);
  refreshLight(state);
  if (input.sleep && sleepToDawn(state)) return state;
  advanceSim(state, input, dt);
  return state;
}
