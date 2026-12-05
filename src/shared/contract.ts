/** Engine-independent contract; proposed v1, not a Sunbird API. */
export const CONTRACT_VERSION = 1 as const;

export interface PetStats {
  readonly health: number;
  readonly satiety: number;
  readonly hydration: number;
  readonly energy: number;
  readonly happiness: number;
}

export type PetCondition = "awake" | "sleeping" | "incapacitated" | "dead";

export interface InventoryEntry {
  readonly itemId: string;
  readonly quantity: number;
}

export interface PetSnapshot {
  readonly schemaVersion: typeof CONTRACT_VERSION;
  readonly revision: number;
  readonly petId: string;
  readonly stats: PetStats;
  readonly condition: PetCondition;
  readonly inventory: readonly InventoryEntry[];
}

export type PetAction =
  | { readonly type: "feed"; readonly itemId: string }
  | { readonly type: "drink"; readonly itemId: string }
  | { readonly type: "resupply" }
  | { readonly type: "rest" }
  | { readonly type: "wake" };

export type ActionResult =
  | { readonly ok: true; readonly snapshot: PetSnapshot }
  | { readonly ok: false; readonly reason: string; readonly snapshot: PetSnapshot };

export interface SimulationPort {
  snapshot(): PetSnapshot;
  tick(elapsedSeconds: number): PetSnapshot;
  dispatch(action: PetAction): ActionResult;
  save(): string;
  load(serialized: string): ActionResult;
}

export interface StoragePort {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
}
