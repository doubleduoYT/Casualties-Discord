/**
 * DEVELOPMENT MOCK — NOT THE SIMULATION.
 *
 * A stand-in `SimulationApi` so the client can be built and exercised before
 * Codex's `src/core/` exists. Rates are arbitrary placeholders chosen only to
 * make the UI move; they are NOT game balance and must not be copied into the
 * core. The plugin labels itself "Preview (mock simulation)" whenever this is
 * the active provider. Delete the wiring to this file once the core lands.
 */
import type {
  ActionResult,
  Appearance,
  BodyPartState,
  CharacterSnapshot,
  CharacterSummary,
  InventoryItem,
  SimulationAction,
  SimulationApi,
  SimulationEvent,
} from "../contracts/simulation";

export const MOCK_PROVIDER_ID = "dev-mock";

const clamp = (v: number) => Math.max(0, Math.min(100, v));

interface MockState {
  snapshot: CharacterSnapshot;
  characters: CharacterSummary[];
}

function initialBody(): BodyPartState[] {
  const part = (id: string, locomotion = false): BodyPartState => ({
    id,
    labelKey: `body.${id}`,
    label: id,
    condition: 1,
    bleeding: false,
    fractured: false,
    bandaged: false,
    locomotion,
  });
  return [part("head"), part("torso"), part("leftArm"), part("rightArm"), part("leftLeg", true), part("rightLeg", true)];
}

function initialInventory(): InventoryItem[] {
  return [
    { id: "inv1", itemId: "food.ration", labelKey: "item.ration", label: "Ration", quantity: 3, tags: ["food"] },
    { id: "inv2", itemId: "drink.water", labelKey: "item.water", label: "Water", quantity: 3, tags: ["drink"] },
    { id: "inv3", itemId: "med.bandage", labelKey: "item.bandage", label: "Bandage", quantity: 2, tags: ["medical", "bandage"] },
    { id: "inv4", itemId: "med.splint", labelKey: "item.splint", label: "Splint", quantity: 1, tags: ["medical", "splint"] },
  ];
}

export function createMockSimulation(): SimulationApi {
  const defaultAppearance: Appearance = { preset: "blob", palette: "slate" };
  const state: MockState = {
    characters: [
      { characterId: "c1", name: "Unit-01", appearance: defaultAppearance },
      { characterId: "c2", name: "Unit-02", appearance: { preset: "blob", palette: "moss" } },
    ],
    snapshot: {
      revision: 1,
      characterId: "c1",
      name: "Unit-01",
      appearance: defaultAppearance,
      vitals: { energy: 80, satiety: 70, hydration: 75, mood: 60, health: 100, pain: 0 },
      status: {
        sleeping: false,
        unconscious: false,
        dead: false,
        canWalk: true,
        canRun: true,
        canJump: true,
        limp: 0,
        posture: "standing",
        exploring: false,
      },
      body: initialBody(),
      inventory: initialInventory(),
    },
  };
  const listeners = new Set<(s: CharacterSnapshot) => void>();
  const eventListeners = new Set<(e: SimulationEvent) => void>();
  let exploreLeft = 0;

  const commit = (mutate: (s: CharacterSnapshot) => void, events: SimulationEvent[] = []) => {
    const next: CharacterSnapshot = structuredCloneSafe(state.snapshot);
    mutate(next);
    deriveStatus(next);
    next.revision = state.snapshot.revision + 1;
    state.snapshot = next;
    for (const l of listeners) l(next);
    for (const e of events) for (const l of eventListeners) l(e);
  };

  const consume = (s: CharacterSnapshot, inventoryId: string, tag: string): InventoryItem | null => {
    const item = s.inventory.find((i) => i.id === inventoryId);
    if (!item || item.quantity <= 0 || !item.tags.includes(tag)) return null;
    (item as { quantity: number }).quantity -= 1;
    s.inventory = s.inventory.filter((i) => i.quantity > 0);
    return item;
  };

  const refuse = (reasonKey: string): ActionResult => ({ ok: false, reasonKey });

  return {
    getSnapshot: () => state.snapshot,
    listCharacters: () => state.characters,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    onEvent(l) {
      eventListeners.add(l);
      return () => eventListeners.delete(l);
    },
    dispatch(action: SimulationAction): ActionResult {
      const s = state.snapshot;
      if (s.status.dead) return refuse("sim.refused.dead");
      switch (action.type) {
        case "feed": {
          let itemId = "";
          let ok = false;
          commit((n) => {
            const item = consume(n, action.inventoryId, "food");
            if (!item) return;
            ok = true;
            itemId = item.itemId;
            n.vitals.satiety = clamp(n.vitals.satiety + 30);
          }, []);
          if (!ok) return refuse("sim.refused.noItem");
          emit(eventListeners, { type: "ate", itemId });
          return { ok: true };
        }
        case "drink": {
          let itemId = "";
          let ok = false;
          commit((n) => {
            const item = consume(n, action.inventoryId, "drink");
            if (!item) return;
            ok = true;
            itemId = item.itemId;
            n.vitals.hydration = clamp(n.vitals.hydration + 35);
          });
          if (!ok) return refuse("sim.refused.noItem");
          emit(eventListeners, { type: "drank", itemId });
          return { ok: true };
        }
        case "sleep":
          if (s.status.sleeping) return refuse("sim.refused.alreadyAsleep");
          commit((n) => (n.status.sleeping = true), [{ type: "fellAsleep" }]);
          return { ok: true };
        case "wake":
          if (!s.status.sleeping) return refuse("sim.refused.notAsleep");
          commit((n) => (n.status.sleeping = false), [{ type: "wokeUp" }]);
          return { ok: true };
        case "treat": {
          let ok = false;
          let itemId = "";
          commit((n) => {
            const part = n.body.find((p) => p.id === action.partId);
            const inv = n.inventory.find((i) => i.id === action.inventoryId);
            if (!part || !inv) return;
            const tag = inv.tags.includes("splint") ? "splint" : "bandage";
            if (tag === "bandage" && !part.bleeding) return;
            if (tag === "splint" && !part.fractured) return;
            if (!consume(n, action.inventoryId, tag)) return;
            ok = true;
            itemId = inv.itemId;
            const p = part as { bleeding: boolean; fractured: boolean; bandaged: boolean; condition: number };
            if (tag === "bandage") {
              p.bleeding = false;
              p.bandaged = true;
            } else p.fractured = false;
            p.condition = Math.min(1, p.condition + 0.2);
          });
          if (!ok) return refuse("sim.refused.cannotTreat");
          emit(eventListeners, { type: "treated", partId: action.partId, itemId });
          return { ok: true };
        }
        case "explore":
          if (s.status.sleeping) return refuse("sim.refused.asleep");
          if (s.status.exploring) return refuse("sim.refused.busy");
          exploreLeft = Math.max(1, action.durationMinutes) * 60;
          commit((n) => (n.status.exploring = true));
          return { ok: true };
        case "pet":
          commit((n) => (n.vitals.mood = clamp(n.vitals.mood + 2)));
          return { ok: true };
        case "selectCharacter": {
          const c = state.characters.find((x) => x.characterId === action.characterId);
          if (!c) return refuse("sim.refused.unknownCharacter");
          commit((n) => {
            n.characterId = c.characterId;
            n.name = c.name;
            n.appearance = c.appearance;
          });
          return { ok: true };
        }
        case "setAppearance":
          commit((n) => (n.appearance = action.appearance));
          state.characters = state.characters.map((c) =>
            c.characterId === s.characterId ? { ...c, appearance: action.appearance } : c,
          );
          return { ok: true };
        case "discordActivity":
          if (action.kind === "mentionReceived" || action.kind === "reactionAdded")
            commit((n) => (n.vitals.mood = clamp(n.vitals.mood + action.count)));
          return { ok: true };
        case "physicalImpact": {
          if (action.severity < 0.5) return { ok: true };
          const sev = Math.min(1, action.severity);
          commit(
            (n) => {
              const leg = n.body.find((p) => p.id === "leftLeg") as { condition: number; bleeding: boolean } | undefined;
              if (leg) {
                leg.condition = Math.max(0, leg.condition - 0.15 * sev);
                if (sev > 0.8) leg.bleeding = true;
              }
              n.vitals.pain = clamp(n.vitals.pain + 15 * sev);
            },
            [{ type: "injured", partId: "leftLeg", severity: sev }],
          );
          return { ok: true };
        }
      }
    },
    advance(dt: number) {
      if (!(dt > 0)) return;
      const t = Math.min(dt, 3600);
      const events: SimulationEvent[] = [];
      commit((n) => {
        const v = n.vitals;
        if (n.status.sleeping) {
          v.energy = clamp(v.energy + t * 0.05);
          if (v.energy >= 100) {
            n.status.sleeping = false;
            events.push({ type: "wokeUp" });
          }
        } else v.energy = clamp(v.energy - t * 0.01);
        v.satiety = clamp(v.satiety - t * 0.008);
        v.hydration = clamp(v.hydration - t * 0.01);
        v.pain = clamp(v.pain - t * 0.02);
        if (n.status.exploring) {
          exploreLeft -= t;
          if (exploreLeft <= 0) {
            n.status.exploring = false;
            n.inventory = [...n.inventory, { id: `inv${n.revision}`, itemId: "food.ration", label: "Ration", labelKey: "item.ration", quantity: 1, tags: ["food"] }];
            events.push({ type: "explorationFinished", foundItemIds: ["food.ration"] });
          }
        }
      }, events);
    },
    serialize: () => ({ v: 1, snapshot: state.snapshot, characters: state.characters }),
    restore(data: unknown) {
      const d = data as { v?: number; snapshot?: CharacterSnapshot; characters?: CharacterSummary[] } | null;
      if (!d || d.v !== 1 || !d.snapshot) return;
      state.snapshot = d.snapshot;
      if (d.characters) state.characters = d.characters;
    },
  };
}

function emit(ls: Set<(e: SimulationEvent) => void>, e: SimulationEvent) {
  for (const l of ls) l(e);
}

function deriveStatus(n: CharacterSnapshot) {
  const legs = n.body.filter((p) => p.locomotion);
  const worst = legs.reduce((m, p) => Math.min(m, p.fractured ? 0.2 : p.condition), 1);
  n.status.limp = Math.max(0, Math.min(1, 1 - worst));
  n.status.canWalk = worst > 0.1 && !n.status.sleeping;
  n.status.canRun = worst > 0.6 && n.vitals.energy > 15 && !n.status.sleeping;
  n.status.canJump = worst > 0.5 && !n.status.sleeping;
  n.status.posture = n.status.sleeping ? "lying" : "standing";
  n.vitals.health = clamp(
    (n.body.reduce((s, p) => s + p.condition, 0) / Math.max(1, n.body.length)) * 100 -
      n.body.filter((p) => p.bleeding).length * 5,
  );
}

/** QuickJS has `JSON` but not `structuredClone`; snapshots are plain data. */
function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
