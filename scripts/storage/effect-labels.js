// Pure lookup tables and string builders for effect observability.
// Consumed by:
//   - ui/overview-app.js + ui/effect-preview.js (menu preview lines)
//   - engine/dispatch.js (chat-card body on rule fire)
//
// Single source of truth — both surfaces render through the same helpers.

import { substituteParams } from "../engine/parameters.js";

// Render a rule's displayName template with subscription parameters
// substituted ("Genie's Wrath ({element})" → "Genie's Wrath (fire)").
// Single source of truth — storage/library.js and engine/dispatch.js
// both delegate here.
export function renderRuleDisplayName(rule, parameters) {
  if (!rule) return "(unknown rule)";
  if (rule.displayName) return substituteParams(rule.displayName, parameters);
  return rule.name ?? rule.id;
}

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

// Roll-data refs (@item.*, @scaling.*) resolve only inside the roll
// itself — preview surfaces have no roll data, so known ref clusters
// get a human-readable label instead of leaking "@scaling.increase"
// into the UI. Unmatched formulas pass through unchanged.
const PRETTY_REFS = [
  [/@item\.level\s*\+\s*@scaling\.increase/g, "spell slot level"],
  [/@scaling\.increase/g, "upcast levels"],
];

export function prettifyFormulaRefs(formula) {
  if (typeof formula !== "string") return formula;
  return PRETTY_REFS.reduce((s, [re, label]) => s.replace(re, label), formula);
}

const LEDGER_RENDERERS = {
  "damage-added": (entry) => {
    // Untyped parts (Sneak Attack, Colossus Slayer) inherit the weapon's
    // damage type downstream — don't render a literal "undefined". Sign-
    // aware so a negative value doesn't render "+-1". Prettify is a
    // defensive pass for roll-data refs the applier couldn't resolve.
    const formula = prettifyFormulaRefs(String(entry.formula));
    const sign = /^-/.test(formula) ? "" : "+";
    const typeWord = entry.type === "healing" ? "healing" : (entry.type ? `${entry.type} damage` : "damage");
    const base = `${sign}${formula} ${typeWord}`;
    return entry.source ? `${base} (${entry.source})` : base;
  },
  "attack-bonus-added": (entry) => {
    const sign = /^-/.test(entry.formula) ? "" : "+";
    const base = `${sign}${entry.formula} to attack`;
    return entry.source ? `${base} (${entry.source})` : base;
  },
  "crit-threshold-set": (entry) => `Crit on ${entry.value}+`,
  "damage-reduced": (entry) => {
    const types = (entry.damageTypes ?? []).join("/");
    return types
      ? `−${entry.applied} ${types} damage`
      : `−${entry.applied} damage`;
  },
  "dice-floor-applied": (entry) => {
    const scope = [];
    if (entry.faces != null) scope.push(`d${entry.faces}s`);
    if (entry.damageType) {
      scope.push(entry.damageType === "healing" ? "healing" : `${entry.damageType} damage`);
    }
    const base = entry.maximize ? "Dice maximized" : `Min die value ${entry.min}`;
    return scope.length ? `${base} (on ${scope.join(", ")})` : base;
  },
  "cooldown-consumed": () => null,  // bookkeeping; suppressed from user-facing strings
  "target-marked": (entry) => {
    const names = (entry.targets ?? []).filter(Boolean).join(", ");
    return names ? `Marked ${names}` : "Marked target";
  },
  "mark-consumed": () => null,      // bookkeeping; the paired effect line (advantage etc.) carries the story
  "advantage-granted": () => "Advantage on this attack",
  "resistance-bypassed": (entry) => `Ignores ${entry.damageType} resistance`,
  "self-healed": (entry) => `Regained ${entry.amount} HP`,
};

export function ledgerEntryToString(entry) {
  if (!entry?.kind) return null;
  const renderer = LEDGER_RENDERERS[entry.kind];
  if (!renderer) return null;
  return renderer(entry);
}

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
