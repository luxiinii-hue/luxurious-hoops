import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEffect, applyPipeline } from "../scripts/engine/effects.js";

const mkCtx = (overrides = {}) => ({
  actor: { system: { attributes: { prof: 4 } } },
  rule: { id: "test-rule" },
  subscription: { subscriptionId: "sub-1", parameters: { element: "fire" } },
  messageId: "msg-1",
  config: { rolls: [{ parts: [] }], criticalThreshold: 20 },
  rolls: [],
  ...overrides,
});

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

test("crit-threshold: lowers threshold; ledger captures change", () => {
  const ctx = mkCtx();
  let out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  assert.equal(ctx.config.criticalThreshold, 19);
  assert.deepEqual(out.ledger, [{ kind: "crit-threshold-set", value: 19, previous: 20 }]);

  out = applyEffect({ kind: "crit-threshold", value: 18 }, ctx);
  assert.equal(ctx.config.criticalThreshold, 18);
  assert.deepEqual(out.ledger, [{ kind: "crit-threshold-set", value: 18, previous: 19 }]);

  out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  // Not lowered; ledger suppressed when no actual change.
  assert.equal(ctx.config.criticalThreshold, 18);
  assert.deepEqual(out.ledger, []);
});

test("crit-threshold: sets when config exists but criticalThreshold missing", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: [] }] } });
  const out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  assert.equal(ctx.config.criticalThreshold, 19);
  assert.equal(out.ledger.length, 1);
  assert.equal(out.ledger[0].previous, undefined);
});

test("dice-floor: rewrites results, ledger records dice touched", () => {
  const ctx = mkCtx({
    rolls: [
      { terms: [{ faces: 6, results: [{ result: 1 }, { result: 2 }, { result: 3 }, { result: 6 }] }] }
    ],
  });
  const out = applyEffect({ kind: "dice-floor", faces: 6, min: 3 }, ctx);
  const results = ctx.rolls[0].terms[0].results.map(r => r.result);
  assert.deepEqual(results, [3, 3, 3, 6]);
  assert.deepEqual(out.ledger, [{ kind: "dice-floor-applied", min: 3, faces: 6, diceTouched: 2 }]);
});

test("dice-floor: ignores terms with non-matching face count; ledger reports zero touched", () => {
  const ctx = mkCtx({
    rolls: [
      { terms: [{ faces: 8, results: [{ result: 1 }, { result: 8 }] }] }
    ],
  });
  const out = applyEffect({ kind: "dice-floor", faces: 6, min: 3 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].results.map(r => r.result), [1, 8]);
  assert.deepEqual(out.ledger, []);
});

test("dice-floor: omitting faces applies to all dice", () => {
  const ctx = mkCtx({
    rolls: [
      { terms: [
          { faces: 6, results: [{ result: 1 }, { result: 6 }] },
          { faces: 12, results: [{ result: 1 }, { result: 12 }] },
        ]
      }
    ],
  });
  const out = applyEffect({ kind: "dice-floor", min: 2 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].results.map(r => r.result), [2, 6]);
  assert.deepEqual(ctx.rolls[0].terms[1].results.map(r => r.result), [2, 12]);
  assert.equal(out.ledger[0].diceTouched, 2);
  assert.equal(out.ledger[0].faces, null);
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
