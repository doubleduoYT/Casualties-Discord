import { describe, expect, it } from "vitest";
import en from "../../locales/en.json";
import ko from "../../locales/ko.json";
import { createMockSimulation } from "../../src/client/dev-mocks/mockSimulation";
import { I18n, resolveLocale } from "../../src/client/i18n";
import { buildView, meter, type MenuId, type View } from "../../src/client/ui/viewModels";
import { ICONS } from "../../src/client/ui/viewModels";

const ALL: MenuId[] = ["main", "status", "health", "inventory", "feed", "drink", "treatPart", "treatItem", "explore", "character", "appearance"];

function ctx(locale: "en" | "ko", sim = createMockSimulation()) {
  return { sim, c: { i18n: new I18n(locale), petVisible: true, mock: true, characters: sim.listCharacters() } };
}

function texts(v: View): string[] {
  if (v.kind === "choice") return [v.title, v.message ?? "", ...v.options.map((o) => o.label)];
  return [v.title, ...v.sections.flatMap((s) => (s.type === "text" ? [s.title ?? "", s.text] : s.buttons.map((b) => b.label)))];
}

describe("locales", () => {
  it("English and Korean have the same keys and placeholders", () => {
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort());
    for (const k of Object.keys(en) as (keyof typeof en)[]) {
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(ph(ko[k]), k).toEqual(ph(en[k]));
    }
  });
  it("resolves Discord locale strings", () => {
    expect(resolveLocale("ko")).toBe("ko");
    expect(resolveLocale("en-US")).toBe("en");
    expect(resolveLocale(undefined)).toBe("en");
  });
});

describe("view models", () => {
  it("every menu renders in both languages without raw keys", () => {
    for (const loc of ["en", "ko"] as const) {
      const { sim, c } = ctx(loc);
      for (const id of ALL) {
        const v = buildView(id, "leftLeg", sim.getSnapshot(), c);
        for (const s of texts(v)) expect(s, `${loc}:${id}`).not.toMatch(/\b(menu|status|vital|health|treat|palette|cond)\.[a-z]/);
      }
    }
  });

  it("main menu shows the mock banner and toggles sleep/wake from the core state", () => {
    const { sim, c } = ctx("en");
    const main = buildView("main", undefined, sim.getSnapshot(), c);
    expect(main.kind === "choice" && main.title).toMatch(/mock/i);
    const sleepOpt = main.kind === "choice" ? main.options.find((o) => o.action.kind === "dispatch" && o.action.action.type === "sleep") : null;
    expect(sleepOpt).toBeTruthy();
    sim.dispatch({ type: "sleep" });
    const again = buildView("main", undefined, sim.getSnapshot(), c);
    expect(again.kind === "choice" && again.options.some((o) => o.action.kind === "dispatch" && o.action.action.type === "wake")).toBe(true);
  });

  it("feeding lists only food and dispatches the inventory id", () => {
    const { sim, c } = ctx("ko");
    const v = buildView("feed", undefined, sim.getSnapshot(), c);
    expect(v.kind).toBe("choice");
    if (v.kind !== "choice") return;
    expect(v.title).toContain("먹이");
    expect(v.options).toHaveLength(1);
    expect(v.options[0].action).toEqual({ kind: "dispatch", action: { type: "feed", inventoryId: "inv1" } });
  });

  it("treatment flow: injured part, then matching supplies only", () => {
    const { sim, c } = ctx("en");
    expect(buildView("treatPart", undefined, sim.getSnapshot(), c)).toMatchObject({ message: "Nothing needs treatment." });
    sim.dispatch({ type: "physicalImpact", severity: 1 });
    const parts = buildView("treatPart", undefined, sim.getSnapshot(), c);
    expect(parts.kind === "choice" && parts.options[0].action).toEqual({ kind: "menu", menu: "treatItem", arg: "leftLeg" });
    const items = buildView("treatItem", "leftLeg", sim.getSnapshot(), c);
    expect(items.kind === "choice" && items.options.map((o) => o.label)).toEqual(["Bandage ×2"]);
  });

  it("status page renders meters", () => {
    expect(meter(0)).toBe("□□□□□□□□□□ 0");
    expect(meter(100)).toBe("■■■■■■■■■■ 100");
    expect(meter(55)).toMatch(/^■{6}□{4} 55$/);
  });

  it("uses only res:// Mana icons", () => {
    for (const i of Object.values(ICONS)) expect(i).toMatch(/^res:\/\/ic_mana_[a-z_]+$/);
  });
});
