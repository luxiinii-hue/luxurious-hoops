import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deriveGroup,
  actorQualifiesForRule,
  buildLibraryView,
} from "../scripts/ui/library-view.js";

const sneak = {
  id: "sneak-attack", name: "Sneak Attack",
  description: "extra dice on finesse hits",
  source: { type: "class-feature", citation: "PHB 2024 Rogue L1" },
  on: { hook: "h" },
  match: [{ type: "condition", kind: "actor-has-class", class: "rogue", level: 1 }],
  do: [],
};

const superior = {
  id: "superior-critical", name: "Superior Critical",
  description: "crit on 18",
  source: { type: "subclass-feature", citation: "PHB 2024 Fighter — Champion L15" },
  on: { hook: "h" },
  match: [{ type: "condition", kind: "actor-has-subclass", subclass: "champion", class: "fighter", level: 15 }],
  do: [],
};

const wrath = {
  id: "genies-wrath", name: "Genie's Wrath",
  description: "prof bonus damage",
  source: { type: "class-feature", citation: "Warlock" },
  on: { hook: "h" }, match: [],
  do: [
    { kind: "add-damage-part", formula: "@attributes.prof" },
    { kind: "add-damage-part", formula: "@abilities.con.mod", if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 } },
  ],
};

const hexbladeLegacy = {
  id: "hexblades-curse", name: "Hexblade's Curse",
  description: "legacy curse",
  source: { type: "subclass-feature", citation: "XGE", group: "Warlock" },
  parts: [{ on: { hook: "h" }, match: [], do: [] }],
};

const vex = {
  id: "vex-mastery", name: "Vex (Weapon Mastery)",
  description: "advantage follow-up",
  source: { type: "weapon-mastery", citation: "PHB 2024" },
  parts: [
    { on: { hook: "h" }, match: [{ type: "condition", kind: "weapon-has-mastery", mastery: "vex" }], do: [] },
  ],
};

const huntersMark = {
  id: "hunters-mark", name: "Hunter's Mark",
  description: "1d6 force rider",
  source: { type: "spell-rider", citation: "PHB 2024" },
  on: { hook: "h" }, match: [], do: [],
};

const gwf = {
  id: "great-weapon-fighting", name: "Great Weapon Fighting",
  description: "min 3 on dice",
  source: { type: "fighting-style", citation: "PHB 2024" },
  on: { hook: "h" }, match: [], do: [],
};

const ALL = [sneak, superior, wrath, hexbladeLegacy, vex, huntersMark, gwf];

const rogue5 = {
  id: "A1", name: "Rin",
  items: [{ type: "class", name: "Rogue", system: { identifier: "rogue", levels: 5 } }],
};
const champion15 = {
  id: "A2", name: "Charl",
  items: [
    { type: "class", name: "Fighter", system: { identifier: "fighter", levels: 15 } },
    { type: "subclass", name: "Champion", system: { identifier: "champion", classIdentifier: "fighter" } },
  ],
};

// ---- deriveGroup -------------------------------------------------------

test("deriveGroup: class conditions in match beat source.type", () => {
  assert.equal(deriveGroup(sneak), "Rogue");
  assert.equal(deriveGroup(superior), "Fighter");
});

test("deriveGroup: class detected in do[]-if gates (Genie's Wrath shape)", () => {
  assert.equal(deriveGroup(wrath), "Warlock");
});

test("deriveGroup: source.group override wins over everything", () => {
  assert.equal(deriveGroup(hexbladeLegacy), "Warlock");
});

test("deriveGroup: source.type buckets for ungated rules", () => {
  assert.equal(deriveGroup(vex), "Weapon Mastery");
  assert.equal(deriveGroup(huntersMark), "Spell Riders");
  assert.equal(deriveGroup(gwf), "Feats");
  assert.equal(deriveGroup({ id: "x", source: {} }), "General");
  assert.equal(deriveGroup({ id: "y", source: { type: "subclass-feature" } }), "Class Features");
});

// ---- actorQualifiesForRule ---------------------------------------------

test("actorQualifiesForRule: class and subclass gates evaluate against the actor", () => {
  assert.equal(actorQualifiesForRule(rogue5, sneak), true);
  assert.equal(actorQualifiesForRule(champion15, sneak), false);
  assert.equal(actorQualifiesForRule(champion15, superior), true);
  assert.equal(actorQualifiesForRule(rogue5, superior), false);
});

test("actorQualifiesForRule: rules without actor-bound match conditions are eligible for everyone", () => {
  assert.equal(actorQualifiesForRule(rogue5, huntersMark), true);
  assert.equal(actorQualifiesForRule(rogue5, vex), true);       // weapon-bound treated as pass
  assert.equal(actorQualifiesForRule(rogue5, wrath), true);     // do-if tiers are not eligibility
  assert.equal(actorQualifiesForRule(null, huntersMark), false);
});

// ---- buildLibraryView --------------------------------------------------

test("buildLibraryView: groups sorted classes-first then fixed tail order", () => {
  const view = buildLibraryView(ALL);
  assert.deepEqual(view.groups.map(g => g.label), [
    "Fighter", "Rogue", "Warlock",
    "Weapon Mastery", "Spell Riders", "Feats",
  ]);
  assert.equal(view.totalCount, ALL.length);
  assert.equal(view.shownCount, ALL.length);
  const warlock = view.groups.find(g => g.label === "Warlock");
  assert.deepEqual(warlock.rules.map(r => r.rule.id), ["genies-wrath", "hexblades-curse"]);
  assert.equal(warlock.count, 2);
});

test("buildLibraryView: accepts a library map and skips id-less entries", () => {
  const view = buildLibraryView({ a: sneak, b: { name: "broken" } });
  assert.equal(view.totalCount, 1);
  assert.equal(view.shownCount, 1);
});

test("buildLibraryView: filter matches name/description case-insensitively", () => {
  const view = buildLibraryView(ALL, { filterText: "CRIT" });
  assert.deepEqual(view.groups.map(g => g.label), ["Fighter"]);
  assert.equal(view.shownCount, 1);
  const none = buildLibraryView(ALL, { filterText: "zzz-nothing" });
  assert.deepEqual(none.groups, []);
  assert.equal(none.shownCount, 0);
  assert.equal(none.totalCount, ALL.length);
});

test("buildLibraryView: party eligibility chips + onlyEligible filter", () => {
  const view = buildLibraryView(ALL, { partyActors: [rogue5, champion15] });
  const rogueGroup = view.groups.find(g => g.label === "Rogue");
  assert.deepEqual(rogueGroup.rules[0].eligibleActorNames, ["Rin"]);
  const fighterGroup = view.groups.find(g => g.label === "Fighter");
  assert.deepEqual(fighterGroup.rules[0].eligibleActorNames, ["Charl"]);

  const only = buildLibraryView([sneak, superior], {
    partyActors: [rogue5],
    onlyEligible: true,
  });
  assert.deepEqual(only.groups.map(g => g.label), ["Rogue"]);
  assert.equal(only.shownCount, 1);
});

test("buildLibraryView: onlyEligible without partyActors is a no-op", () => {
  const view = buildLibraryView(ALL, { onlyEligible: true, partyActors: [] });
  assert.equal(view.shownCount, ALL.length);
  assert.equal(view.groups[0].rules[0].eligibleActorNames, null);
});

// ---- v0.5: any-of recursion (Life Domain identifier aliases) ----------

const lifeRule = {
  id: "disciple-of-life", name: "Disciple of Life",
  description: "healing bonus",
  source: { type: "subclass-feature", citation: "PHB 2024 Life Domain 3" },
  on: { hook: "dnd5e.preRollDamage" },
  match: [
    { type: "trigger", kind: "heal-roll" },
    { type: "condition", kind: "any-of", of: [
      { type: "condition", kind: "actor-has-subclass", subclass: "life", class: "cleric", level: 3 },
      { type: "condition", kind: "actor-has-subclass", subclass: "life-domain", class: "cleric", level: 3 },
    ] },
  ],
  do: [{ kind: "add-damage-part", formula: "2", type: "healing" }],
};

test("deriveGroup: recurses into any-of to find the class identity", () => {
  assert.equal(deriveGroup(lifeRule), "Cleric");
});

test("actorQualifiesForRule: any-of passes when one subclass alias matches", () => {
  const srdCleric = { items: [
    { type: "class", name: "Cleric", system: { identifier: "cleric", levels: 6 } },
    { type: "subclass", name: "Life Domain", system: { identifier: "life", classIdentifier: "cleric" } },
  ] };
  const ddbCleric = { items: [
    { type: "class", name: "Cleric", system: { identifier: "cleric", levels: 6 } },
    { type: "subclass", name: "Life Domain", system: { identifier: "life-domain", classIdentifier: "cleric" } },
  ] };
  const lightCleric = { items: [
    { type: "class", name: "Cleric", system: { identifier: "cleric", levels: 6 } },
    { type: "subclass", name: "Light Domain", system: { identifier: "light", classIdentifier: "cleric" } },
  ] };
  const lowCleric = { items: [
    { type: "class", name: "Cleric", system: { identifier: "cleric", levels: 2 } },
    { type: "subclass", name: "Life Domain", system: { identifier: "life", classIdentifier: "cleric" } },
  ] };
  assert.equal(actorQualifiesForRule(srdCleric, lifeRule), true);
  assert.equal(actorQualifiesForRule(ddbCleric, lifeRule), true);
  assert.equal(actorQualifiesForRule(lightCleric, lifeRule), false);
  assert.equal(actorQualifiesForRule(lowCleric, lifeRule), false);
});

test("actorQualifiesForRule: any-of with only non-actor-bound alternatives still passes", () => {
  // Sneak Attack's finesse-OR-ranged any-of must not break eligibility.
  const weaponAnyOf = {
    id: "x", name: "X",
    on: { hook: "dnd5e.preRollDamage" },
    match: [
      { type: "condition", kind: "any-of", of: [
        { type: "condition", kind: "weapon-property", property: "fin" },
        { type: "condition", kind: "weapon-ranged" },
      ] },
    ],
    do: [],
  };
  assert.equal(actorQualifiesForRule({ items: [] }, weaponAnyOf), true);
});
