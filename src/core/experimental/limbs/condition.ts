import { PART_IDS, type PartId } from "./index";

const MAX_TICK_SECONDS = 300;
type ConditionKey = "integrity" | "pain" | "bleed" | "impairment";
interface PartCondition {
  integrity: number;
  pain: number;
  bleed: number;
  impairment: number;
}
export interface ConditionSample extends Readonly<PartCondition> {
  readonly id: PartId;
  readonly mobility: number;
}
export type ConditionInput = Readonly<Partial<PartCondition>>;
export interface BodySummary {
  readonly meanIntegrity: number;
  readonly meanPain: number;
  readonly legMobility: number;
  readonly totalBleed: number;
}

const indexes = new Map(PART_IDS.map((id, index) => [id, index]));
const leg = /Thigh|Shin|Foot/;
const channels: readonly ConditionKey[] = ["integrity", "pain", "bleed", "impairment"];
const ratio = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
const mobility = (p: PartCondition) => p.integrity * (1 - 0.65 * p.impairment) * (1 - 0.35 * p.pain);

/** Isolated synthetic-model experiment. No persistent or gameplay authority. */
export class ExperimentalBodyCondition {
  private readonly states = PART_IDS.map((): PartCondition => ({ integrity: 1, pain: 0, bleed: 0, impairment: 0 }));

  /** Replace one or more normalized channels after validating the entire input. */
  setPart(id: PartId, sample: ConditionInput): void {
    const index = indexes.get(id);
    if (index === undefined) throw new RangeError("Unknown anatomical part");
    const part = this.states[index];
    for (const key of Object.keys(sample)) {
      if (!channels.includes(key as ConditionKey) || !ratio(sample[key as ConditionKey]!)) {
        throw new RangeError("Invalid part condition channel");
      }
    }
    for (const key of channels) if (Object.hasOwn(sample, key)) part[key] = sample[key]!;
  }

  /** One step per whole second, with a bounded catch-up window per call. */
  advance(seconds: number): void {
    if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > MAX_TICK_SECONDS) {
      throw new RangeError("Expected whole condition seconds in [0, 300]");
    }
    for (let tick = 0; tick < seconds; tick++) {
      for (const p of this.states) {
        if (p.integrity < 1) p.integrity = Math.min(1, p.integrity + 0.0002 * (1 - p.bleed));
        if (p.bleed > 0) p.bleed = Math.max(0, p.bleed - 0.002);
        if (p.pain > 0) p.pain = Math.max(0, p.pain - 0.001);
        if (p.impairment > 0) p.impairment = Math.max(0, p.impairment - 0.0001);
      }
    }
  }

  readPart(id: PartId): ConditionSample {
    const i = indexes.get(id);
    if (i === undefined) throw new RangeError("Unknown anatomical part");
    const part = this.states[i];
    return { id, ...part, mobility: mobility(part) };
  }

  summarize(): BodySummary {
    let integrity = 0, pain = 0, bleed = 0, legs = 0, count = 0;
    for (let i = 0; i < this.states.length; i++) {
      const p = this.states[i];
      integrity += p.integrity;
      pain += p.pain;
      bleed += p.bleed;
      if (leg.test(PART_IDS[i])) { legs += mobility(p); count++; }
    }
    return { meanIntegrity: integrity / this.states.length, meanPain: pain / this.states.length,
      legMobility: legs / count, totalBleed: bleed };
  }
}
