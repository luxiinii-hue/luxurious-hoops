import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findClassItem,
  classLevels,
  actorHasClassAtLevel,
  findSubclassItem,
  isRangedWeapon,
  wearsHeavyArmor,
  actorHasWeaponMastery,
} from "../scripts/engine/actor-lookups.js";

const rogue = {
  items: [
    { type: "class", name: "Rogue", system: { identifier: "rogue", levels: 5 } },
    { type: "subclass", name: "Thief", system: { identifier: "thief", classIdentifier: "rogue" } },
  ],
};

const champion = {
  items: [
    { type: "class", name: "Fighter", system: { identifier: "fighter", levels: 15 } },
    { type: "class", name: "Rogue", system: { identifier: "rogue", levels: 2 } },
    { type: "subclass", name: "Champion", system: { identifier: "champion", classIdentifier: "fighter" } },
  ],
};

test("findClassItem: matches by identifier or display name, case-insensitive", () => {
  assert.ok(findClassItem(rogue, "rogue"));
  assert.ok(findClassItem(rogue, "ROGUE"));
  assert.ok(findClassItem(rogue, "Rogue"));
  assert.equal(findClassItem(rogue, "wizard"), null);
  assert.equal(findClassItem(null, "rogue"), null);
  assert.equal(findClassItem(rogue, ""), null);
});

test("findClassItem: identifier wins when name differs (renamed class item)", () => {
  const actor = {
    items: [{ type: "class", name: "Sneaky Boi", system: { identifier: "rogue", levels: 3 } }],
  };
  assert.ok(findClassItem(actor, "rogue"));
  assert.ok(findClassItem(actor, "sneaky boi"));
});

test("classLevels: returns levels or 0 for missing class", () => {
  assert.equal(classLevels(rogue, "rogue"), 5);
  assert.equal(classLevels(rogue, "wizard"), 0);
  assert.equal(classLevels(undefined, "rogue"), 0);
});

test("actorHasClassAtLevel: level gate", () => {
  assert.equal(actorHasClassAtLevel(rogue, "rogue", 5), true);
  assert.equal(actorHasClassAtLevel(rogue, "rogue", 6), false);
  assert.equal(actorHasClassAtLevel(rogue, "rogue", undefined), true);
});

test("findSubclassItem: matches identifier or name; class narrowing works", () => {
  assert.ok(findSubclassItem(champion, "champion"));
  assert.ok(findSubclassItem(champion, "Champion"));
  assert.ok(findSubclassItem(champion, "champion", "fighter"));
  assert.equal(findSubclassItem(champion, "champion", "rogue"), null);
  assert.equal(findSubclassItem(champion, "battle-master"), null);
  assert.equal(findSubclassItem(null, "champion"), null);
});

test("isRangedWeapon: simpleR/martialR only; melee and non-weapons rejected", () => {
  assert.equal(isRangedWeapon({ type: "weapon", system: { type: { value: "simpleR" } } }), true);
  assert.equal(isRangedWeapon({ type: "weapon", system: { type: { value: "martialR" } } }), true);
  assert.equal(isRangedWeapon({ type: "weapon", system: { type: { value: "martialM" } } }), false);
  assert.equal(isRangedWeapon({ type: "spell", system: { type: { value: "martialR" } } }), false);
  assert.equal(isRangedWeapon(null), false);
});

test("wearsHeavyArmor: derived equippedArmor path wins", () => {
  const heavy = {
    system: { attributes: { ac: { equippedArmor: { system: { type: { value: "heavy" } } } } } },
  };
  const medium = {
    system: { attributes: { ac: { equippedArmor: { system: { type: { value: "medium" } } } } } },
  };
  assert.equal(wearsHeavyArmor(heavy), true);
  assert.equal(wearsHeavyArmor(medium), false);
});

test("wearsHeavyArmor: falls back to equipped items scan", () => {
  const viaItems = {
    items: [
      { type: "equipment", system: { equipped: true, type: { value: "heavy" } } },
    ],
  };
  const unequipped = {
    items: [
      { type: "equipment", system: { equipped: false, type: { value: "heavy" } } },
    ],
  };
  assert.equal(wearsHeavyArmor(viaItems), true);
  assert.equal(wearsHeavyArmor(unequipped), false);
  assert.equal(wearsHeavyArmor({}), false);
  assert.equal(wearsHeavyArmor(undefined), false);
});

test("actorHasWeaponMastery: trained set covers baseItem and the weapon defines a mastery", () => {
  const weapon = { type: "weapon", system: { mastery: "vex", type: { baseItem: "shortbow" } } };
  const trained = {
    system: { traits: { weaponProf: { mastery: { value: new Set(["shortbow"]), bonus: new Set(["push"]) } } } },
  };
  assert.equal(actorHasWeaponMastery(trained, weapon), true);
});

test("actorHasWeaponMastery: array-shaped trained set tolerated (flag round-trips arrayify)", () => {
  const weapon = { type: "weapon", system: { mastery: "vex", type: { baseItem: "shortbow" } } };
  const actor = { system: { traits: { weaponProf: { mastery: { value: ["shortbow"] } } } } };
  assert.equal(actorHasWeaponMastery(actor, weapon), true);
});

test("actorHasWeaponMastery: rejects untrained / mastery-less weapon / missing data / bonus-only", () => {
  const weapon = { type: "weapon", system: { mastery: "vex", type: { baseItem: "shortbow" } } };
  const trained = { system: { traits: { weaponProf: { mastery: { value: new Set(["shortbow"]) } } } } };

  const untrained = { system: { traits: { weaponProf: { mastery: { value: new Set(["longsword"]) } } } } };
  assert.equal(actorHasWeaponMastery(untrained, weapon), false);

  const noMastery = { type: "weapon", system: { mastery: "", type: { baseItem: "shortbow" } } };
  assert.equal(actorHasWeaponMastery(trained, noMastery), false);

  const noBase = { type: "weapon", system: { mastery: "vex", type: {} } };
  assert.equal(actorHasWeaponMastery(trained, noBase), false);

  assert.equal(actorHasWeaponMastery({}, weapon), false);
  assert.equal(actorHasWeaponMastery(undefined, weapon), false);

  // .bonus holds extra mastery PROPERTY names, not trained weapons —
  // deliberately not consulted (would over-grant).
  const bonusOnly = {
    system: { traits: { weaponProf: { mastery: { value: new Set(), bonus: new Set(["vex"]) } } } },
  };
  assert.equal(actorHasWeaponMastery(bonusOnly, weapon), false);
});
