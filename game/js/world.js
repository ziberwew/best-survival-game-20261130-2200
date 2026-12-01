// ASHEN ISLE — the island itself: an elliptical volcano isle with a beach
// ring, grass interior, glowing lava cracks, and scattered gather nodes.
// Everything is placed by rejection sampling from the seeded RNG, so the
// island is identical for a given seed.

import { range, rngFor } from './rng.js';

export const WORLD_W = 1600;
export const WORLD_H = 1000;

// The island is an ellipse; the outer band is beach, the inside is grass.
export const ISLE = Object.freeze({
  cx: WORLD_W / 2,
  cy: WORLD_H / 2,
  rx: 760,
  ry: 460,
  beach: 0.78, // normalized radius where grass gives way to beach
});

const SPAWN = { x: WORLD_W / 2, y: WORLD_H - 135 };

/** Normalized squared radius from the island centre (1 = shoreline). */
function normR2(x, y, inset = 0) {
  const dx = (x - ISLE.cx) / (ISLE.rx - inset);
  const dy = (y - ISLE.cy) / (ISLE.ry - inset);
  return dx * dx + dy * dy;
}

/** Is the point on land, optionally pulled in by `inset` px? */
export function onLand(x, y, inset = 0) {
  return normR2(x, y, inset) <= 1;
}

/** Push a point back inside the island ellipse (no randomness). */
export function clampLand(x, y, inset = 0) {
  const rx = ISLE.rx - inset;
  const ry = ISLE.ry - inset;
  const dx = (x - ISLE.cx) / rx;
  const dy = (y - ISLE.cy) / ry;
  const len = Math.hypot(dx, dy);
  if (len <= 1) return { x, y };
  return { x: ISLE.cx + (dx / len) * rx, y: ISLE.cy + (dy / len) * ry };
}

/** Uniform point inside an elliptical annulus (scales 0..1 of the radii). */
export function randLandPoint(rng, lo = 0, hi = 0.9) {
  const a = range(rng, 0, Math.PI * 2);
  const r = Math.sqrt(range(rng, lo * lo, hi * hi));
  return { x: ISLE.cx + Math.cos(a) * ISLE.rx * r, y: ISLE.cy + Math.sin(a) * ISLE.ry * r };
}

/** Distance from a point to a line segment (lava cracks are segments). */
export function distSeg(x, y, s) {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(x - s.x1, y - s.y1);
  const t = Math.max(0, Math.min(1, ((x - s.x1) * dx + (y - s.y1) * dy) / l2));
  return Math.hypot(x - (s.x1 + t * dx), y - (s.y1 + t * dy));
}

/** Three glowing lava cracks, clear of the spawn point. */
function makeLava(rng) {
  const cracks = [];
  for (let i = 0; i < 3; i++) {
    let c = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      const mid = randLandPoint(rng, 0.1, 0.62);
      const a = range(rng, 0, Math.PI * 2);
      const half = range(rng, 55, 100);
      c = {
        id: `lava-${i}`,
        x1: mid.x - Math.cos(a) * half, y1: mid.y - Math.sin(a) * half,
        x2: mid.x + Math.cos(a) * half, y2: mid.y + Math.sin(a) * half,
        width: range(rng, 5, 9),
      };
      if (onLand(c.x1, c.y1, 30) && onLand(c.x2, c.y2, 30) &&
          distSeg(SPAWN.x, SPAWN.y, c) > 140) break;
    }
    cracks.push(c);
  }
  return cracks;
}

/** One gather node placed clear of lava and of other nodes. */
function scatterOne(rng, lava, taken, lo, hi) {
  let p = randLandPoint(rng, lo, hi);
  for (let attempt = 0; attempt < 400; attempt++) {
    p = randLandPoint(rng, lo, hi);
    const clearLava = lava.every((c) => distSeg(p.x, p.y, c) > 36);
    const clearNodes = taken.every((n) => Math.hypot(p.x - n.x, p.y - n.y) > 32);
    if (clearLava && clearNodes) return p;
  }
  return p;
}

/**
 * Build the whole static island. Node arrays shrink as nodes are harvested
 * away; fishing spots are renewable. `embers` starts empty — storms and
 * tremors drop ember shards onto it later.
 */
export function buildWorld(rng) {
  const lava = makeLava(rng);
  const taken = [];
  const nodes = (prefix, count, hp, lo, hi) => {
    const out = [];
    for (let i = 0; i < count; i++) {
      const p = scatterOne(rng, lava, taken, lo, hi);
      const node = { id: `${prefix}-${i}`, x: p.x, y: p.y, hp };
      taken.push(node);
      out.push(node);
    }
    return out;
  };

  const trees = nodes('tree', 14, 3, 0.12, 0.73);   // 2 wood per hit
  const rocks = nodes('rock', 10, 3, 0.15, 0.86);   // 2 stone per hit
  const shrubs = nodes('shrub', 12, 2, 0.08, 0.75); // 1 fiber (+40% ember)
  const berries = nodes('berry', 6, 2, 0.15, 0.74);  // 2 berries per hit

  // Eight fishing spots spaced around the shoreline.
  const fishSpots = [];
  const offset = range(rng, 0, Math.PI * 2);
  for (let i = 0; i < 8; i++) {
    const a = offset + (i * Math.PI) / 4 + range(rng, -0.12, 0.12);
    const s = range(rng, 0.91, 0.95);
    fishSpots.push({
      id: `fish-${i}`,
      x: ISLE.cx + Math.cos(a) * ISLE.rx * s,
      y: ISLE.cy + Math.sin(a) * ISLE.ry * s,
    });
  }

  return {
    width: WORLD_W, height: WORLD_H,
    trees, rocks, shrubs, berries,
    embers: [], fishSpots, lava,
    drops: [], // {id, x, y, items} — wolf loot, inventory overflow
  };
}

/**
 * Dawn regrowth: one new node of each kind the island is short of, so a
 * wasteful player can never soft-lock the pyre path. Returns how many grew.
 */
export function regrowDawn(state) {
  const rng = rngFor(state);
  const world = state.world;
  const caps = [['trees', 14, 3], ['rocks', 10, 3], ['shrubs', 12, 2], ['berries', 6, 2]];
  const taken = [...world.trees, ...world.rocks, ...world.shrubs, ...world.berries];
  let grew = 0;
  for (const [list, cap, hp] of caps) {
    if (world[list].length < cap) {
      const p = scatterOne(rng, world.lava, taken, 0.08, 0.86);
      const node = { id: `${list}-regrow-${state.nextEntityId++}`, x: p.x, y: p.y, hp };
      world[list].push(node);
      taken.push(node);
      grew++;
    }
  }
  return grew;
}
