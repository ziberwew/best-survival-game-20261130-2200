// ASHEN ISLE — deterministic random numbers (seeded Mulberry32).
// The whole island, weather schedule and wolf waves draw from one seeded
// stream kept in the game state (`state.rng`), so a run is reproducible:
// same seed + same inputs = same island, same storms, same wolves.

/** Mulberry32 generator; `.state` is the cursor, so it can be resumed. */
export function mulberry32(seed = 1337) {
  function rng() {
    rng.state = (rng.state + 0x6d2b79f5) >>> 0;
    let v = rng.state;
    v = Math.imul(v ^ (v >>> 15), v | 1);
    v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  }
  rng.state = seed >>> 0;
  return rng;
}

/** Float in [min, max). */
export function range(rng, min, max) {
  return min + (max - min) * rng();
}

/** Integer in [min, max] inclusive. */
export function int(rng, min, max) {
  return Math.floor(min + rng() * (max - min + 1));
}

/** True with the given probability. */
export function chance(rng, p) {
  return rng() < p;
}

/**
 * A generator bound to a game state's `rng` field: every draw advances the
 * stored cursor, so the stream stays in sync across saves and steps.
 */
export function rngFor(state) {
  const gen = mulberry32(state.rng);
  return () => {
    gen.state = state.rng >>> 0;
    const value = gen();
    state.rng = gen.state;
    return value;
  };
}
