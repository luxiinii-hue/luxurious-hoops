import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMarkEntry,
  isMarkLive,
  matchingLiveMarks,
  applyMarkDescriptors,
  pruneExpired,
} from "../scripts/engine/marks.js";
import { enqueueFlagMutation } from "../scripts/engine/dispatch.js";

// Marker sits at turn index 1 of a three-combatant order.
const snap = (over = {}) => ({
  id: "combat1",
  round: 3,
  turn: 1,
  turns: [
    { combatantId: "c-goblin", actorId: "goblin" },
    { combatantId: "c-marker", actorId: "marker" },
    { combatantId: "c-wizard", actorId: "wizard" },
  ],
  ...over,
});

const target = { tokenUuid: "Scene.s1.Token.t1", actorUuid: "Scene.s1.Token.t1.Actor.a1" };

// ---- buildMarkEntry ----------------------------------------------------

test("buildMarkEntry: out of combat -> combat null, identity + expiry recorded", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: null, expiry: { kind: "end-of-marker-next-turn" }, now: 42 });
  assert.equal(e.combat, null);
  assert.equal(e.targetTokenUuid, target.tokenUuid);
  assert.equal(e.targetActorUuid, target.actorUuid);
  assert.equal(e.appliedAt, 42);
  assert.equal(e.expiry.kind, "end-of-marker-next-turn");
});

test("buildMarkEntry: applied during the marker's own turn -> expiry next round", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: snap({ turn: 1 }), expiry: { kind: "end-of-marker-next-turn" } });
  assert.deepEqual(e.combat, {
    combatId: "combat1", markerCombatantId: "c-marker", appliedRound: 3, expiryRound: 4,
  });
});

test("buildMarkEntry: applied before the marker's slot -> expiry same round", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: snap({ turn: 0 }), expiry: { kind: "end-of-marker-next-turn" } });
  assert.equal(e.combat.expiryRound, 3);
});

test("buildMarkEntry: applied after the marker's slot passed -> expiry next round", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: snap({ turn: 2 }), expiry: { kind: "end-of-marker-next-turn" } });
  assert.equal(e.combat.expiryRound, 4);
});

test("buildMarkEntry: marker not in the turn order -> falls back to out-of-combat semantics", () => {
  const e = buildMarkEntry({ target, markerActorId: "stranger", combatSnapshot: snap(), expiry: { kind: "end-of-marker-next-turn" } });
  assert.equal(e.combat, null);
});

test("buildMarkEntry: rounds expiry records applied round, no expiryRound", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: snap(), expiry: { kind: "rounds", rounds: 10 } });
  assert.deepEqual(e.combat, {
    combatId: "combat1", markerCombatantId: null, appliedRound: 3, expiryRound: null,
  });
  assert.deepEqual(e.expiry, { kind: "rounds", rounds: 10 });
});

// ---- isMarkLive --------------------------------------------------------

const turnEntry = () => buildMarkEntry({
  target, markerActorId: "marker", combatSnapshot: snap({ turn: 1 }),
  expiry: { kind: "end-of-marker-next-turn" },
}); // expiryRound 4

test("isMarkLive: out-of-combat mark is live regardless of snapshot", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: null, expiry: { kind: "end-of-marker-next-turn" } });
  assert.equal(isMarkLive(e, null), true);
  assert.equal(isMarkLive(e, snap()), true);
});

test("isMarkLive: combat-bound mark with combat gone or different -> dead", () => {
  const e = turnEntry();
  assert.equal(isMarkLive(e, null), false);
  assert.equal(isMarkLive(e, snap({ id: "other-combat" })), false);
});

test("isMarkLive: rounds expiry boundary — applied round 3, 10 rounds: live at 12, dead at 13", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: snap(), expiry: { kind: "rounds", rounds: 10 } });
  assert.equal(isMarkLive(e, snap({ round: 3 })), true);
  assert.equal(isMarkLive(e, snap({ round: 12 })), true);
  assert.equal(isMarkLive(e, snap({ round: 13 })), false);
});

test("isMarkLive: end-of-marker-next-turn matrix around the expiry round", () => {
  const e = turnEntry(); // expiryRound 4
  assert.equal(isMarkLive(e, snap({ round: 3, turn: 2 })), true, "before expiry round");
  assert.equal(isMarkLive(e, snap({ round: 4, turn: 0 })), true, "expiry round, before marker slot");
  assert.equal(isMarkLive(e, snap({ round: 4, turn: 1 })), true, "during the marker's expiry turn (before its END)");
  assert.equal(isMarkLive(e, snap({ round: 4, turn: 2 })), false, "marker's expiry turn ended");
  assert.equal(isMarkLive(e, snap({ round: 5, turn: 0 })), false, "past expiry round");
});

test("isMarkLive: marker removed from the turn order -> conservative dead", () => {
  const e = turnEntry();
  const noMarker = snap({
    round: 4, turn: 0,
    turns: [
      { combatantId: "c-goblin", actorId: "goblin" },
      { combatantId: "c-wizard", actorId: "wizard" },
    ],
  });
  assert.equal(isMarkLive(e, noMarker), false);
});

// ---- matchingLiveMarks -------------------------------------------------

const stateWith = (entry) => ({ "sub-1": { vex: [entry] } });

test("matchingLiveMarks: token uuid match and linked-actor uuid fallback both hit", () => {
  const e = buildMarkEntry({ target: { tokenUuid: "Scene.s1.Token.t1", actorUuid: "Actor.linked1" }, markerActorId: "marker", combatSnapshot: null });
  const state = stateWith(e);
  // Same token.
  assert.equal(matchingLiveMarks(state, "sub-1", "vex", [{ tokenUuid: "Scene.s1.Token.t1", actorUuid: "Actor.linked1" }], null).length, 1);
  // Same linked actor via a DIFFERENT token.
  assert.equal(matchingLiveMarks(state, "sub-1", "vex", [{ tokenUuid: "Scene.s1.Token.t2", actorUuid: "Actor.linked1" }], null).length, 1);
  // Unrelated creature.
  assert.equal(matchingLiveMarks(state, "sub-1", "vex", [{ tokenUuid: "Scene.s1.Token.t9", actorUuid: "Actor.other" }], null).length, 0);
});

test("matchingLiveMarks: unlinked twins do not cross-match (token-embedded actor uuids)", () => {
  const e = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: null });
  const twin = { tokenUuid: "Scene.s1.Token.t2", actorUuid: "Scene.s1.Token.t2.Actor.a1" };
  assert.equal(matchingLiveMarks(stateWith(e), "sub-1", "vex", [twin], null).length, 0);
});

test("matchingLiveMarks: dead marks are filtered out", () => {
  const e = turnEntry(); // expiryRound 4
  assert.equal(matchingLiveMarks(stateWith(e), "sub-1", "vex", [target], snap({ round: 5 })).length, 0);
});

test("matchingLiveMarks: missing subscription or key -> empty", () => {
  assert.deepEqual(matchingLiveMarks({}, "sub-1", "vex", [target], null), []);
  assert.deepEqual(matchingLiveMarks(null, "sub-1", "vex", [target], null), []);
});

// ---- applyMarkDescriptors ----------------------------------------------

const mkEntry = (tokenUuid, actorUuid, appliedAt) => ({
  targetTokenUuid: tokenUuid, targetActorUuid: actorUuid,
  appliedAt, combat: null, expiry: { kind: "end-of-marker-next-turn" },
});

test("applyMarkDescriptors: set adds; re-set of the same target replaces", () => {
  const e1 = mkEntry("T.t1", "A.a1", 100);
  let state = applyMarkDescriptors({}, [{ kind: "set-mark", subscriptionId: "s", key: "vex", entry: e1 }]);
  assert.equal(state.s.vex.length, 1);

  const e2 = mkEntry("T.t1", "A.a1", 200);
  state = applyMarkDescriptors(state, [{ kind: "set-mark", subscriptionId: "s", key: "vex", entry: e2 }]);
  assert.equal(state.s.vex.length, 1);
  assert.equal(state.s.vex[0].appliedAt, 200);
});

test("applyMarkDescriptors: maxTargets trims the oldest mark", () => {
  const e1 = mkEntry("T.t1", "A.a1", 100);
  const e2 = mkEntry("T.t2", "A.a2", 200);
  let state = applyMarkDescriptors({}, [{ kind: "set-mark", subscriptionId: "s", key: "vex", entry: e1, maxTargets: 1 }]);
  state = applyMarkDescriptors(state, [{ kind: "set-mark", subscriptionId: "s", key: "vex", entry: e2, maxTargets: 1 }]);
  assert.equal(state.s.vex.length, 1);
  assert.equal(state.s.vex[0].targetTokenUuid, "T.t2");
});

test("applyMarkDescriptors: clear removes the matching target and prunes empty containers", () => {
  const e1 = mkEntry("T.t1", "A.a1", 100);
  let state = applyMarkDescriptors({}, [{ kind: "set-mark", subscriptionId: "s", key: "vex", entry: e1 }]);
  state = applyMarkDescriptors(state, [{ kind: "clear-mark", subscriptionId: "s", key: "vex", targetTokenUuid: "T.t1", targetActorUuid: "A.a1" }]);
  assert.deepEqual(state, {});
});

test("applyMarkDescriptors: malformed and unknown descriptors are ignored", () => {
  const base = applyMarkDescriptors({}, [{ kind: "set-mark", subscriptionId: "s", key: "vex", entry: mkEntry("T.t1", "A.a1", 1) }]);
  assert.deepEqual(applyMarkDescriptors(base, [
    { kind: "set-mark" },                                      // no ids
    { kind: "clear-mark", subscriptionId: "s", key: "nope", targetTokenUuid: "T.t1" },
    { kind: "mystery", subscriptionId: "s", key: "vex" },
  ]), base);
});

test("applyMarkDescriptors: does not mutate its input state", () => {
  const input = { s: { vex: [mkEntry("T.t1", "A.a1", 1)] } };
  const snapshotBefore = structuredClone(input);
  applyMarkDescriptors(input, [{ kind: "clear-mark", subscriptionId: "s", key: "vex", targetTokenUuid: "T.t1", targetActorUuid: "A.a1" }]);
  assert.deepEqual(input, snapshotBefore);
});

// ---- pruneExpired ------------------------------------------------------

test("pruneExpired: drops dead marks, keeps live ones, idempotent", () => {
  const live = buildMarkEntry({ target, markerActorId: "marker", combatSnapshot: null });
  const dead = turnEntry(); // expiryRound 4
  const state = { s: { vex: [live, dead] } };
  const pruned = pruneExpired(state, snap({ round: 9 }));
  assert.equal(pruned.s.vex.length, 1);
  assert.equal(pruned.s.vex[0].combat, null);
  assert.deepEqual(pruneExpired(pruned, snap({ round: 9 })), pruned);
});

test("pruneExpired: all-dead state prunes to empty object", () => {
  const dead = turnEntry();
  assert.deepEqual(pruneExpired({ s: { vex: [dead] } }, snap({ round: 9 })), {});
});

// ---- enqueueFlagMutation (serialized read-modify-write) ----------------

function makeFakeActor() {
  const flags = {};
  return {
    uuid: "Actor.fake1",
    name: "Fake",
    getFlag: (_scope, key) => flags[key],
    async unsetFlag(_scope, key) {
      await new Promise(r => setTimeout(r, 3));
      delete flags[key];
    },
    async setFlag(_scope, key, value) {
      await new Promise(r => setTimeout(r, 3));
      flags[key] = structuredClone(value);
    },
    _flags: flags,
  };
}

test("enqueueFlagMutation: overlapping mutations serialize — the second reads the first's committed state", async () => {
  const actor = makeFakeActor();
  const seen = [];
  const p1 = enqueueFlagMutation(actor, "marks", s => { seen.push(structuredClone(s)); return { ...s, a: 1 }; });
  const p2 = enqueueFlagMutation(actor, "marks", s => { seen.push(structuredClone(s)); return { ...s, b: 2 }; });
  await Promise.all([p1, p2]);
  assert.deepEqual(seen[0], {});
  assert.deepEqual(seen[1], { a: 1 });
  assert.deepEqual(actor._flags.marks, { a: 1, b: 2 });
});

test("enqueueFlagMutation: empty result state unsets the flag entirely", async () => {
  const actor = makeFakeActor();
  await enqueueFlagMutation(actor, "marks", () => ({ a: 1 }));
  await enqueueFlagMutation(actor, "marks", () => ({}));
  assert.equal(actor._flags.marks, undefined);
});

test("enqueueFlagMutation: a throwing mutation does not wedge the queue", async () => {
  const actor = makeFakeActor();
  await enqueueFlagMutation(actor, "marks", () => { throw new Error("boom"); });
  await enqueueFlagMutation(actor, "marks", () => ({ ok: true }));
  assert.deepEqual(actor._flags.marks, { ok: true });
});

test("enqueueFlagMutation: different flags queue independently", async () => {
  const actor = makeFakeActor();
  await Promise.all([
    enqueueFlagMutation(actor, "cooldowns", () => ({ cd: 1 })),
    enqueueFlagMutation(actor, "marks", () => ({ mk: 1 })),
  ]);
  assert.deepEqual(actor._flags.cooldowns, { cd: 1 });
  assert.deepEqual(actor._flags.marks, { mk: 1 });
});
