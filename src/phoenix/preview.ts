/**
 * PREVIEW bundle entry (mock simulation). Built as
 * dist/casualties-discord-preview.js with a "Preview" description, for
 * renderer/device checks before the core is merged. Saves go to a separate
 * key (`preview.sim.v1`), so a preview never touches a real save.
 */
import { createPreviewProvider } from "../client/dev-mocks/previewProvider";
import { startPlugin } from "./plugin";
import { getPhoenix } from "./sunbird-api";

const px = getPhoenix();
if (px) startPlugin(px, createPreviewProvider());
