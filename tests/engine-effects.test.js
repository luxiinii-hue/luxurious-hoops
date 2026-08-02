import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyEffect,
  applyPipeline,
  collectBypassTypes,
  applyIgnoreResistance,
  RESISTANCE_BYPASS_PREFIX,
  evaluateSimpleSum,
  resolveRollDataRefs,
} from "../scripts/engine/effects.js";

const mkCtx = (overrides = {}) => ({
  actor: { system: { attributes: { prof: 4 } } },
  rule: { id: "test-rule" },
  subscription: { subscriptionId: "sub-1", parameters: { element: "fire" } },
  messageId: "msg-1",
  // dnd5e 5.2.1 shape: crit threshold lives on the roll's own options
  // (seeded from activity.criticalThreshold), not on the config.
  config: { rolls: [{ parts: [], options: { criticalSuccess: 20 } }] },
  rolls: [],
  ...overrides,
});

// dnd5e 5.2.1 postDamageRollConfiguration hands us built-but-unevaluated
// Roll instances: Die terms carry faces + a modifiers array; the damage
// type sits on roll.options.
const mkDie = (faces, modifiers = []) => ({ faces, modifiers });

test("consume-cooldown: emits set-cooldown dispatch + cooldown-consumed ledger", () => {
  const ctx = mkCtx();
  const out = applyEffect({ kind: "consume-cooldown", key: "once-per-turn" }, ctx);
  assert.deepEqual(out.dispatch, [{
    kind: "set-cooldown",
    subscriptionId: "sub-1",
    key: "once-per-turn",
    messageId: "msg-1",
  }]);
  assert.deepEqual(out.ledger, [{
    kind: "cooldown-consumed",
    key: "once-per-turn",
    subscriptionId: "sub-1",
  }]);
});

test("consume-cooldown: messageId null when missing from ctx", () => {
  const ctx = mkCtx({ messageId: undefined });
  const out = applyEffect({ kind: "consume-cooldown", key: "once-per-turn" }, ctx);
  assert.equal(out.dispatch[0].messageId, null);
});

test("add-damage-part: pushes bracket-flavored string into first damage roll AND emits ledger", () => {
  const ctx = mkCtx();
  const out = applyEffect(
    { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    ctx
  );
  // dnd5e 5.x parts are strings with bracket-flavor type annotation.
  // Single-term formula -> no parens needed.
  assert.equal(ctx.config.rolls[0].parts.length, 1);
  assert.equal(ctx.config.rolls[0].parts[0], "4[fire]");

  assert.deepEqual(out.dispatch, []);
  assert.equal(out.ledger.length, 1);
  assert.equal(out.ledger[0].kind, "damage-added");
  assert.equal(out.ledger[0].formula, "4");
  assert.equal(out.ledger[0].formulaRaw, "@attributes.prof");
  assert.equal(out.ledger[0].type, "fire");
  assert.equal(out.ledger[0].source, "proficiency bonus");
});

test("add-damage-part: multi-term formula wraps in parens before flavor", () => {
  const ctx = mkCtx();
  const out = applyEffect(
    { kind: "add-damage-part", formula: "1d6 + 2", type: "fire" },
    ctx
  );
  assert.equal(ctx.config.rolls[0].parts[0], "(1d6 + 2)[fire]");
  assert.equal(out.ledger[0].formula, "1d6 + 2");
});

test("add-damage-part: no type yields a bare formula string (no brackets)", () => {
  const ctx = mkCtx();
  const out = applyEffect(
    { kind: "add-damage-part", formula: "@attributes.prof", type: "" },
    ctx
  );
  assert.equal(ctx.config.rolls[0].parts[0], "4");
  assert.equal(out.ledger[0].type, "");
});

test("add-damage-part: ledger source null for unknown formula", () => {
  const ctx = mkCtx();
  const out = applyEffect(
    { kind: "add-damage-part", formula: "1d4", type: "{element}" },
    ctx
  );
  assert.equal(out.ledger[0].source, null);
});

test("add-damage-part: no rolls[0] -> empty ledger, no throw, no push", () => {
  const ctx = mkCtx({ config: undefined });
  const out = applyEffect({ kind: "add-damage-part", formula: "1d4", type: "fire" }, ctx);
  assert.deepEqual(out.ledger, []);
  assert.deepEqual(out.dispatch, []);
});

test("crit-threshold: lowers rolls[0].options.criticalSuccess; ledger captures change", () => {
  const ctx = mkCtx();
  let out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  assert.equal(ctx.config.rolls[0].options.criticalSuccess, 19);
  assert.deepEqual(out.ledger, [{ kind: "crit-threshold-set", value: 19, previous: 20 }]);

  out = applyEffect({ kind: "crit-threshold", value: 18 }, ctx);
  assert.equal(ctx.config.rolls[0].options.criticalSuccess, 18);
  assert.deepEqual(out.ledger, [{ kind: "crit-threshold-set", value: 18, previous: 19 }]);

  out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  // Not lowered; ledger suppressed when no actual change.
  assert.equal(ctx.config.rolls[0].options.criticalSuccess, 18);
  assert.deepEqual(out.ledger, []);
});

test("crit-threshold: creates options when the roll has none", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: [] }] } });
  const out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  assert.equal(ctx.config.rolls[0].options.criticalSuccess, 19);
  assert.equal(out.ledger.length, 1);
  assert.equal(out.ledger[0].previous, undefined);
});

test("crit-threshold: no rolls[0] -> no-op, no throw", () => {
  const ctx = mkCtx({ config: {} });
  const out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  assert.deepEqual(out, { dispatch: [], ledger: [] });
  const ctx2 = mkCtx({ config: undefined });
  const out2 = applyEffect({ kind: "crit-threshold", value: 19 }, ctx2);
  assert.deepEqual(out2, { dispatch: [], ledger: [] });
});

test("dice-floor: pushes min modifier onto Die terms of unevaluated rolls", () => {
  const ctx = mkCtx({
    rolls: [{ terms: [mkDie(6), { operator: "+" }, mkDie(6)] }],
  });
  const out = applyEffect({ kind: "dice-floor", faces: 6, min: 3 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].modifiers, ["min3"]);
  assert.deepEqual(ctx.rolls[0].terms[2].modifiers, ["min3"]);
  assert.deepEqual(out.ledger, [{
    kind: "dice-floor-applied", min: 3, faces: 6, damageType: null, diceTouched: 2,
  }]);
});

test("dice-floor: idempotent — re-fire doesn't stack duplicate modifiers", () => {
  const ctx = mkCtx({ rolls: [{ terms: [mkDie(6, ["min3"])] }] });
  const out = applyEffect({ kind: "dice-floor", min: 3 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].modifiers, ["min3"]);
  assert.deepEqual(out.ledger, []);
});

test("dice-floor: ignores terms with non-matching face count", () => {
  const ctx = mkCtx({ rolls: [{ terms: [mkDie(8)] }] });
  const out = applyEffect({ kind: "dice-floor", faces: 6, min: 3 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].modifiers, []);
  assert.deepEqual(out.ledger, []);
});

test("dice-floor: omitting faces applies to all dice; non-Die terms skipped", () => {
  const ctx = mkCtx({
    rolls: [{ terms: [mkDie(6), { operator: "+" }, mkDie(12), { number: 2 }] }],
  });
  const out = applyEffect({ kind: "dice-floor", min: 2 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].modifiers, ["min2"]);
  assert.deepEqual(ctx.rolls[0].terms[2].modifiers, ["min2"]);
  assert.equal(out.ledger[0].diceTouched, 2);
  assert.equal(out.ledger[0].faces, null);
});

test("dice-floor: damageType filter only touches matching rolls, resolves {param}", () => {
  const ctx = mkCtx({
    rolls: [
      { options: { type: "fire" }, terms: [mkDie(6)] },
      { options: { type: "cold" }, terms: [mkDie(6)] },
      { options: { types: ["fire", "radiant"] }, terms: [mkDie(8)] },
    ],
  });
  const out = applyEffect({ kind: "dice-floor", min: 2, damageType: "{element}" }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].modifiers, ["min2"]);
  assert.deepEqual(ctx.rolls[1].terms[0].modifiers, []);          // cold untouched
  assert.deepEqual(ctx.rolls[2].terms[0].modifiers, ["min2"]);    // types array match
  assert.equal(out.ledger[0].damageType, "fire");
  assert.equal(out.ledger[0].diceTouched, 2);
});

test("applyPipeline: runs effects in order, accumulates dispatch + ledger", () => {
  const ctx = mkCtx();
  const out = applyPipeline(
    [
      { kind: "consume-cooldown", key: "once-per-turn" },
      { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    ],
    ctx
  );
  assert.equal(out.dispatch.length, 1);
  assert.equal(out.dispatch[0].kind, "set-cooldown");
  assert.equal(out.ledger.length, 2);
  assert.equal(out.ledger[0].kind, "cooldown-consumed");
  assert.equal(out.ledger[1].kind, "damage-added");
  assert.equal(ctx.config.rolls[0].parts.length, 1);
});

test("applyPipeline: unknown effect kind is a no-op", () => {
  const ctx = mkCtx();
  const out = applyPipeline([{ kind: "unknown-effect" }], ctx);
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

test("applyPipeline: non-array input returns empty dispatch + ledger", () => {
  assert.deepEqual(applyPipeline(undefined, mkCtx()), { dispatch: [], ledger: [] });
  assert.deepEqual(applyPipeline("not-an-array", mkCtx()), { dispatch: [], ledger: [] });
});

test("applyEffect: 'if' condition skips effect when class level too low", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 4 } },
      items: [{ type: "class", name: "Warlock", system: { levels: 5 } }],
    },
  });
  const out = applyEffect(
    {
      kind: "add-damage-part", formula: "@abilities.con.mod", type: "fire",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
    ctx
  );
  assert.equal(ctx.config.rolls[0].parts.length, 0);
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

test("applyEffect: 'if' condition runs effect when class level meets threshold", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 4 } },
      items: [{ type: "class", name: "Warlock", system: { levels: 6 } }],
    },
  });
  const out = applyEffect(
    {
      kind: "add-damage-part", formula: "1d4", type: "fire",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
    ctx
  );
  assert.equal(ctx.config.rolls[0].parts.length, 1);
  assert.equal(ctx.config.rolls[0].parts[0], "1d4[fire]");
  assert.equal(out.ledger.length, 1);
});

test("applyPipeline: full Genie's Wrath WL14 shape adds three damage parts + 4 ledger entries", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 5 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
      items: [{ type: "class", name: "Warlock", system: { levels: 14 } }],
    },
  });
  const wrathPipeline = [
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
  ];
  const out = applyPipeline(wrathPipeline, ctx);
  assert.equal(ctx.config.rolls[0].parts.length, 3);
  assert.equal(out.dispatch.length, 1);
  assert.equal(out.ledger.length, 4);
  assert.equal(out.ledger.filter(l => l.kind === "damage-added").length, 3);
});

test("applyPipeline: Genie's Wrath WL5 shape adds one damage part (PB only)", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 3 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
      items: [{ type: "class", name: "Warlock", system: { levels: 5 } }],
    },
  });
  const wrathPipeline = [
    { kind: "consume-cooldown", key: "once-per-turn" },
    { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    {
      kind: "add-damage-part", formula: "@abilities.con.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
  ];
  const out = applyPipeline(wrathPipeline, ctx);
  assert.equal(ctx.config.rolls[0].parts.length, 1);
  assert.equal(ctx.config.rolls[0].parts[0], "3[fire]");
  assert.equal(out.ledger.filter(l => l.kind === "damage-added").length, 1);
});

// ---- v0.3 appliers ------------------------------------------------------

test("add-attack-bonus: creates parts array (undefined at preRollAttack) and pushes formula", () => {
  // dnd5e 5.2.1: attack config rolls[0] has options but NO parts until
  // _buildAttackConfig runs after the pre-hook.
  const ctx = mkCtx({ config: { rolls: [{ options: { criticalSuccess: 20 } }] } });
  const out = applyEffect({ kind: "add-attack-bonus", formula: "2" }, ctx);
  assert.deepEqual(ctx.config.rolls[0].parts, ["2"]);
  assert.equal(out.ledger.length, 1);
  assert.deepEqual(out.ledger[0], {
    kind: "attack-bonus-added", formula: "2", formulaRaw: "2", source: null,
  });
});

test("add-attack-bonus: appends to existing parts, resolves @paths", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: ["1d4"] }] } });
  const out = applyEffect({ kind: "add-attack-bonus", formula: "@attributes.prof" }, ctx);
  assert.deepEqual(ctx.config.rolls[0].parts, ["1d4", "4"]);
  assert.equal(out.ledger[0].source, "proficiency bonus");
});

test("add-attack-bonus: no rolls[0] or empty formula -> no-op", () => {
  const out1 = applyEffect({ kind: "add-attack-bonus", formula: "2" }, mkCtx({ config: {} }));
  assert.deepEqual(out1, { dispatch: [], ledger: [] });
  const out2 = applyEffect({ kind: "add-attack-bonus", formula: "" }, mkCtx());
  assert.deepEqual(out2, { dispatch: [], ledger: [] });
});

const mkDamageCtx = (damages, overrides = {}) => mkCtx({
  actor: { system: { attributes: { prof: 3 } } },
  damages,
  options: {},
  config: undefined,
  ...overrides,
});

test("subtract-damage: shared budget across matching types, floors at 0", () => {
  const damages = [
    { value: 2, type: "bludgeoning" },
    { value: 10, type: "fire" },
    { value: 4, type: "slashing" },
  ];
  const ctx = mkDamageCtx(damages);
  const out = applyEffect({
    kind: "subtract-damage",
    amount: "@attributes.prof",
    damageTypes: ["bludgeoning", "piercing", "slashing"],
  }, ctx);
  // Budget 3: 2 off the bludgeoning (floored to 0), 1 off the slashing.
  assert.equal(damages[0].value, 0);
  assert.equal(damages[1].value, 10);   // fire untouched
  assert.equal(damages[2].value, 3);
  assert.deepEqual(out.ledger, [{
    kind: "damage-reduced", amount: 3, applied: 3,
    damageTypes: ["bludgeoning", "piercing", "slashing"],
  }]);
});

test("subtract-damage: applied can be less than amount when damage runs out", () => {
  const damages = [{ value: 1, type: "slashing" }];
  const ctx = mkDamageCtx(damages);
  const out = applyEffect({
    kind: "subtract-damage", amount: "5", damageTypes: ["slashing"],
  }, ctx);
  assert.equal(damages[0].value, 0);
  assert.equal(out.ledger[0].applied, 1);
});

test("subtract-damage: no matching types -> no ledger, damages untouched", () => {
  const damages = [{ value: 8, type: "fire" }];
  const ctx = mkDamageCtx(damages);
  const out = applyEffect({
    kind: "subtract-damage", amount: "3", damageTypes: ["slashing"],
  }, ctx);
  assert.equal(damages[0].value, 8);
  assert.deepEqual(out.ledger, []);
});

test("subtract-damage: NaN / non-positive amount -> no-op", () => {
  const damages = [{ value: 8, type: "slashing" }];
  const out1 = applyEffect(
    { kind: "subtract-damage", amount: "@nope.missing", damageTypes: ["slashing"] },
    mkDamageCtx(damages)
  );
  assert.deepEqual(out1, { dispatch: [], ledger: [] });
  const out2 = applyEffect(
    { kind: "subtract-damage", amount: "0", damageTypes: ["slashing"] },
    mkDamageCtx(damages)
  );
  assert.deepEqual(out2, { dispatch: [], ledger: [] });
  assert.equal(damages[0].value, 8);
});

test("subtract-damage: idempotency tag on options blocks re-entry per subscription", () => {
  const damages = [{ value: 10, type: "slashing" }];
  const options = {};
  const ctx = mkDamageCtx(damages, { options });
  const effect = { kind: "subtract-damage", amount: "3", damageTypes: ["slashing"] };
  applyEffect(effect, ctx);
  assert.equal(damages[0].value, 7);
  // Same subscription re-traverses the path (Midi + dnd5e double-call).
  const out2 = applyEffect(effect, mkDamageCtx(damages, { options }));
  assert.deepEqual(out2, { dispatch: [], ledger: [] });
  assert.equal(damages[0].value, 7);
  assert.deepEqual(options._hoopEffects, { "sub-1": true });
});

// ---- v0.3 rule pipeline shapes ------------------------------------------

test("applyPipeline: Sneak Attack shape pushes untyped scaled dice + consumes cooldown", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 3 } },
      items: [{ type: "class", name: "Rogue", system: { identifier: "rogue", levels: 5 } }],
    },
  });
  const out = applyPipeline(
    [
      { kind: "consume-cooldown", key: "once-per-turn" },
      { kind: "add-damage-part", formula: "{calc:half-level-dice:rogue:d6}" },
    ],
    ctx
  );
  // Untyped part — inherits the weapon roll's damage type, per RAW.
  assert.deepEqual(ctx.config.rolls[0].parts, ["3d6"]);
  assert.equal(out.dispatch[0].kind, "set-cooldown");
  assert.equal(out.ledger.filter(l => l.kind === "damage-added").length, 1);
});

test("applyEffect: Elemental Adept shape floors only the chosen element's rolls", () => {
  const ctx = mkCtx({
    subscription: { subscriptionId: "sub-ea", parameters: { element: "fire" } },
    rolls: [
      { options: { type: "fire" }, terms: [mkDie(10)] },
      { options: { type: "cold" }, terms: [mkDie(10)] },
    ],
  });
  const out = applyEffect({ kind: "dice-floor", min: 2, damageType: "{element}" }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].modifiers, ["min2"]);
  assert.deepEqual(ctx.rolls[1].terms[0].modifiers, []);
  assert.equal(out.ledger[0].damageType, "fire");
});

// ---- v0.4 mark / advantage appliers ------------------------------------

const mkTarget = (n) => ({
  name: `T${n}`,
  tokenUuid: `Scene.s.Token.t${n}`,
  actorUuid: `Scene.s.Token.t${n}.Actor.a${n}`,
});

test("mark-target: one set-mark descriptor per current target, entry built from combat snapshot", () => {
  const ctx = mkCtx({
    targets: [mkTarget(1), mkTarget(2)],
    combat: null,
    actor: { id: "marker1", system: {} },
  });
  const out = applyEffect(
    { kind: "mark-target", key: "curse", maxTargets: 1, expiry: { kind: "rounds", rounds: 10 } },
    ctx
  );
  assert.equal(out.dispatch.length, 2);
  for (const d of out.dispatch) {
    assert.equal(d.kind, "set-mark");
    assert.equal(d.subscriptionId, "sub-1");
    assert.equal(d.key, "curse");
    assert.equal(d.maxTargets, 1);
    assert.deepEqual(d.entry.expiry, { kind: "rounds", rounds: 10 });
    assert.equal(d.entry.combat, null);
  }
  assert.deepEqual(out.ledger, [{ kind: "target-marked", key: "curse", targets: ["T1", "T2"] }]);
});

test("mark-target: no targets selected -> empty output (warn-once path)", () => {
  const out = applyEffect({ kind: "mark-target", key: "curse" }, mkCtx({ targets: [] }));
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

test("consume-mark: clears exactly the matched live marks", () => {
  const t1 = mkTarget(1);
  const markState = {
    "sub-1": {
      vex: [
        { targetTokenUuid: t1.tokenUuid, targetActorUuid: t1.actorUuid, appliedAt: 1, combat: null, expiry: { kind: "end-of-marker-next-turn" } },
        { targetTokenUuid: "Scene.s.Token.t9", targetActorUuid: "A.9", appliedAt: 1, combat: null, expiry: { kind: "end-of-marker-next-turn" } },
      ],
    },
  };
  const ctx = mkCtx({ targets: [t1], markState, combat: null });
  const out = applyEffect({ kind: "consume-mark", key: "vex" }, ctx);
  assert.deepEqual(out.dispatch, [{
    kind: "clear-mark",
    subscriptionId: "sub-1",
    key: "vex",
    targetTokenUuid: t1.tokenUuid,
    targetActorUuid: t1.actorUuid,
  }]);
  assert.deepEqual(out.ledger, [{ kind: "mark-consumed", key: "vex" }]);
});

test("consume-mark: nothing matched -> empty output", () => {
  const out = applyEffect(
    { kind: "consume-mark", key: "vex" },
    mkCtx({ targets: [mkTarget(1)], markState: {}, combat: null })
  );
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

test("set-advantage: writes the rolls[0].options.advantage BOOLEAN (not advantageMode)", () => {
  const ctx = mkCtx({ config: { rolls: [{ options: {} }] } });
  const out = applyEffect({ kind: "set-advantage" }, ctx);
  assert.equal(ctx.config.rolls[0].options.advantage, true);
  assert.equal("advantageMode" in ctx.config.rolls[0].options, false);
  assert.deepEqual(out.ledger, [{ kind: "advantage-granted" }]);
});

test("set-advantage: creates options when missing; skips cleanly without rolls[0]", () => {
  const ctx = mkCtx({ config: { rolls: [{}] } });
  applyEffect({ kind: "set-advantage" }, ctx);
  assert.equal(ctx.config.rolls[0].options.advantage, true);

  const out = applyEffect({ kind: "set-advantage" }, mkCtx({ config: { rolls: [] } }));
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

// ---- v0.4.1 live-parser guard (Roll.validate) --------------------------

test("add-damage-part: skips a part the live Roll parser rejects instead of pushing it", () => {
  globalThis.Roll = { validate: (f) => !String(f).includes("[") };  // pretend flavor is unsupported
  try {
    const ctx = mkCtx({ config: { rolls: [{ parts: [] }] } });
    const rejected = applyEffect(
      { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
      ctx
    );
    assert.deepEqual(ctx.config.rolls[0].parts, []);
    assert.deepEqual(rejected, { dispatch: [], ledger: [] });

    const accepted = applyEffect({ kind: "add-damage-part", formula: "@attributes.prof" }, ctx);
    assert.deepEqual(ctx.config.rolls[0].parts, ["4"]);
    assert.equal(accepted.ledger.length, 1);
  } finally {
    delete globalThis.Roll;
  }
});

test("add-attack-bonus: same guard applies to attack parts", () => {
  globalThis.Roll = { validate: () => false };
  try {
    const ctx = mkCtx({ config: { rolls: [{ parts: [] }] } });
    const out = applyEffect({ kind: "add-attack-bonus", formula: "2" }, ctx);
    assert.deepEqual(ctx.config.rolls[0].parts, []);
    assert.deepEqual(out, { dispatch: [], ledger: [] });
  } finally {
    delete globalThis.Roll;
  }
});

test("parser guard: without a live Roll global everything passes (pure-test environment)", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: [] }] } });
  applyEffect({ kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" }, ctx);
  assert.deepEqual(ctx.config.rolls[0].parts, ["4[fire]"]);
});

// ---- v0.4 resistance-bypass marker protocol ----------------------------

test("bypass-resistance: tags matching-type rolls with the namespaced marker, idempotently", () => {
  const ctx = mkCtx({
    rolls: [
      { options: { type: "fire", properties: ["mgc"] } },
      { options: { type: "cold", properties: [] } },
    ],
  });
  const marker = `${RESISTANCE_BYPASS_PREFIX}fire`;
  const out = applyEffect({ kind: "bypass-resistance", damageType: "{element}" }, ctx);
  assert.deepEqual(ctx.rolls[0].options.properties, ["mgc", marker]);
  assert.deepEqual(ctx.rolls[1].options.properties, []);
  assert.deepEqual(out.ledger, [{ kind: "resistance-bypassed", damageType: "fire", rollsTagged: 1 }]);

  const again = applyEffect({ kind: "bypass-resistance", damageType: "{element}" }, ctx);
  assert.deepEqual(ctx.rolls[0].options.properties, ["mgc", marker]);
  assert.deepEqual(again, { dispatch: [], ledger: [] });
});

test("bypass-resistance: unresolved damageType or no matching rolls -> empty output", () => {
  const unresolved = applyEffect(
    { kind: "bypass-resistance", damageType: "{missing}" },
    mkCtx({ rolls: [{ options: { type: "fire" } }] })
  );
  assert.deepEqual(unresolved, { dispatch: [], ledger: [] });

  const noMatch = applyEffect(
    { kind: "bypass-resistance", damageType: "{element}" },
    mkCtx({ rolls: [{ options: { type: "cold" } }] })
  );
  assert.deepEqual(noMatch, { dispatch: [], ledger: [] });
});

test("collectBypassTypes: reads markers from Set or Array properties", () => {
  const types = collectBypassTypes([
    { properties: new Set([`${RESISTANCE_BYPASS_PREFIX}fire`, "mgc"]) },
    { properties: [`${RESISTANCE_BYPASS_PREFIX}cold`] },
    { properties: ["sil"] },
    {},
    null,
  ]);
  assert.deepEqual([...types].sort(), ["cold", "fire"]);
});

test("applyIgnoreResistance: creates a Set, merges into an existing Set, respects true", () => {
  const fresh = {};
  assert.equal(applyIgnoreResistance(fresh, new Set(["fire"])), true);
  assert.deepEqual([...fresh.ignore.resistance], ["fire"]);

  const merged = { ignore: { resistance: new Set(["cold"]) } };
  applyIgnoreResistance(merged, new Set(["fire"]));
  assert.deepEqual([...merged.ignore.resistance].sort(), ["cold", "fire"]);

  const all = { ignore: { resistance: true } };
  assert.equal(applyIgnoreResistance(all, new Set(["fire"])), false);
  assert.equal(all.ignore.resistance, true);

  assert.equal(applyIgnoreResistance({}, new Set()), false);
  assert.equal(applyIgnoreResistance(null, new Set(["fire"])), false);
});

// ---- v0.5 casters slice ------------------------------------------------

test("evaluateSimpleSum: plain +/- arithmetic; rejects dice, refs, garbage", () => {
  assert.equal(evaluateSimpleSum("2 + 1 + 2"), 5);
  assert.equal(evaluateSimpleSum("2+3"), 5);
  assert.equal(evaluateSimpleSum("2 - 3"), -1);
  assert.equal(evaluateSimpleSum("-3 + 5"), 2);
  assert.equal(evaluateSimpleSum("2.5 + 1"), 3.5);
  assert.equal(evaluateSimpleSum("7"), 7);
  assert.equal(evaluateSimpleSum("1d6 + 2"), null);
  assert.equal(evaluateSimpleSum("2 + @item.level"), null);
  assert.equal(evaluateSimpleSum("2 ++ 3"), null);
  assert.equal(evaluateSimpleSum(""), null);
  assert.equal(evaluateSimpleSum(undefined), null);
});

test("resolveRollDataRefs: resolves @item.* and @scaling.* from roll data, incl. getters", () => {
  // Mirrors dnd5e's Scaling object: `increase` is a getter, and roll
  // data exposes the instance at data.scaling.
  const scaling = { get increase() { return 2; } };
  const rollData = { item: { level: 1 }, scaling };
  assert.equal(
    resolveRollDataRefs("2 + @item.level + @scaling.increase", rollData),
    "2 + 1 + 2"
  );
  // Unresolved refs stay verbatim so downstream arithmetic rejects loudly.
  assert.equal(resolveRollDataRefs("2 + @nope.missing", rollData), "2 + @nope.missing");
  assert.equal(resolveRollDataRefs(undefined, rollData), undefined);
});

test("heal-actor: computes the amount from actor pass + roll data and emits descriptor + ledger", () => {
  const ctx = mkCtx({
    config: { rolls: [{ parts: [], options: { type: "healing" }, data: { item: { level: 1 }, scaling: { increase: 2 } } }] },
  });
  const out = applyEffect({ kind: "heal-actor", formula: "2 + @item.level + @scaling.increase" }, ctx);
  assert.deepEqual(out.dispatch, [{ kind: "heal-actor", subscriptionId: "sub-1", amount: 5 }]);
  assert.deepEqual(out.ledger, [{ kind: "self-healed", amount: 5 }]);
});

test("heal-actor: base-level cast (scaling 0) yields 2 + slot level", () => {
  const ctx = mkCtx({
    config: { rolls: [{ parts: [], options: { type: "healing" }, data: { item: { level: 1 }, scaling: { increase: 0 } } }] },
  });
  const out = applyEffect({ kind: "heal-actor", formula: "2 + @item.level + @scaling.increase" }, ctx);
  assert.deepEqual(out.dispatch, [{ kind: "heal-actor", subscriptionId: "sub-1", amount: 3 }]);
});

test("heal-actor: non-deterministic or unresolvable formula warns and skips", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: [], data: {} }] } });
  const dice = applyEffect({ kind: "heal-actor", formula: "1d6" }, ctx);
  assert.deepEqual(dice, { dispatch: [], ledger: [] });
  const unresolved = applyEffect({ kind: "heal-actor", formula: "2 + @item.level" }, ctx);
  assert.deepEqual(unresolved, { dispatch: [], ledger: [] });
});

test("heal-actor: zero or negative resolved amount skips", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: [], data: { item: { level: -2 }, scaling: { increase: 0 } } }] } });
  const out = applyEffect({ kind: "heal-actor", formula: "@item.level + 2" }, ctx);
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

test("dice-floor maximize: floors each die at its OWN face count", () => {
  const d4 = mkDie(4);
  const d8 = mkDie(8);
  const ctx = mkCtx({ rolls: [{ options: { type: "healing" }, terms: [d4, d8] }] });
  const out = applyEffect({ kind: "dice-floor", maximize: true, damageType: "healing" }, ctx);
  assert.deepEqual(d4.modifiers, ["min4"]);
  assert.deepEqual(d8.modifiers, ["min8"]);
  assert.deepEqual(out.ledger, [{
    kind: "dice-floor-applied", min: null, maximize: true, faces: null, damageType: "healing", diceTouched: 2,
  }]);
});

test("dice-floor maximize: idempotent re-fire; damageType filter still applies", () => {
  const d6 = mkDie(6, ["min6"]);
  const fireDie = mkDie(6);
  const ctx = mkCtx({ rolls: [
    { options: { type: "healing" }, terms: [d6] },
    { options: { type: "fire" }, terms: [fireDie] },
  ] });
  const out = applyEffect({ kind: "dice-floor", maximize: true, damageType: "healing" }, ctx);
  assert.deepEqual(d6.modifiers, ["min6"]);       // no duplicate
  assert.deepEqual(fireDie.modifiers, []);        // wrong type untouched
  assert.deepEqual(out, { dispatch: [], ledger: [] });  // nothing new touched
});

test("add-damage-part: ledger resolves deterministic roll-data refs to a number", () => {
  const ctx = mkCtx({
    config: { rolls: [{ parts: [], options: { type: "healing" }, data: { item: { level: 1 }, scaling: { increase: 2 } } }] },
  });
  const out = applyEffect(
    { kind: "add-damage-part", formula: "2 + @item.level + @scaling.increase", type: "healing" },
    ctx
  );
  // Deterministic parts push RESOLVED — the roll tooltip reads "5",
  // and the part can't depend on parser treatment of roll-data refs.
  assert.deepEqual(ctx.config.rolls[0].parts, ["5[healing]"]);
  assert.equal(out.ledger[0].formula, "5");
  assert.equal(out.ledger[0].type, "healing");
});

test("add-damage-part: dice formulas keep their formula string in the ledger", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: [], data: {} }] } });
  const out = applyEffect({ kind: "add-damage-part", formula: "1d6", type: "necrotic" }, ctx);
  assert.equal(out.ledger[0].formula, "1d6");
});
