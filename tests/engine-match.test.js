import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../scripts/engine/match.js";

const championActor = {
  items: [
    { type: "class", name: "Fighter", system: { levels: 3 } },
  ],
};

const wizardActor = {
  items: [
    { type: "class", name: "Wizard", system: { levels: 14 } },
  ],
};

const greatswordWeapon = {
  type: "weapon",
  system: { properties: ["gra", "hvy", "two"] },
};

const weaponAttackHit = {
  actor: championActor,
  activity: { actionType: "mwak", item: { type: "weapon" } },
  weapon: greatswordWeapon,
  attackResult: "hit",
};

const weaponAttackMiss = { ...weaponAttackHit, attackResult: "miss" };

test("evaluate: empty match list is vacuously true", () => {
  assert.equal(evaluate([], weaponAttackHit), true);
});

test("evaluate: trigger:attack-hit passes for hit", () => {
  const ok = evaluate([{ type: "trigger", kind: "attack-hit" }], weaponAttackHit);
  assert.equal(ok, true);
});

test("evaluate: trigger:attack-hit fails for miss", () => {
  assert.equal(evaluate([{ type: "trigger", kind: "attack-hit" }], weaponAttackMiss), false);
});

test("evaluate: trigger:attack-miss passes for miss", () => {
  const ok = evaluate([{ type: "trigger", kind: "attack-miss" }], weaponAttackMiss);
  assert.equal(ok, true);
});

test("evaluate: weaponOnly:true passes for weapon attack, fails for spell attack", () => {
  const wpnOk = evaluate(
    [{ type: "trigger", kind: "attack-hit", weaponOnly: true }],
    weaponAttackHit
  );
  assert.equal(wpnOk, true);

  const spellCtx = {
    ...weaponAttackHit,
    activity: { actionType: "msak", item: { type: "spell" } },
  };
  assert.equal(
    evaluate([{ type: "trigger", kind: "attack-hit", weaponOnly: true }], spellCtx),
    false
  );
});

test("evaluate: condition:weapon-property passes when property tag present", () => {
  const ok = evaluate(
    [{ type: "condition", kind: "weapon-property", property: "gra" }],
    weaponAttackHit
  );
  assert.equal(ok, true);
});

test("evaluate: condition:weapon-property fails when tag absent", () => {
  const ctx = {
    ...weaponAttackHit,
    weapon: { type: "weapon", system: { properties: ["hvy"] } },
  };
  assert.equal(
    evaluate([{ type: "condition", kind: "weapon-property", property: "gra" }], ctx),
    false
  );
});

test("evaluate: trigger:spell-cast with level range", () => {
  const fireballCtx = {
    actor: wizardActor,
    activity: { item: { type: "spell" } },
    spellLevel: 3,
  };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "spell-cast", minLevel: 1, maxLevel: 5 }],
      fireballCtx
    ),
    true
  );

  const wishCtx = { ...fireballCtx, spellLevel: 9 };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "spell-cast", minLevel: 1, maxLevel: 5 }],
      wishCtx
    ),
    false
  );
});

test("evaluate: condition:actor-has-class respects level minimum", () => {
  assert.equal(
    evaluate(
      [{ type: "condition", kind: "actor-has-class", class: "Fighter", level: 3 }],
      weaponAttackHit
    ),
    true
  );

  assert.equal(
    evaluate(
      [{ type: "condition", kind: "actor-has-class", class: "Fighter", level: 5 }],
      weaponAttackHit
    ),
    false
  );
});

test("evaluate: condition:actor-has-class case-insensitive class name", () => {
  const ok = evaluate(
    [{ type: "condition", kind: "actor-has-class", class: "FIGHTER", level: 1 }],
    weaponAttackHit
  );
  assert.equal(ok, true);
});

test("evaluate: gate:cooldown-available true on empty state", () => {
  const ctx = {
    ...weaponAttackHit,
    cooldownState: {},
    subscription: { subscriptionId: "sub-1" },
  };
  assert.equal(
    evaluate([{ type: "gate", kind: "cooldown-available", key: "once-per-turn" }], ctx),
    true
  );
});

test("evaluate: gate:cooldown-available false after consumption", () => {
  const ctx = {
    ...weaponAttackHit,
    cooldownState: {
      "sub-1": { "once-per-turn": { messageId: "msg-old", consumedAt: 1 } },
    },
    subscription: { subscriptionId: "sub-1" },
    messageId: "msg-new",
  };
  assert.equal(
    evaluate([{ type: "gate", kind: "cooldown-available", key: "once-per-turn" }], ctx),
    false
  );
});

test("evaluate: short-circuits on first false", () => {
  const ok = evaluate(
    [
      { type: "trigger", kind: "attack-miss" },                      // fails on a hit context
      { type: "condition", kind: "weapon-property", property: "gra" }, // would pass
    ],
    weaponAttackHit
  );
  assert.equal(ok, false);
});

test("evaluate: unknown matcher kind is conservative-reject", () => {
  assert.equal(
    evaluate([{ type: "trigger", kind: "made-up-trigger-kind" }], weaponAttackHit),
    false
  );
});

test("evaluate: full AND-list (Genie's Wrath shape) passes when all match", () => {
  const ctx = {
    ...weaponAttackHit,
    cooldownState: {},
    subscription: { subscriptionId: "sub-1" },
  };
  const ok = evaluate(
    [
      { type: "trigger", kind: "attack-hit", weaponOnly: true },
      { type: "gate", kind: "cooldown-available", key: "once-per-turn" },
    ],
    ctx
  );
  assert.equal(ok, true);
});

test("evaluate: attack-hit (no weaponOnly) matches spell attack on hit", () => {
  // Genie's Wrath shape after the v0.1.3 fix: no weaponOnly, so a spell
  // attack (e.g. Scorching Ray ray) should match when it hits.
  const spellAttackCtx = {
    actor: wizardActor,
    activity: { type: "attack", actionType: "rsak", item: { type: "spell" } },
    attackResult: "hit",
    cooldownState: {},
    subscription: { subscriptionId: "sub-1" },
  };
  assert.equal(
    evaluate(
      [
        { type: "trigger", kind: "attack-hit" },
        { type: "gate", kind: "cooldown-available", key: "once-per-turn" },
      ],
      spellAttackCtx
    ),
    true
  );
});

test("evaluate: attack-hit rejects save-based spell even when attackResult is 'hit'", () => {
  // Defensive: if a context builder mistakenly sets attackResult:"hit"
  // for a save activity, weaponOnly:true still rejects because the
  // activity isn't an attack-roll one. Models the intended layered
  // defense — context-builder is the primary gate, weaponOnly is the
  // secondary.
  const saveCtx = {
    actor: wizardActor,
    activity: { type: "save", actionType: "save", item: { type: "spell" } },
    attackResult: "hit",
  };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "attack-hit", weaponOnly: true }],
      saveCtx
    ),
    false
  );
});

test("evaluate: weaponOnly still rejects spell attack", () => {
  // Improved Critical shape: weaponOnly:true means "weapon attack only".
  const spellAttackCtx = {
    actor: wizardActor,
    activity: { type: "attack", actionType: "rsak", item: { type: "spell" } },
    attackResult: "hit",
  };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "attack-hit", weaponOnly: true }],
      spellAttackCtx
    ),
    false
  );
});

// ---- v0.3 matchers ------------------------------------------------------

const multiclassChampion = {
  items: [
    { type: "class", name: "Fighter", system: { identifier: "fighter", levels: 15 } },
    { type: "class", name: "Rogue", system: { identifier: "rogue", levels: 2 } },
    { type: "subclass", name: "Champion", system: { identifier: "champion", classIdentifier: "fighter" } },
  ],
};

test("actor-has-subclass: presence, class narrowing, and class-level gate", () => {
  const entry = { type: "condition", kind: "actor-has-subclass", subclass: "champion" };
  assert.equal(evaluate([entry], { actor: multiclassChampion }), true);
  assert.equal(evaluate([{ ...entry, class: "fighter", level: 15 }], { actor: multiclassChampion }), true);
  assert.equal(evaluate([{ ...entry, class: "fighter", level: 16 }], { actor: multiclassChampion }), false);
  assert.equal(evaluate([{ ...entry, class: "rogue" }], { actor: multiclassChampion }), false);
  assert.equal(evaluate([{ ...entry, subclass: "battle-master" }], { actor: multiclassChampion }), false);
  assert.equal(evaluate([entry], { actor: undefined }), false);
});

test("weapon-ranged: matches simpleR/martialR weapons only", () => {
  const entry = { type: "condition", kind: "weapon-ranged" };
  const bow = { type: "weapon", system: { type: { value: "martialR" } } };
  const sword = { type: "weapon", system: { type: { value: "martialM" } } };
  assert.equal(evaluate([entry], { weapon: bow }), true);
  assert.equal(evaluate([entry], { weapon: sword }), false);
  assert.equal(evaluate([entry], { weapon: null }), false);
});

test("wearing-heavy-armor: reads defender's equipped armor", () => {
  const entry = { type: "condition", kind: "wearing-heavy-armor" };
  const tank = {
    system: { attributes: { ac: { equippedArmor: { system: { type: { value: "heavy" } } } } } },
  };
  assert.equal(evaluate([entry], { actor: tank }), true);
  assert.equal(evaluate([entry], { actor: {} }), false);
});

test("item-name-includes: case-insensitive substring with {param} substitution", () => {
  const entry = { type: "condition", kind: "item-name-includes", value: "{cantrip}" };
  const ctx = (itemName, cantrip) => ({
    activity: { item: { name: itemName } },
    subscription: { parameters: { cantrip } },
  });
  assert.equal(evaluate([entry], ctx("Eldritch Blast", "eldritch blast")), true);
  assert.equal(evaluate([entry], ctx("Eldritch Blast", "Eldritch")), true);
  assert.equal(evaluate([entry], ctx("Fire Bolt", "eldritch blast")), false);
  // Unresolved param or empty value conservative-rejects.
  assert.equal(evaluate([entry], { activity: { item: { name: "Eldritch Blast" } }, subscription: { parameters: {} } }), false);
  assert.equal(evaluate([{ ...entry, value: "" }], ctx("Eldritch Blast", "x")), false);
});

test("item-name-includes: falls back to ctx.weapon name", () => {
  const entry = { type: "condition", kind: "item-name-includes", value: "Flame Tongue" };
  assert.equal(evaluate([entry], { weapon: { name: "Flame Tongue Greatsword" } }), true);
});

test("any-of: OR semantics over sub-entries", () => {
  const finesse = { type: "condition", kind: "weapon-property", property: "fin" };
  const ranged = { type: "condition", kind: "weapon-ranged" };
  const entry = { type: "condition", kind: "any-of", of: [finesse, ranged] };

  const dagger = { type: "weapon", system: { type: { value: "simpleM" }, properties: ["fin", "lgt"] } };
  const bow = { type: "weapon", system: { type: { value: "martialR" }, properties: ["amm"] } };
  const maul = { type: "weapon", system: { type: { value: "martialM" }, properties: ["hvy", "two"] } };

  assert.equal(evaluate([entry], { weapon: dagger }), true);
  assert.equal(evaluate([entry], { weapon: bow }), true);
  assert.equal(evaluate([entry], { weapon: maul }), false);
});

test("any-of: empty or missing list rejects", () => {
  assert.equal(evaluate([{ type: "condition", kind: "any-of", of: [] }], {}), false);
  assert.equal(evaluate([{ type: "condition", kind: "any-of" }], {}), false);
});

test("any-of: unknown sub-entry kinds conservative-reject inside the OR", () => {
  const entry = {
    type: "condition", kind: "any-of",
    of: [{ type: "condition", kind: "does-not-exist" }],
  };
  assert.equal(evaluate([entry], {}), false);
});

// ---- v0.4 target-state matchers ---------------------------------------

const markedTarget = {
  name: "Gob",
  tokenUuid: "Scene.s.Token.t1",
  actorUuid: "Scene.s.Token.t1.Actor.a1",
  actor: {
    statuses: new Set(["marked"]),
    system: { attributes: { hp: { value: 5, max: 10 } } },
  },
};

test("target-has-status: some target carries the slug; rejects on none / empty / missing Set", () => {
  const entry = { type: "condition", kind: "target-has-status", status: "marked" };
  assert.equal(evaluate([entry], { targets: [markedTarget] }), true);
  const unmarked = { ...markedTarget, actor: { statuses: new Set(["prone"]) } };
  assert.equal(evaluate([entry], { targets: [unmarked] }), false);
  assert.equal(evaluate([entry], { targets: [] }), false);
  assert.equal(evaluate([entry], {}), false);
  assert.equal(evaluate([entry], { targets: [{ actor: {} }] }), false);
});

test("self-has-mark-on-target: live mark matches; wrong subscription / no state / no targets reject", () => {
  const entry = { type: "condition", kind: "self-has-mark-on-target", key: "vex" };
  const markState = {
    "sub-1": {
      vex: [{
        targetTokenUuid: markedTarget.tokenUuid,
        targetActorUuid: markedTarget.actorUuid,
        appliedAt: 1, combat: null,
        expiry: { kind: "end-of-marker-next-turn" },
      }],
    },
  };
  const ctx = { targets: [markedTarget], markState, subscription: { subscriptionId: "sub-1" }, combat: null };
  assert.equal(evaluate([entry], ctx), true);
  assert.equal(evaluate([entry], { ...ctx, subscription: { subscriptionId: "sub-2" } }), false);
  assert.equal(evaluate([entry], { ...ctx, markState: {} }), false);
  assert.equal(evaluate([entry], { ...ctx, targets: [] }), false);
});

test("target-missing-hp: below max matches; full HP / missing data reject", () => {
  const entry = { type: "condition", kind: "target-missing-hp" };
  assert.equal(evaluate([entry], { targets: [markedTarget] }), true); // 5/10
  const full = { actor: { system: { attributes: { hp: { value: 10, max: 10 } } } } };
  assert.equal(evaluate([entry], { targets: [full] }), false);
  assert.equal(evaluate([entry], { targets: [{ actor: {} }] }), false);
  assert.equal(evaluate([entry], {}), false);
});

test("weapon-has-mastery: requires the wanted mastery on the weapon AND a trained actor", () => {
  const entry = { type: "condition", kind: "weapon-has-mastery", mastery: "vex" };
  const weapon = { type: "weapon", system: { mastery: "vex", type: { baseItem: "shortbow", value: "simpleR" } } };
  const trained = { system: { traits: { weaponProf: { mastery: { value: new Set(["shortbow"]) } } } } };
  const untrained = { system: { traits: { weaponProf: { mastery: { value: new Set(["longsword"]) } } } } };
  assert.equal(evaluate([entry], { actor: trained, weapon }), true);
  assert.equal(evaluate([entry], { actor: untrained, weapon }), false);
  const sapWeapon = { type: "weapon", system: { mastery: "sap", type: { baseItem: "shortbow" } } };
  assert.equal(evaluate([entry], { actor: trained, weapon: sapWeapon }), false);
  assert.equal(evaluate([entry], { actor: trained, weapon: null }), false);
});

// ---- v0.5 caster-state matchers ---------------------------------------

test("heal-roll: heal activity with a healing-typed roll matches", () => {
  const entry = { type: "trigger", kind: "heal-roll" };
  const healCtx = {
    activity: { type: "heal", item: { type: "spell", system: { level: 1 } } },
    config: { rolls: [{ options: { type: "healing", types: ["healing"] } }] },
  };
  assert.equal(evaluate([entry], healCtx), true);
});

test("heal-roll: temphp-only heal activity rejects (not 'restoring HP')", () => {
  const entry = { type: "trigger", kind: "heal-roll" };
  const falseLifeCtx = {
    activity: { type: "heal", item: { type: "spell", system: { level: 1 } } },
    config: { rolls: [{ options: { type: "temphp", types: ["temphp"] } }] },
  };
  assert.equal(evaluate([entry], falseLifeCtx), false);
});

test("heal-roll: damage activity rejects even when a healing-typed roll is present", () => {
  const entry = { type: "trigger", kind: "heal-roll" };
  const attackCtx = {
    activity: { type: "attack", item: { type: "weapon" } },
    config: { rolls: [{ options: { type: "healing" } }] },
  };
  assert.equal(evaluate([entry], attackCtx), false);
});

test("heal-roll: reads Roll instances at postDamageRollConfiguration (ctx.rolls) too", () => {
  const entry = { type: "trigger", kind: "heal-roll" };
  const ctx = {
    activity: { type: "heal", item: { type: "spell" } },
    rolls: [{ options: { type: "healing" } }],
  };
  assert.equal(evaluate([entry], ctx), true);
  assert.equal(evaluate([entry], { ...ctx, rolls: [] }), false);
});

test("heal-roll: composes with spell-cast minLevel gate (heal ride the damage ctx)", () => {
  const entries = [
    { type: "trigger", kind: "heal-roll" },
    { type: "trigger", kind: "spell-cast", minLevel: 1 },
  ];
  const cureWounds = {
    activity: { type: "heal", item: { type: "spell", system: { level: 1 } } },
    config: { rolls: [{ options: { type: "healing" } }] },
  };
  assert.equal(evaluate(entries, cureWounds), true);
  // A healing consumable (potion item) is not a spell — rejects on the gate.
  const potion = {
    activity: { type: "heal", item: { type: "consumable", system: {} } },
    config: { rolls: [{ options: { type: "healing" } }] },
  };
  assert.equal(evaluate(entries, potion), false);
});

test("self-has-effect-named: matches active applied effect by case-insensitive substring", () => {
  const entry = { type: "condition", kind: "self-has-effect-named", value: "Innate Sorcery" };
  const withEffect = { appliedEffects: [{ name: "innate sorcery", disabled: false }] };
  const withPrefixed = { appliedEffects: [{ name: "Innate Sorcery: Active", disabled: false }] };
  const without = { appliedEffects: [{ name: "Bless", disabled: false }] };
  assert.equal(evaluate([entry], { actor: withEffect }), true);
  assert.equal(evaluate([entry], { actor: withPrefixed }), true);
  assert.equal(evaluate([entry], { actor: without }), false);
  assert.equal(evaluate([entry], { actor: {} }), false);
  assert.equal(evaluate([entry], {}), false);
});

test("self-has-effect-named: falls back to raw effects collection and skips disabled", () => {
  const entry = { type: "condition", kind: "self-has-effect-named", value: "Innate Sorcery" };
  const disabledOnly = { effects: [{ name: "Innate Sorcery", disabled: true }] };
  const enabled = { effects: [{ name: "Innate Sorcery", disabled: false }] };
  assert.equal(evaluate([entry], { actor: disabledOnly }), false);
  assert.equal(evaluate([entry], { actor: enabled }), true);
});

test("self-has-effect-named: empty or unresolved-param value conservative-rejects", () => {
  assert.equal(evaluate(
    [{ type: "condition", kind: "self-has-effect-named", value: "" }],
    { actor: { appliedEffects: [{ name: "" }] } }
  ), false);
  assert.equal(evaluate(
    [{ type: "condition", kind: "self-has-effect-named", value: "{feature}" }],
    { actor: { appliedEffects: [{ name: "{feature}" }] }, subscription: { parameters: {} } }
  ), false);
});

test("attack-classification: matches activity.attack.type.classification exactly", () => {
  const entry = { type: "condition", kind: "attack-classification", value: "spell" };
  const spellAttack = { activity: { attack: { type: { classification: "spell" } } } };
  const weaponAttack = { activity: { attack: { type: { classification: "weapon" } } } };
  assert.equal(evaluate([entry], spellAttack), true);
  assert.equal(evaluate([entry], weaponAttack), false);
  assert.equal(evaluate([entry], { activity: {} }), false);   // non-attack activity
  assert.equal(evaluate([entry], {}), false);
});

test("target-other-than-self: needs at least one target resolving to a different actor", () => {
  const entry = { type: "condition", kind: "target-other-than-self" };
  const self = { id: "cleric-1" };
  const ally = { actor: { id: "fighter-1" } };
  const selfTarget = { actor: { id: "cleric-1" } };
  assert.equal(evaluate([entry], { actor: self, targets: [ally] }), true);
  assert.equal(evaluate([entry], { actor: self, targets: [selfTarget, ally] }), true);
  assert.equal(evaluate([entry], { actor: self, targets: [selfTarget] }), false);
  assert.equal(evaluate([entry], { actor: self, targets: [] }), false);
  assert.equal(evaluate([entry], { actor: self }), false);
  // A targeted token with no actor doesn't count as "someone else".
  assert.equal(evaluate([entry], { actor: self, targets: [{ actor: null }] }), false);
});
