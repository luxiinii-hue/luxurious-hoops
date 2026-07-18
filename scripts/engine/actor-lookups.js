// Pure lookups over dnd5e actor/item data shapes. Single source of
// truth for class / subclass / weapon / armor questions — consumed by
// engine/match.js, engine/parameters.js and ui/effect-preview.js.
//
// Data shapes verified against dnd5e release-5.2.1 source:
//   - classes are owned Items of type "class"; canonical machine name is
//     system.identifier (falls back to slugified name in dnd5e)
//   - subclasses are owned Items of type "subclass" with their own
//     system.identifier plus system.classIdentifier pointing at the class
//   - ranged weapons: system.type.value ∈ { "simpleR", "martialR" }
//   - equipped armor: derived at actor.system.attributes.ac.equippedArmor;
//     heavy = system.type.value === "heavy"

function normalize(s) {
  return typeof s === "string" ? s.trim().toLowerCase() : "";
}

// Matches an item against a machine identifier OR a display name,
// case-insensitively. "Genie Patron" vs "the-genie" both work.
function itemMatches(item, wanted) {
  const w = normalize(wanted);
  if (!w) return false;
  return normalize(item?.system?.identifier) === w || normalize(item?.name) === w;
}

export function findClassItem(actor, className) {
  if (!actor || !className) return null;
  return actor.items?.find?.(i => i.type === "class" && itemMatches(i, className)) ?? null;
}

export function classLevels(actor, className) {
  return findClassItem(actor, className)?.system?.levels ?? 0;
}

export function actorHasClassAtLevel(actor, className, minLevel) {
  const classItem = findClassItem(actor, className);
  if (!classItem) return false;
  if (minLevel === undefined) return true;
  return (classItem.system?.levels ?? 0) >= minLevel;
}

// subclassIdentifier matches the subclass item's identifier or name.
// Optional classIdentifier narrows to a specific class's subclass
// (multiclass safety).
export function findSubclassItem(actor, subclassIdentifier, classIdentifier) {
  if (!actor || !subclassIdentifier) return null;
  return actor.items?.find?.(i => {
    if (i.type !== "subclass" || !itemMatches(i, subclassIdentifier)) return false;
    if (!classIdentifier) return true;
    return normalize(i.system?.classIdentifier) === normalize(classIdentifier);
  }) ?? null;
}

export function isRangedWeapon(item) {
  if (item?.type !== "weapon") return false;
  return ["simpleR", "martialR"].includes(item.system?.type?.value);
}

export function wearsHeavyArmor(actor) {
  const equipped = actor?.system?.attributes?.ac?.equippedArmor;
  if (equipped) return equipped.system?.type?.value === "heavy";
  // Fallback for contexts where the derived AC data isn't populated
  // (e.g. minimal test fixtures): scan owned equipment directly.
  return actor?.items?.some?.(i =>
    i.type === "equipment" &&
    i.system?.equipped === true &&
    i.system?.type?.value === "heavy"
  ) === true;
}

// Mirrors dnd5e 5.2.1 `weapon.masteryOptions` gating (verified at the
// release-5.2.1 tag): the actor can use a weapon's mastery iff their
// chosen mastery set — system.traits.weaponProf.mastery.value, a Set of
// BASE-ITEM identifiers like "longsword" — covers the weapon's
// system.type.baseItem, AND the weapon itself defines a mastery
// property (system.mastery, e.g. "vex").
//
// `.bonus` (extra mastery PROPERTY names usable on top, e.g. Tactical
// Master swaps) is deliberately NOT consulted: OR-ing it in would grant
// e.g. Vex on any trained weapon regardless of the granting feature's
// actual constraints. Documented approximation gap.
//
// Tolerates the trained set arriving as Set or Array (flag/data
// round-trips can arrayify).
export function actorHasWeaponMastery(actor, weapon) {
  if (!weapon?.system?.mastery) return false;
  const baseItem = weapon.system?.type?.baseItem;
  if (!baseItem) return false;
  const trained = actor?.system?.traits?.weaponProf?.mastery?.value;
  if (!trained) return false;
  if (typeof trained.has === "function") return trained.has(baseItem) === true;
  if (Array.isArray(trained)) return trained.includes(baseItem);
  return false;
}
