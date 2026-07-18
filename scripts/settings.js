// Settings registration. Decoupled from main.js so phase-2 UI surfaces
// can register their own settings via `registerAll({ ... })` injection
// without touching this file's defaults.

// v0.4.1: module renamed from "hoop-effects" to "luxurious-hoops"
// (branding alignment with luxurious-summons). MODULE_ID drives the
// install path, the flag scope on actors, setting scopes, and the rule
// fetch path — flags written under the old id are orphaned (no deployed
// worlds existed at rename time). Internal namespaces (CSS .hoop-*,
// HOOP_EFFECTS i18n keys, app element ids) deliberately kept.
export const MODULE_ID = "luxurious-hoops";

export const SETTING_KEYS = {
  // World scope — GM-managed rule library + global subscriptions
  LIBRARY: "library",
  WORLD_SUBSCRIPTIONS: "worldSubscriptions",
  // Client scope — per-user preferences
  DEBUG_LOG: "debugLog",
};

export const KEYBINDING_KEYS = {
  // Reserved for phase 2 overview-dialog hotkey
};

export function registerAll() {
  // Rule library: { [ruleId]: ruleObject }. Built-in rules load at
  // module init from scripts/rules/*.json; GM-authored or imported
  // rules merge in on top.
  game.settings.register(MODULE_ID, SETTING_KEYS.LIBRARY, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
  });

  // World-scoped subscriptions — rules that apply to every actor
  // regardless of per-actor subscription state. Rare; mostly used for
  // GM-authored table rules like "round 1 of combat grants advantage".
  game.settings.register(MODULE_ID, SETTING_KEYS.WORLD_SUBSCRIPTIONS, {
    scope: "world",
    config: false,
    type: Array,
    default: [],
  });

  // Client-scoped: verbose debug logging on/off. On by default during
  // phase 1 so user can paste a console trail when something doesn't
  // fire. Will flip to off before v1.
  game.settings.register(MODULE_ID, SETTING_KEYS.DEBUG_LOG, {
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    name: "HOOP_EFFECTS.Settings.DebugLog.Name",
    hint: "HOOP_EFFECTS.Settings.DebugLog.Hint",
  });
}
