/** Cosmetic, local-only speech. DeskSaw behavior reference: dialogueManager.gd
 * and CustomDialogueTemplate.json (c8fabd4); implementation and sample lines
 * are original. No host APIs, game state mutations, audio, or network access.
 */
export const TRIGGERS = ["start","Passive","HappyPassive","LowPassive","VeryLowPassive","beingDragged","getUp","getUpPet","fell","screamBIG","hungry","thirsty","sleepy","reallySleepy","pet","petReject","Full","EatReject","EatBad","EatOk","EatGood","drank","wokeUp","recovered"] as const;
export type Trigger = typeof TRIGGERS[number];
export type Pools = Partial<Record<Trigger, readonly string[]>>;
export type SpeechFrame = { text: string; typing: boolean; speaking: boolean };
const keys = new Set<string>(TRIGGERS);
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const MAX_JSON = 32768, MAX_LINE = 160, MAX_POOL = 24;
export function parseCustomDialogue(raw: string): Pools {
  if (typeof raw !== "string" || raw.length > MAX_JSON) throw new Error("Dialogue package too large");
  const parsed: unknown = JSON.parse(raw);
  if (!record(parsed) || !record(parsed.diaGlobal)) throw new Error("Expected diaGlobal object");
  const out: Pools = {};
  for (const [key, value] of Object.entries(parsed.diaGlobal)) {
    if (!keys.has(key)) continue;
    if (!Array.isArray(value) || value.length > MAX_POOL) throw new Error("Invalid dialogue pool: " + key);
    const lines: string[] = [];
    for (const line of value) {
      if (typeof line !== "string" || line.length > MAX_LINE || /[\u0000-\u001f\u007f]/.test(line)) throw new Error("Invalid dialogue line: " + key);
      // Remove only known DeskSaw effect tags. All other content is plain text.
      const clean = line.replace(/\[\/?(?:shake|wave)\]/gi, "").trim();
      if (clean) lines.push(clean);
    }
    out[key as Trigger] = lines;
  }
  return out;
}
export const DEFAULT_POOLS: Record<"en"|"ko", Pools> = {
  en: {
    start:["Oh, hello there!"], Passive:["It's quiet here."], HappyPassive:["Today feels nice."],
    LowPassive:["I could use a little company."], VeryLowPassive:["Can we rest for a bit?"],
    hungry:["My stomach is rumbling."], thirsty:["A sip of water would be nice."],
    sleepy:["My eyes are getting heavy."], reallySleepy:["I need a nap..."],
    pet:["Hehe, that tickles!"], petReject:["Not right now, please."],
    beingDragged:["Whoa, where are we going?"], fell:["Oof!"], getUp:["I'm okay!"],
    EatOk:["Thanks for the snack!"], EatGood:["Yum!"], Full:["I'm full."],
    drank:["Much better."], wokeUp:["Good morning!"], recovered:["I feel a little better now."]
  },
  ko: {
    start:["어, 안녕!"], Passive:["여기는 조용하네."], HappyPassive:["오늘 기분이 좋아!"],
    LowPassive:["조금만 같이 있어 줘."], VeryLowPassive:["잠깐 쉬어도 될까?"],
    hungry:["배에서 꼬르륵 소리가 나."], thirsty:["물 한 모금 마시고 싶어."],
    sleepy:["눈이 자꾸 감겨."], reallySleepy:["잠깐 자야겠어..."],
    pet:["헤헤, 간지러워!"], petReject:["지금은 조금만 쉬고 싶어."],
    beingDragged:["우앗, 어디 가는 거야?"], fell:["으앗!"], getUp:["괜찮아!"],
    EatOk:["간식 고마워!"], EatGood:["맛있다!"], Full:["배불러."],
    drank:["이제 좀 살겠다."], wokeUp:["잘 잤어!"], recovered:["조금 나아진 것 같아."]
  }
};
export function moodTrigger(stats: {satiety:number;hydration:number;energy:number;happiness:number}): Trigger {
  if (stats.hydration < 25) return "thirsty";
  if (stats.satiety < 25) return "hungry";
  if (stats.energy < 10) return "reallySleepy";
  if (stats.energy < 30) return "sleepy";
  if (stats.happiness < 15) return "VeryLowPassive";
  if (stats.happiness < 40) return "LowPassive";
  return stats.happiness >= 80 ? "HappyPassive" : "Passive";
}
export class DialogueEngine {
  private chars: string[] = [];
  private activeTrigger: Trigger | null = null;
  private shown = 0;
  private nextAt = 0;
  private clock = 0;
  private cooldownUntil = 0;
  private hideAt = 0;
  private muted = false;
  private sleeping = false;
  constructor(private defaults: Pools, private custom: Pools = {}, private random: () => number = Math.random) {}
  setPools(defaults: Pools, custom: Pools = {}) { this.defaults = defaults; this.custom = custom; this.clear(); }
  setMuted(value: boolean) { this.muted = value; if (value) this.clear(); }
  setSleeping(value: boolean) { this.sleeping = value; if (value) this.clear(); }
  trigger(key: Trigger, priority = false): boolean {
    if (this.muted || this.sleeping || (!priority && (this.chars.length > 0 || this.clock < this.cooldownUntil))) return false;
    // A repeated priority event must not reset the currently displayed line.
    // Callers should still emit interactions on transitions, not every frame.
    if (this.activeTrigger === key && this.chars.length > 0) return false;
    const pool = this.custom[key] ?? this.defaults[key];
    if (!pool?.length) return false;
    const n = this.random();
    const i = Number.isFinite(n) ? Math.max(0, Math.min(pool.length - 1, Math.floor(n * pool.length))) : 0;
    this.chars = Array.from(pool[i]);
    if (!this.chars.length) return false;
    this.activeTrigger = key;
    this.shown = 0;
    this.nextAt = this.clock;
    this.hideAt = Infinity;
    this.cooldownUntil = this.clock + 5;
    return true;
  }
  tick(seconds: number): SpeechFrame {
    if (Number.isFinite(seconds) && seconds > 0) this.clock += Math.min(seconds, 1);
    while (this.shown < this.chars.length && this.clock >= this.nextAt) {
      const ch = this.chars[this.shown++];
      this.nextAt += /[,.!?。！？]/.test(ch) ? 0.32 : 0.04;
      if (this.shown === this.chars.length) this.hideAt = this.nextAt + Math.max(2, Math.min(6, this.chars.length * 0.12));
    }
    if (this.clock >= this.hideAt) this.clear();
    return this.frame();
  }
  frame(): SpeechFrame {
    return {text:this.chars.slice(0,this.shown).join(""),typing:this.shown < this.chars.length,speaking:this.chars.length > 0};
  }
  clear() { this.chars = []; this.activeTrigger = null; this.shown = 0; this.hideAt = Infinity; }
}
