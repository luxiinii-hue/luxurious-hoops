import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getActorValue,
  substituteParams,
  substituteActorValues,
  substituteAll,
} from "../scripts/engine/parameters.js";

const actor = {
  system: {
    attributes: { prof: 4 },
    abilities: { cha: { mod: 3 } },
  },
};

test("getActorValue: walks dot-path", () => {
  assert.equal(getActorValue(actor, "attributes.prof"), 4);
  assert.equal(getActorValue(actor, "abilities.cha.mod"), 3);
});

test("getActorValue: returns undefined for missing path", () => {
  assert.equal(getActorValue(actor, "abilities.str.mod"), undefined);
});

test("getActorValue: returns undefined for null actor", () => {
  assert.equal(getActorValue(null, "attributes.prof"), undefined);
});

test("substituteParams: replaces {param} with value", () => {
  const out = substituteParams("Genie's Wrath ({element})", { element: "fire" });
  assert.equal(out, "Genie's Wrath (fire)");
});

test("substituteParams: leaves unmatched references intact", () => {
  const out = substituteParams("{unknown}", { element: "fire" });
  assert.equal(out, "{unknown}");
});

test("substituteParams: ignores non-string input", () => {
  assert.equal(substituteParams(42, { element: "fire" }), 42);
});

test("substituteActorValues: replaces @path with actor value", () => {
  const out = substituteActorValues("@attributes.prof", actor);
  assert.equal(out, "4");
});

test("substituteActorValues: leaves unmatched references intact", () => {
  const out = substituteActorValues("@attributes.missing", actor);
  assert.equal(out, "@attributes.missing");
});

test("substituteAll: applies both passes", () => {
  const out = substituteAll(
    "@attributes.prof + 1 {element}",
    actor,
    { element: "fire" }
  );
  assert.equal(out, "4 + 1 fire");
});
