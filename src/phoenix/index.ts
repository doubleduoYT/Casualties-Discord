/** Bundle entry: runs inside Sunbird's QuickJS with a global `phoenix`. */
import { startPlugin } from "./plugin";
import { getPhoenix } from "./sunbird-api";

const px = getPhoenix();
if (px) startPlugin(px);
