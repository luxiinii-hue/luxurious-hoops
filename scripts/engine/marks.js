// Attacker-side target-mark store. Pure functions on the state object
// stored at actor.flags.hoop-effects.marks — the Foundry-coupled
// persistence (serialized flag-mutation queue) lives in the dispatch
// layer.
//
// WHY ATTACKER-SIDE: rules like Vex and Hexblade's Curse need "I have
// state about THAT creature" — but players cannot write flags onto
// actors they don't own (an NPC target), and dnd5e ships no socket
// relay for arbitrary flag writes. Storing the mark on the
// SUBSCRIBER's own actor keeps every write inside the subscriber's own
// permission envelope. Trade-off: the mark is invisible to other
// actors' rules — fine, because only the subscriber's own rule parts
// read it.
//
// State shape:
//   { [subscriptionId]: { [markKey]: [entry, ...] } }
// entry:
//   {
//     targetTokenUuid, targetActorUuid, appliedAt,
//     combat: null | { combatId, markerCombatantId, appliedRound, expiryRound },
//     expiry: { kind: "end-of-marker-next-turn" } | { kind: "rounds", rounds: N }
//   }
//
// TARGET IDENTITY IS UUID-BASED, NOT PROTOTYPE-NORMALISED — deliberately
// the INVERSE of the cooldown-holder convention (resolveCooldownActor
// pins the HOLDER to the prototype). Two unlinked goblins share a
// prototype; marking goblin A must not light up goblin B. Unlinked
// token-actors carry token-embedded uuids (Scene.X.Token.Y.Actor.Z) so
// actor-uuid equality discriminates twins, while a linked actor keeps
// one uuid across all its tokens (re-targeting via a different token
// still matches). Token uuid is compared first as belt-and-braces.
//
// EXPIRY IS LAZY: liveness is a pure predicate of (entry, current
// combat snapshot) — no mutable counters. A counter decremented from
// the multi-client updateCombat listener would double-decrement when
// both the GM and the owning player run it (both pass the OWNER gate
// for a player-owned PC). The updateCombat prune is idempotent hygiene,
// not the correctness mechanism: an expired-but-unpruned mark simply
// never matches.
//
// SAME-TICK STALENESS (known property, shared with cooldowns): dispatch
// descriptors are applied after the match-and-do pipeline, so a mark
// consumed by one rule is still visible to other rules evaluated in the
// same hook fire. No current rule pair collides (marks are keyed per
// subscription); revisit with an in-memory pending-descriptor overlay
// if one ever does.
//
// Combat snapshot shape (built by dispatch.snapshotCombat):
//   { id, round, turn, turns: [{ combatantId, actorId }] } | null

export function buildMarkEntry({ target, markerActorId, combatSnapshot, expiry, now = Date.now() }) {
  const entry = {
    targetTokenUuid: target?.tokenUuid ?? null,
    targetActorUuid: target?.actorUuid ?? null,
    appliedAt: now,
    combat: null,
    expiry: expiry ?? { kind: "end-of-marker-next-turn" },
  };
  if (!combatSnapshot) return entry;

  if (entry.expiry.kind === "end-of-marker-next-turn") {
    const turns = combatSnapshot.turns ?? [];
    const markerIndex = turns.findIndex(t => t?.actorId === markerActorId);
    if (markerIndex === -1) {
      // Marker isn't in the turn order (summon, untracked GM actor):
      // fall back to out-of-combat semantics — live until consumed,
      // overwritten, or cleared.
      return entry;
    }
    // "Before the end of your next turn": if the marker's slot IS the
    // current turn (applied during own turn) or already passed this
    // round, the marker's NEXT turn is next round; otherwise it comes
    // later this same round.
    const round = combatSnapshot.round ?? 0;
    const expiryRound = markerIndex <= (combatSnapshot.turn ?? 0) ? round + 1 : round;
    entry.combat = {
      combatId: combatSnapshot.id,
      markerCombatantId: turns[markerIndex].combatantId,
      appliedRound: round,
      expiryRound,
    };
  } else {
    entry.combat = {
      combatId: combatSnapshot.id,
      markerCombatantId: null,
      appliedRound: combatSnapshot.round ?? 0,
      expiryRound: null,
    };
  }
  return entry;
}

export function isMarkLive(entry, combatSnapshot) {
  if (!entry) return false;
  if (!entry.combat) return true;              // out-of-combat mark: until consumed/cleared
  if (!combatSnapshot) return false;           // combat-bound mark, combat gone → conservative dead
  if (combatSnapshot.id !== entry.combat.combatId) return false;

  const round = combatSnapshot.round ?? 0;
  if (entry.expiry?.kind === "rounds") {
    // Applied round R with N rounds: live through round R+N-1, dead
    // from round R+N (Hexblade's 1 minute = 10 rounds).
    return round - entry.combat.appliedRound < (entry.expiry.rounds ?? 0);
  }

  // end-of-marker-next-turn
  const { expiryRound, markerCombatantId } = entry.combat;
  if (round < expiryRound) return true;
  if (round > expiryRound) return false;
  const turns = combatSnapshot.turns ?? [];
  const markerIndex = turns.findIndex(t => t?.combatantId === markerCombatantId);
  if (markerIndex === -1) return false;        // marker left the order → conservative dead
  // Live while the marker's expiry-round turn hasn't ENDED — during the
  // marker's own turn (index === current) still counts: "before the END
  // of your next turn".
  return markerIndex >= (combatSnapshot.turn ?? 0);
}

function sameTarget(entry, target) {
  if (entry?.targetTokenUuid && target?.tokenUuid && entry.targetTokenUuid === target.tokenUuid) return true;
  return !!entry?.targetActorUuid && !!target?.actorUuid && entry.targetActorUuid === target.actorUuid;
}

// The self-has-mark-on-target matcher AND the consume-mark applier both
// call this with the SAME inputs in the same synchronous tick — being
// pure, they cannot disagree about which targets matched, so no
// evidence-passing between matcher and applier is needed.
export function matchingLiveMarks(markState, subscriptionId, key, targets, combatSnapshot) {
  const entries = markState?.[subscriptionId]?.[key] ?? [];
  const out = [];
  for (const target of targets ?? []) {
    const entry = entries.find(e => sameTarget(e, target));
    if (entry && isMarkLive(entry, combatSnapshot)) out.push({ entry, target });
  }
  return out;
}

// Descriptor reducer applied inside the dispatch layer's serialized
// flag queue. Descriptor kinds:
//   { kind: "set-mark",   subscriptionId, key, entry, maxTargets? }
//   { kind: "clear-mark", subscriptionId, key, targetTokenUuid, targetActorUuid }
export function applyMarkDescriptors(markState, descriptors) {
  const state = structuredClone(markState ?? {});
  for (const d of descriptors ?? []) {
    if (!d?.subscriptionId || !d?.key) continue;
    if (d.kind === "set-mark" && d.entry) {
      const sub = (state[d.subscriptionId] ??= {});
      // Re-marking a target replaces its entry (refresh), appended at
      // the end so maxTargets trimming drops the OLDEST marks first.
      let arr = (sub[d.key] ?? []).filter(e => !sameTarget(e, {
        tokenUuid: d.entry.targetTokenUuid,
        actorUuid: d.entry.targetActorUuid,
      }));
      arr.push(d.entry);
      if (typeof d.maxTargets === "number" && d.maxTargets > 0 && arr.length > d.maxTargets) {
        arr = arr.slice(arr.length - d.maxTargets);
      }
      sub[d.key] = arr;
    } else if (d.kind === "clear-mark") {
      const arr = state[d.subscriptionId]?.[d.key];
      if (!Array.isArray(arr)) continue;
      state[d.subscriptionId][d.key] = arr.filter(e => !sameTarget(e, {
        tokenUuid: d.targetTokenUuid,
        actorUuid: d.targetActorUuid,
      }));
    }
  }
  return pruneEmpty(state);
}

// Idempotent hygiene pass for the updateCombat listener — safe to run
// from multiple clients because it converges (pure filter by liveness).
export function pruneExpired(markState, combatSnapshot) {
  const state = structuredClone(markState ?? {});
  for (const sub of Object.values(state)) {
    for (const key of Object.keys(sub)) {
      sub[key] = (sub[key] ?? []).filter(e => isMarkLive(e, combatSnapshot));
    }
  }
  return pruneEmpty(state);
}

function pruneEmpty(state) {
  for (const [subId, keys] of Object.entries(state)) {
    for (const [key, arr] of Object.entries(keys)) {
      if (!Array.isArray(arr) || arr.length === 0) delete keys[key];
    }
    if (Object.keys(keys).length === 0) delete state[subId];
  }
  return state;
}

export const _internal = { sameTarget, pruneEmpty };
