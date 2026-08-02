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

test("buildEffectPreview: v0.4 step kinds — mark/advantage render, consume-mark suppressed, untyped damage clean", () => {
  const vexRule = {
    id: "vex-fixture",
    parts: [
      {
        on: { hook: "dnd5e.preRollDamage" },
        match: [],
        do: [{ kind: "mark-target", key: "vex", expiry: { kind: "end-of-marker-next-turn" } }],
      },
      {
        on: { hook: "dnd5e.preRollAttack" },
        match: [],
        do: [
          { kind: "set-advantage" },
          { kind: "consume-mark", key: "vex" },
        ],
      },
    ],
  };
  const preview = buildEffectPreview({
    rule: vexRule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "s",
  });
  assert.deepEqual(preview.items, [
    { text: "Marks the target", active: true },
    { text: "Advantage on the attack roll", active: true },
  ]);

  const untyped = {
    id: "sneak-fixture",
    match: [],
    do: [{ kind: "add-damage-part", formula: "3d6" }],
  };
  const p2 = buildEffectPreview({
    rule: untyped, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "s",
  });
  assert.deepEqual(p2.items, [{ text: "+3d6 damage", active: true }]);

  const negative = {
    id: "negative-fixture",
    match: [],
    do: [{ kind: "add-damage-part", formula: "-1", type: "fire" }],
  };
  const p3 = buildEffectPreview({
    rule: negative, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "s",
  });
  assert.deepEqual(p3.items, [{ text: "-1 fire damage", active: true }]);
});

// ---- v0.5 casters slice ------------------------------------------------

test("preview: heal-actor step prettifies the slot-level formula", () => {
  const rule = {
    id: "blessed-healer", name: "Blessed Healer",
    on: { hook: "dnd5e.preRollDamage" },
    match: [],
    do: [{ kind: "heal-actor", formula: "2 + @item.level + @scaling.increase" }],
  };
  const preview = buildEffectPreview({ rule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "s1" });
  assert.deepEqual(preview.items.map(i => i.text), ["Regain 2 + spell slot level HP yourself"]);
});

test("preview: add-damage-part with healing type prettifies and reads 'healing'", () => {
  const rule = {
    id: "disciple-of-life", name: "Disciple of Life",
    on: { hook: "dnd5e.preRollDamage" },
    match: [],
    do: [{ kind: "add-damage-part", formula: "2 + @item.level + @scaling.increase", type: "healing" }],
  };
  const preview = buildEffectPreview({ rule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "s1" });
  assert.deepEqual(preview.items.map(i => i.text), ["+2 + spell slot level healing"]);
});

test("preview: dice-floor maximize renders 'Dice maximized (on healing)'", () => {
  const rule = {
    id: "supreme-healing", name: "Supreme Healing",
    on: { hook: "dnd5e.postDamageRollConfiguration" },
    match: [],
    do: [{ kind: "dice-floor", maximize: true, damageType: "healing" }],
  };
  const preview = buildEffectPreview({ rule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "s1" });
  assert.deepEqual(preview.items.map(i => i.text), ["Dice maximized (on healing)"]);
});
