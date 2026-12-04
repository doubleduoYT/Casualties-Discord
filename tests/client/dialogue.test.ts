import { describe, expect, it } from "vitest";
import { DialogueEngine, DEFAULT_POOLS, moodTrigger, parseCustomDialogue } from "../../src/client/dialogue/engine";
describe("local pet dialogue", () => {
  it("uses per-skin pools, preserving fallback and deliberate empty pools", () => {
    const custom = parseCustomDialogue(JSON.stringify({diaGlobal:{pet:["[wave]Hi![/wave]"],Passive:[],unknown:["ignored"]}}));
    const d = new DialogueEngine(DEFAULT_POOLS.en, custom, () => 0);
    expect(d.trigger("Passive")).toBe(false);
    expect(d.trigger("pet")).toBe(true);
    expect(d.tick(1).text).toBe("Hi!");
    expect(d.trigger("hungry")).toBe(false);
    expect(d.trigger("hungry",true)).toBe(true);
    expect(d.tick(1).text).toContain("My stomach");
  });
  it("types unicode characters, pauses at punctuation and hides", () => {
    const d = new DialogueEngine({pet:["🐾!가"]});
    d.trigger("pet");
    expect(d.tick(0).text).toBe("🐾");
    expect(d.tick(.04).text).toBe("🐾!");
    expect(d.tick(.1).text).toBe("🐾!");
    expect(d.tick(.3).text).toBe("🐾!가");
    for(let i=0;i<7;i++) d.tick(1);
    expect(d.frame().speaking).toBe(false);
  });
  it("suppresses speech while muted or asleep and clears active speech", () => {
    const d = new DialogueEngine(DEFAULT_POOLS.ko);
    expect(d.trigger("pet")).toBe(true);
    d.setSleeping(true);
    expect(d.frame().text).toBe("");
    expect(d.trigger("pet",true)).toBe(false);
    d.setSleeping(false);
    d.setMuted(true);
    expect(d.trigger("pet",true)).toBe(false);
  });
  it("validates bounded data and ignores unknown keys", () => {
    expect(()=>parseCustomDialogue("{}")).toThrow();
    expect(()=>parseCustomDialogue(JSON.stringify({diaGlobal:{pet:[123]}}))).toThrow();
    expect(()=>parseCustomDialogue(JSON.stringify({diaGlobal:{pet:["a".repeat(161)]}}))).toThrow();
    expect(()=>parseCustomDialogue(" ".repeat(32769))).toThrow();
    expect(parseCustomDialogue('{"diaGlobal":{"__proto__":["x"],"pet":["<b>plain</b>"]}}')).toEqual({pet:["<b>plain</b>"]});
  });
  it("does not restart a line on repeated priority events, but permits a distinct priority event", () => {
    const d = new DialogueEngine({beingDragged:["Hold on!"],fell:["Ouch!"]});
    expect(d.trigger("beingDragged", true)).toBe(true);
    for (let i = 0; i < 30; i++) {
      expect(d.trigger("beingDragged", true)).toBe(false);
      d.tick(.04);
    }
    expect(d.frame().text).toBe("Hold on!");
    expect(d.frame().typing).toBe(false);
    expect(d.trigger("fell", true)).toBe(true);
    expect(d.tick(1).text).toBe("Ouch!");
  });

  it("selects care dialogue from read-only mood inputs", () => {
    expect(moodTrigger({satiety:80,hydration:10,energy:90,happiness:90})).toBe("thirsty");
    expect(moodTrigger({satiety:80,hydration:80,energy:90,happiness:90})).toBe("HappyPassive");
  });
});
