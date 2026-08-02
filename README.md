# Luxurious Hoops

A conditional rule engine for **D&D 5e** in Foundry VTT. Encodes the fiddly
"…but only once per turn", "…only against a target you've marked", "…crits on a
19" riders that otherwise live in someone's memory, and shows every conditional
effect on a character in one place.

- **Foundry:** V13 minimum, V14 verified
- **System:** dnd5e 5.2.0+

---

## Install

In Foundry: **Add-on Modules → Install Module**, and paste this manifest URL:

```
https://github.com/luxiinii-hue/luxurious-hoops/releases/latest/download/module.json
```

Later releases then show up as a one-click **Update** in Module Management —
no downloads, no ZIP files to unpack.

---

## What it does

- **Once-per-turn riders** — effects that fire on the first qualifying hit each turn and then go quiet, tracked per actor rather than by hand.
- **Target-bound marks** — riders that apply only against a specific creature you've marked.
- **Crit-threshold modifiers** — expanded crit ranges applied where the roll actually happens.
- **Die manipulation and resistance bypass** — adjustments to the rolled result and to how damage is applied.
- **Unified overview** — one panel listing every conditional effect currently live on a character, so nothing is silently forgotten mid-combat.

---

## Development

```bash
npm test        # node:test pure-logic suite, no dependencies
```

The rule engine's kernels are unit-tested; anything touching Foundry's dialogs,
hooks, or the dnd5e roll pipeline is verified manually in a running world.

---

Built for one table, shared in case it's useful to yours.
