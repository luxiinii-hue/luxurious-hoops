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
import { applyPipeline, collectBypassTypes, applyIgnoreResistance } from "./effects.js";
import { indexByHook, ruleParts } from "./rule-loader.js";
import {
  resetForKeys,
  periodToKeys,
  keysForCombatAdvance,
  stateHasAnyKey,
  consume as consumeCooldown,
} from "./cooldowns.js";
import { applyMarkDescriptors, pruneExpired } from "./marks.js";
import { MODULE_ID } from "../settings.js";
import { renderLedgerListHTML, renderRuleDisplayName } from "../storage/effect-labels.js";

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
  installGlobalHandlers();
}

// ---- Ambient (subscription-less) handlers -----------------------------
//
// The module's ONE ambient handler: honor resistance-bypass markers on
// the DEFENDER side. The bypass-resistance applier (caster side, runs
// under a normal subscription) stamps a namespaced marker into the
// damage rolls' options.properties; those serialize through the chat
// message and arrive here in damages[].properties. The defender has no
// subscription — authorization came from the caster's subscription that
// stamped the marker. MUST stay synchronous: Midi-QOL calls the
// calculateDamage path synchronously in some flows.
let _globalHandlersInstalled = false;
function installGlobalHandlers() {
  if (_globalHandlersInstalled) return;
  _globalHandlersInstalled = true;
  Hooks.on("dnd5e.preCalculateDamage", (actor, damages, options) => {
    try {
      const types = collectBypassTypes(damages);
      if (types.size === 0) return;
      const changed = applyIgnoreResistance(options, types);
      log("ambient.resistance-bypass", {
        actor: actor?.name,
        types: Array.from(types),
        changed,
        ignoreShape: options?.ignore?.resistance === true
          ? "true"
          : Array.from(options?.ignore?.resistance ?? []),
      });
    } catch (e) {
      warn("ambient.preCalculateDamage", e);
    }
  });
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
      targets: currentTargets(),
      messageId: null,         // attack hasn't produced a message yet
      attackResult: "pending",
    };
  },

  // Fires after an activity's use completes (dialog not cancelled).
  // Signature verified at dnd5e release-5.2.1: (activity, usageConfig,
  // results), where results.message is the created usage chat message —
  // a ChatMessage document, or plain message-config data when creation
  // was suppressed. Used by rules that react to a feature being
  // ACTIVATED rather than to a roll (Hexblade's Curse applying its
  // curse on feat use).
  "dnd5e.postUseActivity": (args, base) => {
    const [activity, usageConfig, results] = args;
    const item = activity?.item;
    return {
      ...base,
      actor: activity?.actor,
      activity,
      weapon: item?.type === "weapon" ? item : null,
      config: null,
      usageConfig,
      targets: currentTargets(),
      spellLevel: item?.type === "spell" ? item?.system?.level : undefined,
      messageId: results?.message?.id ?? results?.message?.data?._id ?? null,
      attackResult: null,
    };
  },

  "dnd5e.preRollDamage": (args, base) => damageCtxFromConfig(args[0], base),

  // Fires on the DEFENDER before resistance/multipliers are applied —
  // ctx.actor here is the actor TAKING damage, not the attacker.
  // Subscriptions for defensive rules (Heavy Armor Master) live on the
  // defender. Midi-QOL calls this path SYNCHRONOUSLY in some flows: the
  // handler chain must not await (runRule is sync; chat cards and
  // cooldown writes stay fire-and-forget).
  "dnd5e.preCalculateDamage": (args, base) => {
    const [actor, damages, options] = args;
    return {
      ...base,
      actor,
      damages,
      options,
      activity: null,
      weapon: null,
      config: null,
      // Deliberately NO targets: this hook runs on the DEFENDER's
      // damage application (often on the GM client) — game.user.targets
      // there has nothing to do with the original attack.
      targets: null,
      messageId: null,
      attackResult: null,
    };
  },

  // Fires in BasicRoll.buildConfigure with BUILT-BUT-UNEVALUATED Roll
  // instances — the only point where die-manipulation (dice-floor's
  // `min` modifiers) is still visible in the posted roll. There is
  // deliberately NO builder for dnd5e.rollDamage: DamageRoll.build()
  // evaluates AND posts the chat message before that hook fires, so any
  // mutation there is invisible (v0.2.x GWF bug).
  "dnd5e.postDamageRollConfiguration": (args, base) => {
    const [rolls, config] = args;
    return {
      ...damageCtxFromConfig(config, base),
      rolls: Array.isArray(rolls) ? rolls : (rolls ? [rolls] : []),
    };
  },
};

// Shared by the two damage-side builders — both receive the same
// DamageRollProcessConfiguration, just at different pipeline stages.
function damageCtxFromConfig(config, base) {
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
    targets: currentTargets(),
    messageId: config?.messageId ?? config?.message?.id ?? null,
    attackResult: isAttackBased ? "hit" : null,
  };
}

// ---- Target + combat threading ----------------------------------------

// Pure: normalises an iterable of Foundry Token placeables into plain
// target records for matchers/appliers. Exported for tests.
export function normalizeTargets(tokens) {
  const out = [];
  for (const token of tokens ?? []) {
    if (!token) continue;
    const actor = token.actor ?? null;
    out.push({
      token,
      actor,
      name: token.name ?? actor?.name ?? null,
      tokenUuid: token.document?.uuid ?? token.uuid ?? null,
      actorUuid: actor?.uuid ?? null,
    });
  }
  return out;
}

// The only live target source at attack/damage hook time in dnd5e 5.2.1
// is game.user.targets on the ROLLING client (verified at the tag —
// message flags get target descriptors only after message creation).
// Known approximation: targets can change between the attack roll and
// the damage roll, and a stale extra target makes "some target matches"
// fire for the whole roll. Per-target fan-out is roadmap B9.
function currentTargets() {
  try {
    return normalizeTargets(game?.user?.targets ?? []);
  } catch (e) {
    warn("currentTargets", e);
    return [];
  }
}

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

// Cooldown actor normalisation.
//
// For unlinked tokens, `tokenActor.setFlag(...)` writes to a TokenDelta
// layered on the prototype's flags. The overview's "Reset cooldowns"
// button uses `game.actors.get(id)` and so always operates on the
// prototype document. Without normalisation, the engine consume path
// (which gets actor from `activity.actor` — the token-actor) and the
// overview clear path operate on different stores: clearing prototype
// flags leaves the token-delta entry intact, so the gate keeps reading
// "consumed" even after the user clicked Reset.
//
// v0.2.1: pin ALL cooldown read/write to the prototype document. This
// means unlinked-token actors share cooldowns by prototype id — fine
// for phase-1 PC-centric rules; revisit when target-state matchers
// land in v0.4.
function resolveCooldownActor(actor) {
  if (!actor) return null;
  if (actor.isToken && typeof game?.actors?.get === "function") {
    const proto = game.actors.get(actor.id);
    if (proto) return proto;
  }
  return actor;
}

function getCooldownState(actor) {
  const a = resolveCooldownActor(actor);
  return a?.flags?.[MODULE_ID]?.cooldowns ?? {};
}

function getMarkState(actor) {
  const a = resolveCooldownActor(actor);
  return a?.flags?.[MODULE_ID]?.marks ?? {};
}

// Plain-data snapshot of the current combat for the pure mark-liveness
// predicate (engine/marks.js). Keeps marks.js and match.js free of
// Foundry document types — and unit-testable.
export function snapshotCombat(combat) {
  if (!combat) return null;
  return {
    id: combat.id,
    round: combat.round ?? 0,
    turn: combat.turn ?? 0,
    turns: (combat.turns ?? []).map(c => ({
      combatantId: c?.id ?? null,
      actorId: c?.actorId ?? c?.actor?.id ?? null,
    })),
  };
}

// Foundry V13 `Document#update` (and therefore `setFlag` underneath)
// defaults to `recursive: true` — object values are DEEP-MERGED into the
// existing data, not replaced. That means:
//   - `setFlag("hoop-effects", key, {})` is a NO-OP against any existing
//     entries: empty source merges nothing in.
//   - `setFlag("hoop-effects", key, stateWithFewerKeys)` adds / updates
//     the present keys but does NOT remove keys that are missing from
//     the new state — resets and clears silently keep stale entries.
//
// This was the actual reason the v0.2.0/.1 "Reset cooldowns" button
// appeared to do nothing: the setFlag committed successfully but didn't
// change the data. Every module-flag REPLACE goes through this helper:
// `unsetFlag` first (which uses `-=key` internally to delete the
// field), then setFlag the new value if non-empty. v0.2.2 introduced
// the pattern for cooldowns; v0.4 generalizes it for the mark store.
async function replaceModuleFlag(actor, flagKey, newState) {
  if (!actor) return;
  try {
    await actor.unsetFlag(MODULE_ID, flagKey);
  } catch (e) {
    warn(`replaceModuleFlag:unset:${flagKey}`, { actor: actor?.name, message: e?.message });
  }
  if (newState && Object.keys(newState).length > 0) {
    try {
      await actor.setFlag(MODULE_ID, flagKey, newState);
    } catch (e) {
      warn(`replaceModuleFlag:set:${flagKey}`, { actor: actor?.name, message: e?.message });
    }
  }
}

// Serialized per-actor-per-flag mutation queue. replaceModuleFlag is
// TWO awaits (unset + set); two overlapping read-modify-write cycles on
// the same flag can interleave so the second reads BETWEEN the first's
// unset and set — computing from empty/stale state and silently
// dropping the first mutation on commit. Vex does exactly that within
// one attack: clear-mark at preRollAttack, set-mark at preRollDamage,
// sub-second apart under Midi auto-roll. The queue serializes WHOLE
// cycles: each mutateFn(currentState) → newState closure reads only
// after the previous write committed. Cross-client atomicity is not
// needed — mutating writes to an actor's cooldowns/marks come from the
// rolling client, and the multi-client prune/reset paths are idempotent
// (they converge regardless of interleaving across clients).
const _flagQueues = new Map();
export function enqueueFlagMutation(actor, flagKey, mutateFn) {
  if (!actor) return Promise.resolve();
  const queueKey = `${actor.uuid ?? actor.id}:${flagKey}`;
  const prev = _flagQueues.get(queueKey) ?? Promise.resolve();
  const next = prev.then(async () => {
    const current = actor.getFlag?.(MODULE_ID, flagKey) ?? {};
    const newState = mutateFn(current) ?? {};
    await replaceModuleFlag(actor, flagKey, newState);
    return newState;
  }).catch(e => warn(`flagMutation:${flagKey}`, e));
  _flagQueues.set(queueKey, next);
  return next;
}

// Self-heal dedupe. Same failure surface as the chat cards (see
// _recentCards below): Ready Set Roll re-runs the whole preRollDamage
// pipeline on every message render, and unlike a duplicate card a
// duplicate applyDamage is a real HP corruption. Dedupe on
// (subscription, amount) within a short window — a legitimate second
// casting arrives after the window in human time.
const _recentHeals = new Map();
const HEAL_DEDUPE_MS = 3000;
export function shouldApplyHeal(subscriptionId, amount, now = Date.now()) {
  const key = `${subscriptionId}:${amount}`;
  for (const [k, t] of _recentHeals) {
    if (now - t > HEAL_DEDUPE_MS) _recentHeals.delete(k);
  }
  if (_recentHeals.has(key)) return false;
  _recentHeals.set(key, now);
  return true;
}

async function applyHookSideEffects(actor, sideEffects) {
  if (!sideEffects?.length || !actor) return;
  const cooldownSets = sideEffects.filter(s => s?.kind === "set-cooldown");
  const markOps = sideEffects.filter(s => s?.kind === "set-mark" || s?.kind === "clear-mark");
  const healOps = sideEffects.filter(s => s?.kind === "heal-actor");
  if (cooldownSets.length === 0 && markOps.length === 0 && healOps.length === 0) return;

  const targetActor = resolveCooldownActor(actor);

  if (cooldownSets.length > 0) {
    log("cooldown.consume.start", {
      actor: targetActor?.name,
      actorUuid: targetActor?.uuid,
      isToken: !!targetActor?.isToken,
      sourceWasToken: !!actor?.isToken,
      cooldownSets: cooldownSets.map(s => ({ subscriptionId: s.subscriptionId, key: s.key })),
      stateBefore: getCooldownState(targetActor),
    });
    await enqueueFlagMutation(targetActor, "cooldowns", state =>
      cooldownSets.reduce((s, c) => consumeCooldown(s, c.subscriptionId, c.key, c.messageId), state)
    );
    log("cooldown.consume.committed", {
      actor: targetActor?.name,
      actorUuid: targetActor?.uuid,
      stateAfter: targetActor.getFlag?.(MODULE_ID, "cooldowns") ?? {},
    });
  }

  if (markOps.length > 0) {
    log("marks.apply.start", {
      actor: targetActor?.name,
      actorUuid: targetActor?.uuid,
      ops: markOps.map(o => ({
        kind: o.kind,
        subscriptionId: o.subscriptionId,
        key: o.key,
        targetTokenUuid: o.kind === "set-mark" ? o.entry?.targetTokenUuid : o.targetTokenUuid,
      })),
      stateBefore: getMarkState(targetActor),
    });
    await enqueueFlagMutation(targetActor, "marks", state => applyMarkDescriptors(state, markOps));
    log("marks.apply.committed", {
      actor: targetActor?.name,
      actorUuid: targetActor?.uuid,
      stateAfter: targetActor.getFlag?.(MODULE_ID, "marks") ?? {},
    });
  }

  // Self-heal application (Blessed Healer). Actor#applyDamage with a
  // "healing"-typed entry negates the value and clamps to missing HP —
  // no overheal possible (verified at dnd5e release-5.2.1
  // calculateDamage/applyDamage). Runs on the rolling client, which
  // owns the subscriber's actor.
  for (const op of healOps) {
    if (!Number.isFinite(op.amount) || op.amount <= 0) continue;
    if (!shouldApplyHeal(op.subscriptionId, op.amount)) {
      log("heal.self.deduped", { subscriptionId: op.subscriptionId, amount: op.amount });
      continue;
    }
    try {
      if (typeof targetActor.applyDamage !== "function") {
        warn("heal.self.unsupported", { actor: targetActor?.name });
        continue;
      }
      await targetActor.applyDamage([{ value: op.amount, type: "healing" }]);
      log("heal.self.applied", {
        actor: targetActor?.name,
        amount: op.amount,
        hpAfter: targetActor?.system?.attributes?.hp?.value,
      });
    } catch (e) {
      warn("heal.self.failed", { actor: targetActor?.name, message: e?.message });
    }
  }
}

// ---- Dispatch loop ----------------------------------------------------

function dispatchHook(hookName, hookArgs) {
  const entries = _hookIndex[hookName];
  if (!entries || entries.length === 0) return;

  // Entry log so "did the hook even fire" is unambiguous in console.
  log("dispatchHook.fire", {
    hook: hookName,
    entryCount: entries.length,
    entries: entries.map(e => `${e.ruleId}#${e.partIndex}`),
  });

  for (const { ruleId, partIndex } of entries) {
    const rule = _library[ruleId];
    if (!rule) continue;
    const part = ruleParts(rule)[partIndex];
    if (!part) continue;
    try {
      runRule(rule, part, partIndex, hookName, hookArgs);
    } catch (e) {
      warn(`runRule:${ruleId}#${partIndex}`, e);
    }
  }
}

function runRule(rule, part, partIndex, hookName, hookArgs) {
  // Resolve the affected actor with a probe context — every per-hook
  // builder puts `actor` in the same field.
  const probeCtx = buildContextForHook(hookName, hookArgs, {
    rule, subscription: null, cooldownState: {}, markState: {}, combat: null,
  });
  const actor = probeCtx.actor;
  if (!actor) {
    log("runRule.no-actor", {
      hook: hookName,
      ruleId: rule.id,
      partIndex,
      hookArgsShape: hookArgs?.map?.(a => a?.constructor?.name ?? typeof a),
    });
    return;
  }

  const subscriptions = getSubscriptionsOnActor(actor, rule.id);
  if (subscriptions.length === 0) {
    log("runRule.no-subscription", {
      hook: hookName,
      ruleId: rule.id,
      partIndex,
      actor: actor.name,
      actorId: actor.id,
    });
    return;
  }

  const cooldownState = getCooldownState(actor);
  const markState = getMarkState(actor);
  const combat = snapshotCombat(game?.combat ?? null);

  log("runRule.dispatch", {
    hook: hookName,
    ruleId: rule.id,
    partIndex,
    actor: actor.name,
    subscriptionCount: subscriptions.length,
  });

  const dispatchSideEffects = [];
  for (const subscription of subscriptions) {
    const ctx = buildContextForHook(hookName, hookArgs, {
      rule, subscription, cooldownState, markState, combat,
    });
    const matchResult = evaluateWithDetail(part.match, ctx);
    log("runRule.eval", {
      hook: hookName,
      ruleId: rule.id,
      partIndex,
      subscriptionId: subscription.subscriptionId,
      matched: matchResult.matched,
      firstFailedAt: matchResult.firstFailedAt,
      contextProbe: {
        hasActor: !!ctx.actor,
        actorUuid: ctx.actor?.uuid,
        isToken: !!ctx.actor?.isToken,
        hasActivity: !!ctx.activity,
        activityType: ctx.activity?.constructor?.name,
        hasWeapon: !!ctx.weapon,
        weaponProperties: ctx.weapon?.system?.properties,
        attackResult: ctx.attackResult,
        spellLevel: ctx.spellLevel,
        cooldownState: ctx.cooldownState,
        markState: ctx.markState,
        // Per-target probes: when Hunter's Mark / Hex "mysteriously"
        // don't fire, the first question is whether the status ever
        // landed on the target — answer it from the log, not a debugger.
        targets: (ctx.targets ?? []).map(t => ({
          name: t.name,
          tokenUuid: t.tokenUuid,
          statuses: t.actor?.statuses ? Array.from(t.actor.statuses) : null,
          hp: t.actor?.system?.attributes?.hp
            ? { value: t.actor.system.attributes.hp.value, max: t.actor.system.attributes.hp.max }
            : null,
        })),
      },
    });
    if (!matchResult.matched) continue;

    const partial = applyPipeline(part.do, ctx);
    log("runRule.applied", {
      hook: hookName,
      ruleId: rule.id,
      partIndex,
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
    const keys = keysForCombatAdvance({ advancedTurn, advancedRound });
    if (keys.length === 0) return;

    // RAW "once per turn" resets for EVERY combatant on every turn
    // change, not just the newly active one — a rogue Sneak Attacks
    // again on an opportunity attack during an enemy's turn. Loop all
    // combatants; each client resets only the actors it owns (the
    // multi-client permission-gated pattern — idempotent, so overlap
    // between GM and player clients is harmless). Unlinked tokens of
    // the same prototype dedupe via the processed set.
    const processed = new Set();
    const combatSnapshot = snapshotCombat(combat);
    for (const combatant of combat.combatants ?? []) {
      const actor = resolveCooldownActor(combatant?.actor);
      if (!actor || processed.has(actor.id)) continue;
      processed.add(actor.id);
      if (!actor.testUserPermission?.(game.user, "OWNER")) continue;
      // Skip actors with none of the target keys consumed — avoids a
      // server round-trip per combatant per turn change.
      const state = actor.getFlag?.(MODULE_ID, "cooldowns") ?? {};
      if (stateHasAnyKey(state, keys)) {
        try {
          await resetActorCooldowns(actor, keys);
        } catch (e) {
          warn("resetActorCooldowns:turn", e);
        }
      }
      // Mark expiry is LAZY (the liveness predicate rejects stale marks
      // at read time); this prune is idempotent hygiene so expired
      // entries don't accumulate on the flag. Multi-client overlap
      // converges — safe under the same OWNER gate as the reset above.
      const markState = actor.getFlag?.(MODULE_ID, "marks") ?? {};
      if (Object.keys(markState).length > 0) {
        try {
          await enqueueFlagMutation(actor, "marks", s => pruneExpired(s, combatSnapshot));
          log("marks.pruned", {
            actor: actor.name,
            stateAfter: actor.getFlag?.(MODULE_ID, "marks") ?? {},
          });
        } catch (e) {
          warn("pruneActorMarks:turn", e);
        }
      }
    }
  });

  Hooks.on("dnd5e.preCombatRecovery", async (combatant, periods) => {
    const raw = combatant?.actor;
    const actor = resolveCooldownActor(raw);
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
//
// v0.2.1: clear hits BOTH the prototype (canonical store under the new
// resolveCooldownActor normalisation) AND any unlinked token-actors on
// the current scene that share this actor's prototype id, so legacy
// state on token-deltas from previous engine writes is also wiped.
export async function clearAllCooldownsForActor(actor) {
  if (!actor) return;

  const proto = resolveCooldownActor(actor);
  if (!proto?.testUserPermission?.(game.user, "OWNER")) {
    warn("clearAllCooldownsForActor: no permission", { actor: proto?.name });
    return;
  }

  const before = proto.getFlag?.(MODULE_ID, "cooldowns") ?? {};
  const marksBefore = proto.getFlag?.(MODULE_ID, "marks") ?? {};
  await enqueueFlagMutation(proto, "cooldowns", () => ({}));
  await enqueueFlagMutation(proto, "marks", () => ({}));
  const after = proto.getFlag?.(MODULE_ID, "cooldowns") ?? {};
  const marksAfter = proto.getFlag?.(MODULE_ID, "marks") ?? {};
  log("cooldown.cleared-all", {
    actor: proto.name,
    actorUuid: proto.uuid,
    isToken: !!proto.isToken,
    stateBefore: before,
    stateAfter: after,
    marksBefore,
    marksAfter,
    actuallyCleared:
      Object.keys(after).length === 0 && Object.keys(marksAfter).length === 0,
  });

  // Also wipe token-deltas for any unlinked tokens of this prototype in
  // the current scene. For linked tokens the token.actor === proto, so
  // the loop early-continues. For unlinked, the engine wrote to the
  // token-delta in v0.2.0 and earlier — leaving stale state that the
  // merged-flag view will keep surfacing on attacks from that token.
  const placeables = canvas?.tokens?.placeables ?? [];
  for (const t of placeables) {
    if (t.document?.actorId !== proto.id) continue;
    if (t.document?.actorLink === true) continue;       // linked => same doc as proto
    const tActor = t.actor;
    if (!tActor || tActor === proto) continue;
    if (!tActor.testUserPermission?.(game.user, "OWNER")) continue;
    const tBefore = tActor.getFlag?.(MODULE_ID, "cooldowns") ?? {};
    await enqueueFlagMutation(tActor, "cooldowns", () => ({}));
    await enqueueFlagMutation(tActor, "marks", () => ({}));
    log("cooldown.cleared-all.token", {
      tokenId: t.id,
      actor: tActor.name,
      actorUuid: tActor.uuid,
      stateBefore: tBefore,
    });
  }
}

async function resetActorCooldowns(actor, keys) {
  await enqueueFlagMutation(actor, "cooldowns", current => resetForKeys(current, keys));
  log("cooldown.reset", {
    actor: actor.name,
    actorUuid: actor.uuid,
    keys,
    stateAfter: actor.getFlag?.(MODULE_ID, "cooldowns") ?? {},
  });
}

// ---- Chat-card on rule fire -------------------------------------------
//
// Posts a small chat message describing what fired and its concrete
// numeric side-effects. Persistent (unlike the previous toast) and
// public so all clients see effects firing at the table.

// Card dedupe. Ready Set Roll (and any module that re-triggers the
// damage build during message rendering) can run the whole
// preRollDamage pipeline more than once for a single activity use —
// live-observed: the usage message renders once for the chat log and
// once for the notification toast, RSR re-rolls damage on each render,
// and hoop fired twice. Cooldown STATE already dedupes via messageId
// reroll semantics; the CARD needs its own guard or it posts once per
// rebuild. The damage config in those rebuilds carries no message id,
// so dedupe on identical (rule, subscription, ledger) within a short
// window instead.
const _recentCards = new Map();
const CARD_DEDUPE_MS = 3000;
export function shouldPostCard(rule, subscription, ledger, now = Date.now()) {
  const key = `${rule?.id}:${subscription?.subscriptionId}:${JSON.stringify(ledger ?? [])}`;
  for (const [k, t] of _recentCards) {
    if (now - t > CARD_DEDUPE_MS) _recentCards.delete(k);
  }
  if (_recentCards.has(key)) return false;
  _recentCards.set(key, now);
  return true;
}

async function postFiredCard(rule, subscription, actor, ledger) {
  const html = renderLedgerListHTML(ledger);
  if (!html) return;  // all-suppressed ledger -> no card (e.g. cooldown-only rules)
  if (!shouldPostCard(rule, subscription, ledger)) {
    log("postFiredCard.deduped", {
      ruleId: rule.id,
      subscriptionId: subscription?.subscriptionId,
    });
    return;
  }

  const displayName = renderRuleDisplayName(rule, subscription?.parameters);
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
        [MODULE_ID]: {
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

// ---- Inspection / test hooks ------------------------------------------

export function getLibrary() { return _library; }
export function getHookIndex() { return _hookIndex; }
export { applyHookSideEffects, getSubscriptionsOnActor, getCooldownState, getMarkState, buildContextForHook };
