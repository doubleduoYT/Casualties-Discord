# Architecture v0.1 (proposed baseline)

A pure TypeScript simulation owns all persistent gameplay state. Native client reads snapshots and dispatches actions. No Unity/Godot runtime dependency. Discord events are optional local inputs and must not include message content or user IDs.

```text
Sunbird native UI <-> Phoenix adapter <-> Pet controller
                                             |
                                     SimulationPort
                                             |
                                  Simulation core + storage
```

- src/shared/: versioned engine/client contract, no platform dependencies.
- src/core/: deterministic simulation, inventory, medical systems, persistence validation.
- src/client/: pet behavior, presentation, movement, input and settings.
- src/phoenix/: verified runtime integration, storage, lifecycle and rendering.
- tests/: core, client and cross-module integration.
- Optional Phoenix Motion integration only after its real API exists; no mandatory dependency.

MVP: one independently drawn placeholder pet; health, hunger, thirst, energy, happiness; feed, drink, rest, wake; visible status; local save; safe teardown. No exploration, advanced body mechanics or multiplayer until MVP works.

Time: core receives elapsed seconds explicitly, not wall clock. Client controls scheduling and may cap catch-up. No Discord activity rewards in first MVP. Rendering failure must not corrupt simulation. All input validation belongs to core.

Proposed technology, not a validated plugin: TypeScript plus a build system selected after inspecting a pinned Sunbird example. Native overlay feasibility, image rendering and touch pass-through are release gates.
