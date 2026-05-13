# Hoop Effects — Effect Observability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Hoop Effects rule fires visible — fix the V13 OverviewApp first-render crash, add per-subscription effect previews + cooldown indicators in the overview, and post a chat card describing concrete numeric side-effects each time a rule applies. Spec: `docs/superpowers/specs/2026-05-13-hoop-effects-observability-design.md`.

**Architecture:** A new pure module (`effect-labels.js`) owns the kind-to-string lookup tables (cooldown keys, formula → source labels, ledger → human text). Another pure module (`effect-preview.js`) builds menu preview lines. The engine's `applyEffect` / `applyPipeline` change their return shape from a flat `Array<dispatch-descriptor>` to `{ dispatch: [...], ledger: [...] }` so the dispatch layer can act on dispatch entries while observability surfaces (chat card, future audit log) consume the ledger. Dispatch replaces its ephemeral `ui.notifications.info()` toast with `ChatMessage.create()` using the ledger.

**Tech Stack:** Foundry VTT V13 ApplicationV2, dnd5e 5.2.1, Node 22 `node:test`, vanilla ES modules.

---

## File map

| Path | Status | Responsibility |
|---|---|---|
| `modules/hoop-effects/scripts/storage/effect-labels.js` | **create** | Pure lookup tables: cooldown-key → label, formula-substring → source label, ledger-entry → human string, ledger → chat-card HTML body |
| `modules/hoop-effects/scripts/ui/effect-preview.js` | **create** | Pure preview builder: rule + actor + parameters + cooldownState → structured preview ({ prefix, items, isOnCooldown }) |
| `tests/effect-labels.test.js` | **create** | Unit tests for effect-labels.js |
| `tests/effect-preview.test.js` | **create** | Unit tests for effect-preview.js |
| `modules/hoop-effects/scripts/engine/effects.js` | modify | Return-shape change ({ dispatch, ledger }); per-applier ledger entries; diagnostic logging in `add-damage-part` |
| `tests/engine-effects.test.js` | modify | Update assertions for new return shape; add ledger-entry assertions |
| `modules/hoop-effects/scripts/engine/dispatch.js` | modify | Unpack { dispatch, ledger } from applyPipeline; replace `emitFiredIndicator` with `postFiredCard` (`ChatMessage.create()`); pass ledger through |
| `modules/hoop-effects/scripts/ui/overview-app.js` | modify | `_updatePosition` crash override; preview enrichment in `_prepareContext`; updateActor hook for live cooldown re-render |
| `modules/hoop-effects/scripts/ui/subscribe-app.js` | modify | `_updatePosition` crash override (defensive) |
| `modules/hoop-effects/templates/overview.hbs` | modify | Render preview lines + cooldown indicator + description tooltip |
| `modules/hoop-effects/styles/hoop-effects.css` | modify | `.hoop-effects-fired-card`, `.hoop-cooldown-active`, preview line styles |
| `modules/hoop-effects/lang/en.json` | modify | New strings for cooldown labels, "on cooldown", chat card header |
| `modules/hoop-effects/module.json` | modify | Version bump 0.1.5 → 0.2.0 |
| `CLAUDE.md` (workspace, at `Laps/CLAUDE.md`) | modify | Amend the `position.height: "auto"` tripwire entry with the `_updatePosition` guard |

---

## Task 1: Crash fix — `_updatePosition` override on OverviewApp + SubscribeApp

**Files:**
- Modify: `modules/hoop-effects/scripts/ui/overview-app.js`
- Modify: `modules/hoop-effects/scripts/ui/subscribe-app.js`

This is the lowest-risk highest-leverage change: an unguarded `_updatePosition` crashes the overview on every first render via the scene-control button. Land this first so live testing can resume.

- [ ] **Step 1: Add `_updatePosition` override to OverviewApp**

In `modules/hoop-effects/scripts/ui/overview-app.js`, immediately after the `_onRender` method (around line 133), insert:

```js
// V13 build 351: ApplicationV2.#render calls _updatePosition before
// _replaceHTML attaches the element on the scene-control launch path.
// `height: "auto"` (DEFAULT_OPTIONS above) is necessary but not
// sufficient — the auto-height computation needs an attached element
// to measure. Bail until this.element exists; subsequent renders run
// the normal Foundry path.
_updatePosition(position) {
  if (!this.element) return position ?? this.position;
  return super._updatePosition(position);
}
```

- [ ] **Step 2: Add the same override to SubscribeApp**

In `modules/hoop-effects/scripts/ui/subscribe-app.js`, after the `_prepareContext` method (around line 51), insert:

```js
// Defensive: same V13 first-render race as OverviewApp. SubscribeApp
// is opened from a click action inside OverviewApp so it may not hit
// the exact same path, but the cost of the guard is trivial.
_updatePosition(position) {
  if (!this.element) return position ?? this.position;
  return super._updatePosition(position);
}
```

- [ ] **Step 3: Syntax-check both files**

Run:
```bash
node --check modules/hoop-effects/scripts/ui/overview-app.js
node --check modules/hoop-effects/scripts/ui/subscribe-app.js
```
Expected: no output (success).

- [ ] **Step 4: Run the existing test suite to confirm nothing regressed**

Run: `npm test`
Expected: all current tests pass (no engine code touched).

- [ ] **Step 5: Commit**

```bash
git add modules/hoop-effects/scripts/ui/overview-app.js modules/hoop-effects/scripts/ui/subscribe-app.js
git commit -m "fix(hoop-effects): guard OverviewApp/SubscribeApp _updatePosition against null element on V13 first render"
```

---

## Task 2: Create `effect-labels.js` (pure lookup module)

**Files:**
- Create: `modules/hoop-effects/scripts/storage/effect-labels.js`
- Create: `tests/effect-labels.test.js`

This module is consumed by both the overview preview builder and the dispatch chat-card emitter. Building it first means later tasks can import it.

- [ ] **Step 1: Write the failing test for cooldownKeyToLabel**

Create `tests/effect-labels.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cooldownKeyToLabel,
  formulaToSourceLabel,
  ledgerEntryToString,
  renderLedgerListHTML,
} from "../modules/hoop-effects/scripts/storage/effect-labels.js";

test("cooldownKeyToLabel: maps all known keys", () => {
  assert.equal(cooldownKeyToLabel("once-per-turn"), "Once/turn");
  assert.equal(cooldownKeyToLabel("once-per-round"), "Once/round");
  assert.equal(cooldownKeyToLabel("once-per-short-rest"), "Once/short rest");
  assert.equal(cooldownKeyToLabel("once-per-long-rest"), "Once/long rest");
  assert.equal(cooldownKeyToLabel("once-per-day"), "Once/day");
});

test("cooldownKeyToLabel: unknown key returns the key verbatim", () => {
  assert.equal(cooldownKeyToLabel("once-per-something"), "once-per-something");
  assert.equal(cooldownKeyToLabel(undefined), "");
});
```

- [ ] **Step 2: Run test, confirm it fails**

Run: `node --test tests/effect-labels.test.js`
Expected: FAIL with "Cannot find module ..." (file doesn't exist yet).

- [ ] **Step 3: Create the module with minimal cooldown-label support**

Create `modules/hoop-effects/scripts/storage/effect-labels.js`:

```js
// Pure lookup tables and string builders for effect observability.
// Consumed by:
//   - ui/overview-app.js + ui/effect-preview.js (menu preview lines)
//   - engine/dispatch.js (chat-card body on rule fire)
//
// Single source of truth — both surfaces render through the same helpers.

const COOLDOWN_LABELS = {
  "once-per-turn":        "Once/turn",
  "once-per-round":       "Once/round",
  "once-per-short-rest":  "Once/short rest",
  "once-per-long-rest":   "Once/long rest",
  "once-per-day":         "Once/day",
};

export function cooldownKeyToLabel(key) {
  if (!key) return "";
  return COOLDOWN_LABELS[key] ?? key;
}
```

- [ ] **Step 4: Re-run the test, confirm cooldown tests pass**

Run: `node --test tests/effect-labels.test.js`
Expected: 2 tests pass. (Other tests in the file still fail because their helpers aren't implemented — that's fine; we add them next.)

- [ ] **Step 5: Add tests for `formulaToSourceLabel`**

Append to `tests/effect-labels.test.js`:

```js
test("formulaToSourceLabel: maps known formulas", () => {
  assert.equal(formulaToSourceLabel("@attributes.prof"), "proficiency bonus");
  assert.equal(formulaToSourceLabel("@abilities.con.mod"), "Constitution mod");
  assert.equal(formulaToSourceLabel("@abilities.cha.mod"), "Charisma mod");
  assert.equal(formulaToSourceLabel("@abilities.str.mod"), "Strength mod");
  assert.equal(formulaToSourceLabel("@abilities.dex.mod"), "Dexterity mod");
  assert.equal(formulaToSourceLabel("@abilities.int.mod"), "Intelligence mod");
  assert.equal(formulaToSourceLabel("@abilities.wis.mod"), "Wisdom mod");
});

test("formulaToSourceLabel: unknown formula returns null", () => {
  assert.equal(formulaToSourceLabel("1d6"), null);
  assert.equal(formulaToSourceLabel("@scaling.level"), null);
  assert.equal(formulaToSourceLabel(""), null);
  assert.equal(formulaToSourceLabel(undefined), null);
});
```

- [ ] **Step 6: Implement `formulaToSourceLabel`**

Append to `modules/hoop-effects/scripts/storage/effect-labels.js`:

```js
const FORMULA_SOURCES = {
  "@attributes.prof":      "proficiency bonus",
  "@abilities.str.mod":    "Strength mod",
  "@abilities.dex.mod":    "Dexterity mod",
  "@abilities.con.mod":    "Constitution mod",
  "@abilities.int.mod":    "Intelligence mod",
  "@abilities.wis.mod":    "Wisdom mod",
  "@abilities.cha.mod":    "Charisma mod",
};

export function formulaToSourceLabel(formulaRaw) {
  if (!formulaRaw) return null;
  return FORMULA_SOURCES[formulaRaw] ?? null;
}
```

- [ ] **Step 7: Run tests, confirm new ones pass**

Run: `node --test tests/effect-labels.test.js`
Expected: 4 tests pass. The remaining tests (ledgerEntryToString, renderLedgerListHTML) still fail — implementing next.

- [ ] **Step 8: Add tests for `ledgerEntryToString`**

Append to `tests/effect-labels.test.js`:

```js
test("ledgerEntryToString: damage-added with known source", () => {
  const s = ledgerEntryToString({
    kind: "damage-added", formula: "3", formulaRaw: "@attributes.prof", type: "fire", source: "proficiency bonus",
  });
  assert.equal(s, "+3 fire damage (proficiency bonus)");
});

test("ledgerEntryToString: damage-added without source", () => {
  const s = ledgerEntryToString({
    kind: "damage-added", formula: "1d4", formulaRaw: "1d4", type: "cold", source: null,
  });
  assert.equal(s, "+1d4 cold damage");
});

test("ledgerEntryToString: crit-threshold-set", () => {
  const s = ledgerEntryToString({ kind: "crit-threshold-set", value: 19, previous: 20 });
  assert.equal(s, "Crit on 19+");
});

test("ledgerEntryToString: dice-floor-applied with faces", () => {
  const s = ledgerEntryToString({ kind: "dice-floor-applied", min: 3, faces: 6, diceTouched: 2 });
  assert.equal(s, "Min die value 3 (on d6s, 2 dice raised)");
});

test("ledgerEntryToString: dice-floor-applied without faces", () => {
  const s = ledgerEntryToString({ kind: "dice-floor-applied", min: 2, faces: null, diceTouched: 0 });
  assert.equal(s, "Min die value 2");
});

test("ledgerEntryToString: cooldown-consumed is suppressed (returns null)", () => {
  const s = ledgerEntryToString({ kind: "cooldown-consumed", key: "once-per-turn" });
  assert.equal(s, null);
});

test("ledgerEntryToString: unknown kind returns null", () => {
  const s = ledgerEntryToString({ kind: "wat" });
  assert.equal(s, null);
});
```

- [ ] **Step 9: Implement `ledgerEntryToString`**

Append to `modules/hoop-effects/scripts/storage/effect-labels.js`:

```js
const LEDGER_RENDERERS = {
  "damage-added": (entry) => {
    const base = `+${entry.formula} ${entry.type} damage`;
    return entry.source ? `${base} (${entry.source})` : base;
  },
  "crit-threshold-set": (entry) => `Crit on ${entry.value}+`,
  "dice-floor-applied": (entry) => {
    const base = `Min die value ${entry.min}`;
    if (entry.faces == null) return base;
    const touched = entry.diceTouched > 0 ? `, ${entry.diceTouched} dice raised` : "";
    return `${base} (on d${entry.faces}s${touched})`;
  },
  "cooldown-consumed": () => null,  // bookkeeping; suppressed from user-facing strings
};

export function ledgerEntryToString(entry) {
  if (!entry?.kind) return null;
  const renderer = LEDGER_RENDERERS[entry.kind];
  if (!renderer) return null;
  return renderer(entry);
}
```

- [ ] **Step 10: Run tests, confirm ledger-entry tests pass**

Run: `node --test tests/effect-labels.test.js`
Expected: 11 tests pass. `renderLedgerListHTML` still fails.

- [ ] **Step 11: Add tests for `renderLedgerListHTML`**

Append to `tests/effect-labels.test.js`:

```js
test("renderLedgerListHTML: builds <ul> with visible entries", () => {
  const html = renderLedgerListHTML([
    { kind: "damage-added", formula: "3", type: "fire", source: "proficiency bonus" },
    { kind: "cooldown-consumed", key: "once-per-turn" },
    { kind: "damage-added", formula: "2", type: "fire", source: "Constitution mod" },
  ]);
  assert.match(html, /^<ul class="hoop-ledger">/);
  assert.match(html, /<li>\+3 fire damage \(proficiency bonus\)<\/li>/);
  assert.match(html, /<li>\+2 fire damage \(Constitution mod\)<\/li>/);
  // cooldown-consumed suppressed
  assert.equal(/cooldown/i.test(html), false);
});

test("renderLedgerListHTML: empty ledger returns empty string", () => {
  assert.equal(renderLedgerListHTML([]), "");
  assert.equal(renderLedgerListHTML(undefined), "");
});

test("renderLedgerListHTML: all-suppressed ledger returns empty string", () => {
  const html = renderLedgerListHTML([
    { kind: "cooldown-consumed", key: "once-per-turn" },
  ]);
  assert.equal(html, "");
});

test("renderLedgerListHTML: escapes HTML in damage type / source", () => {
  const html = renderLedgerListHTML([
    { kind: "damage-added", formula: "1", type: "<fire>", source: "p&b" },
  ]);
  assert.match(html, /&lt;fire&gt;/);
  assert.match(html, /p&amp;b/);
});
```

- [ ] **Step 12: Implement `renderLedgerListHTML`**

Append to `modules/hoop-effects/scripts/storage/effect-labels.js`:

```js
function escapeHTML(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderLedgerListHTML(ledger) {
  if (!Array.isArray(ledger) || ledger.length === 0) return "";
  const lines = ledger
    .map(entry => {
      const s = ledgerEntryToString(entry);
      return s ? `<li>${escapeHTML(s)}</li>` : null;
    })
    .filter(Boolean);
  if (lines.length === 0) return "";
  return `<ul class="hoop-ledger">${lines.join("")}</ul>`;
}
```

- [ ] **Step 13: Run tests, confirm all 15 pass**

Run: `node --test tests/effect-labels.test.js`
Expected: 15 tests pass.

- [ ] **Step 14: Run the full suite to confirm nothing else regressed**

Run: `npm test`
Expected: all tests pass (existing + 15 new).

- [ ] **Step 15: Commit**

```bash
git add modules/hoop-effects/scripts/storage/effect-labels.js tests/effect-labels.test.js
git commit -m "feat(hoop-effects): add pure effect-labels module for cooldown/formula/ledger rendering"
```

---

## Task 3: Create `effect-preview.js` (pure preview builder)

**Files:**
- Create: `modules/hoop-effects/scripts/ui/effect-preview.js`
- Create: `tests/effect-preview.test.js`

Builds the structured preview that OverviewApp renders per subscription. Pure so we can unit-test the level-scaling / cooldown-state edge cases without Foundry.

- [ ] **Step 1: Write the failing test for the base case**

Create `tests/effect-preview.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEffectPreview } from "../modules/hoop-effects/scripts/ui/effect-preview.js";

const wrathRule = {
  id: "genies-wrath",
  match: [
    { type: "trigger", kind: "attack-hit", targetScope: "per-roll" },
    { type: "gate", kind: "cooldown-available", key: "once-per-turn" },
  ],
  do: [
    { kind: "consume-cooldown", key: "once-per-turn" },
    { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    {
      kind: "add-damage-part", formula: "@abilities.con.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
    {
      kind: "add-damage-part", formula: "@abilities.cha.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 14 },
    },
  ],
};

const mkActor = (overrides = {}) => ({
  system: { attributes: { prof: 3 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
  items: [{ type: "class", name: "Warlock", system: { levels: 5 } }],
  ...overrides,
});

test("buildEffectPreview: Genie's Wrath WL5 — PB tier active, CON/CHA future-tier", () => {
  const preview = buildEffectPreview({
    rule: wrathRule,
    actor: mkActor(),
    parameters: { element: "fire" },
    cooldownState: {},
    subscriptionId: "sub-1",
  });
  assert.equal(preview.prefix, "Once/turn");
  assert.equal(preview.isOnCooldown, false);
  assert.deepEqual(preview.items, [
    { text: "+3 fire damage", active: true },
    { text: "+2 fire damage (at warlock 6+)", active: false },
    { text: "+4 fire damage (at warlock 14+)", active: false },
  ]);
});
```

- [ ] **Step 2: Run test, confirm fail**

Run: `node --test tests/effect-preview.test.js`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Create `effect-preview.js` with the WL5 case implemented**

Create `modules/hoop-effects/scripts/ui/effect-preview.js`:

```js
// Pure: rule + actor + subscription parameters + cooldown state -> structured
// preview for the OverviewApp subscription rows. The output shape:
//
//   {
//     prefix: string,         // e.g. "Once/turn" — empty if rule has no cooldown gate
//     items: [
//       { text: string, active: boolean }
//     ],
//     isOnCooldown: boolean,  // current actor on cooldown for this subscription
//   }
//
// `active: false` items are future-tier conditionals (class-level gates not yet
// met) — the OverviewApp grays them out. Suppressed kinds (consume-cooldown)
// don't appear in items.

import { cooldownKeyToLabel, formulaToSourceLabel } from "../storage/effect-labels.js";
import { substituteAll } from "../engine/parameters.js";
import { isAvailable } from "../engine/cooldowns.js";

export function buildEffectPreview({ rule, actor, parameters, cooldownState, subscriptionId }) {
  const cooldownKey = findCooldownKey(rule);
  const prefix = cooldownKey ? cooldownKeyToLabel(cooldownKey) : "";
  const isOnCooldown = cooldownKey
    ? !isAvailable(cooldownState, subscriptionId, cooldownKey, null)
    : false;

  const items = [];
  for (const step of rule.do ?? []) {
    const item = renderStep(step, actor, parameters);
    if (item) items.push(item);
  }

  return { prefix, items, isOnCooldown };
}

function findCooldownKey(rule) {
  const gate = (rule.match ?? []).find(m =>
    m?.type === "gate" && m?.kind === "cooldown-available"
  );
  return gate?.key ?? null;
}

function renderStep(step, actor, parameters) {
  if (step.kind === "consume-cooldown") return null;  // bookkeeping, suppressed

  const ifGate = step.if;
  const active = ifGate ? evaluateGate(ifGate, actor) : true;
  const text = renderStepText(step, actor, parameters);
  if (!text) return null;

  const decorated = active ? text : `${text} ${renderUnmetCondition(ifGate)}`;
  return { text: decorated, active };
}

function renderStepText(step, actor, parameters) {
  if (step.kind === "add-damage-part") {
    const formula = substituteAll(step.formula, actor, parameters);
    const type = substituteAll(step.type, actor, parameters);
    return `+${formula} ${type} damage`;
  }
  if (step.kind === "crit-threshold") {
    return `Crit on ${step.value}+`;
  }
  if (step.kind === "dice-floor") {
    const base = `Min die value ${step.min}`;
    return step.faces ? `${base} (on d${step.faces}s)` : base;
  }
  return null;
}

// Evaluate the small subset of match-entries usable as effect `if:` gates.
// Today: condition:actor-has-class with class + level. Other shapes return
// false (conservative) so we don't show "active" lines we can't verify.
function evaluateGate(gate, actor) {
  if (gate?.type === "condition" && gate?.kind === "actor-has-class") {
    return actorHasClassAtLevel(actor, gate.class, gate.level);
  }
  return false;
}

function actorHasClassAtLevel(actor, className, minLevel) {
  if (!actor || !className) return false;
  const cls = actor.items?.find?.(i =>
    i.type === "class" && i.name?.toLowerCase?.() === className.toLowerCase()
  );
  if (!cls) return false;
  if (minLevel === undefined) return true;
  return (cls.system?.levels ?? 0) >= minLevel;
}

function renderUnmetCondition(gate) {
  if (gate?.type === "condition" && gate?.kind === "actor-has-class") {
    return `(at ${gate.class} ${gate.level}+)`;
  }
  return "(conditional)";
}
```

Note: `actorHasClassAtLevel` is duplicated from `engine/match.js`. We keep it inline here rather than importing from match.js because match.js is the engine-runtime evaluator with its own context shape — the preview-time lookup only needs a small subset, and duplicating the eight lines keeps `effect-preview.js` framework-agnostic and pure-importable.

- [ ] **Step 4: Run test, confirm pass**

Run: `node --test tests/effect-preview.test.js`
Expected: 1 test pass.

- [ ] **Step 5: Add level-6 + level-14 warlock tests**

Append to `tests/effect-preview.test.js`:

```js
test("buildEffectPreview: WL6 — CON tier becomes active, CHA still future", () => {
  const actor = mkActor({
    system: { attributes: { prof: 3 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
    items: [{ type: "class", name: "Warlock", system: { levels: 6 } }],
  });
  const preview = buildEffectPreview({
    rule: wrathRule, actor, parameters: { element: "fire" }, cooldownState: {}, subscriptionId: "sub-1",
  });
  assert.deepEqual(preview.items, [
    { text: "+3 fire damage", active: true },
    { text: "+2 fire damage", active: true },
    { text: "+4 fire damage (at warlock 14+)", active: false },
  ]);
});

test("buildEffectPreview: WL14 — all three tiers active", () => {
  const actor = mkActor({
    system: { attributes: { prof: 5 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
    items: [{ type: "class", name: "Warlock", system: { levels: 14 } }],
  });
  const preview = buildEffectPreview({
    rule: wrathRule, actor, parameters: { element: "fire" }, cooldownState: {}, subscriptionId: "sub-1",
  });
  assert.deepEqual(preview.items, [
    { text: "+5 fire damage", active: true },
    { text: "+2 fire damage", active: true },
    { text: "+4 fire damage", active: true },
  ]);
});
```

- [ ] **Step 6: Run tests, confirm pass**

Run: `node --test tests/effect-preview.test.js`
Expected: 3 tests pass.

- [ ] **Step 7: Add cooldown state tests**

Append to `tests/effect-preview.test.js`:

```js
test("buildEffectPreview: cooldown available -> isOnCooldown false", () => {
  const preview = buildEffectPreview({
    rule: wrathRule, actor: mkActor(), parameters: { element: "fire" },
    cooldownState: {}, subscriptionId: "sub-1",
  });
  assert.equal(preview.isOnCooldown, false);
});

test("buildEffectPreview: cooldown consumed -> isOnCooldown true", () => {
  const preview = buildEffectPreview({
    rule: wrathRule, actor: mkActor(), parameters: { element: "fire" },
    cooldownState: { "sub-1": { "once-per-turn": { messageId: null, consumedAt: 1 } } },
    subscriptionId: "sub-1",
  });
  assert.equal(preview.isOnCooldown, true);
});

test("buildEffectPreview: rule with no cooldown gate -> prefix empty, isOnCooldown false", () => {
  const noCdRule = {
    id: "improved-critical",
    match: [{ type: "trigger", kind: "weapon-attack-roll" }],
    do: [{ kind: "crit-threshold", value: 19 }],
  };
  const preview = buildEffectPreview({
    rule: noCdRule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "sub-2",
  });
  assert.equal(preview.prefix, "");
  assert.equal(preview.isOnCooldown, false);
  assert.deepEqual(preview.items, [{ text: "Crit on 19+", active: true }]);
});

test("buildEffectPreview: dice-floor rule renders correctly", () => {
  const gwfRule = {
    id: "great-weapon-fighting",
    match: [{ type: "trigger", kind: "weapon-attack-roll" }],
    do: [{ kind: "dice-floor", faces: 6, min: 3 }],
  };
  const preview = buildEffectPreview({
    rule: gwfRule, actor: mkActor(), parameters: {}, cooldownState: {}, subscriptionId: "sub-3",
  });
  assert.deepEqual(preview.items, [{ text: "Min die value 3 (on d6s)", active: true }]);
});
```

- [ ] **Step 8: Run tests, confirm all pass**

Run: `node --test tests/effect-preview.test.js`
Expected: 7 tests pass.

- [ ] **Step 9: Run full suite**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 10: Commit**

```bash
git add modules/hoop-effects/scripts/ui/effect-preview.js tests/effect-preview.test.js
git commit -m "feat(hoop-effects): add pure effect-preview builder for overview rows"
```

---

## Task 4: Engine — change `applyEffect` / `applyPipeline` return shape to `{ dispatch, ledger }`

**Files:**
- Modify: `modules/hoop-effects/scripts/engine/effects.js`
- Modify: `tests/engine-effects.test.js`

Tests first, in TDD order: refactor the existing tests to assert the new shape, watch them fail, then refactor the implementation.

- [ ] **Step 1: Refactor `tests/engine-effects.test.js` to assert `{ dispatch, ledger }` shape**

Replace the contents of `tests/engine-effects.test.js` with:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEffect, applyPipeline } from "../modules/hoop-effects/scripts/engine/effects.js";

const mkCtx = (overrides = {}) => ({
  actor: { system: { attributes: { prof: 4 } } },
  rule: { id: "test-rule" },
  subscription: { subscriptionId: "sub-1", parameters: { element: "fire" } },
  messageId: "msg-1",
  config: { rolls: [{ parts: [] }], criticalThreshold: 20 },
  rolls: [],
  ...overrides,
});

test("consume-cooldown: emits set-cooldown dispatch + cooldown-consumed ledger", () => {
  const ctx = mkCtx();
  const out = applyEffect({ kind: "consume-cooldown", key: "once-per-turn" }, ctx);
  assert.deepEqual(out.dispatch, [{
    kind: "set-cooldown",
    subscriptionId: "sub-1",
    key: "once-per-turn",
    messageId: "msg-1",
  }]);
  assert.deepEqual(out.ledger, [{
    kind: "cooldown-consumed",
    key: "once-per-turn",
    subscriptionId: "sub-1",
  }]);
});

test("consume-cooldown: messageId null when missing from ctx", () => {
  const ctx = mkCtx({ messageId: undefined });
  const out = applyEffect({ kind: "consume-cooldown", key: "once-per-turn" }, ctx);
  assert.equal(out.dispatch[0].messageId, null);
});

test("add-damage-part: pushes part to first damage roll AND emits ledger", () => {
  const ctx = mkCtx();
  const out = applyEffect(
    { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    ctx
  );
  assert.equal(ctx.config.rolls[0].parts.length, 1);
  assert.equal(ctx.config.rolls[0].parts[0].formula, "4");
  assert.equal(ctx.config.rolls[0].parts[0].type, "fire");
  assert.equal(ctx.config.rolls[0].parts[0].source.ruleId, "test-rule");
  assert.equal(ctx.config.rolls[0].parts[0].source.subscriptionId, "sub-1");

  assert.deepEqual(out.dispatch, []);
  assert.equal(out.ledger.length, 1);
  assert.equal(out.ledger[0].kind, "damage-added");
  assert.equal(out.ledger[0].formula, "4");
  assert.equal(out.ledger[0].formulaRaw, "@attributes.prof");
  assert.equal(out.ledger[0].type, "fire");
  assert.equal(out.ledger[0].source, "proficiency bonus");
});

test("add-damage-part: ledger source null for unknown formula", () => {
  const ctx = mkCtx();
  const out = applyEffect(
    { kind: "add-damage-part", formula: "1d4", type: "{element}" },
    ctx
  );
  assert.equal(out.ledger[0].source, null);
});

test("add-damage-part: no rolls[0] -> empty ledger, no throw, no push", () => {
  const ctx = mkCtx({ config: undefined });
  const out = applyEffect({ kind: "add-damage-part", formula: "1d4", type: "fire" }, ctx);
  assert.deepEqual(out.ledger, []);
  assert.deepEqual(out.dispatch, []);
});

test("crit-threshold: lowers threshold; ledger captures change", () => {
  const ctx = mkCtx();
  let out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  assert.equal(ctx.config.criticalThreshold, 19);
  assert.deepEqual(out.ledger, [{ kind: "crit-threshold-set", value: 19, previous: 20 }]);

  out = applyEffect({ kind: "crit-threshold", value: 18 }, ctx);
  assert.equal(ctx.config.criticalThreshold, 18);
  assert.deepEqual(out.ledger, [{ kind: "crit-threshold-set", value: 18, previous: 19 }]);

  out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  // Not lowered; ledger STILL records the attempt with no change.
  assert.equal(ctx.config.criticalThreshold, 18);
  assert.deepEqual(out.ledger, []);  // suppressed when no actual change
});

test("crit-threshold: sets when config exists but criticalThreshold missing", () => {
  const ctx = mkCtx({ config: { rolls: [{ parts: [] }] } });
  const out = applyEffect({ kind: "crit-threshold", value: 19 }, ctx);
  assert.equal(ctx.config.criticalThreshold, 19);
  assert.equal(out.ledger.length, 1);
  assert.equal(out.ledger[0].previous, undefined);
});

test("dice-floor: rewrites results, ledger records dice touched", () => {
  const ctx = mkCtx({
    rolls: [
      { terms: [{ faces: 6, results: [{ result: 1 }, { result: 2 }, { result: 3 }, { result: 6 }] }] }
    ],
  });
  const out = applyEffect({ kind: "dice-floor", faces: 6, min: 3 }, ctx);
  const results = ctx.rolls[0].terms[0].results.map(r => r.result);
  assert.deepEqual(results, [3, 3, 3, 6]);
  assert.deepEqual(out.ledger, [{ kind: "dice-floor-applied", min: 3, faces: 6, diceTouched: 2 }]);
});

test("dice-floor: ignores terms with non-matching face count; ledger reports zero touched", () => {
  const ctx = mkCtx({
    rolls: [
      { terms: [{ faces: 8, results: [{ result: 1 }, { result: 8 }] }] }
    ],
  });
  const out = applyEffect({ kind: "dice-floor", faces: 6, min: 3 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].results.map(r => r.result), [1, 8]);
  assert.deepEqual(out.ledger, []);  // no change -> no ledger entry
});

test("dice-floor: omitting faces applies to all dice", () => {
  const ctx = mkCtx({
    rolls: [
      { terms: [
          { faces: 6, results: [{ result: 1 }, { result: 6 }] },
          { faces: 12, results: [{ result: 1 }, { result: 12 }] },
        ]
      }
    ],
  });
  const out = applyEffect({ kind: "dice-floor", min: 2 }, ctx);
  assert.deepEqual(ctx.rolls[0].terms[0].results.map(r => r.result), [2, 6]);
  assert.deepEqual(ctx.rolls[0].terms[1].results.map(r => r.result), [2, 12]);
  assert.equal(out.ledger[0].diceTouched, 2);  // 2 dice raised total
  assert.equal(out.ledger[0].faces, null);
});

test("applyPipeline: runs effects in order, accumulates dispatch + ledger", () => {
  const ctx = mkCtx();
  const out = applyPipeline(
    [
      { kind: "consume-cooldown", key: "once-per-turn" },
      { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    ],
    ctx
  );
  assert.equal(out.dispatch.length, 1);
  assert.equal(out.dispatch[0].kind, "set-cooldown");
  assert.equal(out.ledger.length, 2);
  assert.equal(out.ledger[0].kind, "cooldown-consumed");
  assert.equal(out.ledger[1].kind, "damage-added");
  assert.equal(ctx.config.rolls[0].parts.length, 1);
});

test("applyPipeline: unknown effect kind is a no-op", () => {
  const ctx = mkCtx();
  const out = applyPipeline([{ kind: "unknown-effect" }], ctx);
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

test("applyPipeline: non-array input returns empty dispatch + ledger", () => {
  assert.deepEqual(applyPipeline(undefined, mkCtx()), { dispatch: [], ledger: [] });
  assert.deepEqual(applyPipeline("not-an-array", mkCtx()), { dispatch: [], ledger: [] });
});

test("applyEffect: 'if' condition skips effect when class level too low", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 4 } },
      items: [{ type: "class", name: "Warlock", system: { levels: 5 } }],
    },
  });
  const out = applyEffect(
    {
      kind: "add-damage-part", formula: "@abilities.con.mod", type: "fire",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
    ctx
  );
  assert.equal(ctx.config.rolls[0].parts.length, 0);
  assert.deepEqual(out, { dispatch: [], ledger: [] });
});

test("applyEffect: 'if' condition runs effect when class level meets threshold", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 4 } },
      items: [{ type: "class", name: "Warlock", system: { levels: 6 } }],
    },
  });
  const out = applyEffect(
    {
      kind: "add-damage-part", formula: "1d4", type: "fire",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
    ctx
  );
  assert.equal(ctx.config.rolls[0].parts.length, 1);
  assert.equal(ctx.config.rolls[0].parts[0].formula, "1d4");
  assert.equal(out.ledger.length, 1);
});

test("applyPipeline: full Genie's Wrath WL14 shape adds three damage parts + 4 ledger entries", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 5 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
      items: [{ type: "class", name: "Warlock", system: { levels: 14 } }],
    },
  });
  const wrathPipeline = [
    { kind: "consume-cooldown", key: "once-per-turn" },
    { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    {
      kind: "add-damage-part", formula: "@abilities.con.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
    {
      kind: "add-damage-part", formula: "@abilities.cha.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 14 },
    },
  ];
  const out = applyPipeline(wrathPipeline, ctx);
  assert.equal(ctx.config.rolls[0].parts.length, 3);
  assert.equal(out.dispatch.length, 1);  // one set-cooldown
  assert.equal(out.ledger.length, 4);    // 1 cooldown-consumed + 3 damage-added
  assert.equal(out.ledger.filter(l => l.kind === "damage-added").length, 3);
});

test("applyPipeline: Genie's Wrath WL5 shape adds one damage part (PB only)", () => {
  const ctx = mkCtx({
    actor: {
      system: { attributes: { prof: 3 }, abilities: { con: { mod: 2 }, cha: { mod: 4 } } },
      items: [{ type: "class", name: "Warlock", system: { levels: 5 } }],
    },
  });
  const wrathPipeline = [
    { kind: "consume-cooldown", key: "once-per-turn" },
    { kind: "add-damage-part", formula: "@attributes.prof", type: "{element}" },
    {
      kind: "add-damage-part", formula: "@abilities.con.mod", type: "{element}",
      if: { type: "condition", kind: "actor-has-class", class: "warlock", level: 6 },
    },
  ];
  const out = applyPipeline(wrathPipeline, ctx);
  assert.equal(ctx.config.rolls[0].parts.length, 1);
  assert.equal(ctx.config.rolls[0].parts[0].formula, "3");
  assert.equal(out.ledger.filter(l => l.kind === "damage-added").length, 1);
});
```

- [ ] **Step 2: Run tests, confirm they fail (old implementation returns flat array)**

Run: `node --test tests/engine-effects.test.js`
Expected: FAIL (many tests, with assertions like `out.dispatch is undefined`).

- [ ] **Step 3: Refactor `engine/effects.js` to the new return shape**

Replace the contents of `modules/hoop-effects/scripts/engine/effects.js` with:

```js
// Effect primitives. Each rule's `do: []` is an ordered list of effect
// applications; this module owns the kinds.
//
// Effects MAY mutate the hook context (e.g. add-damage-part pushes a
// new part to config.rolls). Each applier returns:
//
//   { dispatch: [...], ledger: [...] }
//
// - `dispatch` entries are declarative side-effect descriptors the
//   dispatch layer applies after match-and-do completes (cooldown
//   writes today; scheduled damage, post-prompt in future slices).
// - `ledger` entries are observability descriptors — what actually
//   happened — consumed by the chat-card emitter and the OverviewApp
//   preview. Pure data; engine never acts on them.
//
// Dispatch-layer descriptor kinds emitted from here:
//   { kind: "set-cooldown", subscriptionId, key, messageId }
//
// Ledger-entry kinds:
//   { kind: "cooldown-consumed", key, subscriptionId }
//   { kind: "damage-added", formula, formulaRaw, type, source }
//   { kind: "crit-threshold-set", value, previous }
//   { kind: "dice-floor-applied", min, faces, diceTouched }

import { substituteAll } from "./parameters.js";
import { evaluate } from "./match.js";
import { formulaToSourceLabel } from "../storage/effect-labels.js";
import { log, warn } from "../logger.js";

const EMPTY = Object.freeze({ dispatch: Object.freeze([]), ledger: Object.freeze([]) });

const APPLIERS = {
  "consume-cooldown": (effect, ctx) => ({
    dispatch: [{
      kind: "set-cooldown",
      subscriptionId: ctx.subscription?.subscriptionId,
      key: effect.key,
      messageId: ctx.messageId ?? null,
    }],
    ledger: [{
      kind: "cooldown-consumed",
      key: effect.key,
      subscriptionId: ctx.subscription?.subscriptionId,
    }],
  }),

  "add-damage-part": (effect, ctx) => {
    const params = ctx.subscription?.parameters;
    const formula = substituteAll(effect.formula, ctx.actor, params);
    const type = substituteAll(effect.type, ctx.actor, params);

    log("effect.formula-resolved", {
      ruleId: ctx.rule?.id,
      subscriptionId: ctx.subscription?.subscriptionId,
      formulaRaw: effect.formula,
      formulaResolved: formula,
      typeRaw: effect.type,
      typeResolved: type,
    });

    if (!ctx.config?.rolls?.[0]) {
      warn("effect.damage-part-skipped", {
        ruleId: ctx.rule?.id,
        reason: "no rolls[0] on damage config",
        configShape: {
          hasConfig: !!ctx.config,
          hasRolls: Array.isArray(ctx.config?.rolls),
          rollsLength: ctx.config?.rolls?.length,
        },
      });
      return { dispatch: [], ledger: [] };
    }

    const partsBefore = ctx.config.rolls[0].parts?.length ?? 0;
    ctx.config.rolls[0].parts = ctx.config.rolls[0].parts ?? [];
    ctx.config.rolls[0].parts.push({
      formula,
      type,
      source: {
        ruleId: ctx.rule?.id,
        subscriptionId: ctx.subscription?.subscriptionId,
      },
    });
    const partsAfter = ctx.config.rolls[0].parts.length;

    log("effect.damage-part-pushed", {
      ruleId: ctx.rule?.id,
      partsBefore,
      partsAfter,
      pushed: { formula, type },
    });

    return {
      dispatch: [],
      ledger: [{
        kind: "damage-added",
        formula,
        formulaRaw: effect.formula,
        type,
        source: formulaToSourceLabel(effect.formula),
      }],
    };
  },

  "dice-floor": (effect, ctx) => {
    let diceTouched = 0;
    const rolls = ctx.rolls ?? [];
    for (const roll of rolls) {
      for (const term of roll.terms ?? []) {
        if (!Array.isArray(term.results)) continue;
        if (effect.faces !== undefined && term.faces !== effect.faces) continue;
        for (const r of term.results) {
          if (r.result < effect.min) {
            r.result = effect.min;
            diceTouched += 1;
          }
        }
      }
      if (typeof roll._recomputeTotal === "function") roll._recomputeTotal();
    }
    if (diceTouched === 0) return { dispatch: [], ledger: [] };
    return {
      dispatch: [],
      ledger: [{
        kind: "dice-floor-applied",
        min: effect.min,
        faces: effect.faces ?? null,
        diceTouched,
      }],
    };
  },

  "crit-threshold": (effect, ctx) => {
    if (!ctx.config) return { dispatch: [], ledger: [] };
    const previous = ctx.config.criticalThreshold;
    if (typeof previous === "number") {
      if (effect.value >= previous) {
        // Lower-only; no change.
        return { dispatch: [], ledger: [] };
      }
      ctx.config.criticalThreshold = effect.value;
    } else {
      ctx.config.criticalThreshold = effect.value;
    }
    return {
      dispatch: [],
      ledger: [{ kind: "crit-threshold-set", value: effect.value, previous }],
    };
  },
};

export function applyEffect(effect, ctx) {
  if (effect?.if) {
    const matched = evaluate([effect.if], ctx);
    if (!matched) return { dispatch: [], ledger: [] };
  }
  const applier = APPLIERS[effect?.kind];
  if (!applier) return { dispatch: [], ledger: [] };
  return applier(effect, ctx);
}

export function applyPipeline(doList, ctx) {
  if (!Array.isArray(doList)) return { dispatch: [], ledger: [] };
  const dispatch = [];
  const ledger = [];
  for (const effect of doList) {
    const partial = applyEffect(effect, ctx);
    if (Array.isArray(partial?.dispatch)) dispatch.push(...partial.dispatch);
    if (Array.isArray(partial?.ledger)) ledger.push(...partial.ledger);
  }
  return { dispatch, ledger };
}

export const _internal = { APPLIERS };
```

- [ ] **Step 4: Run tests, confirm pass**

Run: `node --test tests/engine-effects.test.js`
Expected: 17 tests pass.

- [ ] **Step 5: Run the full test suite**

Run: `npm test`
Expected: all tests pass. **Dispatch tests will fail** (they expect the old shape) — Task 6 fixes dispatch consumers; if there are no dispatch unit tests, this passes outright. Verify by reading the failing list.

  Note: if `tests/storage-subscriptions.test.js` or `tests/rule-schema.test.js` fail, they shouldn't — they don't touch effects.js return values. Investigate any unexpected fail before continuing.

- [ ] **Step 6: Commit**

```bash
git add modules/hoop-effects/scripts/engine/effects.js tests/engine-effects.test.js
git commit -m "feat(hoop-effects): engine effects return { dispatch, ledger } with per-applier ledger entries"
```

---

## Task 5: Update `dispatch.js` to consume new return shape + post chat card

**Files:**
- Modify: `modules/hoop-effects/scripts/engine/dispatch.js`

This unblocks live testing of the new chat-card UX. After this task, an in-Foundry attack triggering Genie's Wrath should post a chat card.

- [ ] **Step 1: Update `runRule` to consume `{ dispatch, ledger }`**

Open `modules/hoop-effects/scripts/engine/dispatch.js`. Replace the body of the for-loop inside `runRule` (lines ~211-244) with:

```js
  const dispatchSideEffects = [];
  for (const subscription of subscriptions) {
    const ctx = buildContextForHook(hookName, hookArgs, {
      rule, subscription, cooldownState,
    });
    const matchResult = evaluateWithDetail(rule.match, ctx);
    log("runRule.eval", {
      hook: hookName,
      ruleId: rule.id,
      subscriptionId: subscription.subscriptionId,
      matched: matchResult.matched,
      firstFailedAt: matchResult.firstFailedAt,
      contextProbe: {
        hasActor: !!ctx.actor,
        hasActivity: !!ctx.activity,
        activityType: ctx.activity?.constructor?.name,
        hasWeapon: !!ctx.weapon,
        weaponProperties: ctx.weapon?.system?.properties,
        attackResult: ctx.attackResult,
        spellLevel: ctx.spellLevel,
      },
    });
    if (!matchResult.matched) continue;

    const partial = applyPipeline(rule.do, ctx);
    log("runRule.applied", {
      hook: hookName,
      ruleId: rule.id,
      subscriptionId: subscription.subscriptionId,
      dispatchCount: partial.dispatch.length,
      ledgerCount: partial.ledger.length,
      ledger: partial.ledger,
    });

    postFiredCard(rule, subscription, actor, partial.ledger);
    dispatchSideEffects.push(...partial.dispatch);
  }

  if (dispatchSideEffects.length > 0) {
    applyHookSideEffects(actor, dispatchSideEffects).catch(e =>
      warn(`applyHookSideEffects:${rule.id}`, e)
    );
  }
```

(rename `sideEffects` → `dispatchSideEffects` for clarity now that there are two channels.)

- [ ] **Step 2: Add the import for the ledger HTML renderer**

At the top of `modules/hoop-effects/scripts/engine/dispatch.js`, after the existing `import { MODULE_ID } ...` line, add:

```js
import { renderLedgerListHTML } from "../storage/effect-labels.js";
```

- [ ] **Step 3: Replace `emitFiredIndicator` with `postFiredCard`**

In the same file, replace the entire `emitFiredIndicator` function block (lines ~338-358), AND its inline `renderDisplayNameLocal` helper, with:

```js
// ---- Chat-card on rule fire -------------------------------------------
//
// Posts a small chat message describing what fired and its concrete
// numeric side-effects. Persistent (unlike the previous toast) and
// public so all clients see effects firing at the table.

async function postFiredCard(rule, subscription, actor, ledger) {
  const html = renderLedgerListHTML(ledger);
  if (!html) return;  // all-suppressed ledger -> no card (e.g. cooldown-only rules)

  const displayName = renderDisplayNameLocal(rule, subscription?.parameters);
  const heading = game.i18n?.format
    ? game.i18n.format("HOOP_EFFECTS.Fired.CardHeading", { rule: displayName })
    : `Hoop Effects · ${displayName}`;

  const content = `
    <section class="hoop-effects-fired-card">
      <header>
        <i class="fa-solid fa-khanda"></i>
        <strong>${heading}</strong>
      </header>
      ${html}
    </section>
  `;

  try {
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      whisper: [],
      style: CONST.CHAT_MESSAGE_STYLES?.OTHER ?? 0,
      content,
      flags: {
        "hoop-effects": {
          ruleId: rule.id,
          subscriptionId: subscription?.subscriptionId,
          ledger,
        },
      },
    });
  } catch (e) {
    warn("postFiredCard", e);
  }
}

// Local copy of renderDisplayName from storage/library.js — kept here
// to avoid a circular import (library.js imports getLibrary() from this
// module). Template substitution is identical.
function renderDisplayNameLocal(rule, parameters) {
  if (!rule) return "(unknown rule)";
  const template = rule.displayName ?? rule.name ?? rule.id;
  if (typeof template !== "string") return String(template ?? rule.id);
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    return parameters?.[key] !== undefined ? String(parameters[key]) : `{${key}}`;
  });
}
```

The inline `renderDisplayNameLocal` function stays — it's used by `postFiredCard`. Keep it directly below `postFiredCard` (or just confirm it's already in the file from the previous version).

- [ ] **Step 4: Replace the call site**

Search for `emitFiredIndicator(rule, subscription, actor);` in the same file — it's inside the runRule for-loop you edited in Step 1, so it should already say `postFiredCard(rule, subscription, actor, partial.ledger);`. Confirm.

- [ ] **Step 5: Confirm no stray references**

Run:
```bash
grep -rn emitFiredIndicator modules/hoop-effects/scripts
```
Expected: no output (no remaining references).

- [ ] **Step 6: Syntax-check the file**

Run: `node --check modules/hoop-effects/scripts/engine/dispatch.js`
Expected: no output.

- [ ] **Step 7: Run the full test suite**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 8: Commit**

```bash
git add modules/hoop-effects/scripts/engine/dispatch.js
git commit -m "feat(hoop-effects): post ChatMessage card on rule fire using ledger; drop ui.notifications toast"
```

---

## Task 6: Wire `effect-preview` into OverviewApp `_prepareContext`

**Files:**
- Modify: `modules/hoop-effects/scripts/ui/overview-app.js`

- [ ] **Step 1: Import the preview builder and cooldown-state reader**

In `modules/hoop-effects/scripts/ui/overview-app.js`, add to the imports block (after the existing storage/library import):

```js
import { buildEffectPreview } from "./effect-preview.js";
```

And amend the existing dispatch import (currently `import { clearAllCooldownsForActor } from "../engine/dispatch.js";`) to also pull `getCooldownState`:

```js
import { clearAllCooldownsForActor, getCooldownState } from "../engine/dispatch.js";
```

Re-using `getCooldownState` (already exported from dispatch.js) keeps the module-id literal out of overview-app.js.

- [ ] **Step 2: Compute preview per subscription in `_prepareContext`**

Find the `enrichedSubs` `.map(s => { ... })` block in `_prepareContext` (around line 81-91). Replace it with:

```js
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
        preview,                // { prefix, items, isOnCooldown }
        hasPreview: (preview.items?.length ?? 0) > 0,
      };
    });
```

- [ ] **Step 3: Syntax-check**

Run: `node --check modules/hoop-effects/scripts/ui/overview-app.js`
Expected: no output.

- [ ] **Step 4: Run the full test suite**

Run: `npm test`
Expected: all tests pass (no engine tests broken; we didn't touch engine code).

- [ ] **Step 5: Commit**

```bash
git add modules/hoop-effects/scripts/ui/overview-app.js
git commit -m "feat(hoop-effects): overview enriches subscriptions with effect-preview + cooldown state"
```

---

## Task 7: Update overview template + CSS for preview rendering

**Files:**
- Modify: `modules/hoop-effects/templates/overview.hbs`
- Modify: `modules/hoop-effects/styles/hoop-effects.css`

- [ ] **Step 1: Update the subscription `<li>` markup in `overview.hbs`**

Replace the `<li class="subscription-row ...">` block (lines 25-41) with:

```hbs
              <li class="subscription-row {{#unless enabled}}is-disabled{{/unless}} {{#if missing}}is-missing{{/if}}" title="{{description}}">
                <div class="sub-main">
                  <span class="sub-display">{{displayName}}</span>
                  {{#if hasPreview}}
                    <div class="sub-preview">
                      {{#if preview.prefix}}
                        <span class="preview-prefix">
                          {{preview.prefix}}{{#if preview.isOnCooldown}} <span class="hoop-cooldown-active"><i class="fa-solid fa-hourglass-half"></i> {{localize "HOOP_EFFECTS.Overview.OnCooldown"}}</span>{{/if}}:
                        </span>
                      {{/if}}
                      <span class="preview-items">
                        {{#each preview.items}}
                          <span class="preview-item {{#unless active}}is-future{{/unless}}">{{text}}</span>{{#unless @last}} · {{/unless}}
                        {{/each}}
                      </span>
                    </div>
                  {{/if}}
                  {{#if source}}<span class="sub-source">{{source}}</span>{{/if}}
                </div>
                <div class="sub-actions">
                  <button type="button" class="hoop-btn-square" data-action="toggle-subscription" data-subscription-id="{{subscriptionId}}" title="{{#if enabled}}{{localize 'HOOP_EFFECTS.Overview.Disable'}}{{else}}{{localize 'HOOP_EFFECTS.Overview.Enable'}}{{/if}}">
                    <i class="fa-solid {{#if enabled}}fa-toggle-on{{else}}fa-toggle-off{{/if}}"></i>
                  </button>
                  {{#if ../isGM}}
                    <button type="button" class="hoop-btn-square is-danger" data-action="delete-subscription" data-subscription-id="{{subscriptionId}}" title="{{localize 'HOOP_EFFECTS.Overview.Delete'}}">
                      <i class="fa-solid fa-trash"></i>
                    </button>
                  {{/if}}
                </div>
              </li>
```

Changes:
- `title="{{description}}"` on the row — Foundry's native tooltip (the description moves here)
- The old `<span class="sub-description">` block is removed
- New `<div class="sub-preview">` with `preview-prefix` (cooldown label + on-cooldown indicator) and `preview-items` (per-step text, grayed when not active)

- [ ] **Step 2: Add CSS for the new elements**

Append to `modules/hoop-effects/styles/hoop-effects.css`:

```css
/* ---- Subscription preview (Task 7) ---- */

.hoop-effects-overview .sub-preview {
  font-size: 0.88em;
  opacity: 0.88;
  display: block;
  margin-top: 0.2em;
  line-height: 1.35;
}

.hoop-effects-overview .preview-prefix {
  font-weight: bold;
  margin-right: 0.4em;
}

.hoop-effects-overview .preview-item.is-future {
  opacity: 0.5;
  font-style: italic;
}

.hoop-effects-window .hoop-cooldown-active {
  color: var(--color-text-warning, #c97a30);
  font-weight: bold;
  margin-left: 0.3em;
}

.hoop-effects-window .hoop-cooldown-active i {
  margin-right: 0.2em;
}

/* ---- Fired chat card (Task 5) ---- */

.hoop-effects-fired-card {
  border: 1px solid var(--color-border-light, #888);
  border-radius: 4px;
  padding: 0.4em 0.6em;
  background: rgba(255, 255, 255, 0.04);
}

.hoop-effects-fired-card header {
  display: flex;
  align-items: center;
  gap: 0.4em;
  margin-bottom: 0.3em;
  border-bottom: 1px solid rgba(0, 0, 0, 0.15);
  padding-bottom: 0.25em;
}

.hoop-effects-fired-card .hoop-ledger {
  list-style: disc inside;
  margin: 0;
  padding: 0;
}

.hoop-effects-fired-card .hoop-ledger li {
  margin: 0.15em 0;
}
```

- [ ] **Step 3: Quick visual sanity check (optional standalone preview)**

(Skip if not needed.) The user has documented preference for HTML preview iteration for UI changes. For now this is small enough that we'll verify in live Foundry. Move on.

- [ ] **Step 4: Commit**

```bash
git add modules/hoop-effects/templates/overview.hbs modules/hoop-effects/styles/hoop-effects.css
git commit -m "feat(hoop-effects): render preview lines, cooldown indicator, fired-card styles"
```

---

## Task 8: Live cooldown re-render hook

**Files:**
- Modify: `modules/hoop-effects/scripts/ui/overview-app.js`

When a cooldown changes on the currently-selected actor, the open overview should refresh so the `(on cooldown)` indicator appears/disappears immediately.

- [ ] **Step 1: Install / remove an `updateActor` hook in OverviewApp lifecycle**

In `modules/hoop-effects/scripts/ui/overview-app.js`, edit the `_onRender` method (currently around lines 121-133) to:

```js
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
    // Stored on `this` so _onClose can detach. Hook signature:
    //   updateActor(actor, changes, options, userId)
    if (this._cooldownHookId) Hooks.off("updateActor", this._cooldownHookId);
    this._cooldownHookId = Hooks.on("updateActor", (actor, changes) => {
      if (!actor?.id || actor.id !== this._selectedActorId) return;
      const flagPath = changes?.flags?.["hoop-effects"];
      if (!flagPath || !("cooldowns" in flagPath)) return;
      this.render({ force: true });
    });
  }

  _onClose(options) {
    if (this._cooldownHookId) {
      Hooks.off("updateActor", this._cooldownHookId);
      this._cooldownHookId = null;
    }
    return super._onClose?.(options);
  }
```

- [ ] **Step 2: Syntax check**

Run: `node --check modules/hoop-effects/scripts/ui/overview-app.js`
Expected: no output.

- [ ] **Step 3: Run the full test suite**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 4: Commit**

```bash
git add modules/hoop-effects/scripts/ui/overview-app.js
git commit -m "feat(hoop-effects): live-refresh overview on cooldown flag updates"
```

---

## Task 9: Lang strings for new UI surfaces

**Files:**
- Modify: `modules/hoop-effects/lang/en.json`

- [ ] **Step 1: Add the new strings**

Replace the contents of `modules/hoop-effects/lang/en.json` with:

```json
{
  "HOOP_EFFECTS": {
    "ModuleTitle": "Hoop Effects",
    "Settings": {
      "DebugLog": {
        "Name": "Verbose debug logging",
        "Hint": "Print hook-fire and rule-match traces to the browser console. Useful when something doesn't fire — paste the log trail to the GM/dev."
      }
    },
    "SceneControl": {
      "GroupTitle": "Hoop Effects",
      "OpenOverview": "Hoop Effects — open overview"
    },
    "Overview": {
      "Title": "Hoop Effects",
      "SelectActor": "Actor",
      "ActiveSubscriptions": "Assigned effects",
      "NoSubscriptions": "No effects assigned yet.",
      "Library": "Effect library",
      "NoLibrary": "No assignable effects loaded.",
      "NoActors": "No actors visible to you.",
      "Subscribe": "Assign",
      "Enable": "Enable effect",
      "Disable": "Disable effect",
      "Delete": "Remove effect",
      "ResetCooldowns": "Reset cooldowns",
      "ResetCooldownsHint": "Clear all once-per-turn / per-rest cooldowns for this actor. Useful for testing out of combat.",
      "OnCooldown": "on cooldown"
    },
    "Subscribe": {
      "Title": "Assign effect",
      "Confirm": "Assign"
    },
    "Fired": {
      "CardHeading": "Hoop Effects · {rule}",
      "UnknownActor": "an actor"
    }
  }
}
```

Changes from previous:
- Added `Overview.OnCooldown`
- Removed `Fired.Toast` (no longer used)
- Added `Fired.CardHeading`
- Kept `Fired.UnknownActor` (still referenced in nothing right now but cheap to keep for future)

- [ ] **Step 2: Commit**

```bash
git add modules/hoop-effects/lang/en.json
git commit -m "i18n(hoop-effects): add OnCooldown, CardHeading; drop Toast string"
```

---

## Task 10: Amend workspace CLAUDE.md tripwire entry

**Files:**
- Modify: `CLAUDE.md` (at the workspace root: `Laps/CLAUDE.md`)

- [ ] **Step 1: Find and amend the `position.height: "auto"` tripwire**

In `CLAUDE.md` (workspace), find the bullet that currently reads:

```
- **`position.height: "auto"` for ApplicationV2 dialogs that re-render on actions.** Fixed-height positions (`height: 560`) race the `_replaceHTML → setPosition → _updatePosition` chain on V13: setPosition reads `this.element.offsetWidth` while the new element isn't yet attached, throwing `Cannot read properties of null (reading 'offsetWidth')`. emote-wheel's `LibraryManagerApp` uses `"auto"`; mirror that.
```

Replace it with:

```
- **`position.height: "auto"` for ApplicationV2 dialogs that re-render on actions.** Fixed-height positions (`height: 560`) race the `_replaceHTML → setPosition → _updatePosition` chain on V13: setPosition reads `this.element.offsetWidth` while the new element isn't yet attached, throwing `Cannot read properties of null (reading 'offsetWidth')`. emote-wheel's `LibraryManagerApp` uses `"auto"`; mirror that. **NOT sufficient on its own for the scene-control launch path (or any path that constructs and renders in the same tick).** V13 build 351's `#render` can call `_updatePosition` before the element is attached *at all* (`this.element === null`), not merely detached. Pair `height: "auto"` with a defensive `_updatePosition` override that early-returns when `this.element` is null — see `hoop-effects` `OverviewApp` / `SubscribeApp`. emote-wheel didn't hit this because the library-manager opens via dialog chain, not scene control.
```

- [ ] **Step 2: Commit**

```bash
git add CLAUDE.md
git commit -m "docs(workspace): expand position.height auto tripwire with _updatePosition override note"
```

---

## Task 11: Bump module version

**Files:**
- Modify: `modules/hoop-effects/module.json`

- [ ] **Step 1: Bump version to 0.2.0**

In `modules/hoop-effects/module.json`, change:

```json
  "version": "0.1.5",
```

to:

```json
  "version": "0.2.0",
```

- [ ] **Step 2: Commit**

```bash
git add modules/hoop-effects/module.json
git commit -m "chore(hoop-effects): bump version to 0.2.0"
```

---

## Task 12: Build distribution ZIP

**Files:**
- Create: `dist/hoop-effects-0.2.0.zip`

- [ ] **Step 1: Verify `dist/` exists**

Run: `ls dist/`
Expected: lists existing ZIPs (e.g. `hoop-effects-0.1.0.zip`). If not, `mkdir -p dist`.

- [ ] **Step 2: Run module-wide syntax check before packaging**

Run:
```bash
for f in modules/hoop-effects/scripts/**/*.js modules/hoop-effects/scripts/*.js; do node --check "$f"; done
```
Expected: no output (all files syntactically valid).

- [ ] **Step 3: Build the ZIP** (PowerShell on Windows host)

Run from the repo root in PowerShell:
```powershell
Compress-Archive -Path modules\hoop-effects -DestinationPath dist\hoop-effects-0.2.0.zip -Force
```

Or from Bash on Windows (using zip if available, otherwise the user runs the PowerShell command):
```bash
ls dist/hoop-effects-0.2.0.zip
```
Expected: file exists.

- [ ] **Step 4: Stage the dist artifact only if `dist/` is not gitignored**

Check: `grep -r dist .gitignore`
If `dist/` is gitignored, do not stage. Otherwise stage:
```bash
git add dist/hoop-effects-0.2.0.zip
git commit -m "chore(hoop-effects): build dist 0.2.0"
```

(Per workspace CLAUDE.md, `dist/` is gitignored — skip the commit step.)

---

## Task 13: Live Foundry verification (manual checklist)

Performed by the user in their hosted Foundry V13 build 351 / dnd5e 5.2.1 instance.

- [ ] **Step 1: Reload the module**

Install the new ZIP into the Foundry data path, replacing the previous build. Reload world.

- [ ] **Step 2: Verify boot logs**

Open browser console (F12). Confirm boot log lines appear in order:
```
hoop-effects | module load    { time }
hoop-effects | init           { ... systemVersion: "5.2.1" }
hoop-effects | setup          { midiActive: true, ... }
hoop-effects | ready          { user, isGM }
hoop-effects | rule-loader.disk-loaded   { count: 3, ids: [...] }
hoop-effects | dispatch.install          { ruleCount: 3, hooks: [...] }
```
No `SyntaxError` or `Cannot find module` warnings.

- [ ] **Step 3: Open the overview — crash check**

Click the Hoop Effects scene-control button. Overview opens without console error. Click it again — same.

Switch actors via the picker — overview re-renders without crash. Subscribe a rule with parameters via the library panel — sub-dialog opens without crash.

- [ ] **Step 4: Menu preview check**

Pick a warlock with Genie's Wrath (fire) subscribed.

- Level 5 → row reads `Once/turn: +<PB> fire damage  ·  +<CON> fire damage (at warlock 6+)  ·  +<CHA> fire damage (at warlock 14+)`. Last two greyed.
- Level 6 → middle line plain, last grayed.
- Level 14 → all three plain.

For Improved Critical: row reads `Crit on 19+`, no cooldown prefix.

For Great Weapon Fighting: row reads `Min die value 3 (on d6s)`, no cooldown prefix.

Hover the row → tooltip shows the rule's full description.

- [ ] **Step 5: Cooldown indicator check**

With Genie's Wrath subscribed and combat NOT active: trigger an attack on a target via a weapon. Chat shows a Hoop card. Re-open overview — the row shows `Once/turn (on cooldown):` with the hourglass icon.

Click "Reset cooldowns" — indicator clears, no need to close + reopen.

Start combat with the warlock, advance their turn — indicator clears on turn-advance (the `updateActor` hook handles it). Verify by inspecting `actor.flags.hoop-effects.cooldowns` empties after the turn advances.

- [ ] **Step 6: Chat card on fire**

Trigger Genie's Wrath: weapon attack against a target with Midi-QOL active so attack/damage roll completes. Chat shows:

> **Hoop Effects · Genie's Wrath (fire)**
> · +<PB> fire damage (proficiency bonus)

Speaker is the warlock actor. Visible to all clients (not whispered). On a level-6+ warlock, additional ledger lines appear (`+2 fire damage (Constitution mod)` etc.).

- [ ] **Step 7: Diagnostic log check (the "damage isn't applying" smoking gun)**

In the console, look for the per-fire log block:
```
hoop-effects | effect.formula-resolved { ruleId: "genies-wrath", formulaRaw: "@attributes.prof", formulaResolved: "<N>", ... }
hoop-effects | effect.damage-part-pushed { partsBefore: <N>, partsAfter: <N+1>, pushed: { formula: "<N>", type: "fire" } }
```
If `effect.damage-part-skipped` warning fires instead — the config shape from dnd5e is unexpected. Paste the log trail and treat as a follow-up bug. The chat card will still post but with no `damage-added` ledger entries (suppressed); the menu preview still shows the predicted line.

- [ ] **Step 8: Cooldown gate suppresses chat card**

Trigger Genie's Wrath twice in the same turn. First trigger posts a card; second does NOT (cooldown gate blocks the rule before `applyPipeline`). No "would-have-fired but on cooldown" card.

- [ ] **Step 9: Improved Critical / Great Weapon Fighting fire path**

Subscribe Improved Critical to a Champion fighter; attack with a weapon. Chat card body: `Crit on 19+` (only if a crit-threshold change actually happens — first fire after a fresh start should show it; subsequent same-value fires would suppress the ledger line per the lower-only rule).

Subscribe Great Weapon Fighting to the same fighter holding a 2H weapon; attack and confirm dice ≤ 2 get rewritten to 3 in the damage roll. Chat card body: `Min die value 3 (on d6s, N dice raised)`.

- [ ] **Step 10: Report success / failures**

Document any deviation in this section (or as a follow-up) and pause for triage.

---

## Out of scope (per spec §10)

- Custom rule authoring UI (phase 3).
- Per-actor sidebar widget (v1 polish).
- Compendium-importable rule packs (v1).
- Midi `RollComplete` coupling for proper hit-only gating (slice 5).
- Slice 6 cross-cutting concerns: reroll dedup, undo skip, unlinked-token resolution, multi-target idempotency.

---
