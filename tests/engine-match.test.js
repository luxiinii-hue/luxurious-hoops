import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../scripts/engine/match.js";

const championActor = {
  items: [
    { type: "class", name: "Fighter", system: { levels: 3 } },
  ],
};

const wizardActor = {
  items: [
    { type: "class", name: "Wizard", system: { levels: 14 } },
  ],
};

const greatswordWeapon = {
  type: "weapon",
  system: { properties: ["gra", "hvy", "two"] },
};

const weaponAttackHit = {
  actor: championActor,
  activity: { actionType: "mwak", item: { type: "weapon" } },
  weapon: greatswordWeapon,
  attackResult: "hit",
};

const weaponAttackMiss = { ...weaponAttackHit, attackResult: "miss" };

test("evaluate: empty match list is vacuously true", () => {
  assert.equal(evaluate([], weaponAttackHit), true);
});

test("evaluate: trigger:attack-hit passes for hit", () => {
  const ok = evaluate([{ type: "trigger", kind: "attack-hit" }], weaponAttackHit);
  assert.equal(ok, true);
});

test("evaluate: trigger:attack-hit fails for miss", () => {
  assert.equal(evaluate([{ type: "trigger", kind: "attack-hit" }], weaponAttackMiss), false);
});

test("evaluate: trigger:attack-miss passes for miss", () => {
  const ok = evaluate([{ type: "trigger", kind: "attack-miss" }], weaponAttackMiss);
  assert.equal(ok, true);
});

test("evaluate: weaponOnly:true passes for weapon attack, fails for spell attack", () => {
  const wpnOk = evaluate(
    [{ type: "trigger", kind: "attack-hit", weaponOnly: true }],
    weaponAttackHit
  );
  assert.equal(wpnOk, true);

  const spellCtx = {
    ...weaponAttackHit,
    activity: { actionType: "msak", item: { type: "spell" } },
  };
  assert.equal(
    evaluate([{ type: "trigger", kind: "attack-hit", weaponOnly: true }], spellCtx),
    false
  );
});

test("evaluate: condition:weapon-property passes when property tag present", () => {
  const ok = evaluate(
    [{ type: "condition", kind: "weapon-property", property: "gra" }],
    weaponAttackHit
  );
  assert.equal(ok, true);
});

test("evaluate: condition:weapon-property fails when tag absent", () => {
  const ctx = {
    ...weaponAttackHit,
    weapon: { type: "weapon", system: { properties: ["hvy"] } },
  };
  assert.equal(
    evaluate([{ type: "condition", kind: "weapon-property", property: "gra" }], ctx),
    false
  );
});

test("evaluate: trigger:spell-cast with level range", () => {
  const fireballCtx = {
    actor: wizardActor,
    activity: { item: { type: "spell" } },
    spellLevel: 3,
  };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "spell-cast", minLevel: 1, maxLevel: 5 }],
      fireballCtx
    ),
    true
  );

  const wishCtx = { ...fireballCtx, spellLevel: 9 };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "spell-cast", minLevel: 1, maxLevel: 5 }],
      wishCtx
    ),
    false
  );
});

test("evaluate: condition:actor-has-class respects level minimum", () => {
  assert.equal(
    evaluate(
      [{ type: "condition", kind: "actor-has-class", class: "Fighter", level: 3 }],
      weaponAttackHit
    ),
    true
  );

  assert.equal(
    evaluate(
      [{ type: "condition", kind: "actor-has-class", class: "Fighter", level: 5 }],
      weaponAttackHit
    ),
    false
  );
});

test("evaluate: condition:actor-has-class case-insensitive class name", () => {
  const ok = evaluate(
    [{ type: "condition", kind: "actor-has-class", class: "FIGHTER", level: 1 }],
    weaponAttackHit
  );
  assert.equal(ok, true);
});

test("evaluate: gate:cooldown-available true on empty state", () => {
  const ctx = {
    ...weaponAttackHit,
    cooldownState: {},
    subscription: { subscriptionId: "sub-1" },
  };
  assert.equal(
    evaluate([{ type: "gate", kind: "cooldown-available", key: "once-per-turn" }], ctx),
    true
  );
});

test("evaluate: gate:cooldown-available false after consumption", () => {
  const ctx = {
    ...weaponAttackHit,
    cooldownState: {
      "sub-1": { "once-per-turn": { messageId: "msg-old", consumedAt: 1 } },
    },
    subscription: { subscriptionId: "sub-1" },
    messageId: "msg-new",
  };
  assert.equal(
    evaluate([{ type: "gate", kind: "cooldown-available", key: "once-per-turn" }], ctx),
    false
  );
});

test("evaluate: short-circuits on first false", () => {
  const ok = evaluate(
    [
      { type: "trigger", kind: "attack-miss" },                      // fails on a hit context
      { type: "condition", kind: "weapon-property", property: "gra" }, // would pass
    ],
    weaponAttackHit
  );
  assert.equal(ok, false);
});

test("evaluate: unknown matcher kind is conservative-reject", () => {
  assert.equal(
    evaluate([{ type: "trigger", kind: "made-up-trigger-kind" }], weaponAttackHit),
    false
  );
});

test("evaluate: full AND-list (Genie's Wrath shape) passes when all match", () => {
  const ctx = {
    ...weaponAttackHit,
    cooldownState: {},
    subscription: { subscriptionId: "sub-1" },
  };
  const ok = evaluate(
    [
      { type: "trigger", kind: "attack-hit", weaponOnly: true },
      { type: "gate", kind: "cooldown-available", key: "once-per-turn" },
    ],
    ctx
  );
  assert.equal(ok, true);
});

test("evaluate: attack-hit (no weaponOnly) matches spell attack on hit", () => {
  // Genie's Wrath shape after the v0.1.3 fix: no weaponOnly, so a spell
  // attack (e.g. Scorching Ray ray) should match when it hits.
  const spellAttackCtx = {
    actor: wizardActor,
    activity: { type: "attack", actionType: "rsak", item: { type: "spell" } },
    attackResult: "hit",
    cooldownState: {},
    subscription: { subscriptionId: "sub-1" },
  };
  assert.equal(
    evaluate(
      [
        { type: "trigger", kind: "attack-hit" },
        { type: "gate", kind: "cooldown-available", key: "once-per-turn" },
      ],
      spellAttackCtx
    ),
    true
  );
});

test("evaluate: attack-hit rejects save-based spell even when attackResult is 'hit'", () => {
  // Defensive: if a context builder mistakenly sets attackResult:"hit"
  // for a save activity, weaponOnly:true still rejects because the
  // activity isn't an attack-roll one. Models the intended layered
  // defense — context-builder is the primary gate, weaponOnly is the
  // secondary.
  const saveCtx = {
    actor: wizardActor,
    activity: { type: "save", actionType: "save", item: { type: "spell" } },
    attackResult: "hit",
  };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "attack-hit", weaponOnly: true }],
      saveCtx
    ),
    false
  );
});

test("evaluate: weaponOnly still rejects spell attack", () => {
  // Improved Critical shape: weaponOnly:true means "weapon attack only".
  const spellAttackCtx = {
    actor: wizardActor,
    activity: { type: "attack", actionType: "rsak", item: { type: "spell" } },
    attackResult: "hit",
  };
  assert.equal(
    evaluate(
      [{ type: "trigger", kind: "attack-hit", weaponOnly: true }],
      spellAttackCtx
    ),
    false
  );
});
