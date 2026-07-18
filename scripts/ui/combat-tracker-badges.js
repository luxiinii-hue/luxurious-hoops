// Combat-tracker badge strip injector (v0.3 P5).
//
// Per combatant row, appends a strip of dots (one per subscription) —
// green/ready, red/orange-cooldown, grey-disabled — with a tooltip and
// a click-through to the scoped OverviewApp. GM sees every combatant;
// players see only combatants they own (matches Foundry's own
// visibility conventions for actor-scoped tools).
//
// Live refresh: updateActor -> debounced ui.combat.render() only when
// the change touches flags.hoop-effects AND the actor is in the active
// combat. Render-only — this hook must never write state.

import { log, warn } from "../logger.js";
import { getLibrary, getCooldownState } from "../engine/dispatch.js";
import { getRule } from "../storage/library.js";
import { listSubscriptions } from "../storage/subscriptions.js";
import { buildSubscriptionStatus } from "./subscription-status.js";
import { openOverview } from "../main.js";

const MODULE_FLAG_SCOPE = "luxurious-hoops";
let refreshTimer = null;

function t(key, fallback) {
  return game.i18n?.localize?.(key) ?? fallback;
}

// Registers Hooks.on immediately when called. main.js calls this at
// module scope (import time, not `ready`) so a combat tracker render
// that fires before `ready` isn't missed — injectBadges() itself
// guards on getLibrary() being non-empty and no-ops safely until the
// engine's ready-time install completes.
let _installed = false;
function installCombatTrackerBadges() {
  if (_installed) return;   // idempotent: main.js may call this defensively too
  _installed = true;
  Hooks.on("renderCombatTracker", (app, htmlOrElement) => {
    try {
      injectBadges(app, htmlOrElement);
    } catch (e) {
      warn("combat-tracker-badges.inject.failed", { message: e?.message, stack: e?.stack });
    }
  });

  Hooks.on("updateActor", (actor, changes) => {
    try {
      onUpdateActor(actor, changes);
    } catch (e) {
      warn("combat-tracker-badges.updateActor.failed", e);
    }
  });

  log("combat-tracker-badges.installed", {});
}

function resolveRoot(htmlOrElement, app) {
  if (htmlOrElement instanceof HTMLElement) return htmlOrElement;
  // jQuery (V13) shape: array-like with [0] holding the element.
  if (htmlOrElement && typeof htmlOrElement === "object" && htmlOrElement[0] instanceof HTMLElement) {
    return htmlOrElement[0];
  }
  return app?.element instanceof HTMLElement ? app.element : null;
}

function injectBadges(app, htmlOrElement) {
  if (!Object.keys(getLibrary() ?? {}).length) {
    log("combat-tracker-badges.skip", { reason: "library-empty" });
    return;
  }

  const root = resolveRoot(htmlOrElement, app);
  if (!root) {
    log("combat-tracker-badges.skip", { reason: "no-root-element" });
    return;
  }

  const combat = app?.viewed ?? game.combat;
  if (!combat) {
    log("combat-tracker-badges.skip", { reason: "no-active-combat" });
    return;
  }

  const rows = root.querySelectorAll("li.combatant[data-combatant-id]");
  if (!rows.length) {
    log("combat-tracker-badges.skip", { reason: "no-combatant-rows" });
    return;
  }

  let injected = 0;
  for (const row of rows) {
    // Idempotency: a re-render replaces this DOM wholesale in most
    // cases, but guard against a double-fire on the same row anyway.
    if (row.querySelector(".hoop-tracker-strip")) continue;

    const combatantId = row.dataset.combatantId;
    const combatant = combat.combatants?.get?.(combatantId);
    const actor = combatant?.actor;
    if (!actor) continue;

    const isOwnerOrGM = game.user.isGM || actor.testUserPermission?.(game.user, "OWNER");
    if (!isOwnerOrGM) continue;

    const subscriptions = listSubscriptions(actor);
    const cooldownState = getCooldownState(actor);
    const rowsStatus = buildSubscriptionStatus({
      subscriptions,
      getRule,
      cooldownState,
      actor,
    });
    if (!rowsStatus.length) continue;

    const strip = buildStripElement(rowsStatus, actor.id);
    // Anchor next to Foundry's own combatant controls if present,
    // otherwise just append to the row.
    const anchor = row.querySelector(".token-name, .combatant-name, .name")
      ?? row;
    anchor.insertAdjacentElement("afterend", strip);
    injected++;
  }

  log("combat-tracker-badges.injected", { rowCount: rows.length, stripsInjected: injected });
}

function buildStripElement(rowsStatus, actorId) {
  const strip = document.createElement("span");
  strip.classList.add("hoop-tracker-strip");
  strip.dataset.actorId = actorId;

  const tooltipBase = t("HOOP_EFFECTS.Tracker.Tooltip", "Hoop Effects — click to manage");

  for (const row of rowsStatus) {
    const dot = document.createElement("span");
    dot.setAttribute("role", "button");
    dot.setAttribute("tabindex", "0");
    const stateClass = !row.enabled ? "disabled" : (row.onCooldown ? "cooldown" : "ready");
    dot.classList.add("hoop-dot", "hoop-tracker-dot", stateClass);
    const parts = [row.displayName];
    if (row.cooldownLabel) parts.push(row.cooldownLabel);
    dot.title = parts.join(" — ");
    strip.appendChild(dot);
  }

  strip.title = tooltipBase;
  strip.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    try {
      openOverview(actorId);
    } catch (e) {
      warn("combat-tracker-badges.openOverview", e);
    }
  });

  return strip;
}

function onUpdateActor(actor, changes) {
  if (!actor?.id) return;
  const touchesHoopFlags = !!changes?.flags?.[MODULE_FLAG_SCOPE];
  if (!touchesHoopFlags) return;

  const combat = game.combat;
  if (!combat) return;
  const inCombat = (combat.combatants ?? []).some(c => c.actor?.id === actor.id);
  if (!inCombat) return;

  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    log("combat-tracker-badges.refresh", { actor: actor.name });
    ui.combat?.render();
  }, 100);
}

// Register at import time — see comment on installCombatTrackerBadges
// above. main.js's ready-time call becomes a harmless no-op via the
// `_installed` guard.
installCombatTrackerBadges();

export { installCombatTrackerBadges };
