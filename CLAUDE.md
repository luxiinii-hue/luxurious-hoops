# Hoop Effects — module guide

Conditional rule engine for D&D 5e in Foundry V13. Each rule is a JSON object; a stateless interpreter dispatches matching rules to Foundry hooks via a `match: []` AND-list + `do: []` effect pipeline. Long-term goal: subsume most Midi-QOL flag-based damage modifiers behind a unified authoring UI while coexisting with Midi.

For full architectural rationale see `~/.claude/plans/proceed-with-your-recommendation-cozy-fox.md`. This file is the quick-reference for working in the module.

## Targeting

- Foundry V13 build 351 (manifest pins `compatibility.minimum: "13"`, `verified: "14"`).
- **dnd5e 5.2.1+**, **2024 ruleset only** (Champion / weapon-mastery semantics; no 2014 branching).
- Coexists with Midi-QOL v13 — always present in the production install. Default-assume `globalThis.MidiQOL` exists in live runs; never branch on its absence unless gracefully degrading.
- Soft-deps NOT declared in `relationships.requires`. Two detection patterns:
  - **Is-installed-and-active** (use at `setup` or later): `game.modules.get(id)?.active`. Foundry's authoritative source.
  - **Runtime API** (use at `ready` or later only — globals expose during the owning module's own setup, hook order across modules is undefined): `globalThis.MidiQOL`, `globalThis.socketlib`. Calling `!!globalThis.X` at `setup` produces false negatives (already paid for on v0.1.0 → v0.1.1 detection-logging bug).
  - Soft-deps in use:
    - `midi-qol` — Graze rule (hit/miss resolution via `globalThis.MidiQOL.Workflow.workflows`); degrades to no-op without.
    - `socketlib` — Overchannel cross-client popup; degrades to local-only without.
    - `dae` — never required directly; Midi pulls it as its own hard dep.

## Architecture

Rules live as JSON in `scripts/rules/*.json`. Engine loads them at `ready`, indexes `hookName → ruleIds`, registers one Foundry hook handler per indexed hook. Each handler resolves the affected actor, reads its subscriptions, builds a normalised ctx, runs `match: []` (AND-list, short-circuits), and on match runs `do: []` (ordered effect pipeline emitting side-effect descriptors that the dispatch layer applies after).

```
scripts/                                     (module root in this repo)
├── main.js                                  init/setup/ready wiring, scene-control button, BUILT_IN_RULE_IDS array
├── settings.js                              MODULE_ID + SETTING_KEYS + registerAll()
├── logger.js                                tagged `hoop-effects | ctx` console
├── engine/
│   ├── parameters.js                          pure: @path / {name} substitution
│   ├── cooldowns.js                           pure: state machine + periodToKeys
│   ├── match.js                               AND-list evaluator + MATCHERS registry
│   ├── effects.js                             effect pipeline + APPLIERS registry; emits side-effect descriptors
│   ├── rule-loader.js                         validate / merge / indexByHook / disk fetch
│   └── dispatch.js                            Foundry-coupled: hook handlers + per-hook CONTEXT_BUILDERS + reset listeners
├── rules/
│   ├── improved-critical.json                 preRollAttack → crit-threshold 19
│   ├── genies-wrath.json                      preRollDamage → 1/turn + bonus damage
│   └── great-weapon-fighting.json             rollDamage → dice-floor 3
├── storage/
│   ├── library.js                             wraps dispatch.getLibrary() + renderDisplayName
│   └── subscriptions.js                       CRUD on flag arrays; pure buildNewSubscription for tests
├── ui/
│   ├── overview-app.js                        ApplicationV2; same dialog GM (with library panel) / player (no library)
│   └── subscribe-app.js                       parameter-selection sub-dialog
└── sync/                                    (slice 5: socketlib registration)
```

## Rule schema (v1)

```json
{
  "id": "kebab-case-id",
  "schemaVersion": 1,
  "name": "Display Name",
  "displayName": "Display Name ({paramName})",
  "description": "...",
  "source": { "type": "...", "citation": "..." },
  "library": true,
  "subscribable": true,
  "scope": "actor",
  "priority": 100,
  "mutex": ["other-rule-id"],
  "parameters": [
    { "name": "element", "type": "enum", "choices": ["fire", "cold"], "required": true }
  ],
  "on": { "hook": "dnd5e.preRollDamage", "phase": "pre" },
  "match": [
    { "type": "trigger",   "kind": "attack-hit", "weaponOnly": true, "targetScope": "per-roll" },
    { "type": "condition", "kind": "weapon-property", "property": "two" },
    { "type": "gate",      "kind": "cooldown-available", "key": "once-per-turn" }
  ],
  "do": [
    { "kind": "consume-cooldown", "key": "once-per-turn" },
    { "kind": "add-damage-part", "formula": "@attributes.prof", "type": "{element}" },
    {
      "kind": "add-damage-part",
      "formula": "@abilities.con.mod",
      "type": "{element}",
      "if": { "type": "condition", "kind": "actor-has-class", "class": "warlock", "level": 6 }
    }
  ]
}
```

Substitutions in string fields:
- `@dotted.path` → `actor.system.*` traversal.
- `{paramName}` → `subscription.parameters[name]`.

Effects support an optional `if:` gate — a single match-entry (`trigger` / `condition` / `gate`) that must evaluate true for the effect to run. Used by Genie's Wrath table-variant to scale damage at warlock-6 / warlock-14 without splitting into separate rules. Engine code: `applyEffect` in `engine/effects.js` (imports `evaluate` from `match.js`).

## Adding a new rule

1. JSON → `scripts/rules/<rule-id>.json`. Filename must equal `id`.
2. Add `"<rule-id>"` to `BUILT_IN_RULE_IDS` in `main.js`.
3. New matcher kind → extend `MATCHERS` in `engine/match.js`.
4. New effect kind → extend `APPLIERS` in `engine/effects.js`.
5. New hook → extend `CONTEXT_BUILDERS` in `engine/dispatch.js`.
6. New strings → `lang/en.json` under `HOOP_EFFECTS.*`.
7. `npm test` — `tests/rule-schema.test.js` auto-discovers the new JSON and validates it.

## dnd5e 5.x damage/attack pipeline

Hook order during a typical attack-to-damage use:

- `dnd5e.preUseActivity(activity, usageConfig, dialogConfig, messageConfig)` — earliest; **async-safe**, before Midi's chain. Best place for opt-in popups; stash decision on `usageConfig` to thread through to roll-time.
- `dnd5e.preRollAttack(config, dialog)` — mutate `config.criticalThreshold`, `config.formula` before d20.
- `dnd5e.rollAttack(rolls, data)` — post-d20. **dnd5e 5.2.x has NO clean post-target-resolution hook**; for hit/miss-aware rules use `globalThis.MidiQOL.Workflow.workflows.get(<uuid>)` and read `workflow.hitTargets` / `missedTargets`.
- `dnd5e.preRollDamage(config)` — fires once per activity-use even for multi-target; push parts to `config.rolls[i].parts`.
- `dnd5e.rollDamage(rolls, data)` — post-roll; walk `rolls[].terms[].results[].result` for die manipulation (GWF, Elemental Adept).
- `dnd5e.preCalculateDamage(actor, damages, options)` — before resistance/immunity; mutate `damages[].type` for resistance bypass.
- `dnd5e.preApplyDamage(actor, amount, updates, options)` — last chance before HP change.
- `dnd5e.preCombatRecovery(combatant, periods)` — fires on rest; `periods` is `["turn"|"short"|"long"|"day"]`.

Weapon-mastery property codes (2024 PHB; data-present but **NOT automated** in 5.2.x — modules must implement): `gra` Graze · `cle` Cleave · `nik` Nick · `psh` Push · `sap` Sap · `slw` Slow · `top` Topple · `vex` Vex. Detect via `weapon.system.properties.includes(code)`.

Per-activity crit threshold: `activity.system.attack.critical` overrides actor's `system.attributes.crit.threshold` (AE-modifiable).

## Midi-QOL coexistence (always present in production)

Midi v13+ uses `MIXED` libWrapper wrappers, so native `dnd5e.*` hooks still fire alongside Midi's workflow:

- `dnd5e.preApplyDamage` is called **SYNCHRONOUSLY by Midi** in some paths — handlers on this hook must NOT return a Promise. For async work at apply-time, wrap `Actor#applyDamage` via libWrapper MIXED instead.
- Hit/miss target resolution: `globalThis.MidiQOL.Workflow.workflows.get(<uuid>)`. `workflow.hitTargets` / `missedTargets` are the post-resolution sets.
- Hook order is FIFO by registration. Top-of-esmodule registration beats Midi's setup-phase registration; registering inside `Hooks.once("ready")` does NOT — Midi sees and possibly mutates state before you do. *Hoop currently registers in `ready` because rule fetch needs to complete; documented tripwire.*
- Tag your mutations (`options.hoopEffects = { ruleId, subscriptionId }`) to detect double-application across Hoop / DAE / Midi for the same mechanic.
- Midi's downstream hooks worth knowing: `midi-qol.RollComplete` (post-attack with target results), `midi-qol.dnd5ePreCalculateDamage`, `midi-qol.addUndoEntry`.

## Storage tiers

| Data | Location | Writer |
|---|---|---|
| Rule library | World setting `hoop-effects.library` | GM |
| Actor subscriptions (linked) | `actor.flags.hoop-effects.subscriptions` | GM or owner |
| Actor subscriptions (unlinked) | `token.delta.flags.hoop-effects.subscriptions` | GM |
| Item subscriptions | `item.flags.hoop-effects.subscriptions` | GM or owner |
| Cooldown state | `actor.flags.hoop-effects.cooldowns` | Engine (GM client only) |

```js
// Subscription shape
{ subscriptionId, ruleId, parameters: {...}, enabled: true, owner: "actor:<id>", createdAt }

// Cooldown state shape
{ [subscriptionId]: { [cooldownKey]: { messageId, consumedAt } } }
```

## Scene-control button

Group `hoop-effects`, tool `hoop-effects-open`, icon `fa-solid fa-khanda` (v1 polish = custom sword-with-star SVG asset). Both `onClick` and `onChange` fire `openOverview()`, which reuses an open OverviewApp via `foundry.applications.instances` lookup before creating one.

## Current state

- ✅ Slice 1: skeleton + boot logging
- ✅ Slice 2: engine core (5 pure-logic modules + dispatch skeleton)
- ✅ Slice 3: 3 phase-1 rules wired (improved-critical, genies-wrath, great-weapon-fighting)
- ✅ Slice 4: scene control + OverviewApp + SubscribeApp + storage helpers
- ✅ Slice 5a: observability — chat card on rule fire, per-subscription preview, live cooldown indicator (v0.2.0)
- ✅ Slice 5b: unlinked-token cooldown normalization + `_updatePosition` try/catch (v0.2.1, see tripwires 6 + 7)
- ✅ Slice 5b': `setFlag` deep-merge fix via `writeCooldownState` helper that does `unsetFlag` + `setFlag` (v0.2.2, the actual root cause of "Reset cooldowns doesn't do anything")
- ✅ Slice 5b'': `add-damage-part` push-shape fix — dnd5e 5.x `rolls[].parts` are STRINGS with bracket-flavor type annotation (`<formula>[<type>]`), not `{formula, type, source}` objects. v0.2.0–v0.2.2 pushed objects which dnd5e stringified to `"[object Object]"`, crashing Foundry's PEG roll parser and aborting the weapon damage roll entirely. v0.2.3 pushes bracket-flavored strings (multi-term formulas wrap in parens so flavor binds the whole expression). See tripwire 8.
- ⏳ Slice 5c: Graze (Midi `RollComplete`-coupled on-miss damage) + Overchannel (preUseActivity popup via socketlib + maximize + self-damage)
- ⏳ Slice 6: cross-cutting (reroll dedup, undo skip, multi-target idempotency, Hoop/AE/Midi duplicate detection) + live verification
- 📋 Roadmap: `docs/2026-05-14-effects-and-presentation-roadmap.md` — tier 1/2/3 capability map + presentation surface inventory + v0.3 → v1.0 build order

104 unit tests passing (`npm test`). Current build: `dist/hoop-effects-0.2.3.zip`.

## Open tripwires (verify in live Foundry before assuming)

1. **`CONTEXT_BUILDERS` hook-arg shapes** in `dispatch.js` are educated guesses for dnd5e 5.2.1. Verify against `runRule.eval` log output; `matched: false` everywhere = wrong shape, tighten the fallback chains.
2. **`dnd5e.preUseActivity` async-awaitability** unverified. Overchannel popup design depends on it. If false → descope Overchannel to passive auto-maximize for MVP and reschedule popup to phase 1.5.
3. **Hook registration order vs Midi**: documented above — phase-1 rules don't care; revisit if a future rule needs first-mutation position.
4. **GWF gates `two` property only**. Versatile-wielded-2H doesn't trigger; needs activity-context choice tracking (deferred to v0.5).
5. **`:has()` CSS selector** in `styles/hoop-effects.css` for GM two-column layout. Should work in V13 Electron Chromium; if single-column GM view ever shows up, swap to a body-class set in `_prepareContext`.
6. **Unlinked-token cooldown state — v0.2.0 bug, v0.2.1 partial fix, v0.2.2 actual fix.** Two compounding bugs here, only the second is the real one:
   - **(a) Actor-instance mismatch** (v0.2.0): dnd5e activity hooks pass `activity.actor` which for an unlinked token is the SYNTHESIZED actor; `tokenActor.setFlag` writes to a TokenDelta layered on the prototype. The overview's "Reset" button uses `game.actors.get(id)` (prototype). Different stores. v0.2.1's `resolveCooldownActor` in `engine/dispatch.js` pins ALL cooldown read/write to the prototype. Trade-off: unlinked tokens of the same prototype share cooldowns.
   - **(b) `setFlag` deep-merge default** (the REAL root cause, v0.2.2): Foundry's `Document#update` (and therefore `setFlag`) deep-merges object values by default. `setFlag("hoop-effects", "cooldowns", {})` does NOT replace the existing cooldowns map — the empty source merges nothing into the existing entries and leaves them untouched. The "Reset" button's setFlag committed cleanly with no errors, returned a resolved promise, but the state was never actually changed. Per-turn reset (`resetActorCooldowns`) had the same bug: writing a state with missing keys doesn't delete those keys, deep-merge preserves them. v0.2.2's `writeCooldownState` helper unsetFlags first (which uses `-=cooldowns` internally to delete), then setFlags the new value if non-empty. Two awaits per write, but correct. See workspace CLAUDE.md "**`setFlag` with an object value DOES NOT replace — it deep-merges**" for the platform-level pattern.
   **Diagnostic logs to watch:** `cooldown.consume.committed.stateAfter`, `cooldown.cleared-all.actuallyCleared`, `cooldown.reset.stateAfter` — these re-read the flag after the write and report what's actually persisted. If `actuallyCleared` is `false` or `stateAfter` doesn't match the intent, deep-merge has re-regressed (someone added a path that bypasses `writeCooldownState`).
7. **`_updatePosition` first-render crash needs a try/catch, not just an `if (!this.element)` guard.** V13 build 351's super `_updatePosition` reads a content DESCENDANT (`.window-content` / part body) that isn't attached yet during the scene-control launch path's first render. The cheap guard in `Laps/CLAUDE.md` ("Pair `height: 'auto'` with a defensive override") is necessary but not sufficient — `this.element` itself is truthy at that point, the null target is a child. v0.2.1's pattern: `try { return super._updatePosition(position); } catch (e) { warn(...); return position ?? this.position; }`. Suppression is safe because setPosition fires again after the content attaches; the user-facing window snaps to position on the second pass.
8. **dnd5e 5.x `rolls[].parts` are STRINGS, not objects.** The `dnd5e.preRollDamage` hook config has `rolls[i].parts: string[]`. Each entry is a Foundry Roll formula like `"1d8"` or `"@mod"`, and the damage TYPE is encoded inline as bracket-flavor: `"1d6[fire]"`, `"@abilities.cha.mod[radiant]"` (per the dnd5e wiki Active-Effect-Guide examples — same format as `system.bonuses.mwak.damage`). dnd5e's `DamageRoll.buildConfigure` maps over `parts` and calls `new DamageRoll(formula)` per entry. **Pushing an object into `parts` is fatal** — dnd5e doesn't extract `.formula` from it; it stringifies via template/coercion and gets `"[object Object]"`, which fails Foundry's PEG roll parser on the leading `"["` and silently aborts the entire activity's damage flow (no roll output, no chat message, no error chain visible to the user). v0.2.0–v0.2.2 had this bug — every fire of Genie's Wrath was killing the weapon damage roll, but the rule's gate-passing log + chat-card emission still ran, masking the real failure. **For multi-term formulas, wrap in parens** so flavor applies to the whole expression: `1d6 + 2[fire]` flavors only `2`; `(1d6 + 2)[fire]` flavors the sum. v0.2.3 in `engine/effects.js add-damage-part` does the wrap conditionally on `/[+\-*/\s]/`.

## Verification (boot log)

Post-install F12 console should show, in order:
```
hoop-effects | module load    { time }
hoop-effects | init           { foundryVersion: "13.351", systemId: "dnd5e", systemVersion: "5.2.1" }
hoop-effects | setup          { midiPresent: true, socketlibPresent: true, daePresent: true }
hoop-effects | ready          { user, isGM }
hoop-effects | rule-loader.disk-loaded   { count: 3, ids: [...] }
hoop-effects | dispatch.install          { ruleCount: 3, hooks: ["dnd5e.preRollAttack","dnd5e.preRollDamage","dnd5e.rollDamage"] }
```

For each rule: fire its trigger and confirm `runRule.eval { matched: true }` in the log. All-`false` = wrong context-builder.

## v0 → v0.5 → v1 polish ladder

- **v0 (current)**: functional + ugly. `fa-khanda` placeholder icon. Debug-grade overview UI. No live verification yet.
- **v0.5**: custom sword-with-star SVG icon. Subscribe sub-dialog polish (parameter validation, type-specific inputs). Cooldown indicator on subscription rows. Per-subscription trigger log (last N fires with timestamps).
- **v1**: per-actor sidebar widget for in-combat status. Library categories / search. Compendium-importable rule packs. Custom rule authoring UI (phase-3 goal).

## Deferred feature requests (user-noted, not yet scoped)

- **Scorching Ray multi-ray rework.** Foundry's dnd5e represents Scorching Ray as a single consolidated damage roll (e.g. 6d6 fire at base = 3 rays × 2d6 summed) rather than N independent attack+damage cycles. User wants a Hoop Effect rule that intercepts certain spell activities and spawns N separate attack rolls. Requires a new effect kind (`multi-attack-spawn` or similar) that re-executes the activity N times — basically a custom activity executor. Substantial scope. Genie's Wrath's once-per-turn cooldown handles the multi-hit case correctly once the rays roll independently.
