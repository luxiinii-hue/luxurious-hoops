// Effect primitives. Each rule's `do: []` is an ordered list of effect
// applications; this module owns the kinds.
//
// Effects MAY mutate the hook context (e.g. add-damage-part pushes a
// new part to config.rolls). Each applier returns:
//
//   { dispatch: [...], ledger: [...] }
//
// - `dispatch` entries are declarative side-effect descriptors the
//   dispatch layer applies after match-and-do completes (cooldown
//   writes today; scheduled damage, post-prompt in future slices).
// - `ledger` entries are observability descriptors — what actually
//   happened — consumed by the chat-card emitter and the OverviewApp
//   preview. Pure data; engine never acts on them.
//
// Dispatch-layer descriptor kinds emitted from here:
//   { kind: "set-cooldown", subscriptionId, key, messageId }
//   { kind: "set-mark",     subscriptionId, key, entry, maxTargets }
//   { kind: "clear-mark",   subscriptionId, key, targetTokenUuid, targetActorUuid }
//
// Ledger-entry kinds:
//   { kind: "cooldown-consumed", key, subscriptionId }
//   { kind: "damage-added", formula, formulaRaw, type, source }
//   { kind: "attack-bonus-added", formula, formulaRaw, source }
//   { kind: "crit-threshold-set", value, previous }
//   { kind: "dice-floor-applied", min, faces, damageType, diceTouched }
//   { kind: "damage-reduced", amount, applied, damageTypes }
//   { kind: "target-marked", key, targets }
//   { kind: "mark-consumed", key }              (suppressed from chat)
//   { kind: "advantage-granted" }
//   { kind: "resistance-bypassed", damageType, rollsTagged }

import { substituteAll } from "./parameters.js";
import { evaluate } from "./match.js";
import { buildMarkEntry, matchingLiveMarks } from "./marks.js";
import { formulaToSourceLabel } from "../storage/effect-labels.js";
import { log, warn } from "../logger.js";

// Live-environment guard: refuse to push a part Foundry's roll parser
// would reject. dnd5e joins all of a roll's parts into ONE formula
// (`parts.join(" + ")`), so a single malformed part aborts the ENTIRE
// weapon/spell damage roll with a PEG SyntaxError that never mentions
// this module (v0.2.x shipped exactly that failure mode — tripwire 13).
// Roll.validate only exists in a live Foundry client; in pure unit
// tests it's absent and the guard passes everything through. The
// warn also serves as live forensics: if a damage roll dies with a
// parser error and this guard logged nothing, the bad part came from
// somewhere else (another module, item data), not from here.
function partParses(partString) {
  const RollCls = globalThis.Roll;
  if (typeof RollCls?.validate !== "function") return true;
  try {
    return RollCls.validate(partString) === true;
  } catch {
    return false;
  }
}

const APPLIERS = {
  "consume-cooldown": (effect, ctx) => ({
    dispatch: [{
      kind: "set-cooldown",
      subscriptionId: ctx.subscription?.subscriptionId,
      key: effect.key,
      messageId: ctx.messageId ?? null,
    }],
    ledger: [{
      kind: "cooldown-consumed",
      key: effect.key,
      subscriptionId: ctx.subscription?.subscriptionId,
    }],
  }),

  "add-damage-part": (effect, ctx) => {
    const params = ctx.subscription?.parameters;
    const formula = substituteAll(effect.formula, ctx.actor, params);
    const type = substituteAll(effect.type, ctx.actor, params);

    log("effect.formula-resolved", {
      ruleId: ctx.rule?.id,
      subscriptionId: ctx.subscription?.subscriptionId,
      formulaRaw: effect.formula,
      formulaResolved: formula,
      typeRaw: effect.type,
      typeResolved: type,
    });

    if (!ctx.config?.rolls?.[0]) {
      warn("effect.damage-part-skipped", {
        ruleId: ctx.rule?.id,
        reason: "no rolls[0] on damage config",
        configShape: {
          hasConfig: !!ctx.config,
          hasRolls: Array.isArray(ctx.config?.rolls),
          rollsLength: ctx.config?.rolls?.length,
        },
      });
      return { dispatch: [], ledger: [] };
    }

    // dnd5e 5.x preRollDamage parts are STRING formulas with damage type
    // encoded as bracket-flavor annotation: `<formula>[<type>]`. The Roll
    // engine parses brackets as the term's flavor; dnd5e reads it as the
    // damage type. v0.2.2 and earlier pushed `{formula, type, source}`
    // objects which dnd5e's DamageRoll.buildConfigure stringified to
    // "[object Object]", crashing Foundry's PEG roll parser on the
    // leading "[" and aborting the entire weapon damage roll.
    //
    // Wrap multi-term formulas in parens so the flavor applies to the
    // whole expression: `1d6 + 2[fire]` flavors only `2`, but
    // `(1d6 + 2)[fire]` flavors the sum.
    const partsBefore = ctx.config.rolls[0].parts?.length ?? 0;
    ctx.config.rolls[0].parts = ctx.config.rolls[0].parts ?? [];
    const isMultiTerm = /[+\-*/\s]/.test(formula ?? "");
    const wrappedFormula = isMultiTerm ? `(${formula})` : (formula ?? "");
    const partString = type ? `${wrappedFormula}[${type}]` : wrappedFormula;
    if (!partString || !partParses(partString)) {
      warn("effect.damage-part-rejected", {
        ruleId: ctx.rule?.id,
        part: partString,
        hint: "Foundry's roll parser rejects this part — skipped so the weapon damage roll survives; fix the rule's formula/type",
      });
      return { dispatch: [], ledger: [] };
    }
    ctx.config.rolls[0].parts.push(partString);
    const partsAfter = ctx.config.rolls[0].parts.length;

    log("effect.damage-part-pushed", {
      ruleId: ctx.rule?.id,
      partsBefore,
      partsAfter,
      pushed: partString,
    });

    return {
      dispatch: [],
      ledger: [{
        kind: "damage-added",
        formula,
        formulaRaw: effect.formula,
        type,
        source: formulaToSourceLabel(effect.formula),
      }],
    };
  },

  "add-attack-bonus": (effect, ctx) => {
    // Pushes a bonus part onto the ATTACK roll config (dnd5e 5.2.1
    // preRollAttack). Unlike damage parts, attack parts carry no
    // bracket-flavor. rolls[0].parts is UNDEFINED at preRollAttack time —
    // _buildAttackConfig appends the standard parts later, so anything we
    // put here survives; we must create the array ourselves.
    const params = ctx.subscription?.parameters;
    const formula = substituteAll(effect.formula, ctx.actor, params);
    const roll = ctx.config?.rolls?.[0];
    if (!roll || !formula) {
      warn("effect.attack-bonus-skipped", {
        ruleId: ctx.rule?.id,
        reason: !roll ? "no rolls[0] on attack config" : "empty formula",
      });
      return { dispatch: [], ledger: [] };
    }
    if (!partParses(String(formula))) {
      warn("effect.attack-bonus-rejected", {
        ruleId: ctx.rule?.id,
        part: String(formula),
        hint: "Foundry's roll parser rejects this part — skipped so the attack roll survives",
      });
      return { dispatch: [], ledger: [] };
    }
    roll.parts = [...(roll.parts ?? []), String(formula)];
    log("effect.attack-bonus-pushed", {
      ruleId: ctx.rule?.id,
      pushed: String(formula),
      partsAfter: roll.parts.length,
    });
    return {
      dispatch: [],
      ledger: [{
        kind: "attack-bonus-added",
        formula: String(formula),
        formulaRaw: effect.formula,
        source: formulaToSourceLabel(effect.formula),
      }],
    };
  },

  "subtract-damage": (effect, ctx) => {
    // Runs in dnd5e.preCalculateDamage on the DEFENDER: ctx.damages is
    // the DamageDescription[] ({value, type, properties}) before
    // resistance/multipliers; mutating value here is the supported
    // reduction point. `amount` is a shared budget across all matching
    // damage entries (Heavy Armor Master reduces the attack's total
    // B/P/S damage by PB, not PB per component).
    //
    // Idempotency: Midi-QOL and dnd5e can both traverse this path for a
    // single application — tag ctx.options so a re-entry is a no-op.
    const params = ctx.subscription?.parameters;
    const amount = Number(substituteAll(effect.amount, ctx.actor, params));
    if (!Number.isFinite(amount) || amount <= 0) {
      warn("effect.subtract-damage-skipped", {
        ruleId: ctx.rule?.id,
        reason: "amount not a positive number",
        amountRaw: effect.amount,
        amountResolved: amount,
      });
      return { dispatch: [], ledger: [] };
    }
    const subscriptionId = ctx.subscription?.subscriptionId;
    if (ctx.options) {
      const tags = (ctx.options._hoopEffects ??= {});
      if (subscriptionId && tags[subscriptionId]) return { dispatch: [], ledger: [] };
      if (subscriptionId) tags[subscriptionId] = true;
    }
    const types = Array.isArray(effect.damageTypes) ? effect.damageTypes : [];
    let budget = amount;
    for (const d of ctx.damages ?? []) {
      if (budget <= 0) break;
      if (types.length > 0 && !types.includes(d?.type)) continue;
      if (typeof d?.value !== "number" || d.value <= 0) continue;
      const cut = Math.min(d.value, budget);
      d.value -= cut;
      budget -= cut;
    }
    const applied = amount - budget;
    if (applied === 0) return { dispatch: [], ledger: [] };
    log("effect.damage-subtracted", {
      ruleId: ctx.rule?.id,
      amount,
      applied,
      damageTypes: types,
    });
    return {
      dispatch: [],
      ledger: [{ kind: "damage-reduced", amount, applied, damageTypes: types }],
    };
  },

  "dice-floor": (effect, ctx) => {
    // Operates on BUILT-BUT-UNEVALUATED Roll instances from
    // dnd5e.postDamageRollConfiguration. The v0.2.x approach (rewriting
    // results[].result on dnd5e.rollDamage) was invisible live:
    // DamageRoll.build() evaluates AND posts the chat message before
    // rollDamage fires, and Foundry Roll has no _recomputeTotal. Pushing
    // Foundry's native `min` dice modifier pre-evaluation makes the
    // floor part of the roll itself — visible in the tooltip, correct
    // total.
    //
    // Optional filters:
    //   faces      — only dice with this face count (e.g. 6 for d6-only)
    //   damageType — only rolls whose options.type/.types match (supports
    //                {param} substitution, e.g. Elemental Adept's {element})
    const params = ctx.subscription?.parameters;
    const damageType = effect.damageType
      ? substituteAll(effect.damageType, ctx.actor, params)
      : null;
    const modifier = `min${effect.min}`;
    let diceTouched = 0;
    for (const roll of ctx.rolls ?? []) {
      if (damageType && !rollHasDamageType(roll, damageType)) continue;
      for (const term of roll.terms ?? []) {
        if (typeof term.faces !== "number" || !Array.isArray(term.modifiers)) continue;
        if (effect.faces !== undefined && term.faces !== effect.faces) continue;
        if (term.modifiers.includes(modifier)) continue;  // idempotent re-fire
        term.modifiers.push(modifier);
        diceTouched += 1;
      }
    }
    if (diceTouched === 0) return { dispatch: [], ledger: [] };
    return {
      dispatch: [],
      ledger: [{
        kind: "dice-floor-applied",
        min: effect.min,
        faces: effect.faces ?? null,
        damageType: damageType ?? null,
        diceTouched,
      }],
    };
  },

  "mark-target": (effect, ctx) => {
    // Records a mark against every CURRENT target in the attacker-side
    // mark store (see engine/marks.js for why marks never live on the
    // target). Emits set-mark descriptors; the dispatch layer persists
    // them through the serialized flag queue.
    const targets = ctx.targets ?? [];
    if (targets.length === 0) {
      warn("effect.mark-target-skipped", {
        ruleId: ctx.rule?.id,
        reason: "no targets selected on the rolling client",
        hint: "the player must target a token for mark-based rules to track it",
      });
      return { dispatch: [], ledger: [] };
    }
    const subscriptionId = ctx.subscription?.subscriptionId;
    const dispatch = [];
    const names = [];
    for (const t of targets) {
      dispatch.push({
        kind: "set-mark",
        subscriptionId,
        key: effect.key,
        entry: buildMarkEntry({
          target: t,
          markerActorId: ctx.actor?.id,
          combatSnapshot: ctx.combat ?? null,
          expiry: effect.expiry,
        }),
        maxTargets: effect.maxTargets,
      });
      names.push(t.name ?? t.actor?.name ?? "target");
    }
    return {
      dispatch,
      ledger: [{ kind: "target-marked", key: effect.key, targets: names }],
    };
  },

  "consume-mark": (effect, ctx) => {
    // Recomputes the SAME pure lookup the self-has-mark-on-target
    // matcher used, with the same inputs in the same synchronous tick —
    // so the consumed entries are exactly the ones that matched.
    const matches = matchingLiveMarks(
      ctx.markState,
      ctx.subscription?.subscriptionId,
      effect.key,
      ctx.targets,
      ctx.combat
    );
    if (matches.length === 0) return { dispatch: [], ledger: [] };
    return {
      dispatch: matches.map(({ entry }) => ({
        kind: "clear-mark",
        subscriptionId: ctx.subscription?.subscriptionId,
        key: effect.key,
        targetTokenUuid: entry.targetTokenUuid,
        targetActorUuid: entry.targetActorUuid,
      })),
      ledger: matches.map(() => ({ kind: "mark-consumed", key: effect.key })),
    };
  },

  "set-advantage": (effect, ctx) => {
    // dnd5e 5.2.1 fires the preRoll hooks FIRST, then
    // D20Roll.applyKeybindings UNCONDITIONALLY recomputes
    // rolls[i].options.advantageMode from the BOOLEAN inputs
    // (roll.options.advantage || config.advantage || pressed keys).
    // So the correct injection is the boolean — writing advantageMode
    // directly gets clobbered by that recompute. Side effect worth
    // knowing: if something else supplies disadvantage simultaneously,
    // the recompute resolves adv+dis → normal, which is RAW-correct.
    const roll = ctx.config?.rolls?.[0];
    if (!roll) {
      warn("effect.set-advantage-skipped", {
        ruleId: ctx.rule?.id,
        reason: "no rolls[0] on attack config",
      });
      return { dispatch: [], ledger: [] };
    }
    roll.options = roll.options ?? {};
    roll.options.advantage = true;
    log("effect.advantage-set", { ruleId: ctx.rule?.id });
    return { dispatch: [], ledger: [{ kind: "advantage-granted" }] };
  },

  "bypass-resistance": (effect, ctx) => {
    // Elemental Adept's second half: "spells you cast ignore Resistance
    // to damage of the chosen type". The caster's client can't reach
    // the DEFENDER's damage application directly, so this runs a marker
    // protocol (verified against dnd5e release-5.2.1):
    //   1. Here (postDamageRollConfiguration, built-but-unevaluated
    //      rolls) we append a namespaced marker string to the matching
    //      rolls' options.properties.
    //   2. Roll options serialize into the chat message; BOTH dnd5e
    //      damage-application paths rebuild damages[] with
    //      `properties: new Set(roll.options.properties ?? [])`.
    //   3. The ambient preCalculateDamage handler in dispatch.js spots
    //      the marker on the defender side and adds the type to
    //      options.ignore.resistance (dnd5e's native bypass mechanism).
    const params = ctx.subscription?.parameters;
    const damageType = substituteAll(effect.damageType, ctx.actor, params);
    if (!damageType || /\{\w+\}/.test(damageType)) {
      warn("effect.bypass-resistance-skipped", {
        ruleId: ctx.rule?.id,
        reason: "damageType missing or unresolved",
        damageTypeRaw: effect.damageType,
      });
      return { dispatch: [], ledger: [] };
    }
    const marker = `${RESISTANCE_BYPASS_PREFIX}${damageType}`;
    let rollsTagged = 0;
    for (const roll of ctx.rolls ?? []) {
      if (!rollHasDamageType(roll, damageType)) continue;
      roll.options = roll.options ?? {};
      // properties is an Array in the configs dnd5e builds; tolerate a
      // Set defensively (normalize to Array — that's what serializes).
      const props = roll.options.properties;
      const asArray = Array.isArray(props) ? props : (props ? Array.from(props) : []);
      if (asArray.includes(marker)) continue;   // idempotent re-fire
      roll.options.properties = [...asArray, marker];
      rollsTagged += 1;
    }
    if (rollsTagged === 0) return { dispatch: [], ledger: [] };
    return {
      dispatch: [],
      ledger: [{ kind: "resistance-bypassed", damageType, rollsTagged }],
    };
  },

  "crit-threshold": (effect, ctx) => {
    // dnd5e 5.2.1 reads the crit threshold from the D20 roll's own
    // options — rolls[0].options.criticalSuccess, seeded from
    // activity.criticalThreshold in AttackActivity#rollAttack — NOT from
    // a top-level config field. v0.2.x wrote config.criticalThreshold,
    // which nothing in dnd5e reads, so Improved Critical silently
    // no-opped live.
    const roll = ctx.config?.rolls?.[0];
    if (!roll) {
      warn("effect.crit-threshold-skipped", {
        ruleId: ctx.rule?.id,
        reason: "no rolls[0] on attack config",
        configShape: {
          hasConfig: !!ctx.config,
          hasRolls: Array.isArray(ctx.config?.rolls),
          rollsLength: ctx.config?.rolls?.length,
        },
      });
      return { dispatch: [], ledger: [] };
    }
    roll.options = roll.options ?? {};
    const previous = roll.options.criticalSuccess;
    // Min semantics: only ever lower the threshold, so Improved Critical
    // (19) and Superior Critical (18) compose regardless of order.
    if (typeof previous === "number" && effect.value >= previous) {
      return { dispatch: [], ledger: [] };
    }
    roll.options.criticalSuccess = effect.value;
    return {
      dispatch: [],
      ledger: [{ kind: "crit-threshold-set", value: effect.value, previous }],
    };
  },
};

// Marker-protocol constants + defender-side helpers for the
// bypass-resistance applier. The prefix is namespaced so the marker can
// never collide with real dnd5e item-property codes; dnd5e renders
// unknown property keys as nothing (no CONFIG label), so the marker is
// invisible in damage tooltips.
export const RESISTANCE_BYPASS_PREFIX = "luxurious-hoops:ignore-resistance:";

// Pure: scan DamageDescription[] properties (Set or Array) for bypass
// markers → Set of damage types to un-resist.
export function collectBypassTypes(damages) {
  const types = new Set();
  for (const d of damages ?? []) {
    d?.properties?.forEach?.(p => {
      if (typeof p === "string" && p.startsWith(RESISTANCE_BYPASS_PREFIX)) {
        types.add(p.slice(RESISTANCE_BYPASS_PREFIX.length));
      }
    });
  }
  return types;
}

// Pure-ish (mutates options in place — that's the dnd5e contract):
// merge bypass types into options.ignore.resistance, respecting an
// existing `true` (already ignoring everything) or Set. Returns whether
// anything changed.
export function applyIgnoreResistance(options, types) {
  if (!options || !types || types.size === 0) return false;
  options.ignore ??= {};
  const current = options.ignore.resistance;
  if (current === true) return false;
  if (current instanceof Set) {
    for (const t of types) current.add(t);
    return true;
  }
  options.ignore.resistance = new Set(types);
  return true;
}

// dnd5e 5.2.1 damage roll configs carry the damage type on the roll's
// options — `type` (resolved single type) and/or `types` (candidate set
// when the part offers a choice). `types` is an Array in the configs
// built by base-activity, but tolerate a Set defensively.
function rollHasDamageType(roll, damageType) {
  const type = roll?.options?.type;
  if (type === damageType) return true;
  const types = roll?.options?.types;
  if (Array.isArray(types)) return types.includes(damageType);
  return types?.has?.(damageType) === true;
}

// Unknown effect kinds no-op by design (forward compat with newer rule
// JSON on an older engine) — but warn once per kind so a typo'd do[]
// entry shows up in the console instead of the effect just not happening.
const _warnedUnknownEffects = new Set();

export function applyEffect(effect, ctx) {
  if (effect?.if) {
    const matched = evaluate([effect.if], ctx);
    if (!matched) return { dispatch: [], ledger: [] };
  }
  const applier = APPLIERS[effect?.kind];
  if (!applier) {
    const kind = String(effect?.kind);
    if (!_warnedUnknownEffects.has(kind)) {
      _warnedUnknownEffects.add(kind);
      warn("effect.unknown-effect-kind", {
        kind,
        ruleId: ctx?.rule?.id,
        hint: "no-op — check the rule JSON's do[] kinds against APPLIERS in engine/effects.js",
      });
    }
    return { dispatch: [], ledger: [] };
  }
  return applier(effect, ctx);
}

export function applyPipeline(doList, ctx) {
  if (!Array.isArray(doList)) return { dispatch: [], ledger: [] };
  const dispatch = [];
  const ledger = [];
  for (const effect of doList) {
    const partial = applyEffect(effect, ctx);
    if (Array.isArray(partial?.dispatch)) dispatch.push(...partial.dispatch);
    if (Array.isArray(partial?.ledger)) ledger.push(...partial.ledger);
  }
  return { dispatch, ledger };
}

export const _internal = { APPLIERS };
