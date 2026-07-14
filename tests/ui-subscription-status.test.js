import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSubscriptionStatus, renderTabHTML } from "../scripts/ui/subscription-status.js";

const RULES = {
  "genies-wrath": {
    id: "genies-wrath",
    name: "Genie's Wrath",
    displayName: "Genie's Wrath ({element})",
    match: [{ type: "gate", kind: "cooldown-available", key: "once-per-turn" }],
    do: [
      { kind: "consume-cooldown", key: "once-per-turn" },
      { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    ],
  },
  "improved-critical": {
    id: "improved-critical",
    name: "Improved Critical",
    displayName: "Improved Critical",
    match: [{ type: "trigger", kind: "weapon-attack-roll" }],
    do: [{ kind: "crit-threshold", value: 19 }],
  },
};

const getRule = id => RULES[id];
const actor = { system: { attributes: { prof: 4 } } };

const subs = [
  { subscriptionId: "sub-a", ruleId: "genies-wrath", parameters: { element: "fire" }, enabled: true },
  { subscriptionId: "sub-b", ruleId: "improved-critical", enabled: false },
  { subscriptionId: "sub-c", ruleId: "removed-rule", enabled: true },
];

test("buildSubscriptionStatus: builds sorted rows, skips stale rules", () => {
  const rows = buildSubscriptionStatus({ subscriptions: subs, getRule, cooldownState: {}, actor });
  assert.equal(rows.length, 2);   // sub-c's rule is gone
  assert.deepEqual(rows.map(r => r.displayName), ["Genie's Wrath (fire)", "Improved Critical"]);

  const wrath = rows[0];
  assert.equal(wrath.enabled, true);
  assert.equal(wrath.cooldownLabel, "Once/turn");
  assert.equal(wrath.onCooldown, false);
  assert.equal(wrath.available, true);
  assert.ok(wrath.previewItems.some(p => p.text.includes("+4 fire damage")));

  const crit = rows[1];
  assert.equal(crit.enabled, false);
  assert.equal(crit.available, false);
  assert.equal(crit.cooldownLabel, "");
});

test("buildSubscriptionStatus: consumed cooldown flips onCooldown/available", () => {
  const cooldownState = { "sub-a": { "once-per-turn": { messageId: "m1", consumedAt: 1 } } };
  const rows = buildSubscriptionStatus({ subscriptions: subs, getRule, cooldownState, actor });
  const wrath = rows.find(r => r.subscriptionId === "sub-a");
  assert.equal(wrath.onCooldown, true);
  assert.equal(wrath.available, false);
});

test("buildSubscriptionStatus: tolerates empty/missing input", () => {
  assert.deepEqual(buildSubscriptionStatus({ subscriptions: [], getRule, cooldownState: {}, actor }), []);
  assert.deepEqual(buildSubscriptionStatus({ subscriptions: undefined, getRule, cooldownState: undefined, actor: undefined }), []);
});

test("renderTabHTML: escapes content and carries data-action wiring", () => {
  const rows = buildSubscriptionStatus({
    subscriptions: [{
      subscriptionId: 'sub-"x"<script>',
      ruleId: "genies-wrath",
      parameters: { element: "<fire>" },
      enabled: true,
    }],
    getRule, cooldownState: {}, actor,
  });
  const html = renderTabHTML(rows);
  assert.ok(!html.includes("<script>"));
  assert.match(html, /&lt;fire&gt;/);
  assert.match(html, /data-action="toggle-subscription"/);
  assert.match(html, /data-action="open-overview"/);
  assert.match(html, /class="hoop-dot ready"/);
});

test("renderTabHTML: state classes reflect disabled and cooldown", () => {
  const mk = (over) => buildSubscriptionStatus({
    subscriptions: [{ subscriptionId: "s1", ruleId: "genies-wrath", parameters: { element: "fire" }, enabled: true, ...over }],
    getRule,
    cooldownState: over?.consumed ? { s1: { "once-per-turn": { messageId: null, consumedAt: 1 } } } : {},
    actor,
  });
  assert.match(renderTabHTML(mk({ enabled: false })), /hoop-subscription disabled/);
  assert.match(renderTabHTML(mk({ consumed: true })), /hoop-subscription cooldown/);
});

test("renderTabHTML: empty rows render the empty state with Manage", () => {
  const html = renderTabHTML([]);
  assert.match(html, /hoop-empty/);
  assert.match(html, /data-action="open-overview"/);
});
