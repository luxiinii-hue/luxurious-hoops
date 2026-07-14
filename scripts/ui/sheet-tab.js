// Character-sheet tab injector (v0.3 P6).
//
// Injects a "Hoop Effects" nav tab + body section into dnd5e 5.2.1's
// AppV2 CharacterActorSheet. Read/toggle-only for v0.3 — no subscribe
// flow inside the sheet, "Manage" opens the scoped OverviewApp.
//
// Whole injection is wrapped in try/catch: a sheet-markup mismatch
// (dnd5e version drift) must degrade to "tab missing", never break the
// character sheet. Idempotent per render: re-render replaces most of
// the sheet DOM but if the hook somehow double-fires on one element we
// check for an existing [data-tab="hoop-effects"] node first.
//
// Listener scoping: the single delegated click listener is attached to
// the INJECTED section only, so it is garbage-collected with the
// element on next render — no document-level leak, no removeEventListener
// bookkeeping needed.

import { log, warn } from "../logger.js";
import { getLibrary, getCooldownState } from "../engine/dispatch.js";
import { getRule } from "../storage/library.js";
import { updateSubscription, listSubscriptions } from "../storage/subscriptions.js";
import { buildSubscriptionStatus, renderTabHTML } from "./subscription-status.js";
import { openOverview } from "../main.js";

const TAB_ID = "hoop-effects";
let warnedOnceByClass = new Set();

function t(key, fallback) {
  return game.i18n?.localize?.(key) ?? fallback;
}

// Registers Hooks.on immediately when called. main.js calls this at
// module scope (import time, not at `ready`) so an early sheet render
// — character sheets can render before `ready` fires, same boot-order
// gotcha as canvas token draws per workspace CLAUDE.md — isn't missed.
// injectTab() itself guards on getLibrary() being non-empty and is a
// no-op (just a log line) until the engine finishes its ready-time
// install, so registering early is safe even though the library isn't
// populated yet at registration time.
let _installed = false;
function installSheetTab() {
  if (_installed) return;   // idempotent: main.js may call this defensively too
  _installed = true;
  Hooks.on("renderCharacterActorSheet", (app, element) => {
    try {
      injectTab(app, element);
    } catch (e) {
      warn("sheet-tab.inject.failed", { message: e?.message, stack: e?.stack });
    }
  });
  log("sheet-tab.installed", {});
}

function injectTab(app, elementArg) {
  const actor = app?.document ?? app?.actor;
  if (!actor) {
    log("sheet-tab.skip", { reason: "no-actor" });
    return;
  }

  // Guard against the sheet rendering before the engine's ready-time
  // install has populated the library — every subscription would show
  // as "stale" otherwise.
  if (!Object.keys(getLibrary() ?? {}).length) {
    log("sheet-tab.skip", { reason: "library-empty", actor: actor.name });
    return;
  }

  // renderX hooks pass either an HTMLElement (V14) or the app's own
  // .element (V13/jQuery-ish) depending on version. Normalize.
  const root = elementArg instanceof HTMLElement
    ? elementArg
    : (elementArg?.[0] instanceof HTMLElement ? elementArg[0] : app.element);
  if (!(root instanceof HTMLElement)) {
    log("sheet-tab.skip", { reason: "no-root-element" });
    return;
  }

  // Idempotency: if a previous call already injected into THIS element
  // (hook double-fire on one render), don't duplicate.
  if (root.querySelector(`[data-tab="${TAB_ID}"]`)) {
    log("sheet-tab.skip", { reason: "already-injected", actor: actor.name });
    reapplyActiveState(app, root);
    return;
  }

  const nav = root.querySelector('nav.tabs[data-group="primary"]')
    ?? root.querySelector("nav.tabs")
    ?? root.querySelector('[data-application-part="tabs"] nav');
  if (!nav) {
    warnOnce(app, "nav-not-found");
    return;
  }

  const existingNavItem = nav.querySelector('[data-action="tab"][data-tab]');
  if (!existingNavItem) {
    warnOnce(app, "no-existing-nav-item-to-clone");
    return;
  }

  const group = existingNavItem.dataset.group ?? "primary";

  // Find a sibling tab <section> so we can append ours next to them.
  // Source-verified against dnd5e release-5.2.1: every tab part template
  // root is `<section class="tab {{cssClass}}" data-tab="{{id}}"
  // data-group="{{group}}">` (templates/actors/tabs/*.hbs) and the PARTS
  // all declare `container: { classes: ["tab-body"], id: "tabs" }`, so
  // AppV2 wraps them in a shared .tab-body div — Strategy A should hit
  // on the first selector. Only the LIVE rendered DOM remains
  // unverified (V13 build 351), so the fallback chain stays and logs
  // which strategy succeeded for the console trail.
  //
  // Strategy A: sibling <section class="tab" data-tab data-group>,
  // preferring one that matches our nav item's group.
  // Strategy B: any element carrying data-tab (dnd5e's real tab bodies
  // may not be <section> — some parts use <div data-tab>).
  // Strategy C: the "#tabs" / ".tab-body" container itself, if present,
  // even with no existing children to pattern-match against yet.
  let existingSection = root.querySelector(`section.tab[data-tab][data-group="${group}"]`)
    ?? root.querySelector("section.tab[data-tab]")
    ?? root.querySelector(`[data-tab][data-group="${group}"]`)
    ?? root.querySelector("[data-tab]:not([data-action])");
  let anchorParent = existingSection?.parentElement ?? null;

  if (!anchorParent) {
    const container = root.querySelector("#tabs.tab-body")
      ?? root.querySelector(".tab-body")
      ?? root.querySelector("#tabs");
    if (container) anchorParent = container;
  }

  if (!anchorParent) {
    warnOnce(app, "no-existing-tab-section-to-anchor");
    return;
  }

  // --- Clone nav item (keeps data-action="tab" + data-group so
  // Foundry's own tab-switch delegation works without extra wiring) ---
  // dnd5e 5.2.1's CharacterActorSheet nav items are ICON-ONLY
  // (`<a class="item control" data-tooltip aria-label="...">` with a
  // single <i>/<dnd5e-icon> child, no text node) — injecting a visible
  // text node here produces a broken pill next to 7 icon-only siblings.
  // Set aria-label/data-tooltip/title instead, matching the sibling
  // pattern exactly, and swap only the icon glyph.
  const navItem = existingNavItem.cloneNode(true);
  navItem.dataset.tab = TAB_ID;
  navItem.dataset.group = group;
  navItem.classList.remove("active");
  const icon = navItem.querySelector("i, dnd5e-icon");
  const newIcon = document.createElement("i");
  newIcon.className = "fa-solid fa-khanda";
  if (icon) icon.replaceWith(newIcon);
  else navItem.appendChild(newIcon);
  const label = t("HOOP_EFFECTS.SheetTab.Label", "Hoop Effects");
  navItem.setAttribute("aria-label", label);
  navItem.setAttribute("data-tooltip", label);
  navItem.title = label;
  nav.appendChild(navItem);

  // --- Build + append body section ---
  const subscriptions = listSubscriptions(actor);
  const cooldownState = getCooldownState(actor);
  const rows = buildSubscriptionStatus({
    subscriptions,
    getRule,
    cooldownState,
    actor,
  });

  const section = document.createElement("section");
  section.classList.add("tab", "hoop-effects");
  section.dataset.tab = TAB_ID;
  section.dataset.group = group;
  section.innerHTML = renderTabHTML(rows);
  anchorParent.appendChild(section);

  // Scoped click listener — dies with the section on next render, no
  // manual removeEventListener bookkeeping needed.
  section.addEventListener("click", event => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    if (action === "toggle-subscription") {
      event.preventDefault();
      onToggleSubscription(app, actor, target.dataset.subscriptionId);
    } else if (action === "open-overview") {
      event.preventDefault();
      openOverviewForActor(actor.id);
    }
  });

  reapplyActiveState(app, root);

  log("sheet-tab.injected", {
    actor: actor.name,
    actorId: actor.id,
    subscriptionCount: rows.length,
    group,
    anchorStrategy: existingSection ? "sibling-section" : "tab-body-container",
    anchorParentTag: anchorParent.tagName,
    anchorParentId: anchorParent.id || null,
  });
}

function reapplyActiveState(app, root) {
  const activeGroupValue = app?.tabGroups?.primary;
  if (activeGroupValue !== TAB_ID) return;
  const navItem = root.querySelector(`[data-action="tab"][data-tab="${TAB_ID}"]`);
  const section = root.querySelector(`section.tab[data-tab="${TAB_ID}"]`);
  navItem?.classList.add("active");
  section?.classList.add("active");
}

async function onToggleSubscription(app, actor, subscriptionId) {
  if (!subscriptionId) return;
  const current = listSubscriptions(actor);
  const sub = current.find(s => s.subscriptionId === subscriptionId);
  if (!sub) return;
  try {
    const wasEnabled = sub.enabled !== false;
    await updateSubscription(actor, subscriptionId, { enabled: !wasEnabled });
    log("sheet-tab.toggle", { actor: actor.name, subscriptionId, enabled: !wasEnabled });
    app.render?.({ force: true });
  } catch (e) {
    warn("sheet-tab.onToggleSubscription", e);
  }
}

function openOverviewForActor(actorId) {
  try {
    openOverview(actorId);
  } catch (e) {
    warn("sheet-tab.openOverview", e);
  }
}

function warnOnce(app, reason) {
  const cls = app?.constructor?.name ?? "unknown";
  const key = `${cls}:${reason}`;
  if (warnedOnceByClass.has(key)) return;
  warnedOnceByClass.add(key);
  warn("sheet-tab.markup-drift", { sheetClass: cls, reason });
}

// Register at import time, matching the "hook registration beats
// Midi's setup-phase registration" convention used elsewhere in this
// module (see dispatch.js / main.js comments) — and, more concretely
// here, so an actor sheet opened before `ready` fires still gets the
// hook wired (injectTab() itself no-ops safely until the library is
// populated). main.js's ready-time installSheetTab() call becomes a
// harmless no-op via the `_installed` guard above.
installSheetTab();

export { installSheetTab };
