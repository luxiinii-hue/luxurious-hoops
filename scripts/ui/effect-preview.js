// Pure: rule + actor + subscription parameters + cooldown state -> structured
// preview for the OverviewApp subscription rows. The output shape:
//
//   {
//     prefix: string,         // e.g. "Once/turn" — empty if rule has no cooldown gate
//     items: [
//       { text: string, active: boolean }
//     ],
//     isOnCooldown: boolean,  // current actor on cooldown for this subscription
//   }
//
// `active: false` items are future-tier conditionals (class-level gates not yet
// met) — the OverviewApp grays them out. Suppressed kinds (consume-cooldown)
// don't appear in items.

import { cooldownKeyToLabel, prettifyFormulaRefs } from "../storage/effect-labels.js";
import { substituteAll } from "../engine/parameters.js";
import { isAvailable } from "../engine/cooldowns.js";
import { actorHasClassAtLevel } from "../engine/actor-lookups.js";
import { ruleParts } from "../engine/rule-loader.js";

export function buildEffectPreview({ rule, actor, parameters, cooldownState, subscriptionId }) {
  const parts = ruleParts(rule);
  const cooldownKey = findCooldownKey(parts);
  const prefix = cooldownKey ? cooldownKeyToLabel(cooldownKey) : "";
  const isOnCooldown = cooldownKey
    ? !isAvailable(cooldownState, subscriptionId, cooldownKey, null)
    : false;

  const items = [];
  for (const step of parts.flatMap(p => p?.do ?? [])) {
    const item = renderStep(step, actor, parameters);
    if (item) items.push(item);
  }

  return { prefix, items, isOnCooldown };
}

// Scans ALL parts' match lists — a multi-part rule's cooldown gate may
// live on a part other than the first (Hexblade's Curse gates the
// apply-part only). Missing that would leave the sheet-tab / tracker
// badge stuck on "no cooldown" for such rules.
function findCooldownKey(parts) {
  for (const part of parts) {
    const gate = (part?.match ?? []).find(m =>
      m?.type === "gate" && m?.kind === "cooldown-available"
    );
    if (gate?.key) return gate.key;
  }
  return null;
}

function renderStep(step, actor, parameters) {
  if (step.kind === "consume-cooldown") return null;  // bookkeeping, suppressed
  if (step.kind === "consume-mark") return null;      // bookkeeping, suppressed

  const ifGate = step.if;
  const active = ifGate ? evaluateGate(ifGate, actor) : true;
  const text = renderStepText(step, actor, parameters);
  if (!text) return null;

  const decorated = active ? text : `${text} ${renderUnmetCondition(ifGate)}`;
  return { text: decorated, active };
}

function renderStepText(step, actor, parameters) {
  if (step.kind === "add-damage-part") {
    // Prettify AFTER substitution: roll-data refs (@item.level etc.)
    // survive substituteAll (which only reaches actor.system) and would
    // otherwise leak into the preview row verbatim.
    const formula = prettifyFormulaRefs(String(substituteAll(step.formula, actor, parameters)));
    // Untyped parts inherit the weapon's damage type — no "undefined".
    const type = step.type ? substituteAll(step.type, actor, parameters) : null;
    // Sign-aware: a negative resolved value (CHA mod -1) must not
    // render as "+-1" (live-observed on the WL14 preview tier).
    const sign = /^-/.test(formula) ? "" : "+";
    const typeWord = type === "healing" ? "healing" : (type ? `${type} damage` : "damage");
    return `${sign}${formula} ${typeWord}`;
  }
  if (step.kind === "add-attack-bonus") {
    const formula = substituteAll(step.formula, actor, parameters);
    const sign = /^-/.test(String(formula)) ? "" : "+";
    return `${sign}${formula} to attack`;
  }
  if (step.kind === "crit-threshold") {
    return `Crit on ${step.value}+`;
  }
  if (step.kind === "dice-floor") {
    const scope = [];
    if (step.faces) scope.push(`d${step.faces}s`);
    if (step.damageType) {
      const type = substituteAll(step.damageType, actor, parameters);
      scope.push(type === "healing" ? "healing" : `${type} damage`);
    }
    const base = step.maximize === true ? "Dice maximized" : `Min die value ${step.min}`;
    return scope.length ? `${base} (on ${scope.join(", ")})` : base;
  }
  if (step.kind === "heal-actor") {
    const formula = prettifyFormulaRefs(String(substituteAll(step.formula, actor, parameters)));
    return `Regain ${formula} HP yourself`;
  }
  if (step.kind === "subtract-damage") {
    const amount = substituteAll(step.amount, actor, parameters);
    const types = (step.damageTypes ?? []).join("/");
    return types ? `−${amount} ${types} damage taken` : `−${amount} damage taken`;
  }
  if (step.kind === "mark-target") {
    return "Marks the target";
  }
  if (step.kind === "set-advantage") {
    return "Advantage on the attack roll";
  }
  if (step.kind === "bypass-resistance") {
    const type = substituteAll(step.damageType, actor, parameters);
    return `Ignores ${type} resistance`;
  }
  return null;
}

// Evaluate the small subset of match-entries usable as effect `if:` gates.
// Today: condition:actor-has-class with class + level. Other shapes return
// false (conservative) so we don't show "active" lines we can't verify.
function evaluateGate(gate, actor) {
  if (gate?.type === "condition" && gate?.kind === "actor-has-class") {
    return actorHasClassAtLevel(actor, gate.class, gate.level);
  }
  return false;
}

function renderUnmetCondition(gate) {
  if (gate?.type === "condition" && gate?.kind === "actor-has-class") {
    return `(at ${gate.class} ${gate.level}+)`;
  }
  return "(conditional)";
}
