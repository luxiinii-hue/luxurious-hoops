// AND-list evaluator for rule match criteria. Each rule has a `match`
// array; this module decides whether the rule fires for the current
// hook context.
//
// Each match entry is { type: "trigger"|"condition"|"gate", kind, ...params }.
// Evaluation short-circuits on the first false. Unknown matchers
// conservative-reject (so a rule with a stale matcher kind never fires
// accidentally).
//
// Pure logic. The Foundry-coupled dispatch layer builds the context
// object and passes it in.

import { isAvailable } from "./cooldowns.js";

const MATCHERS = {
  // Triggers — fire-on-event predicates
  "trigger:attack-hit":         (entry, ctx) => ctx.attackResult === "hit"  && weaponOnlyOk(entry, ctx),
  "trigger:attack-miss":        (entry, ctx) => ctx.attackResult === "miss" && weaponOnlyOk(entry, ctx),
  "trigger:weapon-attack-roll": (_,     ctx) => isWeaponAttack(ctx),
  "trigger:spell-cast":         (entry, ctx) => isSpellCast(ctx) && spellLevelOk(entry, ctx),

  // Conditions — gating predicates on actor / activity state
  "condition:actor-has-class":  (entry, ctx) => actorHasClassAtLevel(ctx.actor, entry.class, entry.level),
  "condition:weapon-property":  (entry, ctx) => ctx.weapon?.system?.properties?.includes?.(entry.property) === true,

  // Gates — engine-state predicates (cooldowns etc.)
  "gate:cooldown-available":    (entry, ctx) => isAvailable(
    ctx.cooldownState,
    ctx.subscription?.subscriptionId,
    entry.key,
    ctx.messageId
  ),
};

function weaponOnlyOk(entry, ctx) {
  if (!entry.weaponOnly) return true;
  return isWeaponAttack(ctx);
}

function isWeaponAttack(ctx) {
  // dnd5e 5.x weapon attack: an attack-roll-based activity on an item
  // of type "weapon". This excludes spell attacks (item.type === "spell")
  // and non-attack activities (saves, auto-hit damage, etc.).
  const itemType = ctx.activity?.item?.type;
  if (itemType !== "weapon") return false;
  return isAttackRollActivity(ctx);
}

function isAttackRollActivity(ctx) {
  // Any activity that involves an attack roll: weapon (mwak/rwak),
  // spell (msak/rsak), or 5.x AttackActivity (type === "attack").
  // Excludes save-based spells and auto-hit damage.
  const activity = ctx.activity;
  if (!activity) return false;
  const activityType = activity.type ?? activity.constructor?.metadata?.type;
  if (activityType === "attack") return true;
  const actionType = activity.actionType ?? activity.system?.actionType;
  return ["mwak", "rwak", "msak", "rsak"].includes(actionType);
}

function isSpellCast(ctx) {
  return ctx.activity?.item?.type === "spell";
}

function spellLevelOk(entry, ctx) {
  const lvl = ctx.spellLevel
    ?? ctx.activity?.spell?.level
    ?? ctx.activity?.item?.system?.level;
  if (lvl === undefined) return false;
  if (entry.minLevel !== undefined && lvl < entry.minLevel) return false;
  if (entry.maxLevel !== undefined && lvl > entry.maxLevel) return false;
  return true;
}

function actorHasClassAtLevel(actor, className, minLevel) {
  if (!actor || !className) return false;
  // dnd5e 5.x: classes are items of type "class" on the actor.
  const classItem = actor.items?.find?.(i =>
    i.type === "class" && i.name?.toLowerCase?.() === className.toLowerCase()
  );
  if (!classItem) return false;
  if (minLevel === undefined) return true;
  return (classItem.system?.levels ?? 0) >= minLevel;
}

export function evaluate(matchList, ctx) {
  if (!Array.isArray(matchList)) return false;
  for (const entry of matchList) {
    const key = `${entry.type}:${entry.kind}`;
    const matcher = MATCHERS[key];
    if (!matcher) return false;
    if (!matcher(entry, ctx)) return false;
  }
  return true;
}

// Exported for testing the internals in isolation.
export const _internal = {
  MATCHERS,
  weaponOnlyOk,
  isWeaponAttack,
  isAttackRollActivity,
  isSpellCast,
  spellLevelOk,
  actorHasClassAtLevel,
};
