# Hoop Effects — effects & presentation roadmap

**Status:** draft 2026-05-14 · author: Claude (Opus 4.7) · audience: future-me + Joakim

## 0. Reframing the question — push back before catalogueing

The natural shape of "map all the effects to implement" is a class-by-class list of D&D 2024 features. That shape is wrong. Three reasons:

1. **It conflates breadth with capability.** Listing "Hexblade's Curse / Hunter's Mark / Hex / Divine Smite / Bless / Bane" tells you nothing about which fit the current engine and which need new infrastructure. The first three are mechanically the same shape (passive on-hit rider with target-bound state); the next two need a save-injection primitive Hoop doesn't have; the last two need pre-cast popups and a resource-pool primitive.
2. **It loses the Midi-substitution thesis.** Hoop's stated long-term goal is to subsume Midi-QOL flag-based damage modifiers behind a unified authoring UI. The competition isn't *dnd5e built-ins*, it's *Midi+DAE flag soup*. The right question is "which capability classes does Hoop need before its UX is meaningfully better than `flags.midi-qol.optional.*`?", not "how many features can we port?".
3. **It hides the real moat.** Midi gets you breadth; what Midi doesn't get you is **discoverability + preview + a human-readable fired chat card**. The breadth doesn't matter if eight well-presented rules look more legible to a player than fifty Midi flags.

**So this document organises by engine capability tier first, then enumerates effects per tier, then proposes the UI surfaces that make each tier feel finished.** The catalogue is in service of the capability map, not the other way around.

---

## 1. The current engine surface (honest baseline)

This is what ships in `0.2.0`. Anything beyond it is engine work, not just a JSON rule.

| Surface | Inventory | File |
| --- | --- | --- |
| Hooks dispatched | `dnd5e.preRollAttack`, `dnd5e.preRollDamage`, `dnd5e.rollDamage` | `engine/dispatch.js` |
| Triggers | `attack-hit`, `attack-miss`, `weapon-attack-roll`, `spell-cast` | `engine/match.js` |
| Conditions | `actor-has-class`, `weapon-property` | `engine/match.js` |
| Gates | `cooldown-available` | `engine/match.js` |
| Appliers | `consume-cooldown`, `add-damage-part`, `dice-floor`, `crit-threshold` | `engine/effects.js` |
| Cooldown reset listeners | `updateCombat` (turn), `dnd5e.preCombatRecovery` (rest/long/day) | `engine/dispatch.js` |
| Storage | actor flags (linked), token delta (unlinked), item flags | `storage/subscriptions.js` |
| UI | scene-control · OverviewApp (library + subscriptions) · SubscribeApp (params) · chat card on fire | `ui/*` |

That's an extremely thin slice. The three shipped rules don't even exercise it fully — none of them touch unlinked tokens, none of them touch the `weapon-attack-roll` trigger (it's defined but unused), none of them touch parameter types beyond `enum`.

**Implication:** every "tier 1" rule below either re-uses this surface or extends it by ~1 matcher/applier. Every "tier 2" rule needs a new primitive. Every "tier 3" rule needs an architecture decision.

---

## 2. Capability tiers

A "capability" is a primitive the engine needs to support a class of effects. The tier index correlates loosely with lift, not with rule complexity.

### Tier 1 — fits current engine, JSON-only (or matcher/applier extension ≤ ½ day)

| Capability | What it unlocks | Engine cost |
| --- | --- | --- |
| **A1. Attack-side numeric mutator** | `+N to attack` / `–N to attack` riders | Already exists (re-use `crit-threshold`-shape applier as template; need `add-attack-bonus` applier) |
| **A2. Class-level + ability-mod gating** (already shipped) | Most subclass-level riders | Done |
| **A3. Cooldown gating** (already shipped) | Once/turn, once/short-rest, once/long-rest | Done |
| **A4. Item-property gating** (already shipped) | "Has property X" filter on weapons | Done — extend to `item-name-includes`, `item-tag`, `item-rarity` for magic-item-bound rules |
| **A5. Ability/spell trigger gating** | "Cast a spell of level ≥ N" already exists; needs `spell-school` + `spell-tag` matchers | 1 condition each |
| **A6. Substitution from activity context** | `{spellLevel}` / `{damageType}` substitution alongside `@path` and `{paramName}` | 1 substitution source in `parameters.js` |
| **A7. Add-damage-part with d-die formula** (already shipped) | All "+Xd6 fire" riders | Done |
| **A8. Per-rule "rule-was-consumed" indicator** | (already a ledger entry) | Done (effect-labels.js) |

**Tier 1 unlocks at minimum:**

- Superior Critical (Champion 15) — re-use `crit-threshold` with `value: 18`, new matcher `actor-has-class warlock → champion` (rename to `actor-has-subclass`). Effectively a JSON edit.
- Hexblade's Curse — `add-damage-part` PB, plus `crit-threshold: 19` while target is cursed. Currently can't read "is this target the cursed target" without a target-state matcher (see B1 below). **Without that matcher, Hexblade's Curse is tier 2.** Honest fix: ship a target-agnostic variant first that consumes a charge each hit, treat target selection as out-of-scope.
- Hunter's Mark — same shape as Hexblade's Curse — same target-state gap.
- Sneak Attack — `add-damage-part Nd6 piercing`, gates: `attack-hit`, `weapon-property finesse OR ranged`, `cooldown once-per-turn`, ability gate `actor-has-class rogue`. Needs N-from-level lookup; introduce a small `@actor.classLevelDice` formula primitive or hardcode the substitution table.
- Dueling Fighting Style — `+2 damage`, gate: `weapon-property versatile OR not-two-handed` AND `not wielding off-hand weapon`. Off-hand wield state is **not in the current ctx** — that's a tier 2 gap (B6 below).
- Sharpshooter (passive) — ignore long-range disadvantage, ignore half/three-quarters cover. Cover state isn't in `ctx` either — tier 2 gap.
- Archery Fighting Style — `+2 to attack` with ranged weapons. JSON-only once **A1** ships.
- Defensive Fighting Style — `+1 AC` (passive). **Wrong tool — this is a permanent AC bonus better expressed as an Active Effect.** Push back: Hoop shouldn't try to subsume passive stat bumps; that's the dnd5e Active Effect surface.
- Heavy Armor Master — DR 3 vs B/P/S. Pre-apply mutator. Hook is `dnd5e.preCalculateDamage` or `dnd5e.preApplyDamage`. Adding the hook is small; the **applier** is a new "subtract-damage" primitive. Tier 1 if you accept building one new hook + one new applier.
- Elemental Adept (Fire/Cold/Acid/Lightning/Thunder) — `dice-floor min: 2` over damage of a given type (re-use existing applier with a new `damageType` filter), plus a damage-type resistance bypass (= tier 2 gap).
- Champion's Remarkable Athlete — `+½ proficiency to STR/DEX/CON checks`. Hook: `dnd5e.preRollAbilityCheck`. Adding the hook is small; matcher is new (`actor-has-subclass champion`).

**What's actually shippable as tier 1 today, with no engine work beyond a couple of matchers + a couple of appliers:**

1. Superior Critical
2. Sneak Attack (with hardcoded level→dice table)
3. Archery Fighting Style (after **A1** lands)
4. Genie's Wrath table-variant: already shipped
5. A weapon-mastery **stub** (see tier 2; some masteries are tier-1 if you accept a "the GM applies the rider manually" workflow)
6. Improved Critical / Great Weapon Fighting / Genie's Wrath: shipped

**That's three new rules + one applier.** A coherent tier-1 slice is small. The right product question is: **do we cap tier 1 at five well-presented rules and pour the remaining time into the UX, or do we add ten and ship them ugly?** My recommendation: cap at five and polish; see §6.

### Tier 2 — needs one targeted engine extension per capability

These need infrastructure beyond a new matcher entry. Each capability is independently shippable; tier 2 isn't a monolith.

| # | Capability | What it unlocks | Engine cost |
| --- | --- | --- | --- |
| **B1** | **Target-state inspection at roll time** (cursed / marked / favored-enemy / wounded / surprised) | Hexblade's Curse, Hunter's Mark, Hex, Colossus Slayer, Assassinate, Vex-applied advantage on next attack against same target, Mage Slayer | Token-bound state flags + a `target-has-status` matcher reading from `target.actor.flags.<module>.<state>` OR from the dnd5e Conditions Active-Effect system |
| **B2** | **Save-injection on hit** (impose a save after damage; apply condition on fail) | Topple, Push, Stunning Strike, Branding Smite/Blinding Smite rider, Sap as DR rather than next-attack-disadv (see C-class) | New applier `inject-save-prompt`; new hook touch-point post-damage (Midi has `Workflow.savesRequiredForCreature` but rolling our own requires `Token.actor.rollAbilitySave` orchestration) |
| **B3** | **Status-effect injection without a save** (clean impose) | Slow (speed -10), Vex (advantage on next attack), Sap (disadvantage on attacker's next), GM-friendly Active-Effect spawn | New applier `apply-active-effect`; engine creates a transient AE on target with duration semantics |
| **B4** | **Damage type swap / resistance bypass** | Elemental Adept resistance bypass; Bludgeoning-via-ranged crossbow shenanigans; "treat necrotic as radiant for sun-favored" | New applier `swap-damage-type` running in `dnd5e.preCalculateDamage` — coordinates with B2's hook |
| **B5** | **Reroll on natural value (any die)** | Lucky feat (reroll d20), Halfling Lucky (reroll natural 1), Empowered metamagic (reroll up to CHA dice), Bardic Inspiration (post-hoc add to roll) | New applier `reroll-die` + post-roll choice prompt (depends on UI capability D-1) |
| **B6** | **Activity-context choice inspection** (which hand? versatile or two-handed? smite slot level?) | Dueling Fighting Style, GWF versatile-as-2H, Smite spells | dnd5e 5.x activity has `configuration` for these but the current preRollAttack `ctx` doesn't expose it cleanly. Need to thread `config.configuration` (or whatever 5.2.x calls it) into ctx. |
| **B7** | **Cross-actor influence** (Bless caster → all blessed allies) | Bless, Bane, Aid, Aura of Protection, War Caster's reactive cantrip | Subscription model needs a "I subscribe THIS actor to listen to events on OTHER actors". Major schema work. Probably better solved by Midi's existing concentration system + a `target-has-status` matcher (B1) reading the Blessed status. |
| **B8** | **Resource pools** beyond cooldowns | Sorcery points, smite slots, Channel Divinity, Battle Master superiority dice, Bardic Inspiration uses, monk ki | New gate kind `resource-available` + new applier `consume-resource`. Pool definitions on the rule. Pool state on the actor. |
| **B9** | **Multi-target idempotency tag** | Single-cast multi-target spells where the rider should fire once vs N times (Spirit Shroud — once per hit, but +d6 PER target; Hunter's Mark — per hit per target) | Engine tags ctx with a multi-target intent; applier respects per-target vs per-roll fan-out. Documented as a tripwire; needs a real fix. |
| **B10** | **Midi workflow read-only inspection** | Hit/miss reads (Graze on miss, Cleave on hit), already-applied damage reads (Lifedrinker after EB), critical reads (GWM bonus action) | Already on slice 5 backlog. Read `MidiQOL.Workflow.workflows.get(uuid)`. No new schema, but **lockstep with Midi versioning** — every Midi major bumps this lookup. |
| **B11** | **Pre-cast popup blocking the roll** | Overchannel, smite spells, Empowered metamagic, Quickened decision | Already on slice 5 for Overchannel. Generalises to a `prompt-before` directive on rules, surfaced through socketlib for cross-client UX. |
| **B12** | **Subclass detection** (currently we only check class+level) | Any subclass-gated feature — Champion vs Battle Master, Genie vs Hexblade, Storm Sorcerer subset | New condition `actor-has-subclass` reading from `class.system.subclass` |

**Tier 2 unlocks a much wider rule library:**

- **B1 + B12** alone unlocks Hexblade's Curse, Hunter's Mark, Hex, Colossus Slayer, Assassinate (rogue), Favored Foe variants, the Vex weapon mastery follow-up. That's six high-value rules from two matcher additions.
- **B3** alone unlocks all eight weapon-mastery properties without the save side, which is the bulk of D&D 2024 weapon-mastery feel.
- **B5 + the future D-1 post-roll choice surface** unlocks Lucky, Halfling Lucky, Bardic Inspiration (use-after-the-fact), Empowered metamagic, Cutting Words.
- **B8** unlocks the entire pool-based class economy: smite slots, sorcery points, Channel Divinity, monk ki, Battle Master superiority dice. This is the single highest-leverage tier-2 capability; ten rules become trivial JSON after it lands.

### Tier 3 — needs an architecture decision

These are not "more matchers" — they ask whether Hoop's scope expands.

| # | Capability | What it implies | Recommendation |
| --- | --- | --- | --- |
| **C1** | **Reaction triggers** (Sentinel OA, Shield, Hellish Rebuke, Counterspell, Cutting Words) | Reactions are turn-economy events. Engine needs to listen to events on **other** actors and prompt the reactor's player. Adds an entire new dispatch surface (preTakeDamage, prePassEnemyAdjacency, preCastSpellByEnemy). | **Don't ship in v0.5.** Reactions are well-covered by Midi's optional-reaction prompts. Hoop should integrate (let rules *invoke* a reaction prompt) but not build the reaction dispatcher. Phase 2 at earliest. |
| **C2** | **Multi-attack / multi-ray re-execution** (Scorching Ray, Magic Missile, Eldritch Blast separate beams) | Already deferred in CLAUDE.md. Requires a custom activity executor — re-rolling the activity N times with consolidated chat output. | Defer. The Genie's Wrath shape (one cooldown burn, one rider) is correct for the multi-hit case already. Only do this if a specific table requests it. |
| **C3** | **Smite spell suite** (Searing Smite, Wrathful Smite, etc.) | Hybrid: a pre-cast popup picks the smite + slot level (tier 2 cap B11), the cast applies a buff to the caster, the buff fires on-hit damage + a save-based rider (cap B2), the buff persists for concentration. Five different capabilities composed. | **Build the capabilities individually (B1, B2, B8, B11). Don't model "smite" as a special primitive.** Once those land, smite is a JSON rule. If they don't compose cleanly, that's the signal that the engine model is wrong, not that smite is special. |
| **C4** | **Concentration-bound effects** (Bless, Hex, Hunter's Mark, Spirit Shroud) | The effect lives on the caster but applies as long as concentration holds. Hooks into dnd5e's concentration system. | Use dnd5e's native concentration (`dnd5e.concentrationBroken` etc.) plus B1's status-bound matcher. Don't reinvent. |
| **C5** | **Wild Magic Surge table** | Random-outcome rules that pick from a weighted table on fire. | New applier `roll-on-table` referencing a Foundry RollTable. Lower lift than it sounds, but uncommon enough to defer. |
| **C6** | **Authoring UI** (build a rule from the UI, not from JSON) | The actual product moat for the "subsume Midi" thesis. JSON authoring is fine for module devs and never going to land for players. | Phase 3 per CLAUDE.md ladder. Don't try to ship until the rule schema is **stable** — every applier/matcher you add now becomes a UI control later. The right time to start is after tier 2 + the v0.5 UI polish. |
| **C7** | **Compendium-importable rule packs** | Players install a "Class Pack: Rogue 2024" and get all rogue rules pre-registered. | Cheap once the library setting model is stable. Tier 3 only because it depends on rule schema being frozen. |

---

## 3. Effects catalogue, by tier

This is the bulleted demand side. Engine cost is referenced via the capability tags above.

### Tier 1 effects (shippable now or with one trivial applier add)

**Fighter:**
- Improved Critical (Champion 3) — **shipped**
- Superior Critical (Champion 15) — JSON edit + `actor-has-subclass` (**B12**)
- Archery Fighting Style — needs **A1** `add-attack-bonus`
- Great Weapon Fighting — **shipped**
- Action Surge — N/A (resource event, not a roll mutator; better as a sheet button)
- Indomitable — needs reroll on save → tier 2 (**B5**)

**Rogue:**
- Sneak Attack — JSON + level→dice lookup (one substitution primitive `@actor.classLevelDice rogue` table)
- Steady Aim — passive grant of advantage (needs **A1** and an `add-attack-advantage` applier; the rule itself is a single subscribe-toggle)
- Assassinate (autocrit on surprised) — needs target-state (**B1**) → tier 2

**Warlock:**
- Genie's Wrath — **shipped** (table-variant with WL6/WL14 already in JSON)
- Agonizing Blast (CHA mod to EB damage) — `add-damage-part @abilities.cha.mod` gated to a specific cantrip via item-name match (**A4** extension)
- Lifedrinker (necrotic on hit at WL 12+) — same shape; tier 1 if you accept item-name gating

**Ranger:**
- Hunter's Mark — **tier 2** (target-state)
- Colossus Slayer — needs target-state ("damaged target"), **tier 2**

**Cleric / Paladin / Druid:**
- Most class features depend on smite/CD pools — **tier 2 (B8)**

**Feats:**
- Sharpshooter — partial; needs cover-state inspection (B6-adjacent) for full
- Great Weapon Master — partial (the bonus-action-on-crit half needs a "post-crit event" hook, the +2-from-bonus-action half is already a passive damage rider)
- Elemental Adept — `dice-floor` already exists (treat 1s as 2s on damage of type X); the resistance-bypass half is **B4** (tier 2)
- Heavy Armor Master — needs `subtract-damage` applier + `preCalculateDamage` hook (tier 1.5 — one applier, one hook)

**Magic items (general):**
- Magic Weapon (+1/+2/+3) → existing dnd5e attack modifier, not Hoop's concern
- Flame Tongue extra fire damage → JSON + item-name match (**A4**)
- Vicious extra damage on crit → JSON + "is-crit" trigger (need a `trigger:crit` matcher reading `roll.isCritical`; small applier addition)

**Tier 1 total recommended for v0.3:** Superior Critical, Sneak Attack, Archery Fighting Style, Agonizing Blast, Heavy Armor Master, Elemental Adept (floor half only), Vicious-style on-crit rider. **Seven rules**, two new appliers, two new matchers. Leaves room to polish UI.

### Tier 2 effects (one engine extension each)

Grouped by which capability gates them:

**B1 — target-state:**
- Hexblade's Curse (cursed)
- Hunter's Mark (marked)
- Hex (hexed)
- Colossus Slayer (already-wounded)
- Assassinate (surprised) — also needs initiative-round-1 detection (small)
- Favored Enemy / Foe variants (tagged)
- Vex follow-up attack (next-attack-vs-target)
- Mage Slayer adjacency (in-melee-with-caster)
- Sap follow-up (next-attack-by-target)

**B3 — status injection:**
- Push (clean impose without save, if you accept "Push always succeeds against creatures one size larger or smaller"; otherwise B2)
- Slow weapon mastery
- Vex (give target the vex-attacker-advantaged flag)
- Sap (give target the sap-disadvantaged-next-attack flag)
- Topple (B2 with save)
- Stunning Strike (B2 with save)

**B5 — reroll / floor / post-roll choice:**
- Lucky feat (3 charges, reroll a d20)
- Halfling Lucky (reroll any natural 1 — automatic, not a choice)
- Empowered metamagic (reroll up to CHA dice on damage)
- Cutting Words (reaction post-roll subtract — also reaction surface, C1)

**B8 — resource pools:**
- All Battle Master maneuvers (16 of them — superiority dice pool)
- Divine Smite (spell slot pool — but uses the dnd5e native spell-slot system; B8 is more for *new* pool definitions)
- Channel Divinity options (per-cleric subclass)
- Sorcerer metamagic suite (sorcery points)
- Monk Ki / Discipline / Stillness of Mind (varies by subclass)
- Paladin Smite spells (slot-based + concentration)
- Bardic Inspiration (per-actor pool used cross-actor — also touches B7)
- Lay on Hands pool

**B6 — activity-context choice:**
- Dueling Fighting Style (one-handed wield detection)
- GWF versatile-as-2H (versatile + two-handed activation)
- Two-Weapon Fighting damage mod application (off-hand vs main-hand)

**B9 — multi-target idempotency:**
- Spirit Shroud
- Spiritual Weapon (single-target but per-cast not per-action)
- Eldritch Blast Agonizing per-beam vs per-cast
- Hunter's Mark on multi-attack
- Sneak Attack on multi-target weapon

**B10 — Midi workflow read:**
- Graze (on-miss)
- Cleave (on-hit, adjacent extra)
- GWM bonus action (on-crit-or-kill)
- Most reactions that need to know "did the attack hit"

**B11 — pre-cast popup:**
- Overchannel
- Smite spell selection
- Quickened metamagic conversion
- Empowered metamagic (also B5)
- Sharpshooter -5/+10 power-attack toggle
- GWM -5/+10 (same as Sharpshooter)

**B12 — subclass detection:**
- Every subclass feature (Genie, Hexblade, Archfey, Fiend, Celestial, Genie's-Wrath variants per patron, Champion vs Battle Master vs Eldritch Knight, all wizard schools, all cleric domains, all ranger conclaves, etc.) — currently we hand-roll this via class-level + item name

### Tier 3 / strategic-out-of-scope

- All reaction features (Shield, Counterspell, Hellish Rebuke, Sentinel OA, War Caster reaction, Defensive Duelist, Cutting Words, Silvery Barbs)
- All multi-ray / multi-beam re-roll mechanics
- Wild Magic Surge / random-table effects
- Spell-rider auras tied to concentration (Spirit Shroud, Spirit Guardians) — partially in B1+B9 reach, but the AOE detection is its own thing
- Authoring UI

---

## 4. Presentation patterns — eight surfaces and which effects need which

The harder design problem. Once you have 20+ rules subscribed, the UI is the product. Here are the eight presentation surfaces I see, with tradeoffs and which effect classes drive each.

### P1 — Overview app (what we have)

Modal list of subscribed rules per actor, with the preview ledger inline. Works for:
- Casual inspection ("what does this actor have?")
- Adding/removing subscriptions
- GM administering the library

Limitation: requires *opening the modal*. Useless during a turn.

**Driven by:** every rule (it's the catch-all).
**Improvement priorities:** library filtering by class/level/source; auto-suggest by actor; subscription state badges (active vs cooldown vs depleted).

### P2 — Chat card on fire (what we have)

Posts a `+3 fire damage (proficiency bonus)` card when a rule fires. Public chat.

**Driven by:** every applier that has a ledger entry. Already done.
**Improvement priorities:** clickable card → opens overview to that rule. Group multiple riders firing on the same roll into one card (currently posts one per rule). Differentiate "fired" from "skipped on cooldown" (current spec: skip when on cooldown — no card).

### P3 — Pre-roll choice modal (NEW)

Right before a damage roll, show a "configure modifiers" modal:
- Toggles for opt-in effects (smite Y/N, Sharpshooter Y/N, Vex'd target Y/N, Brutal Strike give-up-advantage Y/N)
- Numeric inputs for level (smite slot, Heightened spell slot)
- Disabled-with-tooltip for ineligible options ("Need advantage for Sneak Attack — not available")

**Driven by:** B11 (pre-cast popup), some B5 (Empowered: post-roll, not pre-roll; would conflict)
**Risk:** every player tap-dance through a modal on every attack is the **single biggest Midi pain point**. We want this to be opt-in per rule, and the modal should only appear when at least one opt-in rule is registered and applicable.

**Tradeoff:** Auto-fire (current) vs opt-in modal. My recommendation: **a rule declares its "fire mode" in JSON** (`fire: "auto"` or `fire: "opt-in"`), defaults to auto. Each opt-in rule on the active activity gets a checkbox in the modal. If no opt-in rules are active, no modal appears (this is the only way the surface is acceptable in play).

### P4 — Post-roll choice modal (NEW)

After a roll is shown but before it's locked in, prompt for reactions/rerolls:
- Lucky feat (reroll d20)
- Empowered metamagic (reroll up to CHA dice)
- Bardic Inspiration (add d6/d8/...)
- Cutting Words (reaction subtract)

**Driven by:** B5 family + future reaction surface (C1).
**Risk:** **interrupts the natural roll cadence**. The "roll, see number, react if I want" workflow in tabletop is sacred; doing this badly slows the table.

**Pattern:** A small floating prompt anchored to the chat message, with a 10-second auto-dismiss. Resemble Midi's reaction prompt. Don't block. Allow the player to click later if they reach for the mouse late.

### P5 — Combat sidebar widget (NEW)

A pinned widget on the combat tracker showing, per combatant:
- Active conditional rules (status-style badges)
- Once-per-turn cooldown state (clock icons, green/orange/red)
- Resource pool tickmarks (smite slots, ki, superiority dice)

**Driven by:** tier 2 (cooldowns + pools); already useful in tier 1 for cooldown visibility.
**Why it matters:** during the player's turn, "do I still have Genie's Wrath available?" is the question they want answered in <1s without opening a modal.

**Design pattern:** Foundry's combat-tracker UI is extensible via the `renderCombatTracker` hook. Inject a hoop-effects row under each combatant. Click row → opens the overview app scoped to that actor. CSS-only collapse for non-GM players viewing other combatants.

### P6 — Character-sheet tab integration (NEW)

Add a "Hoop Effects" tab to the dnd5e character sheet. Show:
- All subscribed rules
- Each rule's preview line + cooldown state + parameter values
- Edit button → open SubscribeApp for re-parameterising
- "Possible rules for this actor" suggestion list (auto-suggest from class/level)

**Driven by:** every rule. This is the **player-facing front door**.
**Risk:** dnd5e sheet customisation has been a moving target — the V2 sheet (5.x) is more stable but every minor version touches templates. Live with breakage and feature-detect via `renderItemSheet5e` / `renderActorSheet5e2` hooks.

**Why this matters more than P5:** the character sheet is where players spend session prep time. If subscriptions live there alongside features, they feel native; if they live behind a scene-control button only, they feel bolted-on.

### P7 — GM party dashboard (NEW)

A grid view: party members × rules they have subscribed × current state. Open from the GM-only `library` panel.

**Driven by:** GM administration. Useful even at tier 1.
**Why it matters:** lets the GM spot-check "Joakim's character didn't subscribe to Improved Critical?" without opening five character sheets.

**Design pattern:** Read all player-owned actors via `game.actors.filter(a => a.hasPlayerOwner)`. Group by subscription rule. Show cooldown state inline. Bulk-edit affordance for "apply this rule to all paladins".

### P8 — Rule library browser (NEW)

The current library panel is GM-only and minimal. Polish it into a real browser:
- Categorise by Class > Subclass > Level; Race; Feat; Item; Spell
- Search/filter (full-text + tag)
- Tags: combat/utility/defensive/offensive; spell-rider; weapon-mastery; reaction
- "Hide rules not applicable to any party actor" GM filter
- One-click subscribe per actor (multi-select from a party-actor picker)

**Driven by:** scaling rules from 3 → 20 → 100. Tier 1 doesn't need it; tier 2 starts to ache without it.

---

## 5. Cross-cutting design questions to resolve before building tier 2

Concrete decisions that will compound across many rules; resolving them now prevents rework later.

1. **Per-target vs per-roll vs per-cast fan-out.** Genie's Wrath is per-roll (once per turn regardless of targets). Hunter's Mark is per-hit (each hit on the marked target adds d6). Sneak Attack is per-cast (one bonus damage even on multi-target sneak). The current `targetScope: "per-roll"` field is unused. Pick the right canonical model — I suggest **always per-hit by default; rules opt into per-roll-only via cooldown** (which is what Genie's Wrath does today). Document explicitly.

2. **Cooldown identity.** Currently `once-per-turn` is one key. What if an actor has *two* once-per-turn rules (Genie's Wrath + Sneak Attack)? They share the key? No — each subscription gets its own key namespace (`cooldownState[subscriptionId][key]`). Verify in code. Sneak Attack uses the same `once-per-turn` key as Genie's Wrath and both should fire on the same turn — that's already correct in `cooldowns.js` because the state is keyed by subscriptionId+key. Worth re-asserting in tests.

3. **Cooldown reset semantics for shared resources.** Once-per-rest (short) vs once-per-rest (long) — already in scope. Once-per-round (different from once-per-turn — round is initiative cycle, turn is your turn) — not currently a key. Adding it: trivial in `periodToKeys`.

4. **Rule mutex.** The schema has `mutex: []` but no enforcement code anywhere — silently no-ops. Decide: enforce via subscribe-time refusal? Or runtime suppression with a warning? Or remove the field? I lean **remove or implement** — schemas with phantom fields rot the contract.

5. **Subscription portability.** Are subscriptions on the actor or on the item? Today both shapes exist (`actor.flags`, `item.flags`). For phase 1, **actor-only** is simpler and matches Midi's model. Item subscriptions are useful for magic items that grant a feature — defer to v0.5.

6. **Owner of the cooldown write.** Single-writer GM client today is loosened to "any owner of the actor". Verify this hasn't caused races in tests; consider socketlib for the write authority if a race emerges in live play.

7. **Schema versioning.** `schemaVersion: 1` exists. Decide what triggers a bump (additive matcher kinds: no; new gating semantics: yes; removed appliers: yes). Document. Add a migration shim in `rule-loader.js` when bump 2 ships.

8. **Localisation surface.** Currently `description` and `displayName` are English strings in the JSON. For a community-shippable library, this needs externalisation (`HOOP_EFFECTS.Rules.<id>.description`). Not urgent for v0.3 but cheap to add early.

---

## 6. Recommended build order

This is opinionated; alternatives noted.

### v0.3 (target: 3 weeks)

**Theme: cement tier 1, ship a credible rule set, polish two presentation surfaces.**

Engine:
- `add-attack-bonus` applier (A1)
- `subtract-damage` applier (Heavy Armor Master)
- `actor-has-subclass` condition (B12)
- `item-name-includes` condition (item-bound rules)
- `crit` trigger (Vicious-style)
- `@actor.classLevelDice` substitution primitive
- `periodToKeys` adds `once-per-round`

Rules added (target 6, leaves headroom for one to slip):
- Superior Critical
- Sneak Attack
- Archery Fighting Style
- Agonizing Blast
- Heavy Armor Master
- Elemental Adept (floor half only — resistance bypass deferred to v0.4)

UI added:
- **P6 character-sheet tab integration** (the highest-leverage single surface). dnd5e 5.2.1 sheet tab injection.
- **P5 combat-tracker sidebar** for cooldown/state visibility.

Cross-cutting:
- Resolve mutex semantics (implement or remove).
- Add tests for cooldown-key sharing across subscriptions.
- Tighten `targetScope` docs.

### v0.4 (target: 3-4 weeks after v0.3 ships)

**Theme: target-state + status injection, weapon-mastery feel.**

Engine:
- B1 target-state matcher (`target-has-status`)
- B3 status injection applier (`apply-active-effect`)
- B4 damage-type swap applier
- Subscription auto-tagging by ruleId for cross-detection (Hexblade's Curse adds the curse, Hexblade's Curse damage rider reads it — one rule, two roles)

Rules added (target ~8):
- Hexblade's Curse (full)
- Hunter's Mark (full)
- Hex
- Vex weapon mastery
- Sap weapon mastery
- Slow weapon mastery
- Colossus Slayer
- Elemental Adept resistance-bypass half

UI added:
- **P8 rule library browser** with tagging/search (we hit the scaling threshold here).

### v0.5 (target: month after v0.4)

**Theme: resource pools and pre/post-roll choice modals.**

Engine:
- B8 resource pools (cleanly composed; sorcery points, ki, superiority dice, smite slots)
- B11 pre-cast popup framework via socketlib
- B5 reroll/post-roll choice
- B10 Midi workflow read (Graze, Cleave, GWM bonus action)

Rules added (target ~10):
- Lucky feat
- Halfling Lucky
- Empowered metamagic
- Quickened metamagic
- Brutal Strike
- Sharpshooter (full power-attack toggle)
- Great Weapon Master (full)
- Graze
- Cleave (full multi-target via B9)
- Overchannel

UI added:
- **P3 pre-roll modal** (only appears when opt-in rules are active)
- **P4 post-roll choice prompt** (anchored to chat)

### v1.0

**Theme: the moat — authoring + GM dashboard.**

- P7 GM party dashboard
- C6 authoring UI (visual rule builder)
- C7 compendium-importable rule packs
- Documentation pass / API stabilisation

---

## 7. Effects Hoop should NOT try to implement

Honest push back on scope creep. These either belong elsewhere or aren't worth the engine cost.

1. **Passive stat bonuses** (Defensive Fighting Style +1 AC; Tough +2 HP/level; Toughness; ability score increases). These are Active Effect territory. Hoop shouldn't try to subsume the AE surface — it's well-trodden, the dnd5e sheet integrates with it, and reproducing it in Hoop's schema costs energy with no win.

2. **Reactions in general (C1).** Midi has the reaction prompt and it's good. Hoop should be able to *invoke* a reaction prompt from a rule effect, but it shouldn't be the reaction dispatcher.

3. **Spell-rider auras with AOE detection** (Spirit Guardians, Spirit Shroud auras). dnd5e + Midi+CGMZ already handle template-based aura damage. Adding aura-tick logic to Hoop duplicates effort.

4. **Wild Magic Surge / random-table outcomes.** Roll-on-table is a fine applier (C5) but Wild Magic Surge specifically is one of those features where every table runs a custom variant; build the primitive but don't ship a canonical Wild Magic Surge rule.

5. **HP / death save / unconscious mechanics.** Out of scope; dnd5e core handles these.

6. **Multi-attack execution (Scorching Ray separate rolls).** Already deferred — confirmed deferral.

7. **Spell prepared/known list management.** Out of scope.

8. **Magic item charge tracking** that isn't expressed as a Hoop cooldown. Items have their own dnd5e charge model; don't reinvent.

---

## 8. Risks and unresolved questions

1. **Midi version drift.** Each Midi major shifts the workflow internals. Tier 2 (B10) and v0.5 explicitly depend on `MidiQOL.Workflow.workflows.get`. Mitigation: feature-detect; graceful degrade; isolation behind a small adapter module.

2. **dnd5e 5.x is a moving target.** Activity types, configuration shapes, the `dnd5e.preRollDamage` config shape, `dnd5e.preCalculateDamage` — all of these have churned across 5.0 → 5.2.1. Currently we lock to 5.2.1+; each minor version revisit is real work.

3. **Active Effects overlap.** Active Effects already do "+1d6 fire damage on hit" via change keys (`flags.dnd5e.damage.bonus` etc.). For some rules, an AE is a simpler shipping vehicle than a Hoop rule. Where's the line? My take: **Hoop is for *conditional* effects with non-trivial match logic** (once/turn, target-bound, subclass-gated). Static "+1d6 fire on every hit" is AE territory.

4. **Test coverage gap.** 102 tests today, but `dispatch.js` is intentionally not tested (Foundry-coupled). Adding tier 2 capabilities will push more logic into dispatch (Midi workflow lookup, socketlib, AE injection); we need a test seam — probably a `dispatch-pure.js` extraction that takes mocked Foundry/Midi handles and is testable.

5. **Localisation.** Current strings are English. Phase 3 wants community contribution; we need to externalise to lang JSON before that ship sails.

6. **Player vs GM subscription authority.** Currently both can subscribe. For competitive / verification-heavy tables, the GM may want subscribe-locked. Adding a setting `subscribePolicy: "player" | "gm" | "requestApproval"` is a small future addition.

7. **Performance.** Every `preRollDamage` runs the full match list for every subscribed rule. With 20 actors × 10 rules each, that's 200 match evaluations per damage roll. Should be sub-millisecond, but worth profiling once tier 2 ships. Add a hot-path log.

---

## 9. TL;DR for the next session

- **Don't build a flat list of features.** Build the engine capabilities first; effects fall out as JSON.
- **v0.3 ships 6 tier-1 rules** + character-sheet tab + combat-tracker widget. That's the next slice.
- **v0.4 unlocks the marked/cursed/hexed family** via B1+B3 + a library browser. Big leverage from two small primitives.
- **v0.5 introduces resource pools and choice modals.** This is where the engine's expressiveness reaches Midi parity for the "active feature" class.
- **v1.0 is the authoring UI** — the actual product moat.
- **Don't try to subsume reactions or passive stat bumps.** Midi handles reactions; AEs handle passives.
- **Pick a wedge.** Hoop's edge over Midi is *preview + discoverability + chat-card legibility*, not breadth. Eight well-presented rules > fifty Midi-flag clones.
