// Cooldown state machine. Pure functions on a state object — the
// Foundry-coupled persistence (reading/writing actor.flags) lives in
// the dispatch layer.
//
// State shape (the value stored at actor.flags.hoop-effects.cooldowns):
//   {
//     [subscriptionId]: {
//       [cooldownKey]: { messageId, consumedAt }
//     }
//   }
//
// Cooldown keys recognised by phase 1:
//   once-per-turn, once-per-round, once-per-short-rest,
//   once-per-long-rest, once-per-day
//
// `messageId` is the activity-use's chat message ID. A re-fire with the
// same messageId is treated as a reroll, not a fresh use — keeps cooldowns
// from double-consuming when a player rerolls damage from chat.

export const VALID_COOLDOWN_KEYS = Object.freeze([
  "once-per-turn",
  "once-per-round",
  "once-per-short-rest",
  "once-per-long-rest",
  "once-per-day",
]);

export function isValidKey(key) {
  return VALID_COOLDOWN_KEYS.includes(key);
}

export function isAvailable(state, subscriptionId, key, messageId) {
  const entry = state?.[subscriptionId]?.[key];
  if (!entry) return true;
  if (messageId && entry.messageId === messageId) return true;
  return false;
}

export function consume(state, subscriptionId, key, messageId) {
  const next = { ...(state ?? {}) };
  const subEntry = { ...(next[subscriptionId] ?? {}) };
  subEntry[key] = { messageId: messageId ?? null, consumedAt: Date.now() };
  next[subscriptionId] = subEntry;
  return next;
}

export function resetByKey(state, key) {
  if (!state) return {};
  const next = {};
  for (const [subId, entries] of Object.entries(state)) {
    const filtered = {};
    for (const [k, v] of Object.entries(entries)) {
      if (k !== key) filtered[k] = v;
    }
    if (Object.keys(filtered).length > 0) next[subId] = filtered;
  }
  return next;
}

export function resetForKeys(state, keys) {
  return keys.reduce((acc, key) => resetByKey(acc, key), state);
}

// Maps a combat-tracker advance to the cooldown keys that reset.
// RAW "once per turn" (Sneak Attack, Genie's Wrath) resets on EVERY
// turn change — including other combatants' turns (a rogue can Sneak
// Attack on an opportunity attack during an enemy's turn). A round
// advance is also a turn change, and additionally resets once-per-round.
export function keysForCombatAdvance({ advancedTurn, advancedRound }) {
  if (advancedRound) return ["once-per-turn", "once-per-round"];
  if (advancedTurn) return ["once-per-turn"];
  return [];
}

// True if any subscription in the state has an entry under any of the
// given keys — used to skip pointless server writes on combat advance.
export function stateHasAnyKey(state, keys) {
  if (!state) return false;
  return Object.values(state).some(entries =>
    keys.some(k => k in (entries ?? {}))
  );
}

// Maps dnd5e.preCombatRecovery period names to our cooldown keys.
// A long rest also clears short-rest cooldowns; a "day" period clears
// short, long, and day.
export function periodToKeys(period) {
  switch (period) {
    case "turn":  return ["once-per-turn"];
    case "round": return ["once-per-round"];
    case "short": return ["once-per-short-rest"];
    case "long":  return ["once-per-short-rest", "once-per-long-rest"];
    case "day":   return ["once-per-short-rest", "once-per-long-rest", "once-per-day"];
    default:      return [];
  }
}
