// Hook registration + rule dispatch.
//
// One Foundry hook handler per unique `on.hook` in the active library;
// each handler runs the match-and-do pipeline for rules subscribed to
// that hook.
//
// Per-hook context builders (CONTEXT_BUILDERS, below) own the arg-shape
// knowledge for each Foundry hook — they translate Foundry's call
// signature into a normalised ctx object the engine consumes. Adding
// support for a new hook is a new entry in CONTEXT_BUILDERS plus the
// rule JSON.
//
// Foundry-coupled. The pure-logic engine modules (match, effects,
// cooldowns, parameters, rule-loader) carry their own unit tests; this
// module is verified live in Foundry per the spec verification plan.

import { log, warn } from "../logger.js";
import { evaluate } from "./match.js";
import { applyPipeline } from "./effects.js";
import { indexByHook } from "./rule-loader.js";
import { resetForKeys, periodToKeys, consume as consumeCooldown } from "./cooldowns.js";
import { MODULE_ID } from "../settings.js";
import { renderLedgerListHTML } from "../storage/effect-labels.js";

let _library = {};
let _hookIndex = {};

export function installDispatch(library) {
  _library = library ?? {};
  _hookIndex = indexByHook(_library);

  log("dispatch.install", {
    ruleCount: Object.keys(_library).length,
    hooks: Object.keys(_hookIndex),
  });

  for (const hookName of Object.keys(_hookIndex)) {
    Hooks.on(hookName, (...hookArgs) => {
      try {
        return dispatchHook(hookName, hookArgs);
      } catch (e) {
        warn(`dispatch:${hookName}`, e);
      }
    });
  }

  installResetListeners();
}

// ---- Per-hook context builders ----------------------------------------
//
// Each builder receives (hookArgs, baseCtx) and returns a context
// object enriched with hook-specific fields. baseCtx carries (rule,
// subscription, cooldownState). Unknown hooks fall through to baseCtx
// + { hookArgs }.

const CONTEXT_BUILDERS = {
  "dnd5e.preRollAttack": (args, base) => {
    const [config, dialog] = args;
    const activity = config?.subject ?? config?.activity;
    const actor = activity?.actor ?? config?.subject?.actor ?? config?.actor;
    const item = activity?.item;
    return {
      ...base,
      actor,
      activity,
      weapon: item?.type === "weapon" ? item : null,
      config,
      dialog,
      messageId: null,         // attack hasn't produced a message yet
      attackResult: "pending",
    };
  },

  "dnd5e.preRollDamage": (args, base) => {
    const [config] = args;
    const activity = config?.subject ?? config?.activity;
    const actor = activity?.actor ?? config?.subject?.actor ?? config?.actor;
    const item = activity?.item;
    const spellLevel = config?.spell?.level
      ?? activity?.spell?.level
      ?? item?.system?.level;

    // attackResult is "hit" ONLY for attack-roll-based activities. For
    // save-based spells (Fireball) or auto-hit damage (Magic Missile),
    // there is no attack roll outcome — leave attackResult null so the
    // `attack-hit` trigger correctly rejects them.
    const activityType = activity?.type
      ?? activity?.constructor?.metadata?.type;
    const actionType = activity?.actionType;
    const isAttackBased = activityType === "attack"
      || ["mwak", "rwak", "msak", "rsak"].includes(actionType);

    return {
      ...base,
      actor,
      activity,
      weapon: item?.type === "weapon" ? item : null,
      config,
      spellLevel,
      messageId: config?.messageId ?? config?.message?.id ?? null,
      attackResult: isAttackBased ? "hit" : null,
    };
  },

  "dnd5e.rollDamage": (args, base) => {
    const [rolls, data] = args;
    const activity = data?.subject;
    const actor = activity?.actor;
    const item = activity?.item;
    return {
      ...base,
      actor,
      activity,
      weapon: item?.type === "weapon" ? item : null,
      rolls: Array.isArray(rolls) ? rolls : (rolls ? [rolls] : []),
      messageId: data?.messageId ?? data?.message?.id ?? null,
      attackResult: "hit",
    };
  },
};

function buildContextForHook(hookName, hookArgs, baseCtx) {
  const builder = CONTEXT_BUILDERS[hookName];
  if (!builder) return { ...baseCtx, hookArgs };
  return builder(hookArgs, baseCtx);
}

// ---- Subscription + cooldown plumbing ---------------------------------

function getSubscriptionsOnActor(actor, ruleId) {
  const all = actor?.flags?.[MODULE_ID]?.subscriptions ?? [];
  return all.filter(s => s?.ruleId === ruleId && s?.enabled !== false);
}

function getCooldownState(actor) {
  return actor?.flags?.[MODULE_ID]?.cooldowns ?? {};
}

async function applyHookSideEffects(actor, sideEffects) {
  if (!sideEffects?.length || !actor) return;
  const cooldownSets = sideEffects.filter(s => s?.kind === "set-cooldown");
  if (cooldownSets.length === 0) return;

  let state = getCooldownState(actor);
  for (const s of cooldownSets) {
    state = consumeCooldown(state, s.subscriptionId, s.key, s.messageId);
  }
  try {
    await actor.setFlag(MODULE_ID, "cooldowns", state);
  } catch (e) {
    warn("applyHookSideEffects:setFlag", e);
  }
}

// ---- Dispatch loop ----------------------------------------------------

function dispatchHook(hookName, hookArgs) {
  const ruleIds = _hookIndex[hookName];
  if (!ruleIds || ruleIds.length === 0) return;

  // Entry log so "did the hook even fire" is unambiguous in console.
  log("dispatchHook.fire", { hook: hookName, ruleIdCount: ruleIds.length, ruleIds });

  for (const ruleId of ruleIds) {
    const rule = _library[ruleId];
    if (!rule) continue;
    try {
      runRule(rule, hookName, hookArgs);
    } catch (e) {
      warn(`runRule:${ruleId}`, e);
    }
  }
}

function runRule(rule, hookName, hookArgs) {
  // Resolve the affected actor with a probe context — every per-hook
  // builder puts `actor` in the same field.
  const probeCtx = buildContextForHook(hookName, hookArgs, {
    rule, subscription: null, cooldownState: {},
  });
  const actor = probeCtx.actor;
  if (!actor) {
    log("runRule.no-actor", {
      hook: hookName,
      ruleId: rule.id,
      hookArgsShape: hookArgs?.map?.(a => a?.constructor?.name ?? typeof a),
    });
    return;
  }

  const subscriptions = getSubscriptionsOnActor(actor, rule.id);
  if (subscriptions.length === 0) {
    log("runRule.no-subscription", {
      hook: hookName,
      ruleId: rule.id,
      actor: actor.name,
      actorId: actor.id,
    });
    return;
  }

  const cooldownState = getCooldownState(actor);

  log("runRule.dispatch", {
    hook: hookName,
    ruleId: rule.id,
    actor: actor.name,
    subscriptionCount: subscriptions.length,
  });

  const dispatchSideEffects = [];
  for (const subscription of subscriptions) {
    const ctx = buildContextForHook(hookName, hookArgs, {
      rule, subscription, cooldownState,
    });
    const matchResult = evaluateWithDetail(rule.match, ctx);
    log("runRule.eval", {
      hook: hookName,
      ruleId: rule.id,
      subscriptionId: subscription.subscriptionId,
      matched: matchResult.matched,
      firstFailedAt: matchResult.firstFailedAt,
      contextProbe: {
        hasActor: !!ctx.actor,
        hasActivity: !!ctx.activity,
        activityType: ctx.activity?.constructor?.name,
        hasWeapon: !!ctx.weapon,
        weaponProperties: ctx.weapon?.system?.properties,
        attackResult: ctx.attackResult,
        spellLevel: ctx.spellLevel,
      },
    });
    if (!matchResult.matched) continue;

    const partial = applyPipeline(rule.do, ctx);
    log("runRule.applied", {
      hook: hookName,
      ruleId: rule.id,
      subscriptionId: subscription.subscriptionId,
      dispatchCount: partial.dispatch.length,
      ledgerCount: partial.ledger.length,
      ledger: partial.ledger,
    });

    postFiredCard(rule, subscription, actor, partial.ledger);
    dispatchSideEffects.push(...partial.dispatch);
  }

  if (dispatchSideEffects.length > 0) {
    applyHookSideEffects(actor, dispatchSideEffects).catch(e =>
      warn(`applyHookSideEffects:${rule.id}`, e)
    );
  }
}

// Like evaluate() but reports WHICH match entry failed first. Pure
// diagnostic helper. Returns { matched: bool, firstFailedAt: index|null }.
function evaluateWithDetail(matchList, ctx) {
  if (!Array.isArray(matchList)) return { matched: false, firstFailedAt: -1 };
  for (let i = 0; i < matchList.length; i++) {
    if (!evaluate([matchList[i]], ctx)) {
      return { matched: false, firstFailedAt: i };
    }
  }
  return { matched: true, firstFailedAt: null };
}

// ---- Cooldown reset listeners (single-writer GM client) ---------------

function installResetListeners() {
  // Reset is idempotent (clearing twice converges to empty state), so we
  // no longer gate writes to GM-only. Any client whose actor advanced is
  // free to write the reset; setFlag will silently no-op if the client
  // lacks owner permission on the actor. This lets a player testing
  // their own character out-of-combat trigger resets correctly (the
  // GM-only gate previously locked v0.1.4 users into stuck cooldowns
  // during solo-player testing).
  Hooks.on("updateCombat", async (combat, changes) => {
    const advancedRound =
      typeof changes?.round === "number" &&
      changes.round > (combat.previous?.round ?? -1);
    const advancedTurn =
      typeof changes?.turn === "number" &&
      changes.turn > (combat.previous?.turn ?? -1);
    if (!advancedRound && !advancedTurn) return;
    const actor = combat.combatant?.actor;
    if (!actor) return;
    if (!actor.testUserPermission?.(game.user, "OWNER")) return;
    try {
      await resetActorCooldowns(actor, ["once-per-turn"]);
    } catch (e) {
      warn("resetActorCooldowns:turn", e);
    }
  });

  Hooks.on("dnd5e.preCombatRecovery", async (combatant, periods) => {
    const actor = combatant?.actor;
    if (!actor) return;
    if (!actor.testUserPermission?.(game.user, "OWNER")) return;
    const keys = (periods ?? []).flatMap(periodToKeys);
    if (keys.length === 0) return;
    try {
      await resetActorCooldowns(actor, keys);
    } catch (e) {
      warn("resetActorCooldowns:rest", e);
    }
  });
}

// Public: programmatic / UI-triggered cooldown clear for a single
// actor. Used by the OverviewApp "Reset cooldowns" button so testing
// out-of-combat doesn't require console commands.
export async function clearAllCooldownsForActor(actor) {
  if (!actor) return;
  if (!actor.testUserPermission?.(game.user, "OWNER")) {
    warn("clearAllCooldownsForActor: no permission", { actor: actor.name });
    return;
  }
  try {
    await actor.setFlag(MODULE_ID, "cooldowns", {});
    log("cooldown.cleared-all", { actor: actor.name });
  } catch (e) {
    warn("clearAllCooldownsForActor", e);
  }
}

async function resetActorCooldowns(actor, keys) {
  const current = actor.getFlag?.(MODULE_ID, "cooldowns") ?? {};
  const next = resetForKeys(current, keys);
  await actor.setFlag(MODULE_ID, "cooldowns", next);
  log("cooldown.reset", { actor: actor.name, keys });
}

// ---- Chat-card on rule fire -------------------------------------------
//
// Posts a small chat message describing what fired and its concrete
// numeric side-effects. Persistent (unlike the previous toast) and
// public so all clients see effects firing at the table.

async function postFiredCard(rule, subscription, actor, ledger) {
  const html = renderLedgerListHTML(ledger);
  if (!html) return;  // all-suppressed ledger -> no card (e.g. cooldown-only rules)

  const displayName = renderDisplayNameLocal(rule, subscription?.parameters);
  const heading = game.i18n?.format
    ? game.i18n.format("HOOP_EFFECTS.Fired.CardHeading", { rule: displayName })
    : `Hoop Effects · ${displayName}`;

  const content = `
    <section class="hoop-effects-fired-card">
      <header>
        <i class="fa-solid fa-khanda"></i>
        <strong>${heading}</strong>
      </header>
      ${html}
    </section>
  `;

  try {
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      whisper: [],
      style: CONST.CHAT_MESSAGE_STYLES?.OTHER ?? 0,
      content,
      flags: {
        "hoop-effects": {
          ruleId: rule.id,
          subscriptionId: subscription?.subscriptionId,
          ledger,
        },
      },
    });
  } catch (e) {
    warn("postFiredCard", e);
  }
}

// Minimal local copy of renderDisplayName from storage/library.js — kept
// here to avoid a circular import (storage/library.js imports from this
// module). The template substitution is identical.
function renderDisplayNameLocal(rule, parameters) {
  if (!rule) return "(unknown rule)";
  const template = rule.displayName ?? rule.name ?? rule.id;
  if (typeof template !== "string") return String(template ?? rule.id);
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    return parameters?.[key] !== undefined ? String(parameters[key]) : `{${key}}`;
  });
}

// ---- Inspection / test hooks ------------------------------------------

export function getLibrary() { return _library; }
export function getHookIndex() { return _hookIndex; }
export { applyHookSideEffects, getSubscriptionsOnActor, getCooldownState, buildContextForHook };
