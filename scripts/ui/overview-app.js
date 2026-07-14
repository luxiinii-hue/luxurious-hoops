// Hoop Effects overview dialog.
//
// Single class, branches on `game.user.isGM`:
//   - Player view:  read-write toggle on subscriptions for actors they own.
//                   No library panel; no add/delete.
//   - GM view:      same toggle panel + library panel for assigning new
//                   subscriptions, plus delete buttons.
//
// V13 ApplicationV2 conventions per project CLAUDE.md (render({force: true}),
// _onClose lifecycle, static action handlers, no nested form when tag is form).

import { log, warn } from "../logger.js";
import {
  listSubscriptions,
  updateSubscription,
  removeSubscription,
  addSubscription,
  newSubscription,
  sortSubscriptionsForDisplay,
} from "../storage/subscriptions.js";
import {
  getSubscribableRules,
  getRule,
  renderDisplayName,
} from "../storage/library.js";
import { clearAllCooldownsForActor, getCooldownState } from "../engine/dispatch.js";
import { SubscribeApp } from "./subscribe-app.js";
import { buildEffectPreview } from "./effect-preview.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class OverviewApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "hoop-effects-overview",
    tag: "div",
    classes: ["hoop-effects-window", "hoop-effects-overview-window"],
    window: {
      title: "HOOP_EFFECTS.Overview.Title",
      icon: "fa-solid fa-khanda",
      resizable: true,
    },
    // `height: "auto"` (matching emote-wheel's library-manager pattern) —
    // fixed-height + ApplicationV2 in V13 race on element attachment and
    // throw "Cannot read properties of null (reading 'offsetWidth')" when
    // setPosition runs between _replaceHTML detaching the old element and
    // the new one being attached.
    position: { width: 720, height: "auto" },
    actions: {
      "toggle-subscription": this.#onToggleSubscription,
      "delete-subscription": this.#onDeleteSubscription,
      "open-subscribe":      this.#onOpenSubscribe,
      "clear-cooldowns":     this.#onClearCooldowns,
    },
  };

  static PARTS = {
    body: { template: "modules/hoop-effects/templates/overview.hbs" },
  };

  _selectedActorId = null;

  // Pre-scoping: `new OverviewApp({ actorId })` seeds the selected actor
  // before first render. `actorId` is our own custom key, not part of
  // ApplicationV2's DEFAULT_OPTIONS schema — strip it before calling
  // super() so it doesn't get merged into `this.options` and leak into
  // anything that iterates/serializes options later (position saves,
  // etc.).
  constructor(options = {}) {
    const { actorId, ...appOptions } = options;
    super(appOptions);
    if (actorId) this._selectedActorId = actorId;
  }

  // Public: re-scope an already-open instance to a different actor
  // (used by main.js's openOverview() reuse path, and by the sheet-tab /
  // combat-tracker "Manage" actions when an OverviewApp is already open).
  setSelectedActor(actorId) {
    if (!actorId) return;
    this._selectedActorId = actorId;
  }

  async _prepareContext() {
    const isGM = game.user.isGM;

    const allActors = game.actors?.contents ?? [];
    const visibleActors = isGM
      ? allActors
      : allActors.filter(a => a.testUserPermission(game.user, "OWNER"));

    if (!this._selectedActorId || !visibleActors.find(a => a.id === this._selectedActorId)) {
      this._selectedActorId = game.user.character?.id
        ?? visibleActors[0]?.id
        ?? null;
    }

    const actor = this._selectedActorId ? game.actors.get(this._selectedActorId) : null;

    const subs = actor ? listSubscriptions(actor) : [];
    const cooldownState = actor ? getCooldownState(actor) : {};
    const enrichedSubs = sortSubscriptionsForDisplay(
      subs,
      id => getRule(id)?.name ?? id
    ).map(s => {
      const rule = getRule(s.ruleId);
      const preview = rule
        ? buildEffectPreview({
            rule,
            actor,
            parameters: s.parameters,
            cooldownState,
            subscriptionId: s.subscriptionId,
          })
        : { prefix: "", items: [], isOnCooldown: false };
      return {
        ...s,
        ruleName: rule?.name ?? "(unknown rule)",
        displayName: renderDisplayName(rule, s.parameters),
        description: rule?.description ?? "",
        source: rule?.source?.citation ?? "",
        missing: !rule,
        preview,
        hasPreview: (preview.items?.length ?? 0) > 0,
      };
    });

    const library = isGM
      ? getSubscribableRules().map(r => ({
          id: r.id,
          name: r.name,
          description: r.description ?? "",
          subscribedCount: subs.filter(s => s.ruleId === r.id).length,
        }))
      : [];

    return {
      isGM,
      actors: visibleActors
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(a => ({
          id: a.id,
          name: a.name,
          selected: a.id === this._selectedActorId,
        })),
      hasActors: visibleActors.length > 0,
      selectedActor: actor ? { id: actor.id, name: actor.name } : null,
      subscriptions: enrichedSubs,
      hasSubscriptions: enrichedSubs.length > 0,
      library,
      hasLibrary: library.length > 0,
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);

    // Actor picker — plain change listener; data-action delegation
    // doesn't fire on <select> change.
    const select = this.element.querySelector('select[name="actor-picker"]');
    if (select) {
      select.addEventListener("change", e => {
        this._selectedActorId = e.target.value;
        this.render({ force: true });
      });
    }

    // Live re-render on cooldown flag changes for the selected actor.
    // Hook signature: updateActor(actor, changes, options, userId).
    // Stored on `this` so _onClose can detach. Re-attached on every
    // render so the listener doesn't accumulate across renders.
    if (this._cooldownHook) Hooks.off("updateActor", this._cooldownHook);
    this._cooldownHook = Hooks.on("updateActor", (actor, changes) => {
      if (!actor?.id || actor.id !== this._selectedActorId) return;
      const flagPath = changes?.flags?.["hoop-effects"];
      if (!flagPath || !("cooldowns" in flagPath)) return;
      this.render({ force: true });
    });
  }

  _onClose(options) {
    if (this._cooldownHook) {
      Hooks.off("updateActor", this._cooldownHook);
      this._cooldownHook = null;
    }
    return super._onClose?.(options);
  }

  // V13 build 351: ApplicationV2.#render calls _updatePosition before
  // _replaceHTML attaches the new content on the scene-control launch
  // path. `height: "auto"` (DEFAULT_OPTIONS above) is necessary but not
  // sufficient — even when this.element is truthy, super._updatePosition
  // reads a content descendant (.window-content / part body) that
  // doesn't exist yet during the first render and crashes with
  // `Cannot read properties of null (reading 'offsetWidth')`. v0.2.0
  // tried the cheap `if (!this.element)` guard; v0.2.1 adds a try/catch
  // because the null-target is a descendant, not this.element itself.
  // Suppression is safe: setPosition gets called again after the content
  // attaches, at which point super._updatePosition succeeds.
  _updatePosition(position) {
    if (!this.element) return position ?? this.position;
    try {
      return super._updatePosition(position);
    } catch (e) {
      warn("_updatePosition.suppressed", {
        message: e?.message,
        hint: "V13 first-render race; super retries on subsequent setPosition calls.",
      });
      return position ?? this.position;
    }
  }

  // --- Static action handlers ('this' is bound to the instance by ApplicationV2) ---

  static async #onToggleSubscription(event, target) {
    const subId = target.dataset.subscriptionId;
    const actor = game.actors.get(this._selectedActorId);
    if (!actor || !subId) return;
    const current = listSubscriptions(actor);
    const sub = current.find(s => s.subscriptionId === subId);
    if (!sub) return;
    try {
      await updateSubscription(actor, subId, { enabled: !sub.enabled });
      log("overview.toggle", { subscriptionId: subId, enabled: !sub.enabled });
      this.render({ force: true });
    } catch (e) {
      warn("overview.onToggleSubscription", e);
    }
  }

  static async #onDeleteSubscription(event, target) {
    if (!game.user.isGM) return;
    const subId = target.dataset.subscriptionId;
    const actor = game.actors.get(this._selectedActorId);
    if (!actor || !subId) return;
    try {
      await removeSubscription(actor, subId);
      log("overview.delete", { subscriptionId: subId, actor: actor.name });
      this.render({ force: true });
    } catch (e) {
      warn("overview.onDeleteSubscription", e);
    }
  }

  static async #onClearCooldowns(event, target) {
    const actor = game.actors.get(this._selectedActorId);
    if (!actor) return;
    try {
      await clearAllCooldownsForActor(actor);
      log("overview.clear-cooldowns", { actor: actor.name });
      this.render({ force: true });
    } catch (e) {
      warn("overview.onClearCooldowns", e);
    }
  }

  static async #onOpenSubscribe(event, target) {
    if (!game.user.isGM) return;
    const ruleId = target.dataset.ruleId;
    const actor = game.actors.get(this._selectedActorId);
    const rule = getRule(ruleId);
    if (!actor || !rule) return;

    // No parameters: subscribe immediately, no sub-dialog needed
    if (!rule.parameters?.length) {
      try {
        const sub = newSubscription(rule.id, {}, `actor:${actor.id}`);
        await addSubscription(actor, sub);
        log("overview.subscribed", { ruleId, actor: actor.name });
        this.render({ force: true });
      } catch (e) {
        warn("overview.onOpenSubscribe:immediate", e);
      }
      return;
    }

    new SubscribeApp({ rule, actor, parent: this }).render({ force: true });
  }
}
