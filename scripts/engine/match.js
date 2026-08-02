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

import { warn } from "../logger.js";
import { isAvailable } from "./cooldowns.js";
import {
  actorHasClassAtLevel,
  findSubclassItem,
  classLevels,
  isRangedWeapon,
  wearsHeavyArmor,
  actorHasWeaponMastery,
} from "./actor-lookups.js";
import { substituteParams } from "./parameters.js";
import { matchingLiveMarks } from "./marks.js";

const MATCHERS = {
  // Triggers — fire-on-event predicates
  "trigger:attack-hit":         (entry, ctx) => ctx.attackResult === "hit"  && weaponOnlyOk(entry, ctx),
  "trigger:attack-miss":        (entry, ctx) => ctx.attackResult === "miss" && weaponOnlyOk(entry, ctx),
  "trigger:weapon-attack-roll": (_,     ctx) => isWeaponAttack(ctx),
  "trigger:spell-cast":         (entry, ctx) => isSpellCast(ctx) && spellLevelOk(entry, ctx),

  // A healing roll: the acting activity is a HealActivity AND at least
  // one roll in the config actually restores Hit Points (options.type
  // "healing"). Heal rolls ride the SAME preRollDamage /
  // postDamageRollConfiguration pipeline as damage (HealActivity
  // delegates to rollDamage — verified at dnd5e release-5.2.1), so this
  // trigger is what keeps healing rules and damage rules from
  // cross-firing. temphp-only activities (False Life) deliberately
  // reject: granting temporary Hit Points is not "restoring HP" (2024
  // Life Domain wording).
  "trigger:heal-roll":          (_, ctx) => isHealActivity(ctx) && hasHealingRoll(ctx),

  // Conditions — gating predicates on actor / activity state
  "condition:actor-has-class":  (entry, ctx) => actorHasClassAtLevel(ctx.actor, entry.class, entry.level),
  "condition:actor-has-subclass": (entry, ctx) => {
    if (!findSubclassItem(ctx.actor, entry.subclass, entry.class)) return false;
    if (entry.level === undefined) return true;
    // Level gates against the owning class when given, so a Fighter 15 /
    // Rogue 2 multiclass still qualifies for a Champion-15 feature.
    return entry.class
      ? classLevels(ctx.actor, entry.class) >= entry.level
      : true;
  },
  "condition:weapon-property":  (entry, ctx) => ctx.weapon?.system?.properties?.includes?.(entry.property) === true,
  "condition:weapon-ranged":    (_,     ctx) => isRangedWeapon(ctx.weapon),
  "condition:wearing-heavy-armor": (_,  ctx) => wearsHeavyArmor(ctx.actor),
  // Case-insensitive substring match on the acting item's name; the
  // value supports {param} substitution (Agonizing Blast's chosen
  // cantrip). Unresolved/empty value conservative-rejects.
  "condition:item-name-includes": (entry, ctx) => {
    const resolved = substituteParams(entry.value, ctx.subscription?.parameters);
    if (typeof resolved !== "string" || resolved === "" || /\{\w+\}/.test(resolved)) return false;
    const name = ctx.activity?.item?.name ?? ctx.weapon?.name;
    return typeof name === "string" && name.toLowerCase().includes(resolved.toLowerCase());
  },
  // OR-combinator — match lists are AND-only; this wraps alternatives
  // (Sneak Attack: finesse OR ranged). Empty/missing list rejects.
  "condition:any-of": (entry, ctx) =>
    Array.isArray(entry.of) &&
    entry.of.length > 0 &&
    entry.of.some(sub => evaluate([sub], ctx)),

  // ---- Target-state conditions (v0.4) ----
  //
  // All target matchers use "at least one current target matches"
  // semantics against ctx.targets (threaded from game.user.targets on
  // the rolling client) and reject when no targets are selected. Known
  // approximation: with multiple/stale targets selected, one matching
  // target fires the rule for the whole roll — per-target fan-out is
  // roadmap B9.

  // True if some target carries the given dnd5e status slug (Foundry
  // Actor#statuses aggregates from active effects — Hunter's Mark's
  // native effect carries "marked", Hex's carry "cursed").
  "condition:target-has-status": (entry, ctx) =>
    (ctx.targets ?? []).some(t => t?.actor?.statuses?.has?.(entry.status) === true),

  // True if some target has a LIVE mark under this subscription+key in
  // the attacker-side mark store. The consume-mark applier recomputes
  // the same pure lookup with the same inputs, so matcher and applier
  // cannot disagree about which targets matched.
  "condition:self-has-mark-on-target": (entry, ctx) =>
    matchingLiveMarks(
      ctx.markState,
      ctx.subscription?.subscriptionId,
      entry.key,
      ctx.targets,
      ctx.combat
    ).length > 0,

  // True if some target is below its HP max ("missing any of its Hit
  // Points" — Colossus Slayer). Temp HP is correctly irrelevant.
  "condition:target-missing-hp": (_, ctx) =>
    (ctx.targets ?? []).some(t => {
      const hp = t?.actor?.system?.attributes?.hp;
      return typeof hp?.value === "number"
        && typeof hp?.max === "number"
        && hp.value < hp.max;
    }),

  // True if the acting weapon has the given mastery property AND the
  // actor's chosen masteries cover this weapon (see actorHasWeaponMastery
  // for the .bonus approximation note).
  "condition:weapon-has-mastery": (entry, ctx) =>
    ctx.weapon?.system?.mastery === entry.mastery &&
    actorHasWeaponMastery(ctx.actor, ctx.weapon),

  // ---- Caster-state conditions (v0.5) ----

  // True if the SUBSCRIBER carries an active applied effect whose name
  // contains the (param-substituted) value, case-insensitive. Used for
  // "while <feature> is active" gates — Innate Sorcery's usage applies
  // an ActiveEffect named after the feature to the actor (dnd5e 2024
  // SRD ships it; the system's own Foundry Note says the attack-roll
  // advantage half is NOT automated — that's the gap this fills).
  // `appliedEffects` already excludes disabled/suppressed effects; the
  // explicit `disabled` check covers the raw-collection fallback.
  // Known caveat: core Foundry does not auto-expire timed effects, so
  // without an effect-expiry module the gate stays open until the
  // effect is removed manually.
  "condition:self-has-effect-named": (entry, ctx) => {
    const resolved = substituteParams(entry.value, ctx.subscription?.parameters);
    if (typeof resolved !== "string" || resolved === "" || /\{\w+\}/.test(resolved)) return false;
    const effects = ctx.actor?.appliedEffects
      ?? (ctx.actor?.effects ? Array.from(ctx.actor.effects) : []);
    const needle = resolved.toLowerCase();
    return effects.some(e =>
      e?.disabled !== true &&
      typeof e?.name === "string" &&
      e.name.toLowerCase().includes(needle)
    );
  },

  // True if the acting AttackActivity's classification matches —
  // "weapon" | "spell" | "unarmed" at activity.attack.type.classification
  // (verified at dnd5e release-5.2.1 attack-data.mjs). Distinguishes
  // spell attack rolls (Innate Sorcery advantage) from weapon attacks
  // without name lists. Non-attack activities reject.
  "condition:attack-classification": (entry, ctx) =>
    ctx.activity?.attack?.type?.classification === entry.value,

  // True if at least one CURRENT target resolves to an actor that is
  // not the subscriber (Blessed Healer: "restores HP to one or more
  // creatures other than you"). Deliberately conservative: with NO
  // targets selected this rejects, so an untargeted self-heal can never
  // false-positive — the trade-off is that the player must target the
  // recipient for the rule to fire (documented in the rule description).
  "condition:target-other-than-self": (_, ctx) =>
    (ctx.targets ?? []).some(t => t?.actor && t.actor.id !== ctx.actor?.id),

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

function isHealActivity(ctx) {
  const activityType = ctx.activity?.type
    ?? ctx.activity?.constructor?.metadata?.type;
  return activityType === "heal";
}

// At preRollDamage the rolls are plain config objects (ctx.config.rolls);
// at postDamageRollConfiguration they are built-but-unevaluated Roll
// instances (ctx.rolls). Both carry the damage/heal type at
// rolls[i].options.type (resolved) / options.types (candidate list).
function hasHealingRoll(ctx) {
  const rolls = ctx.rolls ?? ctx.config?.rolls ?? [];
  for (const roll of rolls) {
    const type = roll?.options?.type;
    if (type === "healing") return true;
    const types = roll?.options?.types;
    if (Array.isArray(types) ? types.includes("healing") : types?.has?.("healing")) return true;
  }
  return false;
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

// Unknown matcher kinds conservative-reject so a stale rule never fires
// accidentally — but silently, which reads as "rule mysteriously never
// matches". Warn once per unknown key so the console trail names the
// typo instead of the user staring at matched:false forever.
const _warnedUnknownMatchers = new Set();

export function evaluate(matchList, ctx) {
  if (!Array.isArray(matchList)) return false;
  for (const entry of matchList) {
    const key = `${entry.type}:${entry.kind}`;
    const matcher = MATCHERS[key];
    if (!matcher) {
      if (!_warnedUnknownMatchers.has(key)) {
        _warnedUnknownMatchers.add(key);
        warn("match.unknown-matcher-kind", {
          key,
          ruleId: ctx?.rule?.id,
          hint: "conservative-reject — this entry can never pass; fix the rule JSON or register the matcher",
        });
      }
      return false;
    }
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
  isHealActivity,
  hasHealingRoll,
  actorHasClassAtLevel,
};
