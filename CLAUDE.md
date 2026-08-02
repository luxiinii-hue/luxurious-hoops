# Luxurious Hoops — module guide

**Renamed from `hoop-effects` in v0.4.1** (branding alignment with luxurious-summons). Module id / install path / flag scope / console prefix / marker protocol all use `luxurious-hoops`; INTERNAL namespaces deliberately keep the old prefix (CSS `.hoop-*` classes, `HOOP_EFFECTS.*` i18n keys, app element ids, `options._hoopEffects` tag, sheet-tab `data-tab="hoop-effects"`) — renaming those is churn with zero user-visible payoff. Flags/settings written under the old id are orphaned (no deployed worlds existed at rename time); installers must DELETE any old `Data/modules/hoop-effects/` folder or both modules will load and double-fire. The dev folder is still `modules/hoop-effects/` until renamed.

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
├── main.js                                  init/setup/ready wiring, scene-control button, BUILT_IN_RULE_IDS array, openOverview(actorId)
├── settings.js                              MODULE_ID + SETTING_KEYS + registerAll()
├── logger.js                                tagged `luxurious-hoops | ctx` console
├── engine/
│   ├── parameters.js                          pure: @path / {name} / {calc:...} substitution
│   ├── actor-lookups.js                       pure: class / subclass / ranged-weapon / heavy-armor lookups
│   ├── cooldowns.js                           pure: state machine + periodToKeys + keysForCombatAdvance
│   ├── marks.js                               pure: attacker-side target-mark store — snapshot liveness, reducers, matchingLiveMarks
│   ├── match.js                               AND-list evaluator + MATCHERS registry (incl. any-of OR-combinator, target matchers)
│   ├── effects.js                             effect pipeline + APPLIERS registry; emits side-effect descriptors; bypass-marker helpers
│   ├── rule-loader.js                         validate (single- or multi-part) / ruleParts accessor / merge / indexByHook / disk fetch
│   └── dispatch.js                            Foundry-coupled: hook handlers + CONTEXT_BUILDERS + reset listeners + serialized flag queue + ambient bypass handler
├── rules/                                   18 built-in rules (see Current state); filename == rule id
├── storage/
│   ├── effect-labels.js                       pure: ledger renderers, cooldown labels, renderRuleDisplayName
│   ├── library.js                             wraps dispatch.getLibrary() + renderDisplayName
│   └── subscriptions.js                       CRUD on flag arrays; pure buildNewSubscription for tests
├── ui/
│   ├── overview-app.js                        ApplicationV2; same dialog GM (with library browser panel) / player (no library)
│   ├── subscribe-app.js                       parameter-selection sub-dialog
│   ├── library-view.js                        pure: P8 browser view-model — derived grouping, party eligibility, text filter
│   ├── effect-preview.js                      pure: rule → preview lines for subscription rows (aggregates parts)
│   ├── subscription-status.js                 pure: status rows + renderTabHTML shared by P5/P6 surfaces
│   ├── sheet-tab.js                           P6: injected character-sheet tab (renderCharacterActorSheet)
│   └── combat-tracker-badges.js               P5: per-combatant cooldown dots (renderCombatTracker)
└── sync/                                    (v0.5: socketlib registration)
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
  "parameters": [
    { "name": "element", "type": "enum", "choices": ["fire", "cold"], "required": true }
  ],
  "on": { "hook": "dnd5e.preRollDamage", "phase": "pre" },
  "match": [
    { "type": "trigger",   "kind": "attack-hit", "weaponOnly": true },
    { "type": "condition", "kind": "weapon-property", "property": "two" },
    { "type": "condition", "kind": "any-of", "of": [
      { "type": "condition", "kind": "weapon-property", "property": "fin" },
      { "type": "condition", "kind": "weapon-ranged" }
    ] },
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

**`mutex` and `targetScope` were deliberately removed in v0.3** — they were phantom fields with zero enforcement code. `tests/rule-schema.test.js` rejects their reintroduction; delete that test when a slice implements real semantics (roadmap §5.1/§5.4).

**Multi-part rules (v0.4).** A rule may replace top-level `on`/`match`/`do` with `parts: [{on, match, do}, ...]` — exactly one of the two shapes (validator enforces). Parts let ONE subscription span multiple hooks while sharing `parameters`, cooldown state, and the mark store. Hexblade's Curse: part 0 applies the curse on feat use (`dnd5e.postUseActivity`), part 1 lowers the crit threshold at attack time, part 2 adds +PB at damage time. Access parts ONLY through `ruleParts(rule)` in `engine/rule-loader.js` — it views a legacy rule as a one-element parts list WITHOUT mutating the rule object (world-setting rules must never be rewritten in memory). `indexByHook` maps `hook → [{ruleId, partIndex}]`. `effect-preview.js findCooldownKey` scans ALL parts (a gate can live on any part — miss that and the sheet-tab/tracker badges stop showing cooldown state).

**`source.group` (optional)**: explicit library-browser group override for rules whose class identity isn't machine-derivable (legacy Hexblade's Curse, Improved Critical). Otherwise `ui/library-view.js deriveGroup` walks match entries AND `do[].if` gates for `actor-has-class`/`actor-has-subclass`, then falls back to a `source.type` bucket map.

Matcher kinds (`engine/match.js`): triggers `attack-hit` / `attack-miss` / `weapon-attack-roll` / `spell-cast{minLevel,maxLevel}` / `heal-roll` (HealActivity + at least one "healing"-typed roll; temphp-only rejects — heal rolls ride the SAME preRollDamage/postDamageRollConfiguration pipeline, source-verified: HealActivity delegates to rollDamage); conditions `actor-has-class{class,level}` / `actor-has-subclass{subclass,class?,level?}` / `weapon-property{property}` / `weapon-ranged` / `wearing-heavy-armor` / `item-name-includes{value}` (param-substituted, case-insensitive substring) / `self-has-effect-named{value}` (active applied effect on the SUBSCRIBER by case-insensitive substring — "while feature X is active" gates; core Foundry does not auto-expire timed effects, documented caveat) / `attack-classification{value}` (`activity.attack.type.classification` ∈ weapon|spell|unarmed) / `target-other-than-self` (≥1 current target resolving to a different actor; rejects with no targets — deliberately conservative for Blessed Healer) / `any-of{of:[...]}` (OR-combinator — match lists are AND-only; ALSO the alias mechanism for subclass identifier variants: SRD "life" vs DDB "life-domain" vs display name) / `target-has-status{status}` / `self-has-mark-on-target{key}` / `target-missing-hp` / `weapon-has-mastery{mastery}` (target matchers use "at least one CURRENT target matches" against `ctx.targets`; reject on none — per-target fan-out is roadmap B9); gate `cooldown-available{key}`.

Effect kinds (`engine/effects.js`): `consume-cooldown{key}` · `add-damage-part{formula,type?}` (bracket-flavor strings; omit `type` to inherit the weapon's) · `add-attack-bonus{formula}` (attack config parts, no flavor) · `crit-threshold{value}` (min semantics, writes `rolls[0].options.criticalSuccess`) · `dice-floor{min,faces?,damageType?}` (injects `min` dice modifiers pre-evaluation) · `subtract-damage{amount,damageTypes}` (defender-side, shared budget, idempotency-tagged on `options._hoopEffects`) · `mark-target{key,expiry,maxTargets?}` (attacker-side mark store; expiry `{kind:"end-of-marker-next-turn"}` or `{kind:"rounds",rounds:N}`) · `consume-mark{key}` (clears exactly the matcher-matched entries — same pure lookup, same tick) · `set-advantage` (writes the `rolls[0].options.advantage` BOOLEAN — `applyKeybindings` recomputes `advantageMode` from it AFTER the hook; writing advantageMode directly gets clobbered) · `bypass-resistance{damageType}` (stamps a namespaced marker into matching rolls' `options.properties`; the ambient defender-side handler honors it via `options.ignore.resistance`) · `dice-floor{maximize:true,damageType?}` (maximize mode: each die floored at its OWN face count — Supreme Healing) · `heal-actor{formula}` (restores HP to the SUBSCRIBER via `Actor#applyDamage([{value,type:"healing"}])` — clamps to missing HP, source-verified; formula must be DETERMINISTIC +/- arithmetic after resolution: substituteAll first, then the roll's own data for `@item.level`/`@scaling.increase`; dedupe window in dispatch guards RSR re-render double-application).

Roll-data refs in formulas: `@item.level + @scaling.increase` = the cast slot level (clone keeps BASE level; upcast steps live in `flags.dnd5e.scaling`, exposed to roll data as a `Scaling` object where `@scaling` stringifies to increase+1 and `@scaling.increase` is the raw steps — source-verified at release-5.2.1, and chat-button re-rolls re-clone with the scaling flag so late heals resolve identically). `add-damage-part` resolves deterministic formulas to a concrete number BEFORE pushing (tooltip shows "5", not an @ref chain); dice formulas keep their @refs and resolve inside dnd5e. Preview surfaces have no roll data — `prettifyFormulaRefs` in `storage/effect-labels.js` maps known ref clusters to labels ("spell slot level").

Substitutions in string fields:
- `@dotted.path` → `actor.system.*` traversal.
- `{paramName}` → `subscription.parameters[name]`.
- `{calc:half-level-dice:<class>:d<faces>}` → `ceil(classLevels/2)d<faces>` (Sneak Attack scaling). The colon keeps the `{calc:...}` namespace disjoint from `{param}` names (`\w+` only).

Effects support an optional `if:` gate — a single match-entry (`trigger` / `condition` / `gate`) that must evaluate true for the effect to run. Used by Genie's Wrath table-variant to scale damage at warlock-6 / warlock-14 without splitting into separate rules. Engine code: `applyEffect` in `engine/effects.js` (imports `evaluate` from `match.js`).

## Adding a new rule

1. JSON → `scripts/rules/<rule-id>.json` — single-part (top-level `on`/`match`/`do`) or multi-part (`parts: [...]`, see schema section). Filename must equal `id`. Class-gated rules group automatically in the library browser; otherwise set `source.type` (or `source.group`) so the rule doesn't land in "General".
2. Add `"<rule-id>"` to `BUILT_IN_RULE_IDS` in `main.js`.
3. New matcher kind → extend `MATCHERS` in `engine/match.js`.
4. New effect kind → extend `APPLIERS` in `engine/effects.js`.
5. New hook → extend `CONTEXT_BUILDERS` in `engine/dispatch.js`.
6. New strings → `lang/en.json` under `HOOP_EFFECTS.*`.
7. `npm test` — `tests/rule-schema.test.js` auto-discovers the new JSON and validates it.

## dnd5e 5.x damage/attack pipeline

Hook order during a typical attack-to-damage use. **Arg shapes below were source-verified against the dnd5e `release-5.2.1` GitHub tag (2026-07)** — `attack.mjs`, `activity/mixin.mjs`, `dice/basic-roll.mjs`, `actor.mjs`. Non-V2 and `V2`-suffixed hook names both fire with identical args in 5.2.1.

- `dnd5e.preUseActivity(activity, usageConfig, dialogConfig, messageConfig)` — earliest; **async-safe**, before Midi's chain. Best place for opt-in popups; stash decision on `usageConfig` to thread through to roll-time.
- `dnd5e.postUseActivity(activity, usageConfig, results)` — fires after the activity's use completes (a cancelled usage dialog never reaches it). `results.message` is the created usage chat message — a ChatMessage document, or plain message-config data when creation was suppressed (read id via `results.message?.id ?? results.message?.data?._id`). Hoop's hook for on-activation rules (Hexblade's Curse applying its curse).
- **Targets at roll time**: the ONLY live source at attack/damage hook time is `game.user.targets` on the ROLLING client — target descriptors reach `flags.dnd5e.targets` only after message creation. Dispatch threads `ctx.targets` (normalized `{actor, token, actorUuid, tokenUuid, name}`) into the attack/damage builders; `preCalculateDamage` deliberately gets `targets: null` (defender side, often the GM client).
- `dnd5e.preRollAttack(config, dialog, message)` — `config.subject` = the AttackActivity. **The crit threshold lives at `config.rolls[0].options.criticalSuccess`** (seeded from `activity.criticalThreshold`) — NOT at `config.criticalThreshold`, which nothing reads (v0.2.x Improved Critical bug). `config.rolls[0].parts` is **undefined at this point** — `_buildAttackConfig` appends the standard parts after the hook, so parts you create+push here survive. `config.attackMode` (`oneHanded`/`twoHanded`/`offhand`/`thrown`) is available for versatile/two-handed detection (capability B6). **Advantage injection: set `rolls[0].options.advantage = true` (the BOOLEAN)** — `buildConfigure` fires the preRoll hooks FIRST, then `D20Roll.applyKeybindings` UNCONDITIONALLY recomputes `advantageMode` from `roll.options.advantage || config.advantage || keys`; writing `advantageMode` directly gets clobbered by that recompute.
- `dnd5e.rollAttack(rolls, data)` — post-d20, `data.subject` = activity. **dnd5e 5.2.x has NO clean post-target-resolution hook**; for hit/miss-aware rules use `globalThis.MidiQOL.Workflow.workflows.get(<uuid>)` and read `workflow.hitTargets` / `missedTargets`.
- `dnd5e.preRollDamage(config, dialog, message)` — fires once per activity-use even for multi-target; push bracket-flavor strings to `config.rolls[i].parts`.
- `dnd5e.postDamageRollConfiguration(rolls, config, dialog, message)` — fires in `BasicRoll.buildConfigure` with **built-but-unevaluated** Roll instances. The ONLY correct point for die manipulation: push Foundry `min`/`max` modifiers onto `roll.terms[].modifiers` (GWF `min3`, Elemental Adept `min2`). Damage type per roll at `roll.options.type` / `.types`.
- `dnd5e.rollDamage(rolls, data)` — fires **AFTER `DamageRoll.build()` has evaluated the rolls AND posted the chat message**. Mutating `rolls[].terms[].results[]` here is invisible (v0.2.x GWF bug), and `roll._recomputeTotal()` does not exist in Foundry. Use only for read-only observation.
- `dnd5e.preCalculateDamage(actor, damages, options)` — fires on the **DEFENDER** before resistance/immunity; `damages[]` = `{value, type, properties: Set}`; mutate `value` for flat reduction (Heavy Armor Master), `type` for resistance bypass. Midi calls this path synchronously — handlers must not return a Promise.
- `dnd5e.preApplyDamage(actor, amount, updates, options)` — last chance before HP change.
- `dnd5e.preCombatRecovery(combatant, periods)` — fires on rest; `periods` is `["turn"|"short"|"long"|"day"]`.

Weapon-mastery property codes (2024 PHB; data-present but **NOT automated** in 5.2.x — modules must implement): `gra` Graze · `cle` Cleave · `nik` Nick · `psh` Push · `sap` Sap · `slw` Slow · `top` Topple · `vex` Vex. Detect via `weapon.system.properties.includes(code)`. Ranged weapons: `weapon.system.type.value ∈ {simpleR, martialR}`.

Additional v0.4 source-verified facts (release-5.2.1 tag):

- **Weapon mastery data**: the weapon's mastery property is `weapon.system.mastery` (StringField, e.g. `"vex"`); the CHARACTER's trained masteries live at `system.traits.weaponProf.mastery.value` — a Set of BASE-ITEM identifiers (`"shortbow"`), matched against `weapon.system.type.baseItem` (mirrors the `weapon.masteryOptions` getter). `.bonus` holds extra mastery PROPERTY names (Tactical-Master-style) and is deliberately NOT consulted by `actorHasWeaponMastery` — OR-ing it in would over-grant. Damage-roll options do NOT carry mastery; attack-roll options carry the last-used choice.
- **2024 SRD spell effects**: Hunter's Mark ships a target ActiveEffect with `statuses: ["marked"]`; Hex ships six (one per ability) each with `statuses: ["cursed"]`. dnd5e's chat-card apply-effect flow HARD-REQUIRES ownership or GM (client-side check, no system socket relay) — in production Midi-QOL relays the application. Read surface: `actor.statuses` (Set of slugs). Core dnd5e does NOT translate statuses into roll advantage — that's Midi's job.
- **Damage-application properties round-trip**: both dnd5e apply paths (`applyChatCardDamage`, the GM `damage-application` element) rebuild `damages[]` from the message's rolls with `properties: new Set(roll.options.properties ?? [])`, and `aggregateDamageRolls(..., {respectProperties: true})` keeps differently-tagged rolls separate — the Elemental Adept bypass marker rides this. `calculateDamage`'s `options.ignore.resistance` accepts `true` or a `Set<damageType>` (native bypass mechanism); options carry NO source reference (no actor/activity/message), which is why the bypass needs the marker protocol instead of a defender-side subscription lookup.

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
| Rule library | World setting `luxurious-hoops.library` | GM |
| Actor subscriptions (linked) | `actor.flags.luxurious-hoops.subscriptions` | GM or owner |
| Actor subscriptions (unlinked) | `token.delta.flags.luxurious-hoops.subscriptions` | GM |
| Item subscriptions | `item.flags.luxurious-hoops.subscriptions` | GM or owner |
| Cooldown state | `actor.flags.luxurious-hoops.cooldowns` | Engine (rolling client, serialized queue) |
| Target marks (attacker-side) | `actor.flags.luxurious-hoops.marks` | Engine (rolling client, serialized queue) |

```js
// Subscription shape
{ subscriptionId, ruleId, parameters: {...}, enabled: true, owner: "actor:<id>", createdAt }

// Cooldown state shape
{ [subscriptionId]: { [cooldownKey]: { messageId, consumedAt } } }

// Mark state shape (attacker-side — see engine/marks.js header for the
// full rationale: permission envelope, uuid-based target identity
// [INVERSE of the cooldown prototype-pinning], lazy snapshot expiry)
{ [subscriptionId]: { [markKey]: [ { targetTokenUuid, targetActorUuid,
  appliedAt, combat: null|{combatId, markerCombatantId, appliedRound,
  expiryRound}, expiry } ] } }
```

**Flag writes**: every cooldown/mark write goes through `enqueueFlagMutation(actor, flagKey, mutateFn)` in `dispatch.js` — a per-actor-per-flag promise queue serializing whole read-modify-write cycles on top of `replaceModuleFlag` (the unset-then-set deep-merge workaround). Vex clears a mark at preRollAttack and re-sets it at preRollDamage sub-second apart; unserialized, the second cycle reads between the first's unset and set and silently drops it. Any new write path MUST use the queue.

## Scene-control button

Group `luxurious-hoops`, tool `luxurious-hoops-open`, icon `fa-solid fa-khanda` (v1 polish = custom sword-with-star SVG asset). Both `onClick` and `onChange` fire `openOverview()`, which reuses an open OverviewApp via `foundry.applications.instances` lookup before creating one.

## Current state

- ✅ Slice 1: skeleton + boot logging
- ✅ Slice 2: engine core (5 pure-logic modules + dispatch skeleton)
- ✅ Slice 3: 3 phase-1 rules wired (improved-critical, genies-wrath, great-weapon-fighting)
- ✅ Slice 4: scene control + OverviewApp + SubscribeApp + storage helpers
- ✅ Slice 5a: observability — chat card on rule fire, per-subscription preview, live cooldown indicator (v0.2.0)
- ✅ Slice 5b: unlinked-token cooldown normalization + `_updatePosition` try/catch (v0.2.1, see tripwires 6 + 7)
- ✅ Slice 5b': `setFlag` deep-merge fix via `writeCooldownState` helper that does `unsetFlag` + `setFlag` (v0.2.2, the actual root cause of "Reset cooldowns doesn't do anything")
- ✅ Slice 5b'': `add-damage-part` push-shape fix — dnd5e 5.x `rolls[].parts` are STRINGS with bracket-flavor type annotation (`<formula>[<type>]`), not `{formula, type, source}` objects. v0.2.0–v0.2.2 pushed objects which dnd5e stringified to `"[object Object]"`, crashing Foundry's PEG roll parser and aborting the weapon damage roll entirely. v0.2.3 pushes bracket-flavored strings (multi-term formulas wrap in parens so flavor binds the whole expression). See tripwire 8.
- ✅ v0.3.0 phase 1 — engine correctness fixes, source-verified against dnd5e release-5.2.1: `crit-threshold` now writes `rolls[0].options.criticalSuccess` (v0.2.x wrote a field nothing reads — Improved Critical silently dead); `dice-floor` moved to `dnd5e.postDamageRollConfiguration` min-modifier injection (`dnd5e.rollDamage` fires after the chat message posts — post-hoc mutation was invisible); turn advance resets `once-per-turn` for ALL combatants (RAW: rogue Sneak Attacks again on an opportunity attack) and round advance resets `once-per-round`; `mutex`/`targetScope` phantom fields removed.
- ✅ v0.3.0 phase 2 — engine primitives: `engine/actor-lookups.js` (class/subclass/ranged/heavy-armor, identifier-or-name matching); `{calc:half-level-dice}` substitution; matchers `actor-has-subclass` / `item-name-includes` / `weapon-ranged` / `wearing-heavy-armor` / `any-of`; appliers `add-attack-bonus` / `subtract-damage`; `dnd5e.preCalculateDamage` context builder (defender-side, sync-only).
- ✅ v0.3.0 phase 3 — six tier-1 rules, 2024 PHB text: superior-critical, sneak-attack (advantage detection deferred — documented MVP caveat), archery-fighting-style, agonizing-blast (parameterized chosen cantrip), heavy-armor-master (PB reduction; double-application caveat vs SRD-feat AEs), elemental-adept (floor half; resistance bypass → v0.4).
- ✅ v0.3.0 phase 4 — presentation surfaces: `ui/subscription-status.js` (pure shared model) + character-sheet tab (P6, `renderCharacterActorSheet` injection) + combat-tracker cooldown badges (P5, `renderCombatTracker`); `openOverview(actorId)` pre-scoping.
- ✅ v0.4.0 phase 1 — multi-part rule schema: `parts: [{on, match, do}]` (exactly-one-of with legacy shape), `ruleParts()` accessor (no load-time mutation), `indexByHook → [{ruleId, partIndex}]`, all-parts cooldown scan in effect-preview.
- ✅ v0.4.0 phase 2 — attacker-side mark store (`engine/marks.js`): snapshot-based LAZY expiry (no counters — cross-client double-decrement race), uuid-based target identity (inverse of cooldown prototype-pinning), serialized per-actor flag queue (`enqueueFlagMutation` — Vex's clear-then-set within one attack interleaves without it), idempotent combat-advance prune, Overview reset wipes marks too.
- ✅ v0.4.0 phase 3 — matchers `target-has-status` / `self-has-mark-on-target` / `target-missing-hp` / `weapon-has-mastery`; appliers `mark-target` / `consume-mark` / `set-advantage` (BOOLEAN injection point, source-verified) ; renderers; fixed untyped `add-damage-part` rendering "undefined" in previews/cards (hit Sneak Attack since v0.3).
- ✅ v0.4.0 phase 4 — `ctx.targets` threading (normalizeTargets from `game.user.targets`), combat snapshot + markState in base ctx, `dnd5e.postUseActivity` builder (signature source-verified), per-target status/hp probes in `runRule.eval` logs.
- ✅ v0.4.0 phase 5 — five rules: hunters-mark, hex (native-status readers), hexblades-curse (3 parts, legacy XGE), vex-mastery (2 parts), colossus-slayer.
- ✅ v0.4.0 phase 6 — Elemental Adept resistance bypass: `bypass-resistance` marker into roll `options.properties` (message round-trip source-verified) + ambient defender-side `preCalculateDamage` handler → `options.ignore.resistance`. Hoop's FIRST subscription-less handler.
- ✅ v0.4.0 phase 7 — P8 library browser in-place: pure `ui/library-view.js` view-model (derived grouping, party eligibility, filter) + Overview library panel rework (search, groups, richer cards, Subscribe-via-actor-picker).
- ✅ v0.4.1 — first-live-feedback fixes + rename: module id `hoop-effects` → `luxurious-hoops`; `Roll.validate` guard on damage/attack part pushes (a rejected part is skipped+warned instead of aborting the whole roll — the v0.2.x failure mode can no longer come from us); chat-card dedupe window (Ready Set Roll re-triggers the damage build on every message render — chat log AND notification toast — which double-posted cards); sign-aware damage-part rendering (CHA mod −1 rendered "+-1").
- ✅ v0.4.2 — GitHub manifest-URL distribution (releases carry `module.zip` + `module.json`; friend installs/updates via the manifest URL) + README.
- ✅ v0.5.0 — **casters slice** (party: Spellfire sorcerer + Life cleric). Healing pipeline: heal rolls confirmed riding preRollDamage/postDamageRollConfiguration (HealActivity → rollDamage at the tag); trigger `heal-roll`, conditions `self-has-effect-named` / `attack-classification` / `target-other-than-self`; appliers `heal-actor` (deterministic self-heal via applyDamage, RSR-dedupe window) + `dice-floor maximize`; slot-level formulas via `@item.level + @scaling.increase`; `add-damage-part` pushes resolved numbers when deterministic; library-view any-of recursion (grouping + eligibility see through alias combinators). Four rules: **disciple-of-life**, **blessed-healer**, **supreme-healing** (Life Domain 3/6/17, identifier aliases life|life-domain|Life Domain), **innate-sorcery-advantage** (sorcerer core — dnd5e's own AE covers the +1 DC; its Foundry Note says advantage is NOT automated, this rule fills exactly that gap). **Spellfire Sorcery itself deferred** — see Deferred feature requests.
- ⏳ deferred → v0.6 (renumbered when v0.5 became the casters slice): Sap / Slow / Topple / Push / Graze (enemy-side rolls, target AEs, saves, miss detection — need the socketlib/Midi-workflow slice), Hexblade's Curse heal-on-kill (death detection), per-target fan-out (B9), resource pools (B8), pre/post-roll choice modals (B11/B5), Graze + Overchannel (B10 Midi workflow read + socketlib popup), Spellfire Burst (needs B8+B11 plus sorcery-point spend detection — see Deferred feature requests).
- 📋 Roadmap: `docs/2026-05-14-effects-and-presentation-roadmap.md` — tier 1/2/3 capability map + presentation surface inventory + v0.3 → v1.0 build order

275 unit tests passing (`npm test`). Current build: v0.5.0 (GitHub release `v0.5.0`, installed via manifest URL). First live feedback arrived on v0.4.0 — see tripwire 13; the v0.3.0 and v0.4.0 checklists below still need their systematic pass, plus the v0.4.1 regression items and the v0.5.0 checklist.

### v0.4.1 regression items (first-live-feedback fixes)

- [ ] **Damage roll survives rule fire**: Genie's Wrath fires AND the weapon/spell damage total posts. If damage still vanishes, check the console: a `luxurious-hoops | effect.damage-part-rejected` warn means our part was refused by the parser (report the logged part string); NO such warn + a PEG SyntaxError means the broken part comes from item data or another module, not us (tripwire 13).
- [ ] **Single card per fire**: one Genie's Wrath card per attack under Ready Set Roll (was two — `postFiredCard.deduped` log confirms suppression).
- [ ] **Negative modifiers render correctly**: a negative CHA/CON tier shows "-1 fire damage", not "+-1".

## Open tripwires (verify in live Foundry before assuming)

1. **`CONTEXT_BUILDERS` hook-arg shapes — largely RESOLVED (v0.3, source-read).** `preRollAttack` / `preRollDamage` / `postDamageRollConfiguration` / `preCalculateDamage` / `rollAttack` signatures and `config.subject`/`rolls[].options` shapes were verified against the dnd5e `release-5.2.1` GitHub tag, not live logs. Still live-only: does lowering `rolls[0].options.criticalSuccess` actually render a crit at 18–19 (D20Roll internals not read end-to-end); do injected `min` modifiers show in the chat tooltip; does the `renderCharacterActorSheet` markup match the injection assumptions. Watch `runRule.eval` as before.
2. **`dnd5e.preUseActivity` async-awaitability** unverified. Overchannel popup design depends on it. If false → descope Overchannel to passive auto-maximize for MVP and reschedule popup to phase 1.5.
3. **Hook registration order vs Midi**: documented above — phase-1 rules don't care; revisit if a future rule needs first-mutation position.
4. **GWF gates `two` property only**. Versatile-wielded-2H doesn't trigger; needs activity-context choice tracking (deferred to v0.5).
5. **`:has()` CSS selector** in `styles/hoop-effects.css` for GM two-column layout. Should work in V13 Electron Chromium; if single-column GM view ever shows up, swap to a body-class set in `_prepareContext`.
6. **Unlinked-token cooldown state — v0.2.0 bug, v0.2.1 partial fix, v0.2.2 actual fix.** Two compounding bugs here, only the second is the real one:
   - **(a) Actor-instance mismatch** (v0.2.0): dnd5e activity hooks pass `activity.actor` which for an unlinked token is the SYNTHESIZED actor; `tokenActor.setFlag` writes to a TokenDelta layered on the prototype. The overview's "Reset" button uses `game.actors.get(id)` (prototype). Different stores. v0.2.1's `resolveCooldownActor` in `engine/dispatch.js` pins ALL cooldown read/write to the prototype. Trade-off: unlinked tokens of the same prototype share cooldowns.
   - **(b) `setFlag` deep-merge default** (the REAL root cause, v0.2.2): Foundry's `Document#update` (and therefore `setFlag`) deep-merges object values by default. `setFlag("hoop-effects", "cooldowns", {})` does NOT replace the existing cooldowns map — the empty source merges nothing into the existing entries and leaves them untouched. The "Reset" button's setFlag committed cleanly with no errors, returned a resolved promise, but the state was never actually changed. Per-turn reset (`resetActorCooldowns`) had the same bug: writing a state with missing keys doesn't delete those keys, deep-merge preserves them. v0.2.2's `writeCooldownState` helper unsetFlags first (which uses `-=cooldowns` internally to delete), then setFlags the new value if non-empty. Two awaits per write, but correct. See workspace CLAUDE.md "**`setFlag` with an object value DOES NOT replace — it deep-merges**" for the platform-level pattern.
   **Diagnostic logs to watch:** `cooldown.consume.committed.stateAfter`, `cooldown.cleared-all.actuallyCleared`, `cooldown.reset.stateAfter` — these re-read the flag after the write and report what's actually persisted. If `actuallyCleared` is `false` or `stateAfter` doesn't match the intent, deep-merge has re-regressed (someone added a path that bypasses `writeCooldownState`).
7. **`_updatePosition` first-render crash needs a try/catch, not just an `if (!this.element)` guard.** V13 build 351's super `_updatePosition` reads a content DESCENDANT (`.window-content` / part body) that isn't attached yet during the scene-control launch path's first render. The cheap guard in `Laps/CLAUDE.md` ("Pair `height: 'auto'` with a defensive override") is necessary but not sufficient — `this.element` itself is truthy at that point, the null target is a child. v0.2.1's pattern: `try { return super._updatePosition(position); } catch (e) { warn(...); return position ?? this.position; }`. Suppression is safe because setPosition fires again after the content attaches; the user-facing window snaps to position on the second pass.
8. **`dnd5e.postUseActivity` under Midi is unverified live.** The signature `(activity, usageConfig, results)` and `results.message` are source-verified at the tag, but whether the hook fires normally through Midi's MIXED wrapper (and whether `results.message` carries an id there) is live-only. Hexblade's Curse part 1 no-fires if wrong — `dispatchHook.fire` for postUseActivity is the log to watch.
9. **`set-advantage` under Midi fast-forward is unverified live.** Setting `rolls[0].options.advantage = true` at preRollAttack is the source-verified core injection point, but Midi computes its own advantage and fast-forwards dialogs. If Vex advantage doesn't stick under Midi, the fallback lever is ALSO setting `config.advantage = true` (same recompute chain) — and check `midi-qol.RollComplete` ordering.
10. **Hunter's Mark / Hex depend on the status actually landing on the target.** dnd5e's apply-effect flow requires ownership/GM; production relies on Midi relaying it. If these rules "mysteriously never match", read the per-target probes in `runRule.eval` (`contextProbe.targets[].statuses`) — an empty statuses array means the spell's effect was never applied to the target (player workflow or Midi effect-application settings), not an engine bug.
11. **Mark-expiry edges under GM combat-tracker surgery.** Liveness reads the CURRENT turn order, so initiative reorders self-correct. But a GM REWINDING the round/turn can resurrect an expired-but-unpruned mark (round drops back below expiryRound → live again), while an already-pruned mark stays gone — asymmetric by design (prune is destructive hygiene; lazy check is the correctness mechanism). Don't chase phantom "mark came back" reports without checking for a tracker rewind.
12. **EA resistance-bypass is verified for dnd5e's OWN damage-application paths only.** Midi's auto-apply builds its damage details in its workflow; whether `damages[].properties` still carries the marker there is live-only. Diagnostic: `ambient.resistance-bypass` log on the applying client — if it never fires under Midi auto-apply but fires via the chat-card apply button, Midi's path drops properties and the bypass needs a Midi-specific adapter (v0.5).
13. **Ready Set Roll (ready-set-roll-5e) is live in the user's test world — an environment this module never assumed** (production planning assumed Midi-QOL). Facts from the first live pass (v0.4.0): RSR auto-rolls attack+damage by calling the normal `activity.rollAttack/rollDamage` with `{configure:false}` during MESSAGE RENDERING — and a message renders more than once (chat log + notification toast), so the entire preRollDamage pipeline fires per render. Consequences: (a) cards double-post without the v0.4.1 dedupe window; (b) cooldown messageId reroll-semantics correctly prevent double consumption; (c) any parser-invalid damage part kills RSR's damage injection silently (no damage shown at all). A live PEG SyntaxError (`... but "[" found`) was observed with the "[" at OPERAND-start position — the `[object Object]` signature, NOT the mid-term flavor position `6[fire]` would produce; our pushes are string-typed and unit-locked, so the prime suspect is item data or another module (luxurious-summons stat blocks are documented to carry roll-breaking refs). The v0.4.1 `Roll.validate` guard settles attribution: if a damage roll dies with a parser error and no `effect.damage-part-rejected` warn preceded it, the bad part is NOT ours. Also unverified: RSR's `chat.js _injectAttackRoll` crashed on `getAssociatedActor()` returning undefined — origin unclear (possibly a summon token message), watch whether it correlates with our cards.
14. **dnd5e 5.x `rolls[].parts` are STRINGS, not objects.** The `dnd5e.preRollDamage` hook config has `rolls[i].parts: string[]`. Each entry is a Foundry Roll formula like `"1d8"` or `"@mod"`, and the damage TYPE is encoded inline as bracket-flavor: `"1d6[fire]"`, `"@abilities.cha.mod[radiant]"` (per the dnd5e wiki Active-Effect-Guide examples — same format as `system.bonuses.mwak.damage`). dnd5e's `DamageRoll.buildConfigure` maps over `parts` and calls `new DamageRoll(formula)` per entry. **Pushing an object into `parts` is fatal** — dnd5e doesn't extract `.formula` from it; it stringifies via template/coercion and gets `"[object Object]"`, which fails Foundry's PEG roll parser on the leading `"["` and silently aborts the entire activity's damage flow (no roll output, no chat message, no error chain visible to the user). v0.2.0–v0.2.2 had this bug — every fire of Genie's Wrath was killing the weapon damage roll, but the rule's gate-passing log + chat-card emission still ran, masking the real failure. **For multi-term formulas, wrap in parens** so flavor applies to the whole expression: `1d6 + 2[fire]` flavors only `2`; `(1d6 + 2)[fire]` flavors the sum. v0.2.3 in `engine/effects.js add-damage-part` does the wrap conditionally on `/[+\-*/\s]/`.
15. **Healing pipeline (v0.5) — source-verified core, live-only edges.** Verified at release-5.2.1: HealActivity delegates to `rollDamage` (heal rolls fire `dnd5e.preRollDamage`/`postDamageRollConfiguration` with `config.subject` = the HealActivity), heal parts carry `options.type: "healing"`, `Actor#applyDamage([{value,type:"healing"}])` negates and clamps to missing HP, and chat-button re-rolls re-clone the item WITH `flags.dnd5e.scaling` (slot-level formulas resolve identically on late heals). Live-only: (a) whether RSR auto-rolls heal activities on message render the way it does damage — Blessed Healer's `heal.self.deduped` log is the watch signal, and a doubled self-heal means the 3s window needs the messageId treatment instead; (b) whether Midi wraps the heal path in a way that suppresses the native hooks; (c) whether the Innate Sorcery usage actually lands its AE on the actor in the friend's world (DDB-imported feature versions may differ from SRD — `self-has-effect-named` probes are logged per eval); (d) `dice-floor maximize` on healing rolls shows `minN` modifiers in the tooltip like the GWF path does.
16. **`heal-actor` formulas must stay deterministic.** The amount is computed at match time via `evaluateSimpleSum` (plain +/- arithmetic after two substitution passes) because `applyDamage` needs a number and a hidden die roll would be silent table-noise. A dice formula in a `heal-actor` rule is a authoring error — it warns `effect.heal-actor-skipped` and does nothing. If a future rule needs rolled self-healing, that's a new applier with a visible Roll, not a loosening of this one.

## Verification (boot log)

Post-install F12 console should show, in order:
```
luxurious-hoops | module load    { time }
luxurious-hoops | init           { foundryVersion: "13.351", systemId: "dnd5e", systemVersion: "5.2.1" }
luxurious-hoops | setup          { midiActive: true, socketlibActive: true, daeActive: true }
luxurious-hoops | ready          { user, isGM }
luxurious-hoops | rule-loader.disk-loaded   { count: 18, ids: [...] }
luxurious-hoops | dispatch.install          { ruleCount: 18, hooks: ["dnd5e.preRollAttack","dnd5e.preRollDamage","dnd5e.postDamageRollConfiguration","dnd5e.preCalculateDamage","dnd5e.postUseActivity"] }
```

(The ambient resistance-bypass handler registers on `dnd5e.preCalculateDamage` regardless of the hook index — it logs only when a marker is present.)

For each rule: fire its trigger and confirm `runRule.eval { matched: true }` in the log. All-`false` = wrong context-builder.

### v0.3.0 live checklist (first full live pass — v0.2.x was never verified live)

- [ ] **Improved/Superior Critical**: Champion attack crits on 19 (or 18 at Champion 15 with both subscribed); log shows `crit-threshold-set`.
- [ ] **GWF**: two-handed weapon damage tooltip shows `min3` applied (no 1s/2s on damage dice); the damage message itself posts normally.
- [ ] **Sneak Attack**: finesse/ranged hit → `+ceil(level/2)d6` untyped part; second hit same turn gated; resets on ANY combatant's turn change (check a non-active combatant's flag).
- [ ] **Archery**: ranged attack formula contains `+ 2`; melee attack doesn't.
- [ ] **Agonizing Blast**: the configured cantrip gets `+CHA mod` damage; other cantrips don't fire.
- [ ] **Heavy Armor Master**: B/P/S damage applied to a heavy-armored subscriber reduced by PB (`damage-reduced` card); confirm the actor does NOT also carry an SRD-feat damage-modification Active Effect (double reduction).
- [ ] **Elemental Adept (fire)**: fire spell damage dice `min2` in tooltip; cold spell from the same caster untouched.
- [ ] **Genie's Wrath regression**: still fires once/turn, weapon damage roll intact (tripwire 8 watch).
- [ ] **Cooldowns**: `stateAfter` logs match intent (tripwire 6 deep-merge watch); Reset button clears.
- [ ] **Sheet tab**: appears on the PC sheet, survives re-render, toggle works, Manage opens the Overview scoped to the actor.
- [ ] **Tracker badges**: dots per subscribed combatant, flip red on consume / green on turn reset without manual refresh, click opens Overview.
- [ ] All of the above with **Midi-QOL active**.

### v0.4.0 additions checklist (target-state family + library browser)

- [ ] **Boot**: `rule-loader.disk-loaded { count: 18 }` (14 at the v0.4.0 tag; 18 since v0.5.0); `dispatch.install` hooks include `dnd5e.postUseActivity`; no SyntaxError.
- [ ] **Hunter's Mark**: cast, apply the Marked effect to the target (chat card / Midi); attack WITH THE TARGET TARGETED → `+1d6 force` part + card. Vs an unmarked target: `runRule.eval` shows `matched: false` with the target probe listing its statuses (empty statuses = effect never landed — tripwire 10, not an engine bug).
- [ ] **Hex**: same shape, `cursed` status, `+1d6 necrotic`.
- [ ] **Hexblade's Curse**: use the feature while targeting a creature → `marks.apply.committed` shows the entry, once-per-short-rest consumed; attacks vs the cursed target → `crit-threshold-set 19` (and an actual crit on a 19) + `+PB` damage part; re-use before rest → gated; short rest → available again. (Tripwire 8: if part 1 never fires, watch `dispatchHook.fire` for postUseActivity.)
- [ ] **Vex**: hit with a Vex-mastery weapon (mastery trained on the sheet) → mark committed; NEXT attack vs that creature (targeted) → advantage pre-selected in the roll dialog + "Advantage on this attack" card + mark consumed; no advantage vs a different target; expired after your following turn ends. (Tripwire 9 if advantage doesn't stick under Midi.)
- [ ] **Colossus Slayer**: full-HP target → no fire (probe shows `hp.value === hp.max`); wounded target → `+1d8` once; second wounded hit same turn → gated; next turn → fires again.
- [ ] **Elemental Adept bypass**: fire spell vs a fire-RESISTANT NPC → applied damage NOT halved, `ambient.resistance-bypass { types: ["fire"] }` on the applying client; an unsubscribed caster's fire spell still halves. Verify under BOTH the dnd5e chat-card apply button AND Midi auto-apply (tripwire 12).
- [ ] **Marks hygiene**: `marks.pruned` fires on turn changes for actors holding marks; Overview "Reset cooldowns" clears marks too (`cooldown.cleared-all` shows `marksAfter: {}`).
- [ ] **Library browser**: search filters live without losing input focus; groups render classes-first (Fighter/Ranger/Rogue/Warlock, then Weapon Mastery/Spell Riders/Feats); "Only party-eligible" hides rules no party character qualifies for; Subscribe ▾ per card → actor picker → parameterized rules open SubscribeApp, parameterless subscribe directly; the subscription lands on the chosen actor.
- [ ] **Library browser rendering details** (first use of these patterns): the `<details>` subscribe pickers open/close inside the ApplicationV2 dialog; only one picker open at a time (accordion via `name` attr — degrades to independent toggles on older Chromium); the ✓ confirm click resolves through the nested markup (`[data-action]` deepest nesting so far); description line-clamp + eligibility chips look sane at the dialog's 720px width (widen `position.width` if cramped); shared two-pane scroll still acceptable with the taller cards.
- [ ] All of the above with **Midi-QOL active**.

### v0.5.0 casters-slice checklist (Life cleric + sorcerer)

- [ ] **Boot**: `rule-loader.disk-loaded { count: 18 }`, no SyntaxError; the four new rules appear in the library browser — the three Life rules grouped under **Cleric**, Innate Sorcery under **Sorcerer** (a "Class Features" placement means the any-of recursion regressed).
- [ ] **Disciple of Life**: Life cleric casts Cure Wounds at level 1 → healing roll total includes +3, chat tooltip shows a discrete `3` part, Hoop card reads "+3 healing"; upcast at 3rd → +5. Sheet's own Disciple of Life feature activity NOT used simultaneously (double-dip warning is in the rule description).
- [ ] **Blessed Healer**: target another creature, cast Cure Wounds at 2nd → cleric regains 4 HP (`heal.self.applied` log, HP visibly rises); heal with NO target → deliberately silent; heal targeting only yourself → silent; under RSR watch for `heal.self.deduped` on the re-render (HP must rise ONCE).
- [ ] **Supreme Healing** (cleric 17+): healing roll tooltip shows every die at max (`min8` style modifiers); a damage spell from the same cleric is untouched.
- [ ] **Innate Sorcery advantage**: activate Innate Sorcery (AE lands on the sorcerer), roll a spell attack → advantage pre-selected + card; weapon attack while active → NO advantage; spell attack after removing the effect → normal. Under RSR/Midi fast-forward confirm the advantage actually sticks (tripwire 9's lever applies here too).
- [ ] **Heal pipeline sanity**: a WEAPON damage roll still never fires the heal rules (`heal-roll` rejects), and Cure Wounds does NOT fire attack/damage rules (attackResult null path) — check `runRule.eval` on both.
- [ ] All of the above with **Midi-QOL active**.

## v0 → v0.5 → v1 polish ladder

- **v0 (current)**: functional + ugly. `fa-khanda` placeholder icon. Debug-grade overview UI. No live verification yet.
- **v0.5**: custom sword-with-star SVG icon. Subscribe sub-dialog polish (parameter validation, type-specific inputs). Cooldown indicator on subscription rows. Per-subscription trigger log (last N fires with timestamps).
- **v1**: per-actor sidebar widget for in-combat status. Library categories / search. Compendium-importable rule packs. Custom rule authoring UI (phase-3 goal).

## Deferred feature requests (user-noted, not yet scoped)

- **Spellfire Sorcery (the user's own subclass — Heroes of Faerûn 2025).** Researched 2026-08: the signature feature **Spellfire Burst** triggers whenever the sorcerer SPENDS SORCERY POINTS (Magic action / Bonus Action), then offers a CHOICE — Bolstering Flames (1d4+CHA temp HP to self or a creature within 30 ft; +sorcerer level at 14) or Radiant Fire (1d4 fire/radiant to a creature within 30 ft; 1d8 at 14). Not implementable on the current engine: needs (1) sorcery-point spend detection (a resource write, not an activity hook — likely `updateItem` on the Font of Magic feature's uses), (2) the B11 choice modal, (3) cross-actor temp-HP application (target's owner or GM relay — permission surface). Slot it with the v0.6 modal/relay infrastructure. Until then the sorcerer's engine value is **innate-sorcery-advantage** + **elemental-adept**. Level 6 (Spellfire Spells + counterspell point-refund) and 18 (Crown of Spellfire) are reactive/AE territory, out of engine scope.
- **Scorching Ray multi-ray rework.** Foundry's dnd5e represents Scorching Ray as a single consolidated damage roll (e.g. 6d6 fire at base = 3 rays × 2d6 summed) rather than N independent attack+damage cycles. User wants a Hoop Effect rule that intercepts certain spell activities and spawns N separate attack rolls. Requires a new effect kind (`multi-attack-spawn` or similar) that re-executes the activity N times — basically a custom activity executor. Substantial scope. Genie's Wrath's once-per-turn cooldown handles the multi-hit case correctly once the rays roll independently.
