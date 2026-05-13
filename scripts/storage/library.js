// Library accessor. The dispatch layer holds the canonical library
// in-memory; the UI reads it through these helpers.
//
// Foundry-coupled only insofar as it imports the dispatch state — the
// dispatch import is one-way.

import { getLibrary as getDispatchLibrary } from "../engine/dispatch.js";
import { substituteParams } from "../engine/parameters.js";

export function getRule(ruleId) {
  return getDispatchLibrary()[ruleId];
}

export function getAllRules() {
  return Object.values(getDispatchLibrary());
}

// Rules the GM can subscribe an actor to (excludes auto-bound ones
// like item-scoped weapon masteries — those carry `subscribable: false`).
export function getSubscribableRules() {
  return getAllRules().filter(r => r?.subscribable !== false);
}

// Render the rule's displayName template with a subscription's
// parameters substituted in. Falls back to bare name if no template.
export function renderDisplayName(rule, parameters) {
  if (!rule) return "(unknown rule)";
  if (rule.displayName) return substituteParams(rule.displayName, parameters);
  return rule.name ?? rule.id;
}
