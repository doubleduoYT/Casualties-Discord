import { describe, expect, it } from "vitest";
import en from "../../locales/en.json";
import ko from "../../locales/ko.json";
import { MockSimulation, mockSave } from "../../src/client/dev-mocks/mockSimulation";
import { I18n, resolveLocale } from "../../src/client/i18n";
import { buildView, conditionText, ICONS, itemLabel, meter, type MenuId, type View } from "../../src/client/ui/viewModels";

const ALL: MenuId[] = ["main", "status", "inventory", "feed", "drink", "appearance"];
/** Every refusal code the core (PR #1) can return. */
const CORE_REASONS = ["invalid-action", "pet-dead", "revision-limit", "cannot-rest", "cannot-wake", "pet-sleeping", "invalid-item", "out-of-stock", "stat-full", "invalid-save", "supplies-available"];

function ctx(locale: "en" | "ko", sim = new MockSimulation()) {
  const i18n = new I18n(locale);
  return { sim, c: { i18n, petName: i18n.t("pet.defaultName"), petVisible: true, mock: true, palette: "slate" } };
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
  it("has a message for every core refusal reason and MVP item", () => {
    for (const r of CORE_REASONS) expect(en, r).toHaveProperty([`reason.${r}`]);
    expect(itemLabel(new I18n("ko"), "oat-bar")).toBe("오트바");
    expect(itemLabel(new I18n("en"), "mystery")).toBe("mystery");
  });
  it("preview banner describes the mock build without claiming the core is missing (core merged in INT-001)", () => {
    expect(en["plugin.mockBanner"]).not.toMatch(/not merged/i);
    expect(ko["plugin.mockBanner"]).not.toMatch(/미병합/);
    const { sim, c } = ctx("en");
    expect(buildView("main", undefined, sim.snapshot(), c).title).toContain("Preview build — mock simulation");
    expect(buildView("main", undefined, sim.snapshot(), { ...c, mock: false }).title).not.toContain("Preview");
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
        const v = buildView(id, undefined, sim.snapshot(), c);
        for (const s of texts(v)) expect(s, `${loc}:${id}`).not.toMatch(/\b(menu|status|stat|palette|cond|hint|item|feed|drink)\.[a-z]/);
      }
    }
  });

  it("main menu shows the mock banner and toggles rest/wake from the core condition", () => {
    const { sim, c } = ctx("en");
    const main = buildView("main", undefined, sim.snapshot(), c);
    expect(main.kind === "choice" && main.title).toMatch(/mock/i);
    expect(main.kind === "choice" && main.options.some((o) => o.action.kind === "dispatch" && o.action.action.type === "rest")).toBe(true);
    sim.dispatch({ type: "rest" });
    const again = buildView("main", undefined, sim.snapshot(), c);
    expect(again.kind === "choice" && again.options.some((o) => o.action.kind === "dispatch" && o.action.action.type === "wake")).toBe(true);
  });

  it("feeding lists only food and dispatches the core item id", () => {
    const { sim, c } = ctx("ko");
    const v = buildView("feed", undefined, sim.snapshot(), c);
    expect(v.kind).toBe("choice");
    if (v.kind !== "choice") return;
    expect(v.title).toContain("먹이");
    expect(v.options).toHaveLength(1);
    expect(v.options[0].label).toBe("오트바 ×5");
    expect(v.options[0].action).toEqual({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    const d = buildView("drink", undefined, sim.snapshot(), c);
    expect(d.kind === "choice" && d.options[0].action).toEqual({ kind: "dispatch", action: { type: "drink", itemId: "water-flask" } });
  });

  it("empty stock shows a message instead of options", () => {
    const sim = new MockSimulation();
    sim.load(mockSave({ inventory: [] }));
    const { c } = ctx("en", sim);
    expect(buildView("feed", undefined, sim.snapshot(), c)).toMatchObject({ message: "No food in the inventory.", options: [] });
    expect(texts(buildView("inventory", undefined, sim.snapshot(), c))).toContain("Inventory is empty.");
  });

  it("status page shows all five contract stats with Fullness/Hydration wording", () => {
    const { sim, c } = ctx("en");
    const v = buildView("status", undefined, sim.snapshot(), c);
    const all = texts(v).join("\n");
    for (const w of ["Health", "Fullness", "Hydration", "Energy", "Happiness"]) expect(all).toContain(w);
    expect(all).not.toMatch(/Hunger|Thirst\b/);
  });

  it("condition text follows the core condition", () => {
    const sim = new MockSimulation();
    const i18n = new I18n("en");
    sim.load(mockSave({ stats: { health: 0 }, condition: "incapacitated" }));
    expect(conditionText(sim.snapshot(), i18n)).toMatch(/Collapsed/);
    sim.load(mockSave({ stats: { satiety: 10 } }));
    expect(conditionText(sim.snapshot(), i18n)).toBe("Awake · Hungry");
  });

  it("meters", () => {
    expect(meter(0)).toBe("□□□□□□□□□□ 0");
    expect(meter(100)).toBe("■■■■■■■■■■ 100");
    expect(meter(55)).toMatch(/^■{6}□{4} 55$/);
  });

  it("uses only res:// Mana icons", () => {
    for (const i of Object.values(ICONS)) expect(i).toMatch(/^res:\/\/ic_mana_[a-z_]+$/);
  });
});
