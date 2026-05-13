---
title: Hoop Effects — Effect Observability Design
date: 2026-05-13
status: approved (pending user spec review)
author: Joakim
---

# Hoop Effects — Effect Observability Design

A v0.2 polish pass on Hoop Effects focused on making subscribed rules *visible*: in the overview menu (predicted bonus damage + cooldown state) and in chat (per-fire card naming the rule and its concrete numeric side-effects). Also fixes a V13 `OverviewApp` first-render crash and extends the engine's effect ledger so all effect kinds — not just cooldown writes — are reportable.

Triggered by the user's report that Genie's Wrath subscriptions show no visible confirmation in live play. Toast notifications already fire but are ephemeral and silent about applied values.

---

## 1. Target environment

| Item | Value |
|---|---|
| Foundry version | V13 build 351 (verified target); V13 minimum, V14 forward-looking |
| Game system | dnd5e 5.2.1+ (2024 ruleset) |
| Module version | bump to **0.2.0** on ship |
| Dependencies | unchanged (Midi soft-dep for slice 5, not this slice) |

---

## 2. Crash fix — `OverviewApp` first render

### 2.1 Symptom

```
Uncaught (in promise) TypeError: Cannot read properties of null (reading 'offsetWidth')
  at OverviewApp._updatePosition (foundry.mjs:27663)
  at OverviewApp.setPosition (foundry.mjs:27639)
  at #render (foundry.mjs:27272)
```

Repros on every scene-control button click. The `position: { width: 720, height: "auto" }` config from the workspace CLAUDE.md tripwire is already in place; it does NOT prevent this crash on the scene-control launch path. The error message confirms `this.element` is `null` — not merely detached.

### 2.2 Root cause (working hypothesis)

V13 build 351's `ApplicationV2.#render` calls `_updatePosition` during initial render before `_replaceHTML` attaches the element. `_updatePosition` accesses `this.element.offsetWidth` to compute width bounds; on first render the element doesn't exist yet. The crash is benign in the sense that the next render cycle has an attached element, but it aborts the first render, leaving the dialog unopened.

### 2.3 Fix

Override `_updatePosition` in both `OverviewApp` and `SubscribeApp`:

```js
_updatePosition(position) {
  // V13 build 351 race: #render calls _updatePosition before the
  // element is attached. Bail until the element exists; the next
  // render cycle proceeds normally.
  if (!this.element) return position ?? this.position;
  return super._updatePosition(position);
}
```

This is conservative — it preserves Foundry's normal positioning for every render *after* the first. No public-API changes.

### 2.4 Workspace CLAUDE.md update

The existing tripwire entry in `Laps/CLAUDE.md` (under "ApplicationV2 / dialogs", the `position.height: "auto"` bullet) says auto-height is the fix. Amend it to note: *on the scene-control launch path (or any other code path where the app is constructed and rendered in the same tick on V13 build 351), auto-height is necessary but not sufficient. Pair it with a defensive `_updatePosition` override that early-returns when `this.element` is null. emote-wheel's `LibraryManagerApp` happens not to hit this path because it's opened via dialog chain instead of scene control; hoop-effects' `OverviewApp` does.*

Edit happens as part of this slice's commits.

---

## 3. Engine — effect ledger channel

### 3.1 Today

`applyEffect` in `engine/effects.js` returns an array of side-effect descriptors. Only `consume-cooldown` returns one (`{ kind: "set-cooldown", ... }`); `add-damage-part`, `crit-threshold`, and `dice-floor` mutate the hook context in place and return `[]`. Result: the dispatch layer knows a cooldown was consumed but has no structured record of what damage was added.

### 3.2 Change

`applyEffect` returns `{ dispatch: [...], ledger: [...] }`:

- `dispatch` — descriptors the dispatch layer acts on (currently only `set-cooldown`).
- `ledger` — descriptors purely for observability (chat card body, future audit log).

Each applier returns ledger entries describing what it did. Examples:

| applier | ledger entry |
|---|---|
| `add-damage-part` | `{ kind: "damage-added", formula: "3", formulaRaw: "@attributes.prof", type: "fire", source: "proficiency bonus" }` |
| `crit-threshold` | `{ kind: "crit-threshold-set", value: 19, previous: 20 }` |
| `dice-floor` | `{ kind: "dice-floor-applied", min: 3, faces: null, diceTouched: 2 }` |
| `consume-cooldown` | `{ kind: "cooldown-consumed", key: "once-per-turn" }` |

`applyPipeline` aggregates: `{ dispatch: [...all dispatch], ledger: [...all ledger] }`. Dispatch layer unpacks both: side-effects from `dispatch` get applied; `ledger` flows to the chat-card emitter.

The `source` field on damage-added is a human label derived from a small lookup on the raw formula — see §6.3.

### 3.3 Unit test impact

`tests/engine-effects.test.js` updates: `applyPipeline` return shape changes from `Array` to `{ dispatch, ledger }`. Existing tests assert on cooldown side-effects via `result[0]`; refactor to `result.dispatch[0]`. Add new tests for ledger entries on each effect kind.

---

## 4. Menu — effect preview per subscription

### 4.1 Where

`OverviewApp._prepareContext` enriches each subscription with a `preview` field. The Handlebars template renders it as the primary descriptive line under the rule's display name. The rule's static `description` moves to a `title=` tooltip on the row (visible on hover) — keeps the row compact while preserving access to the full flavor text.

### 4.2 What

For each subscription, walk `rule.do` and produce a per-step preview string:

| `do.kind` | preview text |
|---|---|
| `consume-cooldown` | suppressed (surfaces as prefix from `match` — see §4.3) |
| `add-damage-part` | `+<resolved> <type>` (e.g. `+3 fire`) — formula resolved against current actor |
| `crit-threshold` | `Crit on <value>+` |
| `dice-floor` | `Min die value <min>` (face filter appended if present: `on d6s`) |

Substitution uses `substituteAll(effect.formula, actor, subscription.parameters)`. Foundry's roll evaluator owns `@`-references we don't resolve (e.g. `@scaling.level`); those pass through literally — see §8.

### 4.3 Cooldown prefix

Read `rule.match` for entries of `type: "gate", kind: "cooldown-available"`. Map `entry.key` → human label:

| key | label |
|---|---|
| `once-per-turn` | `Once/turn` |
| `once-per-round` | `Once/round` |
| `once-per-short-rest` | `Once/short rest` |
| `once-per-long-rest` | `Once/long rest` |
| `once-per-day` | `Once/day` |

Prefix prepended to the per-step list: `*Once/turn:* +3 fire`.

### 4.4 `if:`-gated effects

For effects with an `if:` gate, evaluate against the actor:

- **Gate true** → render plain.
- **Gate false** → render grayed-out, with the unmet condition appended in parens.

Only one matcher kind is supported as the gated condition today (`condition:actor-has-class` with `class` + `level`); render text is `(at <class> <level>+)`. Future matchers as gates get a default fallback (`(conditional)`) until a label is wired.

### 4.5 Worked example

Subscription: Genie's Wrath, `parameters: { element: "fire" }`, on a level-5 warlock.

> *Once/turn:* +3 fire  ·  *+2 fire (at warlock 6+)*  ·  *+4 fire (at warlock 14+)*

(grayed text in italics; not literally italic in implementation — `opacity: 0.5` via CSS class.)

### 4.6 Cooldown state indicator

Adjacent to the cooldown prefix, render the current cooldown status. Source: `actor.flags.hoop-effects.cooldowns[subscriptionId][key]` via `isAvailable(state, subscriptionId, key, null)`.

- Available → no extra annotation (the prefix is enough).
- On cooldown → `(on cooldown)` appended to the prefix, rendered with a new `.hoop-cooldown-active` CSS class (dedicated, so it can be styled independently from the existing disabled-subscription treatment). Initial styling: warning-color text + a small clock icon (`fa-solid fa-hourglass-half`).

For subscriptions with no cooldown gate (e.g. Improved Critical), no prefix and no cooldown indicator.

### 4.7 Re-render trigger

When a cooldown changes (consumed or reset), the overview should reflect it. Two paths:

- The overview is currently open and the actor's cooldown flag changes → re-render. Hook: `updateActor` filtering on `changes.flags?.hoop-effects?.cooldowns`. Cheap, fires only when flags actually change.
- The overview opens fresh → `_prepareContext` reads current state. No work needed.

This adds one hook listener in `OverviewApp._onRender` (removed in `_onClose`). The handler bails unless the updated actor matches `this._selectedActorId`.

---

## 5. Chat card on rule fire

### 5.1 Mechanism

Replace `dispatch.js:emitFiredIndicator` body. Remove the `ui.notifications.info()` call entirely; toast is dropped to avoid double-noise.

Compose a `ChatMessage.create()` from the rule + actor + ledger:

```js
ChatMessage.create({
  speaker: ChatMessage.getSpeaker({ actor }),
  whisper: [],
  style: CONST.CHAT_MESSAGE_STYLES?.OTHER ?? 0,
  content: renderHoopFiredHTML({ rule, subscription, ledger }),
  flags: {
    "hoop-effects": {
      ruleId: rule.id,
      subscriptionId: subscription.subscriptionId,
      ledger,
    },
  },
});
```

### 5.2 Card body markup

```html
<section class="hoop-effects-fired-card">
  <header>
    <i class="fa-solid fa-khanda"></i>
    <strong>Hoop Effects · {ruleDisplayName}</strong>
  </header>
  <ul class="ledger">
    <li>+3 fire damage <span class="ledger-source">(proficiency bonus)</span></li>
    <!-- one <li> per ledger entry; cooldown-consumed entries suppressed -->
  </ul>
</section>
```

Minimal styling — inherit Foundry's chat-card baseline plus a few `.hoop-effects-fired-card`-scoped rules in `styles/hoop-effects.css`.

### 5.3 Ledger → human string mapping

Same lookup table used by the menu preview (§4.2); single source of truth. New helper module `scripts/storage/effect-labels.js` (pure function: `ledgerEntry → string`). Imported by both overview-app and dispatch.

The `damage-added` entry's `source` field is derived from the raw formula at apply time:

| `formulaRaw` substring | source label |
|---|---|
| `@attributes.prof` | `proficiency bonus` |
| `@abilities.con.mod` | `Constitution mod` |
| `@abilities.cha.mod` | `Charisma mod` |
| `@abilities.str.mod` | `Strength mod` |
| `@abilities.dex.mod` | `Dexterity mod` |
| `@abilities.int.mod` | `Intelligence mod` |
| `@abilities.wis.mod` | `Wisdom mod` |
| (otherwise) | omitted (no parenthesized source) |

Hardcoded table for v0; if we add new formula references later we add labels here. Not a general expression decompiler.

### 5.4 Suppression rules

- Pure `consume-cooldown` ledger entries don't render in the card body (the user doesn't care about the bookkeeping).
- A rule that produces an empty visible-ledger (all entries suppressed) → no chat card posted at all. Rare in practice; would only happen for a rule whose `do` is `[{ kind: "consume-cooldown", ... }]` only, which has no observable effect.

### 5.5 Whom

Public chat card (`whisper: []`). Other players see effects firing at the table.

### 5.6 Cooldown gates blocking the rule

If the match-list fails on `gate:cooldown-available`, the rule never reaches `applyPipeline` and no card posts. This is the desired behavior — no "would-have-fired but on cooldown" noise.

The overview menu's cooldown indicator (§4.6) is the surface for "is this currently on cooldown".

---

## 6. Diagnostic logging

Add two `log()` calls in `engine/effects.js → APPLIERS["add-damage-part"]`:

1. After substitution:
   ```js
   log("effect.formula-resolved", {
     ruleId: ctx.rule?.id,
     subscriptionId: ctx.subscription?.subscriptionId,
     formulaRaw: effect.formula,
     formulaResolved: formula,
     typeRaw: effect.type,
     typeResolved: type,
   });
   ```

2. After the push (only if `ctx.config?.rolls?.[0]` existed):
   ```js
   log("effect.damage-part-pushed", {
     ruleId: ctx.rule?.id,
     partsBefore: partsBeforeCount,
     partsAfter: ctx.config.rolls[0].parts.length,
     pushed: { formula, type },
   });
   ```

   If `ctx.config?.rolls?.[0]` was absent (the "silent no-op" failure mode), log a `warn`:
   ```js
   warn("effect.damage-part-skipped", {
     ruleId: ctx.rule?.id,
     reason: "no rolls[0] on damage config",
     configShape: { hasConfig: !!ctx.config, hasRolls: Array.isArray(ctx.config?.rolls), rollsLength: ctx.config?.rolls?.length },
   });
   ```
   This is the diagnostic the user needs if Genie's Wrath still isn't visibly applying damage after these changes ship.

`runRule.applied` already logs side-effect counts; once the ledger channel exists it logs `{ dispatchCount, ledgerCount, ledger }` so the full record is in console.

---

## 7. Test coverage delta

| Area | New / changed tests |
|---|---|
| `engine/effects.js` | Existing tests refactor for `{ dispatch, ledger }` return shape. New tests assert ledger entries for each effect kind. `damage-added` includes both `formulaRaw` and `formulaResolved`. |
| `storage/effect-labels.js` (new) | Pure function tests: ledger entry → human string, all kinds. `damage-added` with each formula type derives correct source label; unknown formula has no source. |
| `engine/match.js` | No change. |
| `engine/cooldowns.js` | No change. |

Foundry-coupled changes (OverviewApp `_updatePosition` override, ChatMessage emit, hook listener for cooldown re-render) verified manually in live Foundry per the verification checklist in §9.

---

## 8. Tripwires / deferred for v0.2

- **Roll-evaluator-owned references.** A future effect using `@scaling.level` or other Foundry-roll-internal references won't resolve in the menu preview (substitution returns the literal). Renders as `+@scaling.level fire` — accurate but ugly. v1 polish: do a `Roll.evaluate({ async: false })` pass for display only.
- **Multi-fire chat cards.** If a single attack triggers the rule N times (multi-hit cleave bypassing the cooldown gate, or hypothetical multi-target scenarios), N chat cards post. Grouping into a single card is a v1 concern; v0 ships unbatched.
- **Selected-actor scoping.** The menu preview resolves formulas for whichever actor is currently selected in the overview picker. Switching actors re-resolves. Matches current single-actor focus.
- **Card → existing damage-roll correlation.** The Hoop card posts during `preRollDamage` handling, before dnd5e finishes the damage roll. Ordering in chat is **not guaranteed** — `ChatMessage.create` is async, and dnd5e's damage-card post happens shortly after. In practice the Hoop card lands first, but if a future refactor needs strict ordering we'd thread the dnd5e card's eventual message ID via `messageId` flag and post the Hoop card from a `createChatMessage` hook on the damage card instead. v0 ships the simpler async-post path; `flags.hoop-effects` carries `subscriptionId` for future correlation work.

Open items from the original spec that this slice does **not** address:
- Slice 5 (Graze + Overchannel + socketlib + Midi `RollComplete`) — unaffected by this design.
- Slice 6 (cross-cutting concerns: reroll dedup, undo skip, unlinked-token resolution, multi-target idempotency, Hoop/AE/Midi duplicate detection) — unaffected.

---

## 9. Verification checklist (live Foundry)

1. **Crash:** Click scene-control button → overview opens without console error. Reload Foundry, re-click. Switch actors via picker — no crash on subsequent renders.
2. **Menu preview:** Actor with Genie's Wrath (fire) subscription, level 5 warlock. Overview shows `Once/turn: +3 fire · +2 fire (at warlock 6+) · +4 fire (at warlock 14+)`. Switch to a level-6 warlock → second tier renders plain, third grayed-out.
3. **Cooldown indicator:** Trigger Genie's Wrath via a weapon attack. Re-open overview before the next turn → row shows `(on cooldown)`. Advance turn → indicator clears (live re-render via `updateActor` hook).
4. **Chat card:** Same trigger. Chat shows `Hoop Effects · Genie's Wrath (fire)` card with `+3 fire damage (proficiency bonus)` body, posted as the actor speaker. Public-visible to other players.
5. **Diagnostic logs:** Console shows `effect.formula-resolved` with `formulaRaw: "@attributes.prof"` → `formulaResolved: "3"`, and `effect.damage-part-pushed` with `partsBefore: <N>` → `partsAfter: <N+1>`. If `damage-part-skipped` warning fires instead, the damage config shape is unexpected — paste log trail, defer to a follow-up fix.
6. **Improved Critical / Great Weapon Fighting:** Subscriptions for these render their previews correctly (no cooldown prefix; effects render as `Crit on 19+` and `Min die value 3` respectively). Chat cards fire on trigger.

---

## 10. Out of scope

- Custom rule authoring UI (phase 3).
- Per-actor sidebar widget (v1 polish).
- Compendium-importable rule packs (v1).
- Midi `RollComplete` coupling (slice 5).

---
