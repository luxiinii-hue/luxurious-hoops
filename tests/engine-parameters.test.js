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

// ---- {calc:...} substitution ------------------------------------------

import { substituteCalc } from "../scripts/engine/parameters.js";

const mkRogue = (levels) => ({
  items: [{ type: "class", name: "Rogue", system: { identifier: "rogue", levels } }],
});

test("substituteCalc: half-level-dice rounds up per Sneak Attack progression", () => {
  assert.equal(substituteCalc("{calc:half-level-dice:rogue:d6}", mkRogue(1)), "1d6");
  assert.equal(substituteCalc("{calc:half-level-dice:rogue:d6}", mkRogue(5)), "3d6");
  assert.equal(substituteCalc("{calc:half-level-dice:rogue:d6}", mkRogue(20)), "10d6");
});

test("substituteCalc: missing class yields 0 dice (defensive)", () => {
  assert.equal(substituteCalc("{calc:half-level-dice:rogue:d6}", { items: [] }), "0d6");
  assert.equal(substituteCalc("{calc:half-level-dice:rogue:d6}", undefined), "0d6");
});

test("substituteCalc: unknown calc name and malformed args left intact", () => {
  assert.equal(substituteCalc("{calc:nope:rogue:d6}", mkRogue(5)), "{calc:nope:rogue:d6}");
  assert.equal(substituteCalc("{calc:half-level-dice:rogue}", mkRogue(5)), "{calc:half-level-dice:rogue}");
  assert.equal(substituteCalc("{calc:half-level-dice:rogue:six}", mkRogue(5)), "{calc:half-level-dice:rogue:six}");
});

test("substituteCalc: non-string passthrough", () => {
  assert.equal(substituteCalc(42, mkRogue(5)), 42);
  assert.equal(substituteCalc(undefined, mkRogue(5)), undefined);
});

test("substituteAll: params then calc then @paths compose", () => {
  const rogue = {
    system: { abilities: { dex: { mod: 4 } } },
    items: [{ type: "class", name: "Rogue", system: { identifier: "rogue", levels: 7 } }],
  };
  const out = substituteAll(
    "{calc:half-level-dice:rogue:d6} + @abilities.dex.mod",
    rogue,
    {}
  );
  assert.equal(out, "4d6 + 4");
});

test("substituteAll: {param} does not collide with {calc:...} (colon excluded from param names)", () => {
  const out = substituteAll("{calc:half-level-dice:rogue:d6}", mkRogue(3), { calc: "SHOULD-NOT-APPEAR" });
  assert.equal(out, "2d6");
});
