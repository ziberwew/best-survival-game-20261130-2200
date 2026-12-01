// ASHEN ISLE — DOM HUD: vitals, day/night clock, objective, inventory,
// craft menu, event log, title/win/lose/pause screens and toasts.
// This module only READS state and calls back into main.js; it never steps
// the simulation itself.

import { RECIPES, ITEM_NAMES, PYRE_STAGES, canCraft, craftReason, countItem } from './crafting.js';

const $ = (id) => document.getElementById(id);

const ITEM_ORDER = [
  'wood', 'stone', 'fiber', 'ember', 'berry', 'rawFish', 'rawMeat',
  'cookedFish', 'cookedMeat', 'bandage', 'axe', 'spear', 'emberAxe',
  'torch', 'emberLantern', 'campfire', 'shelter', 'flare', 'pyreBase', 'pyreFuel',
];
const ITEM_MARKS = {
  wood: 'W', stone: 'S', fiber: 'F', ember: '✦', berry: '●',
  rawFish: '≋', rawMeat: 'M', cookedFish: '≋', cookedMeat: 'M',
  bandage: '+', axe: 'A', spear: '↑', emberAxe: 'A', torch: '♨',
  emberLantern: '◈', campfire: '♨', shelter: '⌂', flare: '✦',
  pyreBase: '△', pyreFuel: 'W',
};
const FOODS = ['cookedMeat', 'cookedFish', 'berry'];

const refs = {};
const recipeViews = new Map();
const slots = [];
const hotbar = [];
let handlers = {};
let lastState = null;
let page = 0;
let logSig = '';
let lastOutcomeKey = '';
let screen = 'title';
let toastN = 0;
let ready = false;

export function initUI(cb = {}) {
  handlers = cb;
  if (ready) return;
  ready = true;
  [
    'hud', 'objective-text', 'objective-detail', 'hint-bar', 'clock-day', 'clock-time',
    'clock-icon', 'clock-dial', 'weather-label', 'inventory-grid',
    'inventory-page', 'inventory-prev', 'inventory-next', 'hotbar',
    'event-log', 'craft-menu', 'craft-grid', 'craft-close', 'craft-toggle',
    'mute-button', 'pause-button', 'title-screen', 'win-screen',
    'lose-screen', 'pause-screen', 'win-stats', 'lose-stats', 'lose-cause',
    'win-copy', 'toasts', 'start-button', 'win-restart', 'lose-restart',
    'resume-button', 'help-button', 'how-to-play',
  ].forEach((id) => { refs[id] = $(id); });

  // 12 inventory slots, built once (2 rows of 6).
  for (let i = 0; i < 12; i++) {
    const slot = document.createElement('div');
    slot.className = 'inventory-slot empty';
    const mark = document.createElement('span'); mark.className = 'item-mark';
    const name = document.createElement('span'); name.className = 'item-name';
    const count = document.createElement('span'); count.className = 'item-count';
    slot.append(mark, name, count);
    refs['inventory-grid'].append(slot);
    slots.push({ slot, mark, name, count });
  }

  // Hotbar: the five context actions with their keys.
  const actions = [
    { key: 'R', name: 'Eat', action: 'eat', item: 'food' },
    { key: 'B', name: 'Bandage', action: 'bandage', item: 'bandage' },
    { key: 'C', name: 'Cook', action: 'cook', item: 'rawFish' },
    { key: 'F', name: 'Place', action: 'place', item: 'campfire' },
    { key: 'L', name: 'Signal', action: 'lightPyre', item: 'flare' },
  ];
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'hotbar-slot'; b.type = 'button';
    const k = document.createElement('kbd'); k.textContent = a.key;
    const label = document.createElement('span'); label.textContent = a.name;
    const count = document.createElement('small');
    b.append(k, label, count);
    b.addEventListener('click', () => handlers.action?.(a.action));
    refs.hotbar.append(b);
    hotbar.push({ ...a, button: b, count });
  }

  // One button per recipe.
  for (const r of RECIPES) {
    const b = document.createElement('button');
    b.className = 'recipe'; b.type = 'button';
    const name = document.createElement('strong'); name.textContent = r.name;
    const desc = document.createElement('span'); desc.className = 'recipe-description'; desc.textContent = r.desc;
    const cost = document.createElement('span'); cost.className = 'recipe-cost';
    const reason = document.createElement('span'); reason.className = 'recipe-reason';
    b.append(name, desc, cost, reason);
    b.addEventListener('click', () => handlers.craft?.(r.id));
    refs['craft-grid'].append(b);
    recipeViews.set(r.id, { button: b, cost, reason });
  }

  refs['start-button'].onclick = () => handlers.start?.();
  refs['win-restart'].onclick = () => handlers.start?.();
  refs['lose-restart'].onclick = () => handlers.start?.();
  refs['resume-button'].onclick = () => handlers.pause?.();
  refs['pause-button'].onclick = () => handlers.pause?.();
  refs['mute-button'].onclick = () => handlers.mute?.();
  refs['craft-toggle'].onclick = () => handlers.toggleCraft?.();
  refs['craft-close'].onclick = () => handlers.toggleCraft?.();
  refs['help-button'].onclick = () => {
    const open = refs['how-to-play'].classList.toggle('expanded');
    refs['help-button'].setAttribute('aria-expanded', String(open));
  };
  refs['inventory-prev'].onclick = () => changePage(-1);
  refs['inventory-next'].onclick = () => changePage(1);
}

function listedItems(state) {
  const known = new Set(ITEM_ORDER);
  const extra = Object.keys(state.player.inv || {}).filter((id) => !known.has(id));
  return [...ITEM_ORDER, ...extra].filter((id) => countItem(state, id) > 0);
}

function changePage(d) {
  if (!lastState) return;
  const pages = Math.max(1, Math.ceil(listedItems(lastState).length / 12));
  page = (page + d + pages) % pages;
  paintInventory(lastState);
}

function paintInventory(state) {
  const items = listedItems(state);
  const pages = Math.max(1, Math.ceil(items.length / 12));
  page = Math.min(page, pages - 1);
  refs['inventory-page'].textContent = `${page + 1} / ${pages}`;
  refs['inventory-prev'].disabled = pages === 1;
  refs['inventory-next'].disabled = pages === 1;
  slots.forEach((v, i) => {
    const id = items[page * 12 + i];
    v.slot.className = `inventory-slot ${id || 'empty'}`;
    v.mark.textContent = id ? ITEM_MARKS[id] || '◇' : '·';
    v.name.textContent = id ? ITEM_NAMES[id] || id : '';
    v.count.textContent = id ? String(countItem(state, id)) : '';
    v.slot.title = id ? `${ITEM_NAMES[id] || id}: ${countItem(state, id)}` : 'Empty inventory slot';
  });
  for (const h of hotbar) {
    let n = countItem(state, h.item);
    if (h.item === 'food') n = FOODS.reduce((s, id) => s + countItem(state, id), 0);
    if (h.action === 'cook') n = countItem(state, 'rawFish') + countItem(state, 'rawMeat');
    if (h.action === 'place') n = countItem(state, 'campfire') + countItem(state, 'shelter') +
      countItem(state, 'pyreBase') + countItem(state, 'pyreFuel') + countItem(state, 'flare');
    h.count.textContent = n ? `×${n}` : '—';
    h.button.disabled = Boolean(state.outcome);
  }
}

/** The current goal, in plain words — the player should never wonder.
 *  When the materials are already held, say so instead of asking for more. */
function objective(state) {
  const s = state.structures;
  if (state.outcome === 'win') return ['The island has answered.', 'Your signal reached the horizon.'];
  if (state.outcome === 'lose') return ['The embers remember.', 'Another survivor may yet find a way.'];
  if (!s.campfire) {
    if (countItem(state, 'campfire')) return ['Place your campfire', 'Find open ground, then press F.'];
    if (canCraft(state, 'campfire')) return ['Craft your campfire', 'You have the materials — press Q.'];
    return ['Build a campfire', 'Gather 5 wood + 3 stone · Open crafting with Q.'];
  }
  if (!s.shelter) {
    if (countItem(state, 'shelter')) return ['Place your shelter', 'Press F, then rest nearby with Z.'];
    if (canCraft(state, 'shelter')) return ['Craft your shelter', 'You have the materials — press Q.'];
    return ['Build a shelter', '8 wood + 4 fiber · Prepare for colder nights.'];
  }
  if (!s.pyreStage) {
    if (countItem(state, 'pyreBase')) return ['Place the Signal Pyre', 'Press F to raise its base.'];
    if (canCraft(state, 'pyreBase')) return ['Craft the Signal Pyre base', 'You have the materials — press Q.'];
    return ['Build the Signal Pyre', '10 wood + 6 stone · Craft its base with Q.'];
  }
  if (s.pyreFuel < 8) {
    if (countItem(state, 'pyreFuel')) return [`Fuel the Signal Pyre · ${s.pyreFuel}/8`, 'Carry it to the pyre and press F.'];
    if (canCraft(state, 'pyreFuel')) return [`Fuel the Signal Pyre · ${s.pyreFuel}/8`, 'You have the wood — press Q to bundle fuel.'];
    return [`Fuel the Signal Pyre · ${s.pyreFuel}/8`, 'Each bundle takes 4 wood · Craft with Q, place with F.'];
  }
  if (s.pyreStage < 3) return ['Fit a signal flare', '1 ember + 1 fiber · Craft with Q, place with F.'];
  if (s.pyreLit) return ['Keep the signal burning', 'Watch the eastern shore.'];
  return ['Light the Signal Pyre on Night 5',
    state.day === 5 && state.phase === 'night'
      ? 'The horizon is listening. Press L.'
      : `Survive until the final night · Day ${state.day} of 5.`];
}

function paintVitals(state) {
  for (const [id, label] of [['hp', 'Health'], ['hunger', 'Hunger'], ['warmth', 'Warmth']]) {
    const v = Math.max(0, Math.min(100, Number(state.player[id]) || 0));
    $(`${id}-bar`).style.width = `${v}%`;
    $(`${id}-value`).textContent = `${Math.ceil(v)} / 100`;
    const box = $(`${id}-vital`);
    box.classList.toggle('critical', v <= 25);
    box.setAttribute('aria-valuenow', String(Math.ceil(v)));
    box.setAttribute('aria-label', `${label}: ${Math.ceil(v)} of 100`);
  }
}

function paintClock(state) {
  const night = state.phase === 'night';
  const t = Math.max(0, Math.min(240, Number(state.time) || 0));
  const left = Math.ceil(Math.max(0, (night ? 240 : 150) - t));
  refs['clock-day'].textContent = `${night ? 'NIGHT' : 'DAY'} ${state.day} / 5`;
  refs['clock-icon'].textContent = night ? '☾' : '☀';
  refs['clock-time'].textContent =
    `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} until ${night ? 'dawn' : 'nightfall'}`;
  const prog = night ? (t - 150) / 90 : t / 150;
  refs['clock-dial'].style.setProperty('--progress', `${Math.max(0, Math.min(1, prog)) * 360}deg`);
  refs['clock-dial'].classList.toggle('night', night);
  refs['weather-label'].textContent = state.weather?.storm
    ? 'ASH STORM' : state.weather?.tremor ? 'GROUND TREMOR' : night ? 'COLD & CLEAR' : 'EMBER DUSK';
}

function paintLog(state) {
  const lines = (state.log || []).slice(-6).filter(Boolean);
  const sig = JSON.stringify(lines);
  if (sig === logSig) return;
  logSig = sig;
  refs['event-log'].replaceChildren();
  for (const text of lines) {
    const li = document.createElement('li');
    li.textContent = text;
    refs['event-log'].append(li);
  }
}

function fillStats(box, state) {
  box.replaceChildren();
  const st = state.stats || {};
  const rows = [
    ['Nights survived', st.nightsSurvived || 0],
    ['Resources gathered', st.gathered || 0],
    ['Items crafted', st.crafted || 0],
    ['Wolves defeated', st.killedWolves || 0],
    ['Meals cooked', st.mealsCooked || 0],
    ['Fox companion', state.fox?.tamed || st.tamedFox ? 'Tamed' : 'Not tamed'],
  ];
  for (const [label, value] of rows) {
    const pair = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = String(value);
    pair.append(dt, dd);
    box.append(pair);
  }
}

export function updateUI(state, opts = {}) {
  if (!ready) return;
  lastState = state;
  paintVitals(state);
  paintClock(state);
  paintInventory(state);
  paintLog(state);
  const [goal, detail] = objective(state);
  refs['objective-text'].textContent = goal;
  refs['objective-detail'].textContent = detail;
  refs['objective-detail'].title = PYRE_STAGES[Math.min(3, state.structures.pyreStage || 0)];
  // First-day key hints; the title screen already teaches the full list.
  refs['hint-bar'].hidden = !(state.day === 1 && !state.outcome);
  for (const r of RECIPES) {
    const v = recipeViews.get(r.id);
    const reason = craftReason(state, r.id);
    v.button.disabled = !canCraft(state, r.id);
    v.cost.textContent = Object.entries(r.cost)
      .map(([id, n]) => `${ITEM_NAMES[id]} ${countItem(state, id)}/${n}`).join(' · ');
    v.reason.textContent = reason || 'Ready to craft';
    v.button.title = reason || r.desc;
  }
  refs['mute-button'].textContent = opts.muted ? 'SOUND OFF · M' : 'SOUND ON · M';
  refs['mute-button'].setAttribute('aria-pressed', String(Boolean(opts.muted)));
  refs['pause-button'].textContent = opts.paused ? 'RESUME · P' : 'PAUSE · P';

  const key = `${state.seed}:${state.outcome || ''}`;
  if (key !== lastOutcomeKey) {
    lastOutcomeKey = key;
    if (state.outcome) {
      fillStats(refs[`${state.outcome}-stats`], state);
      if (state.outcome === 'lose') {
        // Name the real killer: the sim records a stable key in deathCauseKey.
        const key = state.deathCauseKey || 'exposure';
        refs['lose-cause'].textContent = {
          wolf: 'An ember wolf found you in the dark.',
          rockfall: 'The volcano dropped its stones on you.',
          lava: 'A lava crack burned through your boots.',
          food: 'Raw food is a gamble the island won.',
          exposure: state.player.hunger <= 0
            ? 'Hunger finally silenced your footsteps.'
            : "The island's cold reached the last of your embers.",
        }[key] || 'The wild took its toll. Your fire has gone quiet.';
      } else {
        refs['win-copy'].textContent =
          'On the fifth night, your fire pierced the ash. A distant sail turned toward the glow. You leave the island with the dawn.';
      }
    }
  }
}

export function setCraftOpen(open) {
  refs['craft-menu'].hidden = !open;
  refs['craft-toggle'].setAttribute('aria-expanded', String(open));
  if (open) refs['craft-close'].focus({ preventScroll: true });
}

export function showScreen(name = null) {
  screen = name;
  for (const n of ['title', 'win', 'lose', 'pause']) {
    refs[`${n}-screen`].hidden = screen !== n;
  }
  // A full-screen overlay owns the frame: hide the HUD behind it instead of
  // dimming it (dimmed HUD text ghosted through the overlay).
  refs.hud.hidden = Boolean(screen);
  if (screen) {
    const focusId = { title: 'start-button', win: 'win-restart', lose: 'lose-restart', pause: 'resume-button' }[screen];
    refs[focusId]?.focus({ preventScroll: true });
  }
}

export function toast(msg, kind = 'info') {
  if (!ready) return;
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  node.textContent = msg;
  refs.toasts.append(node);
  while (refs.toasts.children.length > 3) refs.toasts.firstElementChild.remove();
  window.setTimeout(() => node.remove(), 3400);
}

export function resetUI() {
  page = 0;
  logSig = '';
  lastOutcomeKey = '';
  refs.toasts.replaceChildren();
  setCraftOpen(false);
}
