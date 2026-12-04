/** INT-001: production entry uses the real simulation, never the preview mock. */
import { Simulation } from "../core";
import { startPlugin } from "./plugin";
import { getPhoenix } from "./sunbird-api";

const px = getPhoenix();
if (px) startPlugin(px, { port: new Simulation(), id: "core", isMock: false });
