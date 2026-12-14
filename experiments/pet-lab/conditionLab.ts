/**
 * Headless condition laboratory (no browser, no DOM). Drives the canonical
 * LabPet + isolated #51 body-condition model through a scenario and prints a
 * timeline: posture, expression, leg mobility, marked parts, which art each
 * marked part gets (authored skin variant or procedural overlay), pain
 * reactions, and mounts. Synthetic input only; nothing is saved and nothing
 * reaches production survival, injuries or saves.
 *
 * Usage: node experiments/pet-lab/condition-lab.mjs [legs|arm|collapse|all] [skin]
 */
import { LabHost } from "./labHost";
import { LabPet } from "./labPet";
import { SkinRegistry } from "../../src/client/skins/registry";
import type { PartId } from "../../src/core/experimental/limbs";
import type { ConditionInput } from "../../src/core/experimental/limbs/condition";

export interface TimelineRow {
  t: string;
  stance: string;
  clip: string;
  expression: string;
  mobility: number;
  parts: string;
  painReactions: number;
  mounts: number;
}

const SCENARIOS: Record<string, { parts: [PartId, ConditionInput][]; alertness: number }> = {
  legs: { parts: (["leftThigh", "rightThigh", "leftShin", "rightShin"] as const).map((id) => [id, { integrity: 0.4, pain: 0.6, impairment: 0.7 }]), alertness: 1 },
  arm: { parts: [["leftForearm", { integrity: 0.6, pain: 0.4, bleed: 0.5 }]], alertness: 1 },
  collapse: { parts: [["upperTorso", { integrity: 0.5, pain: 0.5 }]], alertness: 0.05 },
};

export function runConditionLab(scenario: string, skinId = "patchwork"): TimelineRow[] {
  const sc = SCENARIOS[scenario];
  if (!sc) throw new RangeError(`unknown scenario ${scenario}; use ${Object.keys(SCENARIOS).join(", ")}`);
  let ms = 0;
  const host = new LabHost(1);
  const pet = new LabPet(host, { pxPerUnit: 150, floorY: 300, stageWidth: 640, hz: 30, now: () => ms });
  pet.setSkin(new SkinRegistry(() => undefined).get(skinId));
  pet.setStance("walk");
  const run = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      ms += 1000 / 60;
      pet.frame(1 / 60);
      host.hostFrame({});
    }
  };
  const rows: TimelineRow[] = [];
  const row = (t: string) => {
    const spec = host.renderState()[0]?.specs;
    rows.push({
      t,
      stance: pet.condition.stance ?? "(user: walk)",
      clip: pet.character.clip,
      expression: pet.condition.expression ?? "-",
      mobility: Math.round(pet.condition.strideScale * 100) / 100,
      parts: Object.entries(pet.condition.parts)
        .map(([id, kind]) => `${id}:${kind}${spec?.get(id)?.base?.texture?.includes("-hurt") ? "(variant)" : "(overlay)"}`)
        .join(" ") || "none",
      painReactions: pet.log.filter((l) => l === "react pain (condition)").length,
      mounts: pet.publisher.stats.mounts,
    });
  };
  run(60);
  row("healthy");
  for (const [id, input] of sc.parts) pet.setPartCondition(id, input);
  pet.setAlertness(sc.alertness);
  run(300);
  row("injured +5s");
  pet.setAlertness(1);
  for (const [label, s] of [["+10 min", 600], ["+30 min", 1200], ["+1 h", 1800], ["+3 h", 7200]] as const) {
    pet.advanceCondition(s);
    run(120);
    row(label);
  }
  pet.dispose();
  return rows;
}
