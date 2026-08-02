import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { validate, ruleParts } from "../scripts/engine/rule-loader.js";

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

test("rule schema: built-in rule set is present", () => {
  const ids = ruleFiles.map(f => f.replace(/\.json$/, "")).sort();
  const required = [
    "genies-wrath", "great-weapon-fighting", "improved-critical",
    "superior-critical", "sneak-attack", "archery-fighting-style",
    "agonizing-blast", "heavy-armor-master", "elemental-adept",
    "hunters-mark", "hex", "hexblades-curse", "vex-mastery", "colossus-slayer",
    "disciple-of-life", "blessed-healer", "supreme-healing", "innate-sorcery-advantage",
  ];
  for (const r of required) {
    assert.ok(ids.includes(r), `missing built-in rule: ${r}`);
  }
});

test("rule schema: each rule references a known hook", () => {
  // NOTE: dnd5e.rollDamage is deliberately absent — it fires AFTER the
  // damage chat message is created, so rules targeting it can't affect
  // anything visible. Die manipulation belongs on
  // dnd5e.postDamageRollConfiguration (built-but-unevaluated rolls).
  const knownHooks = new Set([
    "dnd5e.preRollAttack",
    "dnd5e.preRollDamage",
    "dnd5e.postDamageRollConfiguration",
    "dnd5e.preCalculateDamage",
    "dnd5e.preUseActivity",
    "dnd5e.postUseActivity",
    "midi-qol.RollComplete",
  ]);
  for (const file of ruleFiles) {
    const rule = JSON.parse(readFileSync(join(RULES_DIR, file), "utf8"));
    for (const part of ruleParts(rule)) {
      assert.ok(
        knownHooks.has(part.on?.hook),
        `rule ${rule.id}: on.hook "${part.on?.hook}" is not in the known set`
      );
    }
  }
});

test("rule schema: removed fields mutex/targetScope must not reappear", () => {
  // Both were phantom schema fields with zero enforcement code — removed
  // in v0.3 rather than left rotting the contract (roadmap §5.4). If a
  // future slice implements real semantics, delete this test alongside
  // the implementation.
  const banned = ["mutex", "targetScope"];
  const walk = (node, path, hits) => {
    if (Array.isArray(node)) {
      node.forEach((child, i) => walk(child, `${path}[${i}]`, hits));
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (banned.includes(key)) hits.push(`${path}.${key}`);
        walk(value, `${path}.${key}`, hits);
      }
    }
  };
  for (const file of ruleFiles) {
    const rule = JSON.parse(readFileSync(join(RULES_DIR, file), "utf8"));
    const hits = [];
    walk(rule, rule.id, hits);
    assert.deepEqual(hits, [], `rule ${rule.id}: banned field(s) present: ${hits.join(", ")}`);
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
