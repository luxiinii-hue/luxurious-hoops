// Subscribe-to-rule sub-dialog. Opened from OverviewApp when a rule
// has parameters. Submits a new subscription onto the target actor
// and re-renders the parent (per CLAUDE.md sub-dialog pattern).

import { log, warn } from "../logger.js";
import { addSubscription, newSubscription } from "../storage/subscriptions.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class SubscribeApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "hoop-effects-subscribe",
    tag: "form",
    classes: ["hoop-effects-window", "hoop-effects-subscribe-window"],
    window: {
      title: "HOOP_EFFECTS.Subscribe.Title",
      icon: "fa-solid fa-plus",
    },
    position: { width: 400, height: "auto" },
    form: {
      handler: this.#onSubmit,
      closeOnSubmit: true,
      submitOnChange: false,
    },
  };

  static PARTS = {
    body: { template: "modules/luxurious-hoops/templates/subscribe.hbs" },
  };

  constructor(options = {}) {
    super(options);
    this.rule = options.rule;
    this.actor = options.actor;
    this._parent = options.parent;
  }

  async _prepareContext() {
    const params = (this.rule?.parameters ?? []).map(p => ({
      ...p,
      isEnum: p.type === "enum",
      isNumber: p.type === "number",
      isText: p.type === "text" || (!p.type && !p.choices),
    }));
    return {
      ruleName: this.rule?.name ?? "(unknown rule)",
      ruleDescription: this.rule?.description ?? "",
      parameters: params,
      hasParameters: params.length > 0,
    };
  }

  // Same V13 first-render race fix as OverviewApp — see that file for
  // the full diagnosis. Mirror the try/catch wrap because Foundry's
  // own _updatePosition can read descendant elements before they're
  // attached even when this.element itself is truthy.
  _updatePosition(position) {
    if (!this.element) return position ?? this.position;
    try {
      return super._updatePosition(position);
    } catch (e) {
      warn("_updatePosition.suppressed", { message: e?.message });
      return position ?? this.position;
    }
  }

  static async #onSubmit(event, form, formData) {
    if (!this.rule || !this.actor) return;
    const data = foundry.utils.expandObject(formData?.object ?? {});
    const params = {};
    for (const p of this.rule.parameters ?? []) {
      const raw = data[p.name];
      if (raw === undefined || raw === "") continue;
      params[p.name] = (p.type === "number") ? Number(raw) : raw;
    }
    try {
      const sub = newSubscription(this.rule.id, params, `actor:${this.actor.id}`);
      await addSubscription(this.actor, sub);
      log("subscribe.submitted", {
        ruleId: this.rule.id,
        actorId: this.actor.id,
        parameters: params,
      });
      this._parent?.render?.({ force: true });
    } catch (e) {
      warn("subscribe.onSubmit", e);
    }
  }
}
