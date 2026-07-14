// Hoop Effects — entry point.
//
// Registration happens at top-of-esmodule so we land in the Foundry hook
// chain BEFORE Midi-QOL's setup-time registrations. See the architectural
// spec (docs) for the coexistence rationale.

import { registerAll, MODULE_ID, SETTING_KEYS } from "./settings.js";
import { log, logRaw, warn } from "./logger.js";
import { loadBuiltInFromDisk, merge } from "./engine/rule-loader.js";
import { installDispatch } from "./engine/dispatch.js";
import { OverviewApp } from "./ui/overview-app.js";

// Built-in rule IDs. Each ID must have a matching JSON file at
// modules/hoop-effects/scripts/rules/<id>.json. Graze + Overchannel
// land in v0.5 alongside their Midi / socket-coupled effect primitives.
const BUILT_IN_RULE_IDS = [
  // v0.2 (phase 1)
  "improved-critical",
  "genies-wrath",
  "great-weapon-fighting",
  // v0.3 tier-1 set (2024 rules text)
  "superior-critical",
  "sneak-attack",
  "archery-fighting-style",
  "agonizing-blast",
  "heavy-armor-master",
  "elemental-adept",
];

logRaw("module load", { time: Date.now() });

Hooks.once("init", () => {
  log("init", {
    foundryVersion: game?.release?.version ?? "unknown",
    foundryBuild: game?.release?.build ?? "unknown",
    systemId: game?.system?.id ?? "unknown",
    systemVersion: game?.system?.version ?? "unknown",
  });

  // Hard gate: we only support D&D 5e. Don't register anything if the
  // active system isn't dnd5e — Foundry would still load us but our
  // hooks would no-op against the wrong damage pipeline.
  if (game?.system?.id !== "dnd5e") {
    log("init: aborting registration — non-dnd5e system", { systemId: game?.system?.id });
    return;
  }

  registerAll();
});

Hooks.once("setup", () => {
  // Coexistence diagnostics. Check Foundry's module registry, NOT
  // `globalThis.X` — module globals (MidiQOL, DAE) expose during the
  // owning module's own setup phase, and hook order across modules is
  // undefined. A global check at setup is racey (false negatives); the
  // registry check is authoritative. Runtime API access (e.g.
  // `globalThis.MidiQOL.Workflow.workflows`) is still fine — just do it
  // at `ready` or later, never at setup.
  const mod = id => game?.modules?.get?.(id);
  log("setup", {
    midiActive:       !!mod("midi-qol")?.active,
    midiVersion:      mod("midi-qol")?.version ?? null,
    socketlibActive:  !!mod("socketlib")?.active,
    daeActive:        !!mod("dae")?.active,
  });
});

// Scene control button. CLAUDE.md says wire BOTH onClick and onChange
// (V13 / V14 differ on which fires) and handle both array (V13) and
// object (V14) shapes of the `controls` argument. Don't pass a
// non-existent `layer:` field — that breaks the toolbar render.
Hooks.on("getSceneControlButtons", controls => {
  const tool = {
    name: "hoop-effects-open",
    title: "HOOP_EFFECTS.SceneControl.OpenOverview",
    icon: "fa-solid fa-khanda",
    button: true,
    visible: true,
    onClick: () => openOverview(),
    onChange: () => openOverview(),
  };

  const group = {
    name: "hoop-effects",
    title: "HOOP_EFFECTS.SceneControl.GroupTitle",
    icon: "fa-solid fa-khanda",
    activeTool: tool.name,
    tools: { [tool.name]: tool },          // V14 shape
  };

  if (Array.isArray(controls)) {
    group.tools = [tool];                  // V13 shape
    controls.push(group);
  } else if (controls && typeof controls === "object") {
    controls[group.name] = group;
  }
});

function openOverview() {
  // Re-focus an open overview rather than opening a duplicate.
  const existing = foundry.applications?.instances
    ? Array.from(foundry.applications.instances.values())
        .find(a => a.constructor?.name === "OverviewApp")
    : null;
  if (existing) {
    existing.bringToFront?.();
    return;
  }
  new OverviewApp().render({ force: true });
}

Hooks.once("ready", async () => {
  // At ready, module globals are exposed by every active module's setup
  // / ready handlers having run. Reflect that here so we can confirm
  // runtime APIs we depend on are available.
  log("ready", {
    user: game.user?.name,
    isGM: game.user?.isGM,
    scene: canvas?.scene?.name ?? null,
    midiGlobalReady: !!globalThis.MidiQOL,
    socketlibGlobalReady: !!globalThis.socketlib,
  });

  if (game?.system?.id !== "dnd5e") return;

  try {
    const builtIn = await loadBuiltInFromDisk(BUILT_IN_RULE_IDS);
    const world = game.settings.get(MODULE_ID, SETTING_KEYS.LIBRARY) ?? {};
    const library = merge(builtIn, world);
    installDispatch(library);
  } catch (e) {
    warn("ready: engine install failed", e);
  }
});
