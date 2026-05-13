import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { validate } from "../scripts/engine/rule-loader.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RULES_DIR = join(__dirname, "..", "scripts", "rules");

const ruleFiles = readdirSync(RULES_DIR).filter(f => f.endsWith(".json"));

for (const file of ruleFiles) {
  test(`rule schema: ${file} parses and validates`, () => {
    const raw = readFileSync(join(RULES_DIR, file), "utf8");
    const rule = JSON.parse(raw);
    const { ok, errors } = validate(rule);
    assert.equal(ok, true, `validation failed: ${errors.join(", ")}`);

    // Filename must match rule ID (so loadBuiltInFromDisk maps correctly).
    assert.equal(`${rule.id}.json`, file, "rule.id must match filename");
  });
}

test("rule schema: phase-1 rule set is present", () => {
  const ids = ruleFiles.map(f => f.replace(/\.json$/, "")).sort();
  const required = ["genies-wrath", "great-weapon-fighting", "improved-critical"];
  for (const r of required) {
    assert.ok(ids.includes(r), `missing phase-1 rule: ${r}`);
  }
});

test("rule schema: each rule references a known hook", () => {
  const knownHooks = new Set([
    "dnd5e.preRollAttack",
    "dnd5e.preRollDamage",
    "dnd5e.rollDamage",
    "dnd5e.preUseActivity",
    "midi-qol.RollComplete",
  ]);
  for (const file of ruleFiles) {
    const rule = JSON.parse(readFileSync(join(RULES_DIR, file), "utf8"));
    assert.ok(
      knownHooks.has(rule.on.hook),
      `rule ${rule.id}: on.hook "${rule.on.hook}" is not in the known set`
    );
  }
});

test("rule schema: parameter substitution placeholders match declared params", () => {
  // For each rule, every `{paramName}` used in any string field must
  // appear in the rule's parameters list. Catches typos like
  // "{elemnt}" before runtime.
  for (const file of ruleFiles) {
    const rule = JSON.parse(readFileSync(join(RULES_DIR, file), "utf8"));
    const declared = new Set((rule.parameters ?? []).map(p => p.name));
    const refs = new Set();
    const walk = node => {
      if (typeof node === "string") {
        const matches = node.match(/\{(\w+)\}/g) ?? [];
        for (const m of matches) refs.add(m.slice(1, -1));
      } else if (Array.isArray(node)) {
        node.forEach(walk);
      } else if (node && typeof node === "object") {
        Object.values(node).forEach(walk);
      }
    };
    walk(rule);
    for (const r of refs) {
      assert.ok(
        declared.has(r),
        `rule ${rule.id}: placeholder {${r}} is not in parameters`
      );
    }
  }
});
