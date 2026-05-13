import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isAvailable,
  consume,
  resetByKey,
  resetForKeys,
  isValidKey,
  VALID_COOLDOWN_KEYS,
  periodToKeys,
} from "../scripts/engine/cooldowns.js";

test("isAvailable: empty state is available", () => {
  assert.equal(isAvailable({}, "sub-1", "once-per-turn"), true);
  assert.equal(isAvailable(undefined, "sub-1", "once-per-turn"), true);
});

test("isAvailable: consumed cooldown is unavailable", () => {
  const state = consume({}, "sub-1", "once-per-turn", "msg-1");
  assert.equal(isAvailable(state, "sub-1", "once-per-turn", "msg-2"), false);
});

test("isAvailable: same messageId treats re-fire as reroll", () => {
  const state = consume({}, "sub-1", "once-per-turn", "msg-1");
  assert.equal(isAvailable(state, "sub-1", "once-per-turn", "msg-1"), true);
});

test("consume: returns new state, doesn't mutate input", () => {
  const initial = {};
  const after = consume(initial, "sub-1", "once-per-turn", "msg-1");
  assert.deepEqual(initial, {});
  assert.equal(after["sub-1"]["once-per-turn"].messageId, "msg-1");
});

test("consume: preserves other subscriptions", () => {
  let state = consume({}, "sub-1", "once-per-turn", "msg-1");
  state = consume(state, "sub-2", "once-per-turn", "msg-2");
  assert.equal(state["sub-1"]["once-per-turn"].messageId, "msg-1");
  assert.equal(state["sub-2"]["once-per-turn"].messageId, "msg-2");
});

test("consume: preserves other cooldown keys on same subscription", () => {
  let state = consume({}, "sub-1", "once-per-turn", "msg-1");
  state = consume(state, "sub-1", "once-per-short-rest", "msg-2");
  assert.equal(state["sub-1"]["once-per-turn"].messageId, "msg-1");
  assert.equal(state["sub-1"]["once-per-short-rest"].messageId, "msg-2");
});

test("resetByKey: clears one key across all subscriptions", () => {
  let state = consume({}, "sub-1", "once-per-turn", "msg-1");
  state = consume(state, "sub-2", "once-per-turn", "msg-2");
  state = consume(state, "sub-1", "once-per-short-rest", "msg-3");
  const after = resetByKey(state, "once-per-turn");
  assert.equal(isAvailable(after, "sub-1", "once-per-turn"), true);
  assert.equal(isAvailable(after, "sub-2", "once-per-turn"), true);
  assert.equal(isAvailable(after, "sub-1", "once-per-short-rest"), false);
});

test("resetForKeys: clears multiple keys at once", () => {
  let state = consume({}, "sub-1", "once-per-turn", "msg-1");
  state = consume(state, "sub-1", "once-per-round", "msg-2");
  state = consume(state, "sub-1", "once-per-day", "msg-3");
  const after = resetForKeys(state, ["once-per-turn", "once-per-round"]);
  assert.equal(isAvailable(after, "sub-1", "once-per-turn"), true);
  assert.equal(isAvailable(after, "sub-1", "once-per-round"), true);
  assert.equal(isAvailable(after, "sub-1", "once-per-day"), false);
});

test("isValidKey: known keys return true", () => {
  for (const k of VALID_COOLDOWN_KEYS) assert.equal(isValidKey(k), true);
  assert.equal(isValidKey("once-per-fortnight"), false);
});

test("periodToKeys: long-rest clears short and long", () => {
  assert.deepEqual(
    periodToKeys("long").sort(),
    ["once-per-long-rest", "once-per-short-rest"].sort()
  );
});

test("periodToKeys: day clears short, long, and day", () => {
  assert.deepEqual(
    periodToKeys("day").sort(),
    ["once-per-day", "once-per-long-rest", "once-per-short-rest"].sort()
  );
});

test("periodToKeys: unknown period returns empty", () => {
  assert.deepEqual(periodToKeys("nope"), []);
});
