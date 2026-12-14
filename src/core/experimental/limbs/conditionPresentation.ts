import type { ExperimentalBodyCondition } from "./condition";
import { PART_IDS, type PartId } from "./index";

export type PartAppearance = "hurt" | "bleeding" | "impaired";
export interface ConditionPresentation {
  /** Cosmetic input only. The caller still owns authoritative stance precedence. */
  stance: "incapacitated" | "exhausted" | null;
  reaction: "pain" | null;
  expression: "hurt" | "tired" | null;
  strideScale: number;
  parts: Partial<Record<PartId, PartAppearance>>;
}

/** Adapt synthetic condition reads for a pose, expression and manifest condition selection. */
export function presentBodyCondition(body: ExperimentalBodyCondition, alertness: number, out: ConditionPresentation): ConditionPresentation {
  if (!Number.isFinite(alertness) || alertness < 0 || alertness > 1) throw new RangeError("Invalid cosmetic alertness");
  const summary = body.summarize();
  for (const id of PART_IDS) {
    const part = body.readPart(id);
    if (part.bleed >= 0.35) out.parts[id] = "bleeding";
    else if (part.impairment >= 0.5) out.parts[id] = "impaired";
    else if (part.pain >= 0.45 || part.integrity <= 0.6) out.parts[id] = "hurt";
    else delete out.parts[id];
  }
  out.stance = alertness <= 0.1 ? "incapacitated" : alertness < 0.35 || summary.legMobility < 0.55 ? "exhausted" : null;
  out.reaction = out.stance !== "incapacitated" && summary.meanPain >= 0.14 ? "pain" : null;
  out.expression = summary.meanPain >= 0.08 ? "hurt" : out.stance ? "tired" : null;
  out.strideScale = out.stance === "incapacitated" ? 0 : summary.legMobility;
  return out;
}
