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
//
// Ledger-entry kinds:
//   { kind: "cooldown-consumed", key, subscriptionId }
//   { kind: "damage-added", formula, formulaRaw, type, source }
//   { kind: "crit-threshold-set", value, previous }
//   { kind: "dice-floor-applied", min, faces, diceTouched }

import { substituteAll } from "./parameters.js";
import { evaluate } from "./match.js";
import { formulaToSourceLabel } from "../storage/effect-labels.js";
import { log, warn } from "../logger.js";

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

  "dice-floor": (effect, ctx) => {
    let diceTouched = 0;
    const rolls = ctx.rolls ?? [];
    for (const roll of rolls) {
      for (const term of roll.terms ?? []) {
        if (!Array.isArray(term.results)) continue;
        if (effect.faces !== undefined && term.faces !== effect.faces) continue;
        for (const r of term.results) {
          if (r.result < effect.min) {
            r.result = effect.min;
            diceTouched += 1;
          }
        }
      }
      if (typeof roll._recomputeTotal === "function") roll._recomputeTotal();
    }
    if (diceTouched === 0) return { dispatch: [], ledger: [] };
    return {
      dispatch: [],
      ledger: [{
        kind: "dice-floor-applied",
        min: effect.min,
        faces: effect.faces ?? null,
        diceTouched,
      }],
    };
  },

  "crit-threshold": (effect, ctx) => {
    if (!ctx.config) return { dispatch: [], ledger: [] };
    const previous = ctx.config.criticalThreshold;
    if (typeof previous === "number") {
      if (effect.value >= previous) {
        return { dispatch: [], ledger: [] };
      }
      ctx.config.criticalThreshold = effect.value;
    } else {
      ctx.config.criticalThreshold = effect.value;
    }
    return {
      dispatch: [],
      ledger: [{ kind: "crit-threshold-set", value: effect.value, previous }],
    };
  },
};

export function applyEffect(effect, ctx) {
  if (effect?.if) {
    const matched = evaluate([effect.if], ctx);
    if (!matched) return { dispatch: [], ledger: [] };
  }
  const applier = APPLIERS[effect?.kind];
  if (!applier) return { dispatch: [], ledger: [] };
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
