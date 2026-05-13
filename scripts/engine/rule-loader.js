// Rule loader. Validates rule JSON, merges built-in rules with the
// world-setting library override, and builds a hook-name → rule-ids
// index that dispatch.js consumes.
//
// The validation here is intentionally light: required fields + array
// shape only. Deeper type-checking of match/effect entries happens
// implicitly in the engine (unknown matcher kinds conservative-reject;
// unknown effect kinds no-op).

import { logRaw, warn } from "../logger.js";
import { MODULE_ID } from "../settings.js";

export const REQUIRED_RULE_FIELDS = Object.freeze([
  "id", "schemaVersion", "name", "on", "match", "do",
]);

export function validate(rule) {
  const errors = [];
  if (!rule || typeof rule !== "object") {
    errors.push("rule is not an object");
    return { ok: false, errors };
  }
  for (const field of REQUIRED_RULE_FIELDS) {
    if (rule[field] === undefined) errors.push(`missing required field: ${field}`);
  }
  if (rule.on !== undefined) {
    if (typeof rule.on.hook !== "string") errors.push("on.hook must be a string");
  }
  if (rule.match !== undefined && !Array.isArray(rule.match)) {
    errors.push("match must be an array");
  }
  if (rule.do !== undefined && !Array.isArray(rule.do)) {
    errors.push("do must be an array");
  }
  if (rule.parameters !== undefined && !Array.isArray(rule.parameters)) {
    errors.push("parameters must be an array if present");
  }
  return { ok: errors.length === 0, errors };
}

export function merge(builtIn, world) {
  // Built-in rules first, world rules override by ID. World-authored
  // rules win — that's how GMs customise without forking the module.
  const map = {};
  for (const rule of Object.values(builtIn ?? {})) {
    if (rule?.id) map[rule.id] = rule;
  }
  for (const rule of Object.values(world ?? {})) {
    if (rule?.id) map[rule.id] = rule;
  }
  return map;
}

export function indexByHook(library) {
  const index = {};
  for (const rule of Object.values(library ?? {})) {
    const hook = rule.on?.hook;
    if (!hook) continue;
    index[hook] = index[hook] ?? [];
    index[hook].push(rule.id);
  }
  return index;
}

// Foundry-coupled. Fetches built-in rule JSON files from disk and
// validates each. Returns a map keyed by ruleId. Skipped rules are
// logged but don't abort the load.
export async function loadBuiltInFromDisk(ruleIds) {
  const out = {};
  for (const id of ruleIds) {
    const url = `modules/${MODULE_ID}/scripts/rules/${id}.json`;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        warn(`rule-loader: ${id} HTTP ${res.status}`);
        continue;
      }
      const data = await res.json();
      const { ok, errors } = validate(data);
      if (!ok) {
        warn(`rule-loader: ${id} schema errors`, errors);
        continue;
      }
      out[data.id] = data;
    } catch (e) {
      warn(`rule-loader: ${id} fetch failed`, e);
    }
  }
  logRaw("rule-loader.disk-loaded", { count: Object.keys(out).length, ids: Object.keys(out) });
  return out;
}
