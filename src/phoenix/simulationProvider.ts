/**
 * The ONLY place that chooses the simulation provider.
 *
 * Until Codex's core (PR #1, `Simulation` in src/core/index.ts) is merged
 * into develop, the clearly-labelled development mock is used and the UI
 * shows a "Preview — mock simulation" banner. INT-001 replaces the body with
 * `new Simulation()` and `isMock: false`; no other file imports the mock.
 */
import type { SimulationPort } from "../shared/contract";
import { MOCK_PROVIDER_ID, MockSimulation } from "../client/dev-mocks/mockSimulation";

export interface SimulationProvider {
  port: SimulationPort;
  id: string;
  isMock: boolean;
}

export function createSimulation(): SimulationProvider {
  return { port: new MockSimulation(), id: MOCK_PROVIDER_ID, isMock: true };
}
