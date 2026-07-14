// Pure: subscriptions + rule lookup + cooldown state -> per-subscription
// status rows for the character-sheet tab (P6) and the combat-tracker
// badges (P5). Both Foundry-coupled injectors consume this one model so
// their displays can't drift apart.
//
// Row shape:
//   {
//     subscriptionId, ruleId,
//     displayName,        // parameter-substituted rule display name
//     enabled,            // subscription toggle state
//     cooldownLabel,      // "Once/turn" etc, "" if the rule has no gate
//     onCooldown,         // consumed and not yet reset
//     available,          // enabled && !onCooldown — drives badge colour
//     previewItems,       // [{ text, active }] from buildEffectPreview
//   }

import { buildEffectPreview } from "./effect-preview.js";
import { renderRuleDisplayName } from "../storage/effect-labels.js";

export function buildSubscriptionStatus({ subscriptions, getRule, cooldownState, actor }) {
  const rows = [];
  for (const s of subscriptions ?? []) {
    if (!s?.subscriptionId) continue;
    const rule = getRule?.(s.ruleId);
    if (!rule) continue;   // stale subscription to a removed rule — skip, don't crash
    const enabled = s.enabled !== false;
    const preview = buildEffectPreview({
      rule,
      actor,
      parameters: s.parameters,
      cooldownState: cooldownState ?? {},
      subscriptionId: s.subscriptionId,
    });
    rows.push({
      subscriptionId: s.subscriptionId,
      ruleId: s.ruleId,
      displayName: renderRuleDisplayName(rule, s.parameters),
      enabled,
      cooldownLabel: preview.prefix,
      onCooldown: preview.isOnCooldown,
      available: enabled && !preview.isOnCooldown,
      previewItems: preview.items,
    });
  }
  rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return rows;
}

function escapeHTML(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Sheet-tab body markup. Pure string builder so the markup is
// unit-testable; ui/sheet-tab.js injects it and wires the [data-action]
// clicks. Actions emitted: toggle-subscription, open-overview.
export function renderTabHTML(rows) {
  if (!rows?.length) {
    return `
      <div class="hoop-sheet-tab">
        <p class="hoop-empty">No Hoop Effects subscriptions on this actor.</p>
        <button type="button" class="hoop-manage" data-action="open-overview">Manage</button>
      </div>`;
  }
  const items = rows.map(row => {
    const stateClass = !row.enabled ? "disabled" : (row.onCooldown ? "cooldown" : "ready");
    const cooldown = row.cooldownLabel
      ? `<span class="hoop-cooldown-tag${row.onCooldown ? " spent" : ""}">${escapeHTML(row.cooldownLabel)}</span>`
      : "";
    const previews = (row.previewItems ?? [])
      .map(p => `<li class="${p.active ? "active" : "inactive"}">${escapeHTML(p.text)}</li>`)
      .join("");
    return `
      <li class="hoop-subscription ${stateClass}" data-subscription-id="${escapeHTML(row.subscriptionId)}">
        <span class="hoop-dot ${stateClass}" aria-hidden="true"></span>
        <span class="hoop-name">${escapeHTML(row.displayName)}</span>
        ${cooldown}
        <span role="button" tabindex="0" class="hoop-toggle" data-action="toggle-subscription"
              data-subscription-id="${escapeHTML(row.subscriptionId)}"
              title="${row.enabled ? "Disable" : "Enable"}">${row.enabled ? "On" : "Off"}</span>
        ${previews ? `<ul class="hoop-preview">${previews}</ul>` : ""}
      </li>`;
  }).join("");
  return `
    <div class="hoop-sheet-tab">
      <ul class="hoop-subscriptions">${items}</ul>
      <button type="button" class="hoop-manage" data-action="open-overview">Manage</button>
    </div>`;
}
