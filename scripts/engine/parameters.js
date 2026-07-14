// Parameter substitution for rule formulas and display strings.
//
// Three substitution syntaxes:
//   @dotted.path    → resolved against actor.system.* via dot-traversal
//   {paramName}     → resolved against subscription.parameters[paramName]
//   {calc:...}      → computed values the other two can't express (the
//                     colon keeps the namespace disjoint from {param}
//                     names, which are \w+ only)
//
// The @path and {param} passes leave unmatched references intact —
// Foundry's Roll evaluator handles `@`-paths it understands when we hand
// a formula to a roll. We resolve here when we need the raw value for
// non-formula contexts (display names, conditional gating).
//
// Pure logic, no Foundry coupling. Unit-testable.

import { classLevels } from "./actor-lookups.js";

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

// {calc:...} handlers. Each receives (args[], actor) where args are the
// colon-separated segments after the calc name.
//
//   {calc:half-level-dice:<class>:d<faces>} → "ceil(levels/2)d<faces>"
//     e.g. rogue 5 → "3d6". Sneak Attack's 2024 progression. Missing
//     class yields "0d<faces>" — defensive; rules also gate on
//     actor-has-class so this only shows in previews for wrong actors.
const CALCS = {
  "half-level-dice": (args, actor) => {
    const [className, die] = args;
    if (!className || !/^d\d+$/.test(die ?? "")) return null;
    const levels = classLevels(actor, className);
    return `${Math.ceil(levels / 2)}${die}`;
  },
};

export function substituteCalc(input, actor) {
  if (typeof input !== "string") return input;
  return input.replace(/\{calc:([\w-]+)((?::[\w-]+)*)\}/g, (match, name, argStr) => {
    const handler = CALCS[name];
    if (!handler) return match;  // unknown calc left intact, like @paths
    const args = argStr ? argStr.slice(1).split(":") : [];
    const result = handler(args, actor);
    return result !== null && result !== undefined ? String(result) : match;
  });
}

export function substituteAll(input, actor, parameters) {
  return substituteActorValues(
    substituteCalc(substituteParams(input, parameters), actor),
    actor
  );
}
