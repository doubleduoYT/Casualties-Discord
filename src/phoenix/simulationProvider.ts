/**
 * The ONLY place that chooses the simulation provider.
 *
 * Today `src/core/` does not exist, so the clearly-labelled development mock
 * is used and the UI shows a "Preview — mock simulation" banner. When Codex
 * lands the core, replace the body of `createSimulation` with the core's
 * factory and set `isMock: false`. No other client file imports the mock.
 */
import type { SimulationApi } from "../client/contracts/simulation";
import { createMockSimulation, MOCK_PROVIDER_ID } from "../client/dev-mocks/mockSimulation";

export interface SimulationProvider {
  api: SimulationApi;
  id: string;
  isMock: boolean;
}

export function createSimulation(): SimulationProvider {
  return { api: createMockSimulation(), id: MOCK_PROVIDER_ID, isMock: true };
}
