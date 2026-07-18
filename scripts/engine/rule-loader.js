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
  "id", "schemaVersion", "name",
]);

// A rule is either single-part (top-level on/match/do — the original
// shape, still the common case) or multi-part (`parts: [{on, match,
// do}, ...]`) — exactly one of the two shapes. Parts let ONE
// subscription span multiple hooks while sharing parameters, cooldown
// state, and the mark store: Hexblade's Curse applies its mark on feat
// use, lowers the crit threshold at attack time, and adds damage at
// damage time — three hooks, one subscription.
export function validate(rule) {
  const errors = [];
  if (!rule || typeof rule !== "object") {
    errors.push("rule is not an object");
    return { ok: false, errors };
  }
  for (const field of REQUIRED_RULE_FIELDS) {
    if (rule[field] === undefined) errors.push(`missing required field: ${field}`);
  }
  const hasLegacy = rule.on !== undefined || rule.match !== undefined || rule.do !== undefined;
  const hasParts = rule.parts !== undefined;
  if (hasParts && hasLegacy) {
    errors.push("rule must use either top-level on/match/do or parts[], not both");
  } else if (hasParts) {
    if (!Array.isArray(rule.parts) || rule.parts.length === 0) {
      errors.push("parts must be a non-empty array");
    } else {
      rule.parts.forEach((part, i) => validatePart(part, `parts[${i}].`, errors));
    }
  } else {
    // A rule with none of on/match/do/parts lands here and reads as an
    // invalid single-part rule — the three messages below name what's
    // missing.
    validatePart(rule, "", errors);
  }
  if (rule.parameters !== undefined && !Array.isArray(rule.parameters)) {
    errors.push("parameters must be an array if present");
  }
  return { ok: errors.length === 0, errors };
}

function validatePart(part, prefix, errors) {
  if (typeof part?.on?.hook !== "string") errors.push(`${prefix}on.hook must be a string`);
  if (!Array.isArray(part?.match)) errors.push(`${prefix}match must be an array`);
  if (!Array.isArray(part?.do)) errors.push(`${prefix}do must be an array`);
}

// Uniform accessor for a rule's hook-parts. Legacy single-part rules
// are VIEWED as a one-element parts list without mutating the rule —
// world-setting rule objects must never be rewritten in memory (they
// can be re-serialized back into the setting).
export function ruleParts(rule) {
  if (Array.isArray(rule?.parts)) return rule.parts;
  return [{ on: rule?.on, match: rule?.match, do: rule?.do }];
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

// hook name → [{ruleId, partIndex}]. A multi-part rule appears once
// per part, each under that part's own hook.
export function indexByHook(library) {
  const index = {};
  for (const rule of Object.values(library ?? {})) {
    ruleParts(rule).forEach((part, partIndex) => {
      const hook = part?.on?.hook;
      if (!hook || !rule.id) return;
      (index[hook] ??= []).push({ ruleId: rule.id, partIndex });
    });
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
