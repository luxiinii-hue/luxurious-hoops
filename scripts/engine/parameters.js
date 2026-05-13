// Parameter substitution for rule formulas and display strings.
//
// Two substitution syntaxes:
//   @dotted.path  → resolved against actor.system.* via dot-traversal
//   {paramName}   → resolved against subscription.parameters[paramName]
//
// Both substitution passes leave unmatched references intact — Foundry's
// Roll evaluator handles `@`-paths it understands when we hand a formula
// to a roll. We resolve here when we need the raw value for non-formula
// contexts (display names, conditional gating).
//
// Pure logic, no Foundry coupling. Unit-testable.

export function getActorValue(actor, dottedPath) {
  if (!actor || typeof dottedPath !== "string") return undefined;
  const base = actor.system ?? actor;
  return dottedPath.split(".").reduce((acc, key) => acc?.[key], base);
}

export function substituteParams(input, parameters = {}) {
  if (typeof input !== "string") return input;
  return input.replace(/\{(\w+)\}/g, (_, key) => {
    return parameters[key] !== undefined ? String(parameters[key]) : `{${key}}`;
  });
}

export function substituteActorValues(input, actor) {
  if (typeof input !== "string") return input;
  return input.replace(/@([a-zA-Z_][\w.]*)/g, (match, path) => {
    const value = getActorValue(actor, path);
    return value !== undefined ? String(value) : match;
  });
}

export function substituteAll(input, actor, parameters) {
  return substituteActorValues(substituteParams(input, parameters), actor);
}
