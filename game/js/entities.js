// ASHEN ISLE — living things and weather: ember wolves, the tameable
// ash-fox, ashfall storms and volcano tremors. All timing is in game seconds
// and all randomness draws from the state's seeded stream, so the same seed
// + same inputs reproduce the same island behaviour.

import { int, range, rngFor } from './rng.js';
import { ISLE, clampLand, distSeg, randLandPoint } from './world.js';

const EPS = 1e-8;
const WOLF = { hp: 30, speed: 110, dmg: 8, biteCd: 1.2, chase: 260, lunge: 70, touch: 32 };

/** Append an event line, keeping at most the last 40. */
export function addLog(state, msg) {
  state.log.push(msg);
  if (state.log.length > 40) state.log.splice(0, state.log.length - 40);
}

/** Damage the player; at 0 hp the run ends in a loss. Damage wakes a sleeper.
 *  Once the Signal Pyre is lit the rescue is coming — nothing can kill the
 *  player in the last three seconds. */
export function hurtPlayer(state, amount, cause = 'The island') {
  if (!(amount > 0) || state.outcome || state.structures.pyreLit) return;
  if (state.sleeping) {
    state.sleeping = false;
    addLog(state, 'You wake with a start!');
  }
  state.player.hp = Math.max(0, state.player.hp - amount);
  if (state.player.hp <= 0) {
    state.outcome = 'lose';
    state.deathCause = cause;
    state.deathCauseKey = cause.includes('wolf') ? 'wolf'
      : cause.includes('basalt') ? 'rockfall'
      : cause.includes('lava') ? 'lava'
      : cause.includes('Eating') ? 'food' : 'exposure';
    state.rescueT = 0;
    addLog(state, `${cause} claimed your life. Ashen Isle falls silent.`);
  }
}

/** Install the absolute-time schedules (storms, tremors, wolf waves). */
export function setupSchedules(state) {
  const rng = rngFor(state);
  state.events = {
    nextStorm: range(rng, 90, 180),
    stormEnd: 0,
    nextTremor: range(rng, 120, 200),
    tremorEnd: 0,
    wolfCycleStart: 0, // start of the current day's wolf cycle (elapsed s)
    wolfWave: 0,       // 0 = nightfall fill, 1-2 = one-wolf top-ups
    nextWolfSpawn: 150, // nightfall of day 1 (150s of daylight)
    wolfDeferredUntil: null,
    wolfWarnedAt: null,
  };
}

/** Night cap: 2 wolves on night 1, +1 each night, max 6. */
function wolfCap(state) {
  return Math.min(6, state.day + 1);
}

function aliveWolves(state) {
  return state.wolves.reduce((n, w) => n + (w.hp > 0 ? 1 : 0), 0);
}

/** A safe spot for a dropped ember shard (clear of lava). */
function emberSpot(state, rng) {
  let p = randLandPoint(rng, 0.08, 0.88);
  for (let i = 0; i < 40; i++) {
    if (state.world.lava.every((c) => distSeg(p.x, p.y, c) > 30)) return p;
    p = randLandPoint(rng, 0.08, 0.88);
  }
  return p;
}

/** Drop `count` one-hit ember nodes onto the island. */
export function dropEmbers(state, count) {
  const rng = rngFor(state);
  for (let i = 0; i < count; i++) {
    const p = emberSpot(state, rng);
    state.world.embers.push({ id: `ember-${state.nextEntityId++}`, x: p.x, y: p.y, hp: 1 });
  }
}

/** Wolf spawn point: far shoreline, well away from the player and lava. */
function wolfSpot(state, rng) {
  let p = randLandPoint(rng, 0.86, 0.95);
  for (let i = 0; i < 40; i++) {
    const far = Math.hypot(p.x - state.player.x, p.y - state.player.y) >= 360;
    const clear = state.world.lava.every((c) => distSeg(p.x, p.y, c) > 30);
    if (far && clear) return p;
    p = randLandPoint(rng, 0.86, 0.95);
  }
  // Deterministic fallback: the shoreline point opposite the player.
  const a = Math.atan2(
    (state.player.y - ISLE.cy) / ISLE.ry,
    (state.player.x - ISLE.cx) / ISLE.rx,
  ) + Math.PI;
  return { x: ISLE.cx + Math.cos(a) * ISLE.rx * 0.9, y: ISLE.cy + Math.sin(a) * ISLE.ry * 0.9 };
}

export function spawnWolf(state) {
  const rng = rngFor(state);
  const p = wolfSpot(state, rng);
  // Wolves toughen as the nights wear on: +2 HP per night after the first.
  const hp = WOLF.hp + 2 * (state.day - 1);
  const wolf = {
    id: `wolf-${state.nextEntityId++}`, x: p.x, y: p.y,
    hp, maxHp: hp, state: 'patrol', biteCd: 0,
    lungeT: 0, lungeX: 0, lungeY: 0, stunT: 0,
    patrolT: 0, patrolX: p.x, patrolY: p.y,
  };
  state.wolves.push(wolf);
  return wolf;
}

export function spawnWolfPack(state, count) {
  for (let i = 0; i < count; i++) spawnWolf(state);
  if (count > 0) {
    addLog(state, count === 1
      ? 'An ember wolf emerges from the ash.'
      : `${count} ember wolves emerge from the ash.`);
  }
}

/** A slain wolf leaves two raw meat where it fell. */
export function killWolf(state, wolf) {
  const i = state.wolves.indexOf(wolf);
  if (i < 0) return;
  state.wolves.splice(i, 1);
  state.world.drops.push({
    id: `drop-${state.nextEntityId++}`, x: wolf.x, y: wolf.y, items: { rawMeat: 2 },
  });
  state.stats.killedWolves++;
  addLog(state, 'An ember wolf falls, leaving two raw meat.');
}

/** Move the wolf schedule to its next wave. */
function advanceWolfWave(events) {
  events.wolfWave++;
  if (events.wolfWave >= 3) {
    events.wolfWave = 0;
    events.wolfCycleStart += 240; // one full day
  }
  events.nextWolfSpawn = events.wolfCycleStart + 150 + events.wolfWave * 40;
  events.wolfDeferredUntil = null;
  events.wolfWarnedAt = null;
}

/**
 * Wolf waves: at nightfall the night cap fills; two later waves replace one
 * slain wolf each (every 40s). A tamed fox barks 5s before a wave, and the
 * wave waits until the warning has fully played — no spawn in daylight.
 */
export function tickWolfSpawns(state) {
  if (state.outcome) return;
  const events = state.events;
  const now = state.elapsed;
  let at = events.wolfDeferredUntil ?? events.nextWolfSpawn;
  const missing = Math.max(0, wolfCap(state) - aliveWolves(state));

  if (state.fox.tamed && missing > 0 && events.wolfWarnedAt === null && now >= at - 5 - EPS) {
    events.wolfWarnedAt = now;
    state.fox.barkT = 1.5;
    state.fox.state = 'bark';
    addLog(state, 'The ash-fox barks — wolves approach!');
    if (now + 5 > at + EPS) {
      events.wolfDeferredUntil = now + 5;
      at = events.wolfDeferredUntil;
    }
  }
  if (now < at - EPS) return;
  if (state.phase === 'night' && missing > 0) {
    if (state.fox.tamed &&
        (events.wolfWarnedAt === null || now < events.wolfWarnedAt + 5 - EPS)) return;
    spawnWolfPack(state, events.wolfWave === 0 ? missing : 1);
  }
  advanceWolfWave(events);
}

/** A lit campfire keeps wolves at bay: they will not chase an AWAKE player
 *  who stands within 150px of one. A sleeper gets no such mercy — wolves
 *  smell a sleeper regardless of the fire. */
function nearCampfire(state) {
  const cf = state.structures.campfire;
  if (!cf) return false;
  return Math.hypot(state.player.x - cf.x, state.player.y - cf.y) < 150;
}

/** One wolf's behaviour: patrol, chase, lunge, bite. */
function tickOneWolf(state, wolf, dt) {
  const rng = rngFor(state);
  const p = state.player;
  if (wolf.stunT > 0) { wolf.stunT = Math.max(0, wolf.stunT - dt); return; }
  wolf.biteCd = Math.max(0, wolf.biteCd - dt);
  const d = Math.hypot(p.x - wolf.x, p.y - wolf.y);

  if (wolf.lungeT > 0) {
    // Mid-lunge: keep flying toward the lunge point.
    wolf.lungeT = Math.max(0, wolf.lungeT - dt);
    const lx = wolf.lungeX - wolf.x, ly = wolf.lungeY - wolf.y;
    const len = Math.hypot(lx, ly) || 1;
    const stepLen = Math.min(320 * dt, len);
    const pos = clampLand(wolf.x + (lx / len) * stepLen, wolf.y + (ly / len) * stepLen, 16);
    wolf.x = pos.x; wolf.y = pos.y;
    if (Math.hypot(p.x - wolf.x, p.y - wolf.y) <= WOLF.touch && wolf.biteCd <= EPS) {
      wolf.biteCd = WOLF.biteCd;
      hurtPlayer(state, WOLF.dmg, 'An ember wolf');
    }
    return;
  }

  if (d <= WOLF.chase && !(nearCampfire(state) && !state.sleeping)) {
    // Wolves hunt a sleeper too — the campfire guard does not cover sleep.
    wolf.state = 'chase';
    if (d <= WOLF.lunge && wolf.biteCd <= EPS) {
      // Telegraph the lunge, then fly at the player's position.
      wolf.lungeT = 0.28;
      wolf.lungeX = p.x; wolf.lungeY = p.y;
      return;
    }
    const stepLen = WOLF.speed * dt;
    const pos = clampLand(wolf.x + ((p.x - wolf.x) / d) * stepLen, wolf.y + ((p.y - wolf.y) / d) * stepLen, 16);
    wolf.x = pos.x; wolf.y = pos.y;
    if (d <= WOLF.touch && wolf.biteCd <= EPS) {
      wolf.biteCd = WOLF.biteCd;
      hurtPlayer(state, WOLF.dmg, 'An ember wolf');
    }
    return;
  }

  // Patrol: wander to a nearby point, then pick another.
  wolf.state = 'patrol';
  wolf.patrolT -= dt;
  const pd = Math.hypot(wolf.patrolX - wolf.x, wolf.patrolY - wolf.y);
  if (wolf.patrolT <= 0 || pd < 12) {
    wolf.patrolT = range(rng, 2, 5);
    const a = range(rng, 0, Math.PI * 2);
    const pos = clampLand(wolf.x + Math.cos(a) * 90, wolf.y + Math.sin(a) * 90, 16);
    wolf.patrolX = pos.x; wolf.patrolY = pos.y;
  }
  const stepLen = 45 * dt;
  const nd = Math.hypot(wolf.patrolX - wolf.x, wolf.patrolY - wolf.y) || 1;
  const pos = clampLand(
    wolf.x + ((wolf.patrolX - wolf.x) / nd) * Math.min(stepLen, nd),
    wolf.y + ((wolf.patrolY - wolf.y) / nd) * Math.min(stepLen, nd), 16);
  wolf.x = pos.x; wolf.y = pos.y;
}

export function tickWolves(state, dt) {
  for (const wolf of [...state.wolves]) tickOneWolf(state, wolf, dt);
}

/**
 * The ash-fox: wild it wanders near the player; tamed it follows, and marks
 * the nearest gatherable resource with a sparkle the renderer draws.
 */
export function tickFox(state, dt) {
  const rng = rngFor(state);
  const fox = state.fox;
  if (fox.barkT > 0) {
    fox.barkT = Math.max(0, fox.barkT - dt);
    if (fox.barkT <= 0 && fox.state === 'bark') fox.state = fox.tamed ? 'follow' : 'wild';
  }
  const target = fox.tamed
    ? state.player
    : { x: state.player.x + 75, y: state.player.y - 48 };
  const d = Math.hypot(target.x - fox.x, target.y - fox.y);
  const want = fox.tamed ? 46 : 0;
  if (d > want) {
    const speed = fox.tamed ? 170 : 60;
    const stepLen = Math.min(speed * dt, d - want);
    const pos = clampLand(fox.x + ((target.x - fox.x) / d) * stepLen, fox.y + ((target.y - fox.y) / d) * stepLen, 12);
    fox.x = pos.x; fox.y = pos.y;
  }
  // Tamed fox marks the nearest resource every few seconds.
  if (fox.tamed) {
    fox.markT -= dt;
    if (fox.markT <= 0) {
      fox.markT = 4;
      let best = null, bd = Infinity;
      for (const list of [state.world.trees, state.world.rocks, state.world.shrubs,
        state.world.berries, state.world.embers]) {
        for (const n of list) {
          if (n.hp <= 0) continue;
          const nd = Math.hypot(n.x - state.player.x, n.y - state.player.y);
          if (nd < bd) { bd = nd; best = n; }
        }
      }
      fox.mark = best ? { x: best.x, y: best.y } : null;
    }
  }
}

/** Ashfall storm: 20–35s of grey dark, warmth drain, ember shards fall. */
function startStorm(state) {
  const rng = rngFor(state);
  const now = state.elapsed;
  const dur = range(rng, 20, 35);
  state.weather.storm = true;
  state.events.stormEnd = now + dur;
  state.weather.stormT = dur;
  state.events.nextStorm = now + range(rng, 90, 180);
  const count = int(rng, 3, 5);
  dropEmbers(state, count);
  addLog(state, `Ashfall darkens the island. ${count} ember shards fall nearby.`);
}

/** Volcano tremor: 1.5s shake, three telegraphed rockfall circles, 2 embers. */
function startTremor(state) {
  const rng = rngFor(state);
  const now = state.elapsed;
  state.weather.tremor = true;
  state.weather.tremorT = 1.5;
  state.events.tremorEnd = now + 1.5;
  state.events.nextTremor = now + range(rng, 120, 200);
  for (let i = 0; i < 3; i++) {
    let pos;
    if (i === 0) {
      // One circle threatens the player directly — dodge it.
      const a = range(rng, 0, Math.PI * 2);
      const dist = range(rng, 0, 90);
      pos = clampLand(state.player.x + Math.cos(a) * dist, state.player.y + Math.sin(a) * dist, 38);
    } else {
      pos = randLandPoint(rng, 0.05, 0.84);
    }
    state.weather.rockfalls.push({
      id: `rockfall-${state.nextEntityId++}`, x: pos.x, y: pos.y, r: 36,
      impactAt: now + 1.1, expiresAt: now + 1.5, impacted: false,
    });
  }
  dropEmbers(state, 2);
  addLog(state, 'The volcano trembles! Three rockfall circles mark the ground.');
}

export function tickWeather(state) {
  if (state.outcome) return;
  const now = state.elapsed;
  const w = state.weather;
  const ev = state.events;
  if (w.storm && now >= ev.stormEnd - EPS) {
    w.storm = false; w.stormT = 0;
    addLog(state, 'The ashfall passes.');
  }
  if (!w.storm && now >= ev.nextStorm - EPS) startStorm(state);
  if (w.tremor && now >= ev.tremorEnd - EPS) {
    w.tremor = false; w.tremorT = 0;
    addLog(state, 'The trembling ground settles.');
  }
  if (!w.tremor && now >= ev.nextTremor - EPS) startTremor(state);
  for (const zone of w.rockfalls) {
    if (!zone.impacted && now >= zone.impactAt - EPS) {
      zone.impacted = true;
      if (Math.hypot(state.player.x - zone.x, state.player.y - zone.y) <= zone.r) {
        addLog(state, 'Falling basalt strikes you for 12 damage.');
        hurtPlayer(state, 12, 'Falling basalt');
        if (state.outcome) break;
      }
    }
  }
  w.rockfalls = w.rockfalls.filter((z) => now < z.expiresAt - EPS);
  w.stormT = w.storm ? Math.max(0, ev.stormEnd - now) : 0;
  w.tremorT = w.tremor ? Math.max(0, ev.tremorEnd - now) : 0;
}

/** Weather first, then wolf waves. Called at the top of every step. */
export function tickEvents(state) {
  tickWeather(state);
  if (!state.outcome) tickWolfSpawns(state);
}
