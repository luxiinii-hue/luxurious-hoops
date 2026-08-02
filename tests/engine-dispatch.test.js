import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeTargets, snapshotCombat, shouldPostCard, shouldApplyHeal } from "../scripts/engine/dispatch.js";

test("normalizeTargets: token placeables -> plain target records", () => {
  const token = {
    name: "Gob",
    document: { uuid: "Scene.s.Token.t1" },
    actor: { uuid: "Scene.s.Token.t1.Actor.a1", name: "Goblin" },
  };
  const [rec] = normalizeTargets([token]);
  assert.equal(rec.name, "Gob");
  assert.equal(rec.tokenUuid, "Scene.s.Token.t1");
  assert.equal(rec.actorUuid, "Scene.s.Token.t1.Actor.a1");
  assert.equal(rec.token, token);
  assert.equal(rec.actor, token.actor);
});

test("normalizeTargets: tolerates null input, empty sets, and actor-less tokens", () => {
  assert.deepEqual(normalizeTargets(null), []);
  assert.deepEqual(normalizeTargets([]), []);
  assert.deepEqual(normalizeTargets(new Set()), []);
  const [bare] = normalizeTargets([{ name: "X", document: { uuid: "T.u" } }]);
  assert.equal(bare.actorUuid, null);
  assert.equal(bare.tokenUuid, "T.u");
});

test("normalizeTargets: falls back to a token document's own uuid", () => {
  const [rec] = normalizeTargets([{ name: "D", uuid: "Scene.s.Token.t2" }]);
  assert.equal(rec.tokenUuid, "Scene.s.Token.t2");
});

test("snapshotCombat: plain-data snapshot with combatant/actor ids", () => {
  const combat = {
    id: "c1", round: 2, turn: 1,
    turns: [
      { id: "cb1", actorId: "a1" },
      { id: "cb2", actor: { id: "a2" } },
    ],
  };
  assert.deepEqual(snapshotCombat(combat), {
    id: "c1", round: 2, turn: 1,
    turns: [
      { combatantId: "cb1", actorId: "a1" },
      { combatantId: "cb2", actorId: "a2" },
    ],
  });
});

test("snapshotCombat: null combat -> null; missing fields default", () => {
  assert.equal(snapshotCombat(null), null);
  assert.deepEqual(snapshotCombat({ id: "c2" }), { id: "c2", round: 0, turn: 0, turns: [] });
});

test("shouldPostCard: identical card within the window dedupes; different sub or expired window passes", () => {
  const rule = { id: "card-rule" };
  const sub = { subscriptionId: "card-s1" };
  const ledger = [{ kind: "damage-added", formula: "6", type: "fire" }];
  assert.equal(shouldPostCard(rule, sub, ledger, 1000), true);
  assert.equal(shouldPostCard(rule, sub, ledger, 1500), false, "double-fire within window suppressed");
  assert.equal(shouldPostCard(rule, { subscriptionId: "card-s2" }, ledger, 1500), true);
  assert.equal(shouldPostCard(rule, sub, ledger, 9000), true, "window expired -> new card allowed");
});

test("shouldApplyHeal: same subscription+amount inside the window dedupes; expiry and other subs pass", () => {
  assert.equal(shouldApplyHeal("sub-h1", 5, 1000), true);
  assert.equal(shouldApplyHeal("sub-h1", 5, 2000), false);   // RSR re-render replay
  assert.equal(shouldApplyHeal("sub-h2", 5, 2000), true);    // different subscription
  assert.equal(shouldApplyHeal("sub-h1", 7, 2000), true);    // different amount (different cast level)
  assert.equal(shouldApplyHeal("sub-h1", 5, 6000), true);    // window expired — legit re-cast
});
