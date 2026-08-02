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
import { MODULE_ID } from "../settings.js";
import { SubscribeApp } from "./subscribe-app.js";
import { buildEffectPreview } from "./effect-preview.js";
import { buildLibraryView } from "./library-view.js";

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

  // "Which build is he running?" is the first question of every live
  // round — put the version in the title so the answer never requires
  // opening Module Management.
  get title() {
    const base = game.i18n?.localize?.("HOOP_EFFECTS.Overview.Title")
      ?? "Luxurious Hoops";
    const version = game.modules?.get?.(MODULE_ID)?.version;
    return version ? `${base} · v${version}` : base;
  }

  static PARTS = {
    body: { template: "modules/luxurious-hoops/templates/overview.hbs" },
  };

  _selectedActorId = null;

  // Library browser (P8) toolbar state — persisted on the instance so a
  // full re-render (actor switch, subscribe, toggle) re-seeds the search
  // box / checkbox from the SAME values the user left them at. Per
  // workspace CLAUDE.md: never call this.render() on every keystroke —
  // see #wireLibraryPanel below for the imperative-DOM-filter approach.
  _libraryFilter = "";
  _libraryOnlyEligible = false;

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

    // ---- Library browser (P8, GM-only) -------------------------------
    //
    // buildLibraryView (pure, unit-tested — scripts/ui/library-view.js)
    // owns ALL grouping/filter/eligibility logic; this method only feeds
    // it inputs and decorates its output with per-actor extras (preview
    // lines, subscribedCount, the actor picker's option list) that are
    // specific to this dialog, not the view-model's concern.
    const librarySource = isGM ? getSubscribableRules() : [];
    const partyActors = isGM
      ? allActors.filter(a => a.type === "character" && a.hasPlayerOwner)
      : [];

    // Cached so #wireLibraryPanel's imperative filter helpers (search
    // input / eligibility checkbox) can re-derive the view on every
    // keystroke without touching Foundry APIs again or re-rendering.
    this._librarySourceRules = librarySource;
    this._libraryPartyActorsCache = partyActors;

    // Actor picker for each card's inline "Subscribe" expander: the
    // party roster plus the Overview's currently-selected actor (who
    // may be an NPC, or a PC without hasPlayerOwner) if not already in
    // that roster. Identical across every card, computed once.
    const pickerActorMap = new Map(partyActors.map(a => [a.id, a]));
    if (actor && !pickerActorMap.has(actor.id)) pickerActorMap.set(actor.id, actor);
    const pickerActorsBase = [...pickerActorMap.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(a => ({ id: a.id, name: a.name, selected: a.id === actor?.id }));
    const hasPickerActors = pickerActorsBase.length > 0;
    const placeholderSelected = !actor;

    // Structural (unfiltered) view — the template renders EVERY row from
    // this so the imperative filter (search input / eligibility toggle)
    // can reveal rows a previous filter hid, purely by toggling `hidden`,
    // with no re-render. Eligibility chips come from here too — they
    // depend only on partyActors, not on the live filter/toggle state.
    const libraryFullView = buildLibraryView(librarySource, { partyActors });

    // Effective (persisted filter/eligibility applied) view — used only
    // to seed which rows/groups start hidden and what counts to show on
    // THIS render. #wireLibraryPanel re-derives the identical view via
    // the same buildLibraryView call on every subsequent filter event,
    // so the initial paint and live updates can never drift apart.
    const libraryEffectiveView = buildLibraryView(librarySource, {
      filterText: this._libraryFilter,
      onlyEligible: this._libraryOnlyEligible,
      partyActors,
    });
    const effectiveCountByKey = new Map(libraryEffectiveView.groups.map(g => [g.key, g.count]));
    const effectiveShownIds = new Set(
      libraryEffectiveView.groups.flatMap(g => g.rules.map(r => r.rule.id))
    );

    const libraryGroups = libraryFullView.groups.map(g => ({
      key: g.key,
      label: g.label,
      count: effectiveCountByKey.get(g.key) ?? 0,
      initiallyHidden: !effectiveCountByKey.has(g.key),
      rules: g.rules.map(entry => {
        const rule = entry.rule;
        // actor may be null (no actor selected/exists yet) — buildEffectPreview
        // degrades gracefully: @-paths that can't resolve are left as raw
        // formula text (engine/parameters.js substituteActorValues), and
        // class/subclass `if:` gates just read as "not yet active".
        const preview = buildEffectPreview({
          rule,
          actor,
          parameters: {},
          cooldownState: {},
          subscriptionId: null,
        });
        return {
          ruleId: rule.id,
          // Raw displayName template, NOT parameter-substituted — there's
          // no subscription (and so no chosen parameters) yet in a
          // browsing context. Falls back to the plain name.
          nameLabel: rule.displayName || rule.name || rule.id,
          description: rule.description ?? "",
          citation: rule.source?.citation ?? "",
          hasCitation: !!rule.source?.citation,
          preview,
          hasPreview: (preview.items?.length ?? 0) > 0,
          hasEligibility: Array.isArray(entry.eligibleActorNames),
          eligibleActorNames: entry.eligibleActorNames ?? [],
          subscribedCount: subs.filter(s => s.ruleId === rule.id).length,
          pickerActors: pickerActorsBase,
          hasPickerActors,
          placeholderSelected,
          initiallyHidden: !effectiveShownIds.has(rule.id),
        };
      }),
    }));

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
      hasLibrary: librarySource.length > 0,
      libraryGroups,
      libraryFilterText: this._libraryFilter,
      libraryOnlyEligible: this._libraryOnlyEligible,
      libraryHasAnyShown: libraryEffectiveView.shownCount > 0,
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
      const flagPath = changes?.flags?.["luxurious-hoops"];
      if (!flagPath || !("cooldowns" in flagPath)) return;
      this.render({ force: true });
    });

    // Library browser is GM-only markup (template wraps it in
    // {{#if isGM}}) — nothing to wire on a player's render.
    if (context?.isGM) this.#wireLibraryPanel();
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

  // ---- Library browser (P8) wiring ---------------------------------
  //
  // Search input and eligibility checkbox filter IMPERATIVELY (toggle
  // `hidden` on the already-rendered group/row nodes) rather than via
  // this.render(). Per workspace CLAUDE.md: an ApplicationV2 render on
  // every `input` event replaces the DOM mid-typing and loses focus/
  // caret. The template always renders the FULL unfiltered rule set
  // (_prepareContext's libraryFullView) precisely so this can reveal
  // rows a previous filter hid without ever needing to re-render.
  //
  // buildLibraryView is called again on every keystroke/toggle — it's a
  // pure, cheap function over a small rule set, and calling the REAL
  // view-model here (instead of duplicating its filter predicate) is
  // what keeps this DOM-toggle path from silently drifting out of sync
  // with what a full re-render would have produced.

  #wireLibraryPanel() {
    const root = this.element;

    const filterInput = root.querySelector(".library-filter");
    if (filterInput) {
      filterInput.addEventListener("input", () => {
        this._libraryFilter = filterInput.value;
        const view = this.#recomputeLibraryVisibility();
        log("library.filter", {
          filterText: this._libraryFilter,
          shownCount: view.shownCount,
          totalCount: view.totalCount,
        });
      });
    }

    const eligibleCheckbox = root.querySelector('input[name="library-only-eligible"]');
    if (eligibleCheckbox) {
      eligibleCheckbox.addEventListener("change", () => {
        this._libraryOnlyEligible = eligibleCheckbox.checked;
        const view = this.#recomputeLibraryVisibility();
        log("library.only-eligible", {
          onlyEligible: this._libraryOnlyEligible,
          shownCount: view.shownCount,
          totalCount: view.totalCount,
        });
      });
    }

    // Native disclosure widgets — fires a real `toggle` event, so no
    // custom open/close bookkeeping is needed to observe it.
    root.querySelectorAll(".subscribe-picker").forEach(details => {
      details.addEventListener("toggle", () => {
        if (details.open) {
          log("library.subscribe-picker", { ruleId: details.dataset.ruleId });
        }
      });
    });

    // Re-apply the persisted filter/eligibility state to this render's
    // freshly-built DOM (fresh nodes default to fully visible).
    this.#recomputeLibraryVisibility();
  }

  #recomputeLibraryVisibility() {
    const view = buildLibraryView(this._librarySourceRules ?? [], {
      filterText: this._libraryFilter,
      onlyEligible: this._libraryOnlyEligible,
      partyActors: this._libraryPartyActorsCache ?? [],
    });
    this.#applyLibraryViewToDom(view);
    return view;
  }

  #applyLibraryViewToDom(view) {
    const groupsRoot = this.element.querySelector(".library-groups");
    if (!groupsRoot) return;

    const shownIds = new Set(view.groups.flatMap(g => g.rules.map(r => r.rule.id)));
    const countByKey = new Map(view.groups.map(g => [g.key, g.count]));

    groupsRoot.querySelectorAll(".library-group").forEach(groupEl => {
      let visible = 0;
      groupEl.querySelectorAll(".library-row").forEach(rowEl => {
        const show = shownIds.has(rowEl.dataset.ruleId);
        rowEl.hidden = !show;
        if (show) visible += 1;
      });
      groupEl.hidden = visible === 0;
      const countEl = groupEl.querySelector(".library-group-count");
      if (countEl) countEl.textContent = `(${countByKey.get(groupEl.dataset.groupKey) ?? 0})`;
    });

    const emptyHint = this.element.querySelector(".library-empty-hint");
    if (emptyHint) emptyHint.hidden = view.shownCount > 0;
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
    const rule = getRule(ruleId);
    if (!rule) {
      warn("overview.onOpenSubscribe", `unknown rule id "${ruleId}"`);
      return;
    }

    // Library-browser path: the confirm button lives inside a per-card
    // <details class="subscribe-picker"> with a sibling <select> the GM
    // just chose an actor from — route to THAT actor. Any other caller
    // (none today, but kept for robustness) falls back to the Overview's
    // currently-selected actor, exactly as this action always worked.
    const pickerRow = target.closest(".subscribe-picker");
    const pickerSelect = pickerRow?.querySelector('select[name="library-subscribe-actor"]');
    const actorId = pickerSelect ? pickerSelect.value : this._selectedActorId;
    const actor = actorId ? game.actors.get(actorId) : null;
    if (!actor) {
      warn("overview.onOpenSubscribe", `no actor resolved (actorId=${actorId ?? "none"})`);
      return;
    }

    if (pickerSelect) {
      log("library.subscribe", { ruleId, actorId: actor.id });
      pickerRow.open = false;
    }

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
