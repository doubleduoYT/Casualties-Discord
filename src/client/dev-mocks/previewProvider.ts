/** DEVELOPMENT ONLY: provider for the preview build and client tests. */
import type { SimulationProvider } from "../../phoenix/provider";
import { MOCK_PROVIDER_ID, MockSimulation } from "./mockSimulation";

export function createPreviewProvider(): SimulationProvider {
  return { port: new MockSimulation(), id: MOCK_PROVIDER_ID, isMock: true };
}
