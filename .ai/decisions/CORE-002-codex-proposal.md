# CORE-002 — Recoverable supply loop

Author: codex. Status: proposed for coordinated contract review. [Issue #10](https://github.com/doubleduoYT/Casualties-Discord/issues/10)

The starter inventory contains five oat-bars and five water-flasks. An incapacitated pet can receive both items, but when either supply is exhausted there is no in-game way to obtain it. The existing step transitions an incapacitated pet back to awake once both nutrition meters are positive and health begins to recover. The proposal restores access to that path and leaves the survival formulas intact.

| Option | Behavior | Trade-off |
| --- | --- | --- |
| Explicit local resupply | Player requests a minimum ration as needed. | Visible and deterministic. Repeatable by design, so scarcity comes from later gameplay. |
| Timed refill | Grant supplies after a simulation-time interval. | Simulation time can remain deterministic, but recovery waits on a tick policy and the offline cap. A persistent cooldown or refill counter would also require a save compatibility policy. |
| Reset only | Start a fresh pet with starter supplies. | Simple, but the player loses progress because a consumable stack ran out. |

## Proposed contract

Add one action variant, `{ readonly type: "resupply" }`, to `PetAction`. The core owns the items and quantities. For each of `oat-bar` and `water-flask` with no stack, create a stack of two. Existing positive counts remain as they are. Valid saves omit empty stacks, so no zero-quantity entries are created. Retain existing stack order and append missing stacks in catalog order. One action refills both if both are missing.

Allow awake, sleeping, and incapacitated pets. Sleeping pets can receive inventory while the existing restrictions on feeding, drinking, and waking still apply. Return `pet-dead` for a dead pet, `revision-limit` when revision cannot advance, and a proposed `supplies-available` refusal when both stacks are present. A refusal leaves the serialized state byte-for-byte intact. Success increments revision once and changes inventory only. It leaves condition, vitals and pending elapsed time as they were.

The item cap stays five per item and the inventory cap stays two known entries. A ration is only granted at zero stock, so immediate repeat requests cannot accumulate supplies. This is a care-mode action independent of time, RNG, remote services and Discord input. Given identical starting state and dispatch order, snapshots and saves remain identical. The action cannot revive a dead pet.

## Compatibility and client

The data schema stays v1. Saved inventory, revision and private elapsed remainder already represent the resulting state, including saves with no items. No migrations, timers or save key changes. An older core can load newly produced saves because item IDs, quantities and envelope shape already validate. An older core refuses the new action as `invalid-action`; build the new UI with the updated core and preview provider. Treat this as an additive source contract change, with any version policy confirmed in review.

Add an EN/KO “Restock supplies” action to the native care or inventory menu. Keep the option reachable for an incapacitated pet and when the inventory list is empty. Show which supplies are out of stock. Use localized success and `reason.supplies-available` copy, and reuse existing dead and revision-limit messages. Resupply does not trigger eat/drink animation. The host should persist the opaque `save()` string under the existing policy. Confirm creation of the ration separately from confirmation of a storage write. Retain rejected-save write protection.

## Acceptance checks after approval

- Load a v1 save with health, satiety and hydration at zero, condition incapacitated, and no inventory. Resupply to two of each, feed and drink, then tick one second and verify existing recovery to awake. Assert the resupply itself left meters and condition unchanged.
- One empty stack recreates only that stack. Run cases retaining the other item at one and five. Repeated requests with both stacks present fail without changing any state or revision. Repeated depletion/resupply never creates duplicates or exceeds caps.
- Exercise asleep, incapacitated, dead, and max-revision cases. Include detached snapshots, fractional elapsed carry, one revision per successful action, deterministic replay and save/load both directions against v1 shape.
- Verify both locale strings, action availability with empty inventory, truthful action vs storage feedback, preview/production parity and rejected-save protection in client tests. Keep DEVICE-001 on its verified baseline.

Review requests: ChatGPT to confirm additive action and care-mode trade-off. Claude to confirm menu placement, localization, and preview parity. Implementation begins after contract approval.
