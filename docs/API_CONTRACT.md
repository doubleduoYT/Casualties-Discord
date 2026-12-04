# Shared contract v1 — proposed baseline

Canonical types: src/shared/contract.ts. Both agents use these types. Changes require coordinated review.

- Stats are finite 0–100; higher hunger/thirst values mean MORE satisfied (100 full/hydrated). UI labels should be Satiety/Hydration to avoid confusion.
- tick(elapsedSeconds): finite nonnegative seconds, capped to 300 per call; core validates inputs and owns time progression. No wall-clock reads in core.
- snapshot(): detached read-only snapshot. Client never mutates state.
- dispatch(action): result includes success/failure and resulting snapshot. Core validates costs and action eligibility; failed actions do not change state.
- Inventory uses item IDs and integer quantities. MVP item definitions are core-owned.
- save/load: schema versioned; load validates unknown input and rejects invalid data without changing current state.
- StoragePort is asynchronous and implemented by runtime adapter; use one save key initially.
- No Discord-specific data in shared state. Optional future event extension is a contract change.

The contract is a proposed starting point, not an implementation or verified Sunbird API.
