import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validate,
  merge,
  indexByHook,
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

test("indexByHook: groups rule IDs by hook name", () => {
  const lib = {
    a: { id: "a", on: { hook: "X" } },
    b: { id: "b", on: { hook: "X" } },
    c: { id: "c", on: { hook: "Y" } },
  };
  const idx = indexByHook(lib);
  assert.deepEqual(idx.X.sort(), ["a", "b"]);
  assert.deepEqual(idx.Y, ["c"]);
});

test("indexByHook: skips rules without on.hook", () => {
  const lib = { a: { id: "a", on: {} } };
  assert.deepEqual(indexByHook(lib), {});
});
