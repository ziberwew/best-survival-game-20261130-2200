// ASHEN ISLE — crafting metadata + read-only checks for the UI.
// Single source of truth for RULES stays in sim.js (CRAFT_COSTS): the UI
// never applies a recipe itself — it calls step(state, {craft: id}, 0) and
// the simulation decides. These helpers only explain, before the click,
// whether the sim would accept it and why not.

import { CRAFT_COSTS } from './sim.js';

export const PYRE_STAGES = Object.freeze([
  'Unbuilt — assemble a base with 10 wood and 6 stone.',
  'Base built — add eight bundles of fuel, each costing 4 wood.',
  'Fueled — fit a flare, then light the Signal Pyre on Night 5.',
  'Signal burning — rescue is coming.',
]);

export const ITEM_NAMES = Object.freeze({
  wood: 'Wood', stone: 'Stone', fiber: 'Fiber', ember: 'Ember',
  berry: 'Berries', rawFish: 'Raw fish', rawMeat: 'Raw meat',
  cookedFish: 'Cooked fish', cookedMeat: 'Cooked meat',
  axe: 'Axe', torch: 'Torch', campfire: 'Campfire', shelter: 'Shelter',
  spear: 'Spear', emberAxe: 'Ember axe', bandage: 'Bandage',
  emberLantern: 'Ember lantern', pyreBase: 'Pyre base',
  pyreFuel: 'Pyre fuel', flare: 'Flare',
});

export const RECIPES = Object.freeze([
  { id: 'axe', name: 'Basalt axe', desc: 'Chop palms 1.6× faster. Your first tool.', cost: CRAFT_COSTS.axe },
  { id: 'emberAxe', name: 'Ember axe', desc: 'Chop 2.2× faster, hits like a spear.', cost: CRAFT_COSTS.emberAxe },
  { id: 'spear', name: 'Ember spear', desc: 'Long reach (64px) and 12 damage vs wolves.', cost: CRAFT_COSTS.spear },
  { id: 'torch', name: 'Pitch torch', desc: 'Carry light into the dark; halves the night cold. Burns out after one long night.', cost: CRAFT_COSTS.torch },
  { id: 'emberLantern', name: 'Ember lantern', desc: 'Light radius ×1.6 for the longest nights.', cost: CRAFT_COSTS.emberLantern },
  { id: 'campfire', name: 'Campfire', desc: 'Craft, then place with F. Warmth + cooking.', cost: CRAFT_COSTS.campfire },
  { id: 'shelter', name: 'Ashwood shelter', desc: 'Craft, then place with F. Sleep (Z) to skip the night.', cost: CRAFT_COSTS.shelter },
  { id: 'cookedFish', name: 'Roasted fish', desc: '+30 hunger. Needs a campfire nearby.', cost: CRAFT_COSTS.cookedFish, needsCampfire: true },
  { id: 'cookedMeat', name: 'Roasted meat', desc: '+38 hunger. Needs a campfire nearby.', cost: CRAFT_COSTS.cookedMeat, needsCampfire: true },
  { id: 'bandage', name: 'Fiber bandage', desc: '+25 health. Use with B.', cost: CRAFT_COSTS.bandage },
  { id: 'pyreBase', name: 'Signal pyre · base', desc: 'Stage 1 of the rescue signal. 10 wood + 6 stone.', cost: CRAFT_COSTS.pyreBase },
  { id: 'pyreFuel', name: 'Signal pyre · fuel', desc: 'One of 8 bundles. Craft, then place (F) at the pyre.', cost: CRAFT_COSTS.pyreFuel },
  { id: 'flare', name: 'Signal flare', desc: 'Stage 3. Fit it at a fully fueled pyre.', cost: CRAFT_COSTS.flare },
]);

export function countItem(state, id) {
  const n = Number(state?.player?.inv?.[id] ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

function nearCampfire(state) {
  const c = state.structures?.campfire;
  if (!c) return false;
  return Math.hypot(state.player.x - c.x, state.player.y - c.y) <= 110;
}

/** Why the sim would refuse this recipe now ('' = it would accept). */
export function craftReason(state, id) {
  const recipe = RECIPES.find((r) => r.id === id);
  if (!recipe) return 'Unknown recipe.';
  if (!state?.player || state.outcome) return 'This expedition has ended.';
  if (recipe.needsCampfire && !nearCampfire(state)) return 'Build a campfire first, then cook beside it.';
  if (id === 'torch' && state.player.hasTorch) return 'You already carry a burning torch.';
  if (id === 'emberLantern' && state.player.hasLantern) return 'You already carry an ember lantern.';
  if ((id === 'campfire' || id === 'shelter') && state.structures[id]) return 'Already placed.';
  if ((id === 'campfire' || id === 'shelter') && countItem(state, id) > 0) return 'Already crafted — place it with F.';
  if ((id === 'axe' || id === 'spear' || id === 'emberAxe') && state.player.tool === id) return 'Already equipped.';
  if (id === 'pyreBase' && state.structures.pyreStage > 0) return 'The signal base is already built.';
  if (id === 'pyreFuel') {
    if (!state.structures.pyreStage) return 'Build the signal base first.';
    if (state.structures.pyreLit) return 'The signal is already burning.';
    if (state.structures.pyreFuel >= 8) return 'All eight fuel bundles are ready.';
  }
  if (id === 'flare' && state.structures.pyreStage === 3) return 'The flare is already fitted.';
  const missing = Object.entries(recipe.cost)
    .filter(([item, n]) => countItem(state, item) < n)
    .map(([item, n]) => `${n - countItem(state, item)} ${ITEM_NAMES[item].toLowerCase()}`);
  return missing.length ? `Need ${missing.join(', ')}.` : '';
}

export function canCraft(state, id) {
  return craftReason(state, id) === '';
}
