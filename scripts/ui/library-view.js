// Pure view-model for the Overview library browser panel (P8).
// Grouping is DERIVED from each rule's own gating conditions where
// possible, so the browser needs no separate taxonomy metadata:
//   1. source.group — explicit override for rules whose class identity
//      isn't machine-detectable (legacy Hexblade's Curse, Improved
//      Critical's ungated v0.2 shape).
//   2. actor-has-class / actor-has-subclass entries in any part's match
//      list or do[]-step `if:` gate (Genie's Wrath's warlock tiers) →
//      capitalized class name.
//   3. source.type mapping (weapon-mastery / spell-rider / feat /
//      fighting-style / *-feature) → fixed buckets.
//
// Pure logic, no Foundry coupling. The OverviewApp feeds it the library
// map plus UI state (filter text, eligibility toggle, party actors).

import { ruleParts } from "../engine/rule-loader.js";
import {
  actorHasClassAtLevel,
  findSubclassItem,
  classLevels,
  wearsHeavyArmor,
} from "../engine/actor-lookups.js";

const TYPE_GROUPS = {
  "weapon-mastery": "Weapon Mastery",
  "spell-rider": "Spell Riders",
  "feat": "Feats",
  "fighting-style": "Feats",   // 2024 fighting styles ARE feats
};
const CLASS_FEATURE_GROUP = "Class Features";
const GENERAL_GROUP = "General";
// Non-class groups render after the alphabetical class groups, in this order.
const TAIL_ORDER = ["Weapon Mastery", "Spell Riders", "Feats", CLASS_FEATURE_GROUP, GENERAL_GROUP];

function capitalize(s) {
  return typeof s === "string" && s ? s[0].toUpperCase() + s.slice(1) : s;
}

function* walkConditionEntries(rule) {
  for (const part of ruleParts(rule)) {
    for (const m of part?.match ?? []) yield* walkEntry(m);
    for (const step of part?.do ?? []) if (step?.if) yield* walkEntry(step.if);
  }
}

// Recurse into any-of combinators so a class/subclass condition wrapped
// in identifier aliases (Life Domain: "life" | "life-domain" | name)
// still drives grouping.
function* walkEntry(entry) {
  yield entry;
  if (Array.isArray(entry?.of)) {
    for (const sub of entry.of) yield* walkEntry(sub);
  }
}

export function deriveGroup(rule) {
  if (typeof rule?.source?.group === "string" && rule.source.group) return rule.source.group;
  for (const entry of walkConditionEntries(rule)) {
    if (entry?.kind === "actor-has-class" && entry.class) return capitalize(entry.class);
    if (entry?.kind === "actor-has-subclass" && (entry.class || entry.subclass)) {
      return capitalize(entry.class ?? entry.subclass);
    }
  }
  const t = rule?.source?.type;
  if (TYPE_GROUPS[t]) return TYPE_GROUPS[t];
  if (t === "class-feature" || t === "subclass-feature") return CLASS_FEATURE_GROUP;
  return GENERAL_GROUP;
}

// Eligibility = the actor-bound MATCH conditions across all parts
// (class / subclass / heavy armor) all pass. do[]-if gates are scaling
// tiers, not eligibility. Weapon- and target-bound conditions can't be
// evaluated without a live roll and are treated as pass — so e.g. Vex
// shows as eligible for everyone (any actor COULD pick up mastery).
// any-of combinators pass when at least one alternative passes (a
// non-actor-bound alternative counts as pass, preserving the same
// treated-as-pass semantics inside the combinator).
export function actorQualifiesForRule(actor, rule) {
  if (!actor) return false;
  for (const part of ruleParts(rule)) {
    for (const m of part?.match ?? []) {
      if (!actorBoundEntryPasses(actor, m)) return false;
    }
  }
  return true;
}

function actorBoundEntryPasses(actor, m) {
  if (m?.kind === "actor-has-class") {
    return actorHasClassAtLevel(actor, m.class, m.level);
  }
  if (m?.kind === "actor-has-subclass") {
    if (!findSubclassItem(actor, m.subclass, m.class)) return false;
    if (m.level !== undefined && m.class && classLevels(actor, m.class) < m.level) return false;
    return true;
  }
  if (m?.kind === "wearing-heavy-armor") {
    return wearsHeavyArmor(actor);
  }
  if (m?.kind === "any-of" && Array.isArray(m.of)) {
    return m.of.length === 0 || m.of.some(sub => actorBoundEntryPasses(actor, sub));
  }
  return true;  // non-actor-bound conditions can't be judged here
}

function matchesFilter(rule, needle) {
  if (!needle) return true;
  const hay = [rule?.id, rule?.name, rule?.displayName, rule?.description, rule?.source?.citation]
    .filter(s => typeof s === "string")
    .join("\n")
    .toLowerCase();
  return hay.includes(needle);
}

// rules: library map or array. Returns:
//   {
//     groups: [{ key, label, count, rules: [{ rule, eligibleActorIds, eligibleActorNames }] }],
//     totalCount, shownCount
//   }
// eligibleActor* are null when no partyActors were supplied (template
// hides eligibility chips). onlyEligible is a no-op without partyActors
// so a party-less world never filters the library to nothing.
export function buildLibraryView(rules, { filterText = "", onlyEligible = false, partyActors = [] } = {}) {
  const needle = String(filterText ?? "").trim().toLowerCase();
  const list = Array.isArray(rules) ? rules : Object.values(rules ?? {});
  const totalCount = list.filter(r => r?.id).length;
  const haveParty = Array.isArray(partyActors) && partyActors.length > 0;

  const byGroup = new Map();
  let shownCount = 0;
  for (const rule of list) {
    if (!rule?.id) continue;
    if (!matchesFilter(rule, needle)) continue;
    const eligible = haveParty ? partyActors.filter(a => actorQualifiesForRule(a, rule)) : null;
    if (onlyEligible && haveParty && eligible.length === 0) continue;
    const label = deriveGroup(rule);
    if (!byGroup.has(label)) byGroup.set(label, []);
    byGroup.get(label).push({
      rule,
      eligibleActorIds: eligible ? eligible.map(a => a.id) : null,
      eligibleActorNames: eligible ? eligible.map(a => a.name) : null,
    });
    shownCount += 1;
  }

  const labels = [...byGroup.keys()];
  const classLabels = labels.filter(l => !TAIL_ORDER.includes(l)).sort();
  const tailLabels = TAIL_ORDER.filter(l => byGroup.has(l));
  const groups = [...classLabels, ...tailLabels].map(label => ({
    key: label.toLowerCase().replace(/\s+/g, "-"),
    label,
    count: byGroup.get(label).length,
    rules: byGroup.get(label).sort((a, b) => (a.rule.name ?? "").localeCompare(b.rule.name ?? "")),
  }));

  return { groups, totalCount, shownCount };
}
