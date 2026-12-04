/**
 * What the plugin entry needs from a simulation provider. The provider is
 * INJECTED by the build entry, so the production bundle never contains the
 * development mock:
 *  - src/phoenix/preview.ts    -> preview build with the mock (until INT-001)
 *  - production entry (INT-001) -> `new Simulation()` from src/core, no mock
 * `build.mjs` checks the production module graph for dev-mocks.
 */
import type { SimulationPort } from "../shared/contract";

export interface SimulationProvider {
  port: SimulationPort;
  id: string;
  /** Mock providers show a banner and save under a separate key. */
  isMock: boolean;
}
