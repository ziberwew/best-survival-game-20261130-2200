// ASHEN ISLE — browser shell: input, fixed-step loop, canvas rendering,
// staged screenshot scenes. All rules live in sim.js; this file only moves
// the player, draws the island, and forwards inputs to step().

import { createGame, step } from './sim.js';
import { canCraft, craftReason, countItem } from './crafting.js';
import * as audio from './audio.js';
import { initUI, updateUI, showScreen, setCraftOpen, toast, resetUI } from './ui.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d', { alpha: false });
const W = 1280, H = 720;           // viewport
const WORLD_W = 1600, WORLD_H = 1000;
const FIXED_DT = 1 / 60;

const params = new URLSearchParams(location.search);
const seedReq = Number(params.get('seed'));
const seed = params.has('seed') && Number.isFinite(seedReq) ? seedReq >>> 0 : 0xa51e;
const scene = params.get('scene');
const autoStart = params.get('autostart') === '1';
const frozen = params.get('frozen') === '1'; // screenshots: render, never step

const held = new Set();
const actionQueue = [];
const camera = { x: 0, y: 0 };
const lightCanvas = document.createElement('canvas');
lightCanvas.width = W; lightCanvas.height = H;
const lightCtx = lightCanvas.getContext('2d');

let state;
let mode = 'title';
let paused = false;
let craftOpen = false;
let sceneWaiting = false;
let clickTarget = null;
let acc = 0;
let lastFrame = performance.now();
let uiTimer = 0;
let visualTime = 0;
let lastSnap = null;
let outcomePlayed = false;
let outcomeAt = -1; // visualTime when the outcome landed (overlay delay)
let fireTick = 0;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mix = (a, b, t) => a + (b - a) * t;
/** Deterministic 0..1 hash for speckles/particles (stable per index). */
function hash(n) {
  let x = (n ^ seed) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

// ---------- staged scenes (deterministic setups for screenshots) ----------

function makeState() {
  const s = createGame(seed);
  s.player.inv ??= {};
  return s;
}

function stageScene(name) {
  state = makeState();
  state.day = 1;
  state.time = 75;
  state.phase = 'day';
  state.outcome = null;
  state.weather.storm = false;
  state.weather.tremor = false;
  state.player.hp = 100;
  state.player.hunger = 84;
  state.player.warmth = 92;
  state.player.face = 0; // facing east, toward the tree
  state.player.tool = 'axe';
  state.player.inv = { wood: 12, stone: 8, fiber: 6, berry: 4, ember: 2 };
  // Stand next to a palm inside the camera frame.
  const tree = state.world.trees.find((t) => t.hp > 0 && t.x > 300 && t.x < 1150 && t.y > 260 && t.y < 720)
    || state.world.trees.find((t) => t.hp > 0);
  state.player.x = clamp((tree?.x ?? 700) + 30, 300, 1150);
  state.player.y = clamp((tree?.y ?? 500) + 18, 260, 730);
  state.player.face = Math.atan2((tree?.y ?? 500) - state.player.y, (tree?.x ?? 700) - state.player.x);
  state.log = [
    'The tide brought you here.',
    'Five nights. One chance to signal the horizon.',
  ];

  if (name === 'storm') {
    // Ashfall storm: visibility cut, ember shards on the ground, the player
    // gathering one of them. Proves innovation #1 in a single frame.
    state.day = 1;
    state.time = 60;
    state.phase = 'day';
    state.weather.storm = true;
    state.weather.stormT = 25;
    // Keep the storm alive for the whole shot: the scheduler ends a storm
    // at events.stormEnd, which a fresh state leaves at 0.
    state.events.stormEnd = state.elapsed + 60;
    state.events.nextStorm = 9999;
    state.player.inv.cookedFish = 2;
    const px = state.player.x, py = state.player.y;
    const spots = [
      { x: px + 34, y: py + 26 }, { x: px - 120, y: py - 70 },
      { x: px + 150, y: py - 90 }, { x: px - 60, y: py + 110 },
    ];
    spots.forEach((p, i) => {
      state.world.embers.push({ id: `ember-stage-${i}`, x: p.x, y: p.y, hp: 1 });
    });
    // Stand on the nearest shard so E harvests it in the shot.
    state.player.x = spots[0].x - 30;
    state.player.y = spots[0].y + 10;
    state.player.face = Math.atan2(spots[0].y - state.player.y, spots[0].x - state.player.x);
    state.log = [
      'Ashfall darkens the island. 4 ember shards fall nearby.',
      'The storm takes your warmth — but the embers are worth it.',
    ];
  }

  if (name === 'night' || name === 'win') {
    const isWin = name === 'win';
    state.day = isWin ? 5 : 3;
    state.time = isWin ? 224 : 182;
    state.phase = 'night';
    state.player.x = isWin ? 1290 : 800;
    state.player.y = isWin ? 760 : 530;
    state.player.tool = 'spear';
    // Gear lives in flags, never in the pack — stage only reachable states.
    state.player.hasTorch = true;
    state.player.torchFuel = 150;
    state.player.inv.cookedFish = 2;
    state.player.inv.bandage = 2;
    state.player.hunger = 73;
    state.player.warmth = 81;
    const fx = isWin ? 1180 : 715;
    const fy = isWin ? 790 : 515;
    state.structures.campfire = { x: fx, y: fy };
    state.structures.shelter = { x: fx - 115, y: fy - 85 };
    // Wolves inside the torch light (220px), one already wounded.
    // A tremor is mid-shake: red rockfall circles prove innovation #5.
    state.wolves = isWin ? [] : [
      { id: 'wolf-a', x: 950, y: 470, hp: 30, state: 'chase', biteCd: 0, lungeT: 0, lungeX: 0, lungeY: 0, stunT: 0, patrolT: 0, patrolX: 950, patrolY: 470 },
      { id: 'wolf-b', x: 920, y: 620, hp: 22, state: 'chase', biteCd: 0, lungeT: 0, lungeX: 0, lungeY: 0, stunT: 0, patrolT: 0, patrolX: 920, patrolY: 620 },
      { id: 'wolf-c', x: 880, y: 400, hp: 30, state: 'chase', biteCd: 0, lungeT: 0, lungeX: 0, lungeY: 0, stunT: 0, patrolT: 0, patrolX: 880, patrolY: 400 },
    ];
    if (!isWin) {
      state.weather.tremor = true;
      state.weather.tremorT = 1.5;
      // Keep the tremor alive for the whole shot (scheduler default is 0).
      state.events.tremorEnd = state.elapsed + 60;
      state.events.nextTremor = 9999;
      state.weather.rockfalls = [
        { id: 'rockfall-a', x: 860, y: 600, r: 36, impactAt: 9999, expiresAt: 9999, impacted: false },
        { id: 'rockfall-b', x: 700, y: 420, r: 36, impactAt: 9999, expiresAt: 9999, impacted: false },
        { id: 'rockfall-c', x: 1010, y: 560, r: 36, impactAt: 9999, expiresAt: 9999, impacted: false },
      ];
    }
    state.fox = {
      x: state.player.x - 95, y: state.player.y + 70,
      tamed: true, state: 'follow', barkT: 0, markT: 0,
      mark: { x: state.player.x + 120, y: state.player.y - 60 },
    };
    state.stats.nightsSurvived = isWin ? 5 : 2;
    state.stats.gathered = isWin ? 134 : 78;
    state.stats.crafted = isWin ? 38 : 9;
    state.stats.killedWolves = isWin ? 14 : 1;
    state.stats.tamedFox = true;
    state.stats.mealsCooked = isWin ? 21 : 4;
    state.log = [
      'A fox has chosen to follow you.',
      'The campfire pushes back the cold.',
      isWin ? 'A sail appears beyond the ash.' : 'Ember eyes move beyond the fire.',
    ];
  }

  if (name === 'win') {
    state.structures.pyre = { x: 1180, y: 700 };
    state.structures.pyreStage = 3;
    state.structures.pyreFuel = 8;
    state.structures.pyreLit = true;
    state.outcome = 'win';
    // The panel is the staged end state: mark the outcome as already old
    // so the load-time syncUI shows it at once (headless captures are racy
    // about how many frames run before the screenshot).
    outcomeAt = 0;
  }
}

// ---------- sound triggers from state changes ----------

function snap() {
  return {
    hp: state.player.hp, hunger: state.player.hunger,
    wood: countItem(state, 'wood'), stone: countItem(state, 'stone'),
    gathered: state.stats.gathered || 0, crafted: state.stats.crafted || 0,
    tamed: Boolean(state.fox?.tamed), phase: state.phase,
    storm: Boolean(state.weather?.storm),
  };
}

function soundDiff(before) {
  if (!before) return;
  const after = snap();
  if (after.hp < before.hp - 0.5) audio.hurt();
  if (after.crafted > before.crafted) audio.craft();
  else if (after.wood > before.wood) audio.chop();
  else if (after.stone > before.stone) audio.mine();
  else if (after.gathered > before.gathered) audio.pickup();
  if (after.hunger > before.hunger + 5) audio.eat();
  if (!before.tamed && after.tamed) audio.foxBark();
  if (before.phase !== 'night' && after.phase === 'night') audio.wolfHowl();
  if (before.storm !== after.storm) audio.stormWind(after.storm);
  lastSnap = after;
}

// ---------- UI wiring ----------

function syncUI() {
  updateUI(state, { muted: audio.isMuted(), paused });
  if (mode === 'title') showScreen('title');
  else if (state.outcome) {
    // Let the payoff play first: the burning pyre, signal beam and boat
    // show for ~2.5s before the overlay covers them. The staged win scene
    // represents the state after that delay, so it shows the panel at once.
    const stagedWin = scene === 'win';
    if (outcomeAt >= 0 && (stagedWin || visualTime - outcomeAt >= 2.5)) showScreen(state.outcome);
    else showScreen(null);
  }
  else showScreen(paused ? 'pause' : null);
}

function startGame() {
  audio.init();
  audio.uiClick();
  audio.stormWind(false);
  state = makeState();
  mode = 'playing';
  paused = false;
  craftOpen = false;
  sceneWaiting = false;
  outcomePlayed = false;
  outcomeAt = -1;
  held.clear();
  actionQueue.length = 0;
  clickTarget = null;
  acc = 0;
  resetUI();
  lastSnap = snap();
  syncUI();
  toast('Find wood and stone. Your first fire starts here.');
}

function togglePause() {
  if (mode !== 'playing' || state.outcome) return;
  paused = !paused;
  held.clear();
  clickTarget = null;
  actionQueue.length = 0;
  acc = 0;
  audio.uiClick();
  syncUI();
}

function toggleCraft() {
  if (mode !== 'playing' || state.outcome || paused) return;
  craftOpen = !craftOpen;
  audio.uiClick();
  setCraftOpen(craftOpen);
  if (!craftOpen) canvas.focus({ preventScroll: true });
}

function toggleMute() {
  audio.init();
  audio.toggleMute();
  syncUI();
}

function queueAction(input) {
  if (mode !== 'playing' || paused || state.outcome) return;
  sceneWaiting = false;
  if (actionQueue.length < 16) actionQueue.push(input);
}

function craftItem(id) {
  audio.init();
  if (mode !== 'playing' || paused || state.outcome) return;
  const reason = craftReason(state, id);
  if (reason) { toast(reason, 'warning'); return; }
  queueAction({ craft: id });
}

function doAction(action) {
  audio.init();
  if (mode !== 'playing' || paused || state.outcome) return;
  const inv = state.player.inv;
  const st = state.structures;
  const nearPyre = st.pyre && Math.hypot(state.player.x - st.pyre.x, state.player.y - st.pyre.y) <= 100;
  switch (action) {
    case 'eat': {
      const food = ['cookedMeat', 'cookedFish', 'berry'].find((id) => countItem(state, id) > 0);
      if (!food) toast('No food. Look for berries or catch a fish.', 'warning');
      else queueAction({ eat: food });
      break;
    }
    case 'cook': {
      const food = countItem(state, 'rawFish') ? 'cookedFish'
        : countItem(state, 'rawMeat') ? 'cookedMeat' : null;
      if (!food) toast('Gather raw fish or meat before cooking.', 'warning');
      else craftItem(food);
      break;
    }
    case 'place':
      if (inv.campfire && !st.campfire) queueAction({ place: 'campfire' });
      else if (inv.shelter && !st.shelter) queueAction({ place: 'shelter' });
      else if (inv.pyreBase && !st.pyreStage) queueAction({ place: 'pyreBase' });
      else if (inv.pyreFuel > 0 && st.pyreStage >= 1 && st.pyreFuel < 8) {
        if (nearPyre) queueAction({ place: 'pyreFuel' });
        else toast('Carry the fuel to the Signal Pyre first.', 'warning');
      } else if (inv.flare > 0 && st.pyreStage === 2 && st.pyreFuel === 8) {
        if (nearPyre) queueAction({ place: 'flare' });
        else toast('Carry the flare to the Signal Pyre first.', 'warning');
      } else if (st.pyreStage >= 1 && st.pyreStage < 3 && st.pyreFuel < 8 && canCraft(state, 'pyreFuel')) {
        craftItem('pyreFuel');
        toast('Fuel crafted — press F at the pyre to stack it.');
      } else if (st.pyreStage === 2 && st.pyreFuel === 8 && canCraft(state, 'flare')) {
        craftItem('flare');
        toast('Flare crafted — press F at the pyre to fit it.');
      } else {
        toast('Craft a campfire, shelter, or Signal Pyre with Q.');
      }
      break;
    case 'bandage':
      if (!countItem(state, 'bandage')) toast('Craft a bandage with 2 fiber.', 'warning');
      else queueAction({ useBandage: true });
      break;
    case 'lightPyre': queueAction({ lightPyre: true }); break;
    case 'feedFox': queueAction({ feedFox: true }); break;
    case 'sleep': queueAction({ sleep: true }); break;
  }
}

initUI({
  start: startGame,
  pause: togglePause,
  mute: toggleMute,
  toggleCraft,
  craft: craftItem,
  action: doAction,
});

if (['title', 'day', 'night', 'win', 'storm'].includes(scene)) {
  stageScene(scene);
  mode = scene === 'title' && !autoStart ? 'title' : 'playing';
  sceneWaiting = (scene === 'day' || scene === 'night' || scene === 'storm') && !autoStart;
} else {
  state = makeState();
  mode = autoStart ? 'playing' : 'title';
}
lastSnap = snap();
syncUI();

// ---------- input ----------

const moveCodes = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
]);

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  audio.init();
  const code = event.code;
  const interactive = event.target instanceof HTMLElement &&
    ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
  if (interactive && (code === 'Enter' || code === 'Space')) return; // native buttons
  if (moveCodes.has(code) || ['Space', 'Enter', 'Escape'].includes(code)) event.preventDefault();
  if (code === 'Enter' && !event.repeat) {
    if (mode === 'title' || state.outcome) startGame();
    else if (paused) togglePause();
    return;
  }
  if (code === 'KeyM' && !event.repeat) { toggleMute(); return; }
  if (mode !== 'playing' || state.outcome) return;
  if (code === 'KeyP' && !event.repeat) { togglePause(); return; }
  if (code === 'Escape' && !event.repeat) {
    if (craftOpen) toggleCraft();
    else togglePause();
    return;
  }
  if (paused) return;
  if (moveCodes.has(code) || code === 'KeyE' || code === 'Space') {
    held.add(code);
    sceneWaiting = false;
    clickTarget = null;
  }
  if (event.repeat) return;
  const actions = {
    KeyF: 'place', KeyC: 'cook', KeyB: 'bandage', KeyL: 'lightPyre',
    KeyT: 'feedFox', KeyR: 'eat', KeyZ: 'sleep',
  };
  if (code === 'KeyQ') toggleCraft();
  else if (actions[code]) doAction(actions[code]);
});

window.addEventListener('keyup', (event) => held.delete(event.code));
document.addEventListener('pointerdown', () => audio.init(), { passive: true });

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || mode !== 'playing' || paused || state.outcome || craftOpen) return;
  const rect = canvas.getBoundingClientRect();
  clickTarget = {
    x: clamp(((event.clientX - rect.left) / rect.width) * W + camera.x, 25, WORLD_W - 25),
    y: clamp(((event.clientY - rect.top) / rect.height) * H + camera.y, 25, WORLD_H - 25),
  };
  sceneWaiting = false;
  canvas.focus({ preventScroll: true });
});

function pauseWhenAway() {
  // Headless/screenshot runs never gain focus: don't auto-pause there.
  if (!hadFocus) return;
  held.clear();
  if (mode === 'playing' && !state.outcome && !paused) {
    paused = true;
    actionQueue.length = 0;
    clickTarget = null;
    acc = 0;
    syncUI();
  }
  audio.stormWind(false);
}
window.addEventListener('blur', pauseWhenAway);
let hadFocus = false;
window.addEventListener('focus', () => { hadFocus = true; });
document.addEventListener('visibilitychange', () => { if (document.hidden) pauseWhenAway(); });

function readInput() {
  let x = Number(held.has('KeyD') || held.has('ArrowRight')) - Number(held.has('KeyA') || held.has('ArrowLeft'));
  let y = Number(held.has('KeyS') || held.has('ArrowDown')) - Number(held.has('KeyW') || held.has('ArrowUp'));
  // Staged day/storm scenes: hold E so the screenshot shows a harvest in progress.
  if ((scene === 'day' || scene === 'storm') && autoStart) held.add('KeyE');
  if (!x && !y && clickTarget) {
    const dx = clickTarget.x - state.player.x;
    const dy = clickTarget.y - state.player.y;
    const len = Math.hypot(dx, dy);
    if (len < 9) clickTarget = null;
    else { x = dx / len; y = dy / len; }
  }
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  return {
    move: x || y ? { x, y } : null,
    gather: held.has('KeyE'),
    attack: held.has('Space'),
    craft: null, place: null, eat: null, sleep: false,
    lightPyre: false, feedFox: false, useBandage: false,
    ...(actionQueue.shift() || {}),
  };
}

// ---------- canvas primitives ----------

function ellipse(x, y, rx, ry, fill, stroke = null, lw = 3) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function poly(points, fill, stroke = '#18252a', lw = 4) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.lineJoin = 'round'; ctx.stroke(); }
}

function seg(points, color, width = 3) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
}

function glowAt(x, y, r, color) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(255,111,35,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function shadowAt(x, y, rx = 24, ry = 9) {
  ellipse(x, y, rx, ry, 'rgba(8,19,21,.3)');
}

// ---------- world drawing ----------

function drawGround() {
  // Deep water everywhere, then the island ellipse.
  ctx.fillStyle = '#173d45';
  ctx.fillRect(camera.x - 4, camera.y - 4, W + 8, H + 8);
  // Beach ring.
  ctx.beginPath();
  ctx.ellipse(800, 500, 760, 460, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#8a7a58';
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#283c3e';
  ctx.stroke();
  // Grass interior.
  ctx.beginPath();
  ctx.ellipse(800, 500, 593, 359, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#3d4a35';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#565747';
  ctx.stroke();
  // Dark basalt heart, kept small so the island never reads as a void.
  ctx.beginPath();
  ctx.ellipse(800, 500, 270, 160, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#3a403c';
  ctx.fill();
  // Deterministic speckles: pebbles on the beach, tufts on the grass.
  for (let i = 0; i < 220; i++) {
    const x = 95 + hash(i * 7 + 1) * 1400;
    const y = 110 + hash(i * 7 + 2) * 770;
    const r2 = ((x - 800) / 760) ** 2 + ((y - 500) / 460) ** 2;
    if (r2 > 1) continue;
    ctx.fillStyle = r2 > 0.78 * 0.78 ? 'rgba(60,52,38,.5)' : 'rgba(20,28,22,.45)';
    ctx.beginPath();
    ctx.arc(x, y, 1.5 + hash(i * 7 + 3) * 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  // Lava cracks: glowing orange seams, drawn jagged so they read as cracks.
  for (const c of state.world.lava) {
    const mx = (c.x1 + c.x2) / 2, my = (c.y1 + c.y2) / 2;
    const dx = c.x2 - c.x1, dy = c.y2 - c.y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len; // perpendicular
    const j1 = Math.sin(c.x1 * 0.7) * 9, j2 = Math.sin(c.x2 * 0.9) * 9;
    const pts = [
      [c.x1, c.y1],
      [mx * 0.66 + c.x1 * 0.34 + nx * j1, my * 0.66 + c.y1 * 0.34 + ny * j1],
      [mx + nx * j2, my + ny * j2],
      [mx * 0.66 + c.x2 * 0.34 - nx * j1, my * 0.66 + c.y2 * 0.34 - ny * j1],
      [c.x2, c.y2],
    ];
    glowAt(mx, my, 70, 'rgba(255,90,20,.3)');
    seg(pts, '#1a0e08', c.width + 3);
    seg(pts, '#ff6a1f', Math.max(3, c.width - 4));
    seg(pts, '#ffd23e', 2);
  }
}

function drawTree(t) {
  const sway = Math.sin(visualTime * 1.2 + t.x * 0.05) * 3;
  shadowAt(t.x, t.y + 16, 20, 7);
  seg([[t.x, t.y + 14], [t.x + sway, t.y - 26]], '#5a4028', 7);
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i - 2) * 0.55;
    const tipX = t.x + sway + Math.cos(a) * 30;
    const tipY = t.y - 26 + Math.sin(a) * 18 + 8;
    seg([[t.x + sway, t.y - 26], [(t.x + sway + tipX) / 2, (t.y - 26 + tipY) / 2 - 8], [tipX, tipY]], '#4e7a3a', 5);
  }
  ellipse(t.x + sway, t.y - 26, 7, 6, '#6b4a2a');
}

function drawRock(r) {
  shadowAt(r.x, r.y + 10, 18, 6);
  poly([[r.x - 16, r.y + 8], [r.x - 10, r.y - 14], [r.x + 6, r.y - 18], [r.x + 17, r.y - 2], [r.x + 10, r.y + 10]], '#6f7577', '#3c4142', 3);
  poly([[r.x - 8, r.y - 10], [r.x + 4, r.y - 14], [r.x + 10, r.y - 4]], '#9aa0a2');
}

function drawShrub(s) {
  shadowAt(s.x, s.y + 8, 15, 5);
  ellipse(s.x, s.y, 16, 11, '#2e5230', '#1d3520', 2);
  ellipse(s.x - 6, s.y - 4, 7, 5, '#3c6b3e');
  ellipse(s.x + 7, s.y - 2, 6, 5, '#3c6b3e');
  ellipse(s.x, s.y - 5, 3, 3, '#ff7a2f'); // ember glint
}

function drawBerry(b) {
  shadowAt(b.x, b.y + 8, 14, 5);
  ellipse(b.x, b.y, 15, 11, '#274d2c', '#1d3520', 2);
  for (let i = 0; i < 4; i++) {
    ellipse(b.x - 8 + i * 5, b.y - 3 + (i % 2) * 5, 3, 3, '#e5484d');
  }
}

function drawEmberNode(e) {
  const pulse = 0.7 + Math.sin(visualTime * 4 + e.x) * 0.3;
  glowAt(e.x, e.y, 26 * pulse, 'rgba(255,122,47,.55)');
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = '#ffb347';
  ctx.fillRect(-7, -7, 14, 14);
  ctx.strokeStyle = '#ff6a1f';
  ctx.lineWidth = 2;
  ctx.strokeRect(-7, -7, 14, 14);
  ctx.restore();
}

function drawFishSpot(f) {
  const w = Math.sin(visualTime * 2 + f.x * 0.1) * 3;
  ctx.beginPath();
  ctx.ellipse(f.x, f.y, 20 + w, 9 + w * 0.4, 0, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(140,220,255,.75)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(f.x, f.y, 11 + w * 0.5, 5, 0, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(140,220,255,.45)';
  ctx.stroke();
}

function drawDrop(d) {
  glowAt(d.x, d.y, 16, 'rgba(255,210,62,.35)');
  ellipse(d.x, d.y, 10, 7, '#c9a86a', '#7a5f33', 2);
}

function flame(x, y, s, t) {
  // Flickering teardrop flame, size s, time t.
  const f1 = Math.sin(t * 9 + x) * 0.25 + Math.sin(t * 23 + y) * 0.15;
  ctx.fillStyle = '#ff7a2f';
  ctx.beginPath();
  ctx.moveTo(x, y - 26 * s);
  ctx.quadraticCurveTo(x + 12 * s, y - 4 * s, x + 3 * s, y + 4 * s);
  ctx.quadraticCurveTo(x - 4 * s, y + 6 * s, x - 9 * s, y - 2 * s);
  ctx.quadraticCurveTo(x - 6 * s, y - 14 * s, x, y - 26 * s);
  ctx.fill();
  ctx.fillStyle = '#ffd23e';
  ctx.beginPath();
  ctx.moveTo(x, y - 16 * s * (1 + f1 * 0.2));
  ctx.quadraticCurveTo(x + 7 * s, y - 2 * s, x, y + 3 * s);
  ctx.quadraticCurveTo(x - 7 * s, y - 2 * s, x, y - 16 * s * (1 + f1 * 0.2));
  ctx.fill();
}

function drawCampfire(c) {
  glowAt(c.x, c.y, 90, 'rgba(255,122,47,.4)');
  shadowAt(c.x, c.y + 12, 26, 8);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    ellipse(c.x + Math.cos(a) * 20, c.y + Math.sin(a) * 12, 5, 4, '#7a7d7f', '#4a4d4e', 2);
  }
  seg([[c.x - 14, c.y + 6], [c.x + 14, c.y - 4]], '#5a4028', 5);
  seg([[c.x - 14, c.y - 4], [c.x + 14, c.y + 6]], '#6b4a2a', 5);
  flame(c.x, c.y - 2, 1, visualTime);
}

function drawShelter(s) {
  shadowAt(s.x, s.y + 12, 30, 8);
  poly([[s.x - 30, s.y + 14], [s.x, s.y - 26], [s.x + 30, s.y + 14]], '#c9a86a', '#7a5f33', 3);
  poly([[s.x - 30, s.y + 14], [s.x, s.y - 26], [s.x, s.y + 14]], '#a8894f', '#7a5f33', 2);
  seg([[s.x - 34, s.y + 16], [s.x + 34, s.y + 16]], '#5a4028', 4);
}

function drawPyre(p, stage, lit) {
  const { x, y } = p;
  glowAt(x, y, lit ? 200 : 60, lit ? 'rgba(255,122,47,.5)' : 'rgba(255,122,47,.18)');
  shadowAt(x, y + 16, 34, 9);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    ellipse(x + Math.cos(a) * 30, y + Math.sin(a) * 16, 6, 5, '#7a7d7f', '#4a4d4e', 2);
  }
  if (stage >= 1) {
    // Log stack grows with fuel.
    const logs = 3 + Math.min(8, state.structures.pyreFuel);
    for (let i = 0; i < logs; i++) {
      const a = (i / logs) * Math.PI * 2;
      seg([[x + Math.cos(a) * 10, y + 8 - i], [x + Math.cos(a + 0.6) * 22, y - 6 - i * 1.5]], '#6b4a2a', 5);
    }
    seg([[x - 16, y - 8], [x + 16, y - 18]], '#5a4028', 6);
  }
  if (stage >= 3) {
    // Flare mast with a red tip.
    seg([[x, y - 18], [x + 4, y - 52]], '#3c2a1a', 4);
    ellipse(x + 4, y - 54, 5, 5, '#e5484d');
  }
  if (lit) {
    // Signal beam: a column of light the rescue boat follows.
    const beam = ctx.createLinearGradient(0, y - 220, 0, y);
    beam.addColorStop(0, 'rgba(255,210,90,0)');
    beam.addColorStop(1, 'rgba(255,210,90,.28)');
    ctx.fillStyle = beam;
    ctx.fillRect(x - 26, y - 220, 52, 220);
    flame(x, y - 14, 2.1, visualTime);
  }
}

function drawFox(f) {
  shadowAt(f.x, f.y + 8, 16, 5);
  ellipse(f.x, f.y, 17, 10, '#d97b2f', '#8a4d16', 2);
  ellipse(f.x + 13, f.y - 5, 8, 6, '#d97b2f', '#8a4d16', 2); // head
  poly([[f.x + 9, f.y - 9], [f.x + 11, f.y - 17], [f.x + 14, f.y - 9]], '#d97b2f', '#8a4d16', 1);
  poly([[f.x + 15, f.y - 9], [f.x + 17, f.y - 17], [f.x + 20, f.y - 9]], '#d97b2f', '#8a4d16', 1);
  ellipse(f.x + 15, f.y - 6, 1.8, 1.8, '#1a1a1a'); // eye
  seg([[f.x - 16, f.y + 2], [f.x - 27, f.y - 5]], '#e8e0d0', 5); // tail tip
  if (f.tamed) {
    // Name tag so the tamed fox reads as a companion, not a bush.
    ctx.font = 'bold 11px Georgia, serif';
    ctx.fillStyle = '#ffd23e';
    ctx.textAlign = 'center';
    ctx.fillText('ASH · FOX', f.x, f.y - 22);
    ctx.textAlign = 'left';
  }
  if (f.mark && f.tamed) {
    // Sparkle trail to the resource the fox found.
    const pulse = 0.6 + Math.sin(visualTime * 5) * 0.4;
    glowAt(f.mark.x, f.mark.y, 22 * pulse, 'rgba(255,210,62,.6)');
    ctx.fillStyle = '#ffd23e';
    ctx.font = 'bold 16px Georgia, serif';
    ctx.fillText('✦', f.mark.x - 6, f.mark.y - 14);
  }
}

function drawWolf(w) {
  shadowAt(w.x, w.y + 10, 20, 7);
  const body = w.state === 'chase' ? '#33302e' : '#2b2f33';
  ellipse(w.x, w.y, 20, 12, body, '#14161a', 2);
  ellipse(w.x + 17, w.y - 6, 9, 7, body, '#14161a', 2); // head
  poly([[w.x + 11, w.y - 12], [w.x + 13, w.y - 20], [w.x + 17, w.y - 12]], body, '#14161a', 1);
  poly([[w.x + 17, w.y - 12], [w.x + 19, w.y - 20], [w.x + 22, w.y - 12]], body, '#14161a', 1);
  seg([[w.x - 18, w.y + 4], [w.x - 28, w.y - 2]], body, 6); // tail
  // Ember eyes — the tell in the dark.
  glowAt(w.x + 20, w.y - 7, 12, 'rgba(255,90,20,.9)');
  ellipse(w.x + 20, w.y - 7, 3, 3, '#ffcf3e');
  ellipse(w.x + 14, w.y - 7, 2, 2, '#ffcf3e');
  // Health bar always on: a fresh wolf must show damage feedback too.
  // maxHp scales with the night; fall back to 30 for staged wolves.
  const maxHp = w.maxHp || 30;
  ctx.fillStyle = '#20262a';
  ctx.fillRect(w.x - 16, w.y - 26, 32, 5);
  ctx.fillStyle = '#e5484d';
  ctx.fillRect(w.x - 16, w.y - 26, 32 * (w.hp / maxHp), 5);
}

function drawPlayer(p) {
  shadowAt(p.x, p.y + 14, 22, 7);
  const fx = Math.cos(p.face), fy = Math.sin(p.face);
  // Cloak — drawn ~1.3x larger so the player reads at contact-sheet scale.
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, 19, 22, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#1f4d4a';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ff7a2f';
  ctx.stroke();
  // Hood + shadowed face.
  ellipse(p.x + fx * 4, p.y - 12, 11, 10, '#173836', '#0e2422', 2);
  ellipse(p.x + fx * 7, p.y - 12, 4.5, 4, '#f2c9a0');
  // Tool in hand.
  const hx = p.x + fx * 22, hy = p.y + fy * 22;
  if (p.tool === 'spear') seg([[p.x, p.y], [hx, hy]], '#7a5f33', 4);
  else if (p.tool === 'axe' || p.tool === 'emberAxe') {
    seg([[p.x, p.y], [hx, hy]], '#7a5f33', 4);
    ellipse(hx, hy, 6, 5, p.tool === 'emberAxe' ? '#ff7a2f' : '#9aa0a2', '#3c4142', 2);
  }
  if (p.tool === 'spear') {
    poly([[hx, hy], [hx + fx * 10 - fy * 4, hy + fy * 10 + fx * 4], [hx + fx * 10 + fy * 4, hy + fy * 10 - fx * 4]], '#c8ccd0', '#5a5f60', 1);
  }
  // Torch flame in the off hand.
  if (p.hasTorch) {
    glowAt(p.x - fx * 16, p.y - fy * 16, 26, 'rgba(255,150,50,.5)');
    flame(p.x - fx * 16, p.y - fy * 16 - 4, 0.55, visualTime + 2);
  }
  // Attack swoosh right after a swing.
  if (p.attackCd > 0.28) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 52, p.face - 0.7, p.face + 0.7);
    ctx.strokeStyle = 'rgba(255,210,62,.8)';
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  // Gather progress ring over the target node.
  if (p.gatherTarget) {
    let node = null;
    for (const list of ['trees', 'rocks', 'shrubs', 'berries', 'embers', 'fishSpots', 'drops']) {
      node = state.world[list].find((n) => n.id === p.gatherTarget);
      if (node) break;
    }
    if (node) {
      const speed = p.tool === 'emberAxe' ? 2.2 : p.tool === 'axe' ? 1.6 : 1;
      const period = node.id.startsWith('fish') ? 1.2 : 0.9 / speed;
      const prog = 1 - clamp(p.gatherCd / period, 0, 1);
      ctx.beginPath();
      ctx.arc(node.x, node.y - 24, 12, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
      ctx.strokeStyle = '#ffd23e';
      ctx.lineWidth = 4;
      ctx.stroke();
    }
  }
}

function drawBoat() {
  // Rescue boat on the south-east water, only while the pyre burns.
  if (!state.structures.pyreLit) return;
  const x = 1440, y = 840;
  const bob = Math.sin(visualTime * 1.4) * 3;
  ctx.save();
  ctx.translate(x, y + bob);
  ctx.scale(1.4, 1.4);
  // Wake + glow so the boat reads even under the win overlay.
  glowAt(35, 8, 60, 'rgba(255,210,90,.35)');
  poly([[0, 0], [70, 0], [58, 16], [12, 16]], '#7a4a26', '#3c2412', 3);
  seg([[35, 0], [35, -46]], '#3c2412', 4);
  poly([[35, -46], [35, -8], [62, -8]], '#f2ead8', '#8a7a58', 2);
  ctx.fillStyle = '#ffd23e';
  ctx.font = 'bold 13px Georgia, serif';
  ctx.fillText('RESCUE', 8, -52);
  ctx.restore();
}

function drawParticles() {
  // Ash motes drifting down; denser and faster in a storm.
  const n = state.weather.storm ? 220 : 70;
  for (let i = 0; i < n; i++) {
    const speed = state.weather.storm ? 90 : 22;
    const x = (hash(i * 3 + 1) * 1700 + visualTime * 12) % 1700 - 50 + camera.x;
    const y = (hash(i * 3 + 2) * 1100 + visualTime * speed) % 1100 - 50 + camera.y;
    ctx.fillStyle = state.weather.storm ? 'rgba(200,190,175,.5)' : 'rgba(220,210,195,.28)';
    ctx.fillRect(x, y, 2, 2);
  }
  // Fireflies at night.
  if (state.phase === 'night') {
    for (let i = 0; i < 24; i++) {
      const x = camera.x + hash(i * 5 + 1) * W + Math.sin(visualTime * 0.7 + i) * 20;
      const y = camera.y + hash(i * 5 + 2) * H + Math.cos(visualTime * 0.9 + i * 2) * 14;
      glowAt(x, y, 7, 'rgba(190,255,120,.5)');
    }
  }
  // Ember sparks rising from fires and lava.
  const fires = [];
  if (state.structures.campfire) fires.push(state.structures.campfire);
  if (state.structures.pyreLit && state.structures.pyre) fires.push(state.structures.pyre);
  for (const f of fires) {
    for (let i = 0; i < 8; i++) {
      const t = (visualTime * 0.7 + hash(i * 11 + f.x)) % 1;
      const x = f.x + Math.sin(i * 2.4 + visualTime) * 10;
      const y = f.y - t * 46;
      ctx.fillStyle = `rgba(255,${140 + Math.floor(t * 60)},40,${1 - t})`;
      ctx.fillRect(x, y, 2.5, 2.5);
    }
  }
}

function drawRockfalls() {
  for (const z of state.weather.rockfalls) {
    const remain = Math.max(0, z.impactAt - state.elapsed);
    const pulse = 0.5 + Math.sin(visualTime * 10) * 0.3;
    ctx.beginPath();
    ctx.arc(z.x, z.y, z.r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(229,72,77,${0.16 * pulse + 0.08})`;
    ctx.fill();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = '#e5484d';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(z.x, z.y, z.r * clamp(remain / 1.1, 0, 1), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(229,72,77,.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

/** Node labels + the gather prompt: a new player must never guess what a
 *  blob is, or that E harvests it. Drawn in world space, after the player. */
function drawNodeHints() {
  const p = state.player;
  const kinds = [
    ['trees', 'Palm · wood'], ['rocks', 'Basalt · stone'], ['shrubs', 'Ember shrub · fiber'],
    ['berries', 'Ashberry bush'], ['embers', 'Ember shard'], ['fishSpots', 'Fishing spot'],
    ['drops', 'Dropped supplies'],
  ];
  let best = null, bd = 95;
  for (const [list, label] of kinds) {
    for (const n of state.world[list]) {
      if ('hp' in n && n.hp <= 0) continue;
      if (list === 'drops' && !Object.keys(n.items).length) continue;
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      if (d < bd) { bd = d; best = { n, label }; }
    }
  }
  if (!best) return;
  const { n, label } = best;
  ctx.font = 'bold 12px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(8,14,16,.75)';
  const w = ctx.measureText(label).width + 12;
  ctx.fillRect(n.x - w / 2, n.y - 52, w, 18);
  ctx.fillStyle = '#ffd23e';
  ctx.fillText(label, n.x, n.y - 39);
  ctx.textAlign = 'left';
  if (bd <= 46) {
    // In gather range: show the key above the node label, never stacked
    // on the player sprite.
    ctx.font = 'bold 13px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    ctx.fillText('E — Gather', n.x, n.y - 70);
    ctx.textAlign = 'left';
  }
}

/** Ember glints punch through the night darkness, so shards are findable
 *  in a storm. Drawn after the lighting pass, in world space. */
function drawEmberGlints() {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const e of state.world.embers) {
    if (e.hp <= 0) continue;
    const pulse = 0.7 + Math.sin(visualTime * 4 + e.x) * 0.3;
    glowAt(e.x, e.y, 20 * pulse, 'rgba(255,150,50,.7)');
    ctx.fillStyle = '#ffd23e';
    ctx.fillRect(e.x - 2, e.y - 2, 4, 4);
  }
  ctx.restore();
}

function drawLighting() {
  const night = state.phase === 'night';
  if (!night && !state.weather.storm) {
    // Golden dusk wash over daylight.
    ctx.fillStyle = 'rgba(255,120,40,0.05)';
    ctx.fillRect(camera.x, camera.y, W, H);
    return;
  }
  // Darkness with holes punched at every light.
  lightCtx.clearRect(0, 0, W, H);
  lightCtx.globalCompositeOperation = 'source-over';
  lightCtx.fillStyle = state.weather.storm ? 'rgba(24,26,30,0.86)' : 'rgba(6,18,26,0.82)';
  lightCtx.fillRect(0, 0, W, H);
  lightCtx.globalCompositeOperation = 'destination-out';
  const hole = (wx, wy, r) => {
    const g = lightCtx.createRadialGradient(wx - camera.x, wy - camera.y, 0, wx - camera.x, wy - camera.y, r);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.7, 'rgba(0,0,0,.85)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    lightCtx.fillStyle = g;
    lightCtx.beginPath();
    lightCtx.arc(wx - camera.x, wy - camera.y, r, 0, Math.PI * 2);
    lightCtx.fill();
  };
  const vis = state.weather.storm ? 140 : state.player.lightRadius;
  hole(state.player.x, state.player.y, vis);
  if (state.structures.campfire) hole(state.structures.campfire.x, state.structures.campfire.y, 260);
  if (state.structures.pyreLit && state.structures.pyre) hole(state.structures.pyre.x, state.structures.pyre.y, 420);
  for (const c of state.world.lava) {
    hole((c.x1 + c.x2) / 2, (c.y1 + c.y2) / 2, 70);
  }
  ctx.drawImage(lightCanvas, camera.x, camera.y);
}

function render() {
  // Camera follows the player, clamped to the island.
  const shake = state.weather.tremor ? Math.sin(visualTime * 42) * 4 : 0;
  camera.x = clamp(state.player.x - W / 2 + shake, 0, WORLD_W - W);
  camera.y = clamp(state.player.y - H / 2 + shake, 0, WORLD_H - H);
  ctx.save();
  ctx.translate(-camera.x, -camera.y);
  drawGround();
  for (const f of state.world.fishSpots) drawFishSpot(f);
  for (const d of state.world.drops) drawDrop(d);
  for (const t of state.world.trees) if (t.hp > 0) drawTree(t);
  for (const r of state.world.rocks) if (r.hp > 0) drawRock(r);
  for (const s of state.world.shrubs) if (s.hp > 0) drawShrub(s);
  for (const b of state.world.berries) if (b.hp > 0) drawBerry(b);
  for (const e of state.world.embers) if (e.hp > 0) drawEmberNode(e);
  if (state.structures.shelter) drawShelter(state.structures.shelter);
  if (state.structures.pyre) drawPyre(state.structures.pyre, state.structures.pyreStage, state.structures.pyreLit);
  if (state.structures.campfire) drawCampfire(state.structures.campfire);
  drawRockfalls();
  drawFox(state.fox);
  for (const w of state.wolves) drawWolf(w);
  drawPlayer(state.player);
  drawNodeHints();
  drawBoat();
  drawParticles();
  drawLighting();
  drawEmberGlints();
  // Vignette.
  const vg = ctx.createRadialGradient(
    camera.x + W / 2, camera.y + H / 2, H * 0.42,
    camera.x + W / 2, camera.y + H / 2, H * 0.85);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.32)');
  ctx.fillStyle = vg;
  ctx.fillRect(camera.x, camera.y, W, H);
  ctx.restore();
  // Storm veil on top of everything.
  if (state.weather.storm) {
    ctx.fillStyle = 'rgba(120,115,105,0.10)';
    ctx.fillRect(0, 0, W, H);
  }
}

// ---------- main loop ----------

function frame(now) {
  requestAnimationFrame(frame);
  // Clamp dt at zero: the first rAF timestamp can predate the module's own
  // performance.now() (a frame already in flight), which made visualTime
  // — and the outcome clock built on it — go negative.
  const dt = Math.max(0, Math.min(0.1, (now - lastFrame) / 1000));
  lastFrame = now;
  visualTime += dt;
  if (mode === 'playing' && !paused && !frozen && !sceneWaiting && !state.outcome) {
    acc += dt;
    let guard = 0;
    while (acc >= FIXED_DT && guard++ < 8) {
      const before = lastSnap;
      step(state, readInput(), FIXED_DT);
      acc -= FIXED_DT;
      soundDiff(before);
      if (state.outcome) break;
    }
    if (state.structures.campfire || state.structures.pyreLit) {
      fireTick += dt;
      if (fireTick > 0.4) { fireTick = 0; audio.fire(); }
    }
  }
  if (state.outcome && !outcomePlayed) {
    outcomePlayed = true;
    outcomeAt = visualTime;
    if (state.outcome === 'win') audio.win();
    else audio.lose();
    audio.stormWind(false);
  }
  render();
  uiTimer += dt;
  if (uiTimer > 0.12) { uiTimer = 0; syncUI(); }
}

requestAnimationFrame(frame);
