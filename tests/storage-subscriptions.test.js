import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildNewSubscription,
  findSubscriptionById,
  sortSubscriptionsForDisplay,
} from "../scripts/storage/subscriptions.js";

test("buildNewSubscription: assembles canonical shape", () => {
  const sub = buildNewSubscription({
    subscriptionId: "abc",
    ruleId: "genies-wrath",
    parameters: { element: "fire" },
    ownerHint: "actor:Hb1",
  });
  assert.equal(sub.subscriptionId, "abc");
  assert.equal(sub.ruleId, "genies-wrath");
  assert.deepEqual(sub.parameters, { element: "fire" });
  assert.equal(sub.enabled, true);
  assert.equal(sub.owner, "actor:Hb1");
  assert.ok(typeof sub.createdAt === "number");
});

test("buildNewSubscription: defaults parameters to {} and owner to 'actor'", () => {
  const sub = buildNewSubscription({ subscriptionId: "x", ruleId: "r" });
  assert.deepEqual(sub.parameters, {});
  assert.equal(sub.owner, "actor");
});

test("findSubscriptionById: returns subscription on hit", () => {
  const subs = [
    { subscriptionId: "a", ruleId: "x" },
    { subscriptionId: "b", ruleId: "y" },
  ];
  assert.equal(findSubscriptionById(subs, "a").ruleId, "x");
});

test("findSubscriptionById: returns null on miss", () => {
  assert.equal(findSubscriptionById([], "z"), null);
  assert.equal(findSubscriptionById(undefined, "z"), null);
});

test("sortSubscriptionsForDisplay: sorts by ruleName, then createdAt", () => {
  const subs = [
    { subscriptionId: "1", ruleId: "z-rule", createdAt: 100 },
    { subscriptionId: "2", ruleId: "a-rule", createdAt: 200 },
    { subscriptionId: "3", ruleId: "a-rule", createdAt: 100 },
  ];
  const nameLookup = id => id;
  const sorted = sortSubscriptionsForDisplay(subs, nameLookup);
  assert.deepEqual(sorted.map(s => s.subscriptionId), ["3", "2", "1"]);
});

test("sortSubscriptionsForDisplay: tolerates missing lookup and timestamps", () => {
  const subs = [{ subscriptionId: "x", ruleId: "r" }];
  const sorted = sortSubscriptionsForDisplay(subs, null);
  assert.equal(sorted.length, 1);
});
