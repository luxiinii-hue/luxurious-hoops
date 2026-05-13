// Subscription CRUD on a Foundry document's flags. Subscriptions are
// stored as an array at flags.hoop-effects.subscriptions.
//
// Subscription shape:
//   {
//     subscriptionId: string,
//     ruleId: string,
//     parameters: { [paramName]: value },
//     enabled: boolean (default true),
//     owner: string (e.g. "actor:<id>"),
//     createdAt: number (timestamp)
//   }
//
// The Foundry-side helpers are thin wrappers around getFlag/setFlag;
// `buildNewSubscription` is pure and unit-testable. `newSubscription`
// adds a Foundry-side UUID via foundry.utils.randomID with a synthetic
// fallback for tests.

import { MODULE_ID } from "../settings.js";

export function listSubscriptions(doc) {
  if (!doc) return [];
  if (typeof doc.getFlag === "function") {
    return doc.getFlag(MODULE_ID, "subscriptions") ?? [];
  }
  return doc.flags?.[MODULE_ID]?.subscriptions ?? [];
}

export async function addSubscription(doc, subscription) {
  const current = listSubscriptions(doc);
  const next = [...current, subscription];
  await doc.setFlag(MODULE_ID, "subscriptions", next);
  return subscription;
}

export async function updateSubscription(doc, subscriptionId, patch) {
  const current = listSubscriptions(doc);
  const idx = current.findIndex(s => s.subscriptionId === subscriptionId);
  if (idx < 0) return null;
  const next = [...current];
  next[idx] = { ...next[idx], ...patch };
  await doc.setFlag(MODULE_ID, "subscriptions", next);
  return next[idx];
}

export async function removeSubscription(doc, subscriptionId) {
  const current = listSubscriptions(doc);
  const next = current.filter(s => s.subscriptionId !== subscriptionId);
  await doc.setFlag(MODULE_ID, "subscriptions", next);
}

// Pure builder. Callers supply the subscription ID so this stays
// Foundry-free and unit-testable.
export function buildNewSubscription({ subscriptionId, ruleId, parameters, ownerHint }) {
  return {
    subscriptionId,
    ruleId,
    parameters: parameters ?? {},
    enabled: true,
    owner: ownerHint ?? "actor",
    createdAt: Date.now(),
  };
}

export function newSubscription(ruleId, parameters, ownerHint) {
  const subscriptionId = globalThis.foundry?.utils?.randomID?.()
    ?? `${ruleId}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return buildNewSubscription({ subscriptionId, ruleId, parameters, ownerHint });
}

// Pure: filter/sort helpers usable in UI + tests.
export function findSubscriptionById(subscriptions, subscriptionId) {
  return (subscriptions ?? []).find(s => s.subscriptionId === subscriptionId) ?? null;
}

export function sortSubscriptionsForDisplay(subscriptions, ruleNameLookup) {
  // Stable sort by rule-name, then by createdAt (oldest first).
  return [...(subscriptions ?? [])].sort((a, b) => {
    const an = ruleNameLookup?.(a.ruleId) ?? a.ruleId;
    const bn = ruleNameLookup?.(b.ruleId) ?? b.ruleId;
    if (an !== bn) return an.localeCompare(bn);
    return (a.createdAt ?? 0) - (b.createdAt ?? 0);
  });
}
