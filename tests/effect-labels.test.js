import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cooldownKeyToLabel,
  formulaToSourceLabel,
  ledgerEntryToString,
  renderLedgerListHTML,
  prettifyFormulaRefs,
} from "../scripts/storage/effect-labels.js";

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
  const s = ledgerEntryToString({ kind: "dice-floor-applied", min: 3, faces: 6, damageType: null, diceTouched: 2 });
  assert.equal(s, "Min die value 3 (on d6s)");
});

test("ledgerEntryToString: dice-floor-applied without faces", () => {
  const s = ledgerEntryToString({ kind: "dice-floor-applied", min: 2, faces: null, damageType: null, diceTouched: 0 });
  assert.equal(s, "Min die value 2");
});

test("ledgerEntryToString: dice-floor-applied with damageType (Elemental Adept shape)", () => {
  const s = ledgerEntryToString({ kind: "dice-floor-applied", min: 2, faces: null, damageType: "fire", diceTouched: 1 });
  assert.equal(s, "Min die value 2 (on fire damage)");
});

test("ledgerEntryToString: cooldown-consumed is suppressed (returns null)", () => {
  const s = ledgerEntryToString({ kind: "cooldown-consumed", key: "once-per-turn" });
  assert.equal(s, null);
});

test("ledgerEntryToString: unknown kind returns null", () => {
  const s = ledgerEntryToString({ kind: "wat" });
  assert.equal(s, null);
});

test("renderLedgerListHTML: builds <ul> with visible entries", () => {
  const html = renderLedgerListHTML([
    { kind: "damage-added", formula: "3", type: "fire", source: "proficiency bonus" },
    { kind: "cooldown-consumed", key: "once-per-turn" },
    { kind: "damage-added", formula: "2", type: "fire", source: "Constitution mod" },
  ]);
  assert.match(html, /^<ul class="hoop-ledger">/);
  assert.match(html, /<li>\+3 fire damage \(proficiency bonus\)<\/li>/);
  assert.match(html, /<li>\+2 fire damage \(Constitution mod\)<\/li>/);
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

test("ledgerEntryToString: attack-bonus-added", () => {
  assert.equal(
    ledgerEntryToString({ kind: "attack-bonus-added", formula: "2", formulaRaw: "2", source: null }),
    "+2 to attack"
  );
  assert.equal(
    ledgerEntryToString({ kind: "attack-bonus-added", formula: "4", formulaRaw: "@attributes.prof", source: "proficiency bonus" }),
    "+4 to attack (proficiency bonus)"
  );
  assert.equal(
    ledgerEntryToString({ kind: "attack-bonus-added", formula: "-2", formulaRaw: "-2", source: null }),
    "-2 to attack"
  );
});

test("ledgerEntryToString: damage-reduced", () => {
  assert.equal(
    ledgerEntryToString({ kind: "damage-reduced", amount: 3, applied: 3, damageTypes: ["bludgeoning", "piercing", "slashing"] }),
    "−3 bludgeoning/piercing/slashing damage"
  );
  assert.equal(
    ledgerEntryToString({ kind: "damage-reduced", amount: 3, applied: 2, damageTypes: [] }),
    "−2 damage"
  );
});

test("ledgerEntryToString: v0.4 mark / advantage kinds", () => {
  assert.equal(
    ledgerEntryToString({ kind: "target-marked", key: "curse", targets: ["Gob"] }),
    "Marked Gob"
  );
  assert.equal(
    ledgerEntryToString({ kind: "target-marked", key: "curse", targets: ["Gob", "Orc"] }),
    "Marked Gob, Orc"
  );
  assert.equal(
    ledgerEntryToString({ kind: "target-marked", key: "curse", targets: [] }),
    "Marked target"
  );
  assert.equal(ledgerEntryToString({ kind: "mark-consumed", key: "vex" }), null);
  assert.equal(ledgerEntryToString({ kind: "advantage-granted" }), "Advantage on this attack");
  assert.equal(
    ledgerEntryToString({ kind: "resistance-bypassed", damageType: "fire", rollsTagged: 1 }),
    "Ignores fire resistance"
  );
});

test("ledgerEntryToString: untyped damage-added renders without a type word", () => {
  assert.equal(
    ledgerEntryToString({ kind: "damage-added", formula: "3d6", type: undefined, source: null }),
    "+3d6 damage"
  );
});

test("ledgerEntryToString: negative damage-added renders without a double sign", () => {
  assert.equal(
    ledgerEntryToString({ kind: "damage-added", formula: "-1", type: "fire", source: null }),
    "-1 fire damage"
  );
});

// ---- v0.5 casters slice ------------------------------------------------

test("ledger: self-healed renders regained HP", () => {
  assert.equal(ledgerEntryToString({ kind: "self-healed", amount: 5 }), "Regained 5 HP");
});

test("ledger: dice-floor-applied maximize renders 'Dice maximized' with healing scope", () => {
  assert.equal(
    ledgerEntryToString({ kind: "dice-floor-applied", min: null, maximize: true, faces: null, damageType: "healing", diceTouched: 2 }),
    "Dice maximized (on healing)"
  );
  // Legacy min shape unchanged.
  assert.equal(
    ledgerEntryToString({ kind: "dice-floor-applied", min: 3, faces: 6, damageType: null, diceTouched: 2 }),
    "Min die value 3 (on d6s)"
  );
});

test("ledger: damage-added with healing type reads 'healing', not 'healing damage'", () => {
  assert.equal(
    ledgerEntryToString({ kind: "damage-added", formula: "5", type: "healing" }),
    "+5 healing"
  );
});

test("prettifyFormulaRefs: slot-level ref cluster becomes readable; other strings untouched", () => {
  assert.equal(prettifyFormulaRefs("2 + @item.level + @scaling.increase"), "2 + spell slot level");
  assert.equal(prettifyFormulaRefs("1d6 + @abilities.cha.mod"), "1d6 + @abilities.cha.mod");
  assert.equal(prettifyFormulaRefs(undefined), undefined);
});
