// ASHEN ISLE — asset-free sound: every effect is synthesized with WebAudio.
// No audio files are loaded (the game ships zero assets). init() must run
// from a user gesture; before that every function is a safe no-op.

let ctx = null;
let master = null;
let noiseBuf = null;
let muted = false;
let windOn = false;
let windSrc = null;
let windGain = null;
let lastFireAt = -Infinity;

export function init() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (windOn) startWind();
    return Promise.resolve();
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return Promise.resolve();
  try {
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.38;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch {
    ctx = null;
    return Promise.resolve();
  }
  if (windOn) startWind();
  return Promise.resolve();
}

export function isMuted() { return muted; }

export function toggleMute() {
  muted = !muted;
  if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.38, ctx.currentTime, 0.035);
  return muted;
}

function ready() {
  return ctx && master && ctx.state === 'running' && !muted;
}

/** One oscillator blip, sliding from `freq` to `end`. */
function tone(freq, dur = 0.15, { type = 'sine', end = freq, vol = 0.22, delay = 0 } = {}) {
  if (!ready()) return;
  const t0 = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(Math.max(20, freq), t0);
  o.frequency.exponentialRampToValueAtTime(Math.max(20, end), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(master);
  o.start(t0); o.stop(t0 + dur + 0.02);
  o.onended = () => { o.disconnect(); g.disconnect(); };
}

/** Filtered noise burst. */
function noise(dur, freq, vol = 0.2, type = 'lowpass') {
  if (!ready()) return;
  const t0 = ctx.currentTime;
  const s = ctx.createBufferSource();
  const f = ctx.createBiquadFilter();
  const g = ctx.createGain();
  s.buffer = noiseBuf;
  f.type = type; f.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  s.connect(f); f.connect(g); g.connect(master);
  s.start(t0, Math.random() * 0.8); s.stop(t0 + dur + 0.02);
  s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
}

export function chop() { noise(0.12, 750, 0.5); tone(130, 0.12, { type: 'triangle', end: 65, vol: 0.3 }); }
export function mine() { tone(1050, 0.16, { type: 'triangle', end: 470, vol: 0.22 }); tone(1680, 0.11, { end: 980, vol: 0.1 }); noise(0.045, 4200, 0.16, 'highpass'); }
export function pickup() { tone(540, 0.085, { end: 820, vol: 0.15 }); tone(1080, 0.1, { delay: 0.065, vol: 0.1 }); }
export function eat() { noise(0.08, 950, 0.18); tone(230, 0.1, { end: 310, vol: 0.12, delay: 0.06 }); }
export function craft() { [330, 440, 660].forEach((f, i) => tone(f, 0.16, { type: 'triangle', delay: i * 0.065, vol: 0.16 })); }
export function hurt() { tone(155, 0.22, { type: 'sawtooth', end: 46, vol: 0.18 }); noise(0.13, 420, 0.2); }
export function wolfHowl() { tone(190, 1.5, { end: 360, vol: 0.12 }); tone(380, 1.15, { end: 260, vol: 0.055, delay: 0.32 }); }
export function foxBark() { tone(650, 0.12, { type: 'triangle', end: 260, vol: 0.17 }); tone(780, 0.1, { type: 'triangle', end: 390, delay: 0.16, vol: 0.13 }); }
export function fire() {
  if (!ready() || ctx.currentTime - lastFireAt < 0.35) return;
  lastFireAt = ctx.currentTime;
  noise(0.22, 620, 0.09);
  tone(95, 0.08, { end: 40, vol: 0.035 });
}
export function win() { [262, 330, 392, 523, 659, 784].forEach((f, i) => tone(f, 0.85, { delay: i * 0.16, vol: 0.16, type: 'triangle' })); }
export function lose() { [294, 247, 196, 147].forEach((f, i) => tone(f, 0.8, { delay: i * 0.24, end: f * 0.93, vol: 0.15 })); }
export function uiClick() { tone(700, 0.045, { end: 480, vol: 0.075, type: 'triangle' }); }

/** Looping wind bed, louder in a storm. */
function startWind() {
  if (!ctx || windSrc || !noiseBuf) return;
  windSrc = ctx.createBufferSource();
  const f = ctx.createBiquadFilter();
  windGain = ctx.createGain();
  windSrc.buffer = noiseBuf;
  windSrc.loop = true;
  f.type = 'lowpass'; f.frequency.value = 430; f.Q.value = 0.6;
  windGain.gain.value = 0;
  windGain.gain.setTargetAtTime(0.2, ctx.currentTime, 0.8);
  windSrc.connect(f); f.connect(windGain); windGain.connect(master);
  windSrc.start();
}

export function stormWind(on) {
  windOn = Boolean(on);
  if (windOn) startWind();
  else if (windSrc && ctx) {
    const s = windSrc;
    windGain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.15);
    s.stop(ctx.currentTime + 0.8);
    windSrc = null; windGain = null;
  }
}
