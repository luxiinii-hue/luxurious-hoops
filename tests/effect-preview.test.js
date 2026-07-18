import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEffectPreview } from "../scripts/ui/effect-preview.js";

const wrathRule = {
  id: "genies-wrath",
  match: [
    { type: "trigger", kind: "attack-hit" },
    { type: "gate", kind: "cooldown-available", key: "once-per-turn" },
  ],
  do: [
    { kind: "consume-cooldown", key: "once-per-turn" },
    { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    {
      kind: "add-damage-part", formula: "@abilities.con.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
    {
      kind: "add-damage-part", formula: "@abilities.cha.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 14 },
    },
  ],
};

const mkActor = (overrides = {}) => ({
  system: { attributes: { prof: 3 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
  items: [{ type: "class", name: "Warlock", system: { levels: 5 } }],
  ...overrides,
});

test("buildEffectPreview: Genie's Wrath WL5 — PB tier active, CON/CHA future-tier", () => {
  const preview = buildEffectPreview({
    rule: wrathRule,
    actor: mkActor(),
    parameters: { element: "fire" },
    cooldownState: {},
    subscriptionId: "sub-1",
  });
  assert.equal(preview.prefix, "Once/turn");
  assert.equal(preview.isOnCooldown, false);
  assert.deepEqual(preview.items, [
    { text: "+3 fire damage", active: true },
    { text: "+2 fire damage (at warlock 6+)", active: false },
    { text: "+4 fire damage (at warlock 14+)", active: false },
  ]);
});

test("buildEffectPreview: WL6 — CON tier becomes active, CHA still future", () => {
  const actor = mkActor({
    system: { attributes: { prof: 3 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
    items: [{ type: "class", name: "Warlock", system: { levels: 6 } }],
  });
  const preview = buildEffectPreview({
    rule: wrathRule, actor, parameters: { element: "fire" }, cooldownState: {}, subscriptionId: "sub-1",
  });
  assert.deepEqual(preview.items, [
    { text: "+3 fire damage", active: true },
    { text: "+2 fire damage", active: true },
    { text: "+4 fire damage (at warlock 14+)", active: false },
  ]);
});

test("buildEffectPreview: WL14 — all three tiers active", () => {
  const actor = mkActor({
    system: { attributes: { prof: 5 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
    items: [{ type: "class", name: "Warlock", system: { levels: 14 } }],
  });
  const preview = buildEffectPreview({
    rule: wrathRule, actor, parameters: { element: "fire" }, cooldownState: {}, subscriptionId: "sub-1",
  });
  assert.deepEqual(preview.items, [
    { text: "+5 fire damage", active: true },
    { text: "+2 fire damage", active: true },
    { text: "+4 fire damage", active: true },
  ]);
});

test("buildEffectPreview: cooldown available -> isOnCooldown false", () => {
  const preview = buildEffectPreview({
    rule: wrathRule, actor: mkActor(), parameters: { element: "fire" },
    cooldownState: {}, subscriptionId: "sub-1",
  });
  assert.equal(preview.isOnCooldown, false);
});

test("buildEffectPreview: cooldown consumed -> isOnCooldown true", () => {
  const preview = buildEffectPreview({
    rule: wrathRule, actor: mkActor(), parameters: { element: "fire" },
    cooldownState: { "sub-1": { "once-per-turn": { messageId: null, consumedAt: 1 } } },
    subscriptionId: "sub-1",
  });
  assert.equal(preview.isOnCooldown, true);
});

test("buildEffectPreview: rule with no cooldown gate -> prefix empty, isOnCooldown false", () => {
  const noCdRule = {
    id: "improved-critical",
    match: [{ type: "trigger", kind: "weapon-attack-roll" }],
    do: [{ kind: "crit-threshold", value: 19 }],
  };
  const preview = buildEffectPreview({
    rule: noCdRule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "sub-2",
  });
  assert.equal(preview.prefix, "");
  assert.equal(preview.isOnCooldown, false);
  assert.deepEqual(preview.items, [{ text: "Crit on 19+", active: true }]);
});

test("buildEffectPreview: multi-part rule aggregates do[] and finds the gate on any part", () => {
  const multiRule = {
    id: "hexblades-curse-fixture",
    parts: [
      {
        on: { hook: "dnd5e.postUseActivity" },
        match: [{ type: "gate", kind: "cooldown-available", key: "once-per-short-rest" }],
        do: [{ kind: "consume-cooldown", key: "once-per-short-rest" }],
      },
      {
        on: { hook: "dnd5e.preRollAttack" },
        match: [],
        do: [{ kind: "crit-threshold", value: 19 }],
      },
      {
        on: { hook: "dnd5e.preRollDamage" },
        match: [],
        do: [{ kind: "add-damage-part", formula: "@attributes.prof", type: "force" }],
      },
    ],
  };
  const preview = buildEffectPreview({
    rule: multiRule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "sub-9",
  });
  assert.equal(preview.prefix, "Once/short rest");
  assert.equal(preview.isOnCooldown, false);
  assert.deepEqual(preview.items, [
    { text: "Crit on 19+", active: true },
    { text: "+3 force damage", active: true },
  ]);

  const consumed = buildEffectPreview({
    rule: multiRule, actor: mkActor(), parameters: {},
    cooldownState: { "sub-9": { "once-per-short-rest": { messageId: null, consumedAt: 1 } } },
    subscriptionId: "sub-9",
  });
  assert.equal(consumed.isOnCooldown, true);
});

test("buildEffectPreview: dice-floor rule renders correctly", () => {
  const gwfRule = {
    id: "great-weapon-fighting",
    match: [{ type: "trigger", kind: "weapon-attack-roll" }],
    do: [{ kind: "dice-floor", faces: 6, min: 3 }],
  };
  const preview = buildEffectPreview({
    rule: gwfRule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "sub-3",
  });
  assert.deepEqual(preview.items, [{ text: "Min die value 3 (on d6s)", active: true }]);
});
