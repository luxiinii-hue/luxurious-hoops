import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validate,
  merge,
  indexByHook,
  ruleParts,
  REQUIRED_RULE_FIELDS,
} from "../scripts/engine/rule-loader.js";

const goodRule = {
  id: "test-rule",
  schemaVersion: 1,
  name: "Test",
  on: { hook: "dnd5e.preRollDamage" },
  match: [],
  do: [],
};

test("validate: passes for minimum required fields", () => {
  const { ok, errors } = validate(goodRule);
  assert.equal(ok, true);
  assert.equal(errors.length, 0);
});

test("validate: flags every missing required field", () => {
  const { ok, errors } = validate({ id: "x" });
  assert.equal(ok, false);
  for (const field of REQUIRED_RULE_FIELDS) {
    if (field === "id") continue;
    assert.ok(errors.some(e => e.includes(field)), `expected error for ${field}`);
  }
});

test("validate: rejects non-object input", () => {
  assert.equal(validate(null).ok, false);
  assert.equal(validate("string").ok, false);
  assert.equal(validate(42).ok, false);
});

test("validate: on.hook must be a string", () => {
  const r = { ...goodRule, on: { hook: 42 } };
  const { ok, errors } = validate(r);
  assert.equal(ok, false);
  assert.ok(errors.some(e => e.includes("on.hook")));
});

test("validate: match and do must be arrays", () => {
  assert.equal(validate({ ...goodRule, match: "not-array" }).ok, false);
  assert.equal(validate({ ...goodRule, do: "not-array" }).ok, false);
});

test("validate: parameters array constraint when present", () => {
  assert.equal(validate({ ...goodRule, parameters: "nope" }).ok, false);
  assert.equal(validate({ ...goodRule, parameters: [] }).ok, true);
});

const goodPartsRule = {
  id: "multi-rule",
  schemaVersion: 1,
  name: "Multi",
  parts: [
    { on: { hook: "dnd5e.postUseActivity" }, match: [], do: [] },
    { on: { hook: "dnd5e.preRollAttack" }, match: [], do: [] },
  ],
};

test("validate: passes for multi-part shape", () => {
  const { ok, errors } = validate(goodPartsRule);
  assert.equal(ok, true, errors.join(", "));
});

test("validate: rejects a rule with both top-level on/match/do and parts", () => {
  const { ok, errors } = validate({ ...goodRule, parts: goodPartsRule.parts });
  assert.equal(ok, false);
  assert.ok(errors.some(e => e.includes("not both")));
});

test("validate: rejects empty or non-array parts", () => {
  assert.equal(validate({ id: "x", schemaVersion: 1, name: "X", parts: [] }).ok, false);
  assert.equal(validate({ id: "x", schemaVersion: 1, name: "X", parts: "nope" }).ok, false);
});

test("validate: part errors are prefixed with the part index", () => {
  const r = {
    id: "x", schemaVersion: 1, name: "X",
    parts: [
      { on: { hook: "dnd5e.preRollAttack" }, match: [], do: [] },
      { on: {}, match: "nope", do: [] },
    ],
  };
  const { ok, errors } = validate(r);
  assert.equal(ok, false);
  assert.ok(errors.some(e => e.includes("parts[1].on.hook")));
  assert.ok(errors.some(e => e.includes("parts[1].match")));
});

test("ruleParts: legacy rule views as a single part without mutating the rule", () => {
  const parts = ruleParts(goodRule);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].on, goodRule.on);
  assert.equal(parts[0].match, goodRule.match);
  assert.equal(parts[0].do, goodRule.do);
  assert.equal(goodRule.parts, undefined);
});

test("ruleParts: multi-part rule returns its parts array as-is", () => {
  assert.equal(ruleParts(goodPartsRule), goodPartsRule.parts);
});

test("merge: built-in only", () => {
  const out = merge({ a: { id: "a" } }, {});
  assert.deepEqual(Object.keys(out), ["a"]);
});

test("merge: world overrides built-in by ID", () => {
  const built = { a: { id: "a", name: "built-in" } };
  const world = { a: { id: "a", name: "world-override" } };
  const out = merge(built, world);
  assert.equal(out.a.name, "world-override");
});

test("merge: combines disjoint sources", () => {
  const out = merge({ a: { id: "a" } }, { b: { id: "b" } });
  assert.deepEqual(Object.keys(out).sort(), ["a", "b"]);
});

test("merge: tolerates null inputs", () => {
  assert.deepEqual(merge(null, null), {});
  assert.deepEqual(Object.keys(merge({ a: { id: "a" } }, null)), ["a"]);
});

test("indexByHook: groups {ruleId, partIndex} entries by hook name", () => {
  const lib = {
    a: { id: "a", on: { hook: "X" } },
    b: { id: "b", on: { hook: "X" } },
    c: { id: "c", on: { hook: "Y" } },
  };
  const idx = indexByHook(lib);
  assert.deepEqual(idx.X, [
    { ruleId: "a", partIndex: 0 },
    { ruleId: "b", partIndex: 0 },
  ]);
  assert.deepEqual(idx.Y, [{ ruleId: "c", partIndex: 0 }]);
});

test("indexByHook: multi-part rule indexes each part under its own hook", () => {
  const lib = {
    m: {
      id: "m",
      parts: [
        { on: { hook: "X" }, match: [], do: [] },
        { on: { hook: "Y" }, match: [], do: [] },
        { on: { hook: "X" }, match: [], do: [] },
      ],
    },
  };
  const idx = indexByHook(lib);
  assert.deepEqual(idx.X, [
    { ruleId: "m", partIndex: 0 },
    { ruleId: "m", partIndex: 2 },
  ]);
  assert.deepEqual(idx.Y, [{ ruleId: "m", partIndex: 1 }]);
});

test("indexByHook: skips rules without on.hook", () => {
  const lib = { a: { id: "a", on: {} } };
  assert.deepEqual(indexByHook(lib), {});
});
