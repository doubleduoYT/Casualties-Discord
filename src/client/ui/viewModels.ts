/**
 * Platform-neutral menus and pages built from a shared-contract snapshot.
 * The Phoenix layer turns them into `ui.choose` sheets and `ui.openPage`
 * pages. Icons are Mana drawables verified in Sunbird docs/phoenix-356207.json.
 *
 * MVP scope (docs/ARCHITECTURE.md): status, inventory, feed, drink, rest,
 * wake, plus client-only cosmetics (pet, play, colours, show/hide).
 * Eligibility is NOT decided here: the core validates every action and the
 * UI shows its refusal reason.
 */
import type { PetAction, PetSnapshot } from "../../shared/contract";
import type { I18n } from "../i18n";
import { PALETTE_IDS } from "../sprites/palettes";

export type MenuId = "main" | "status" | "inventory" | "feed" | "drink" | "appearance";

export type UiAction =
  | { kind: "dispatch"; action: PetAction }
  | { kind: "menu"; menu: MenuId; arg?: string }
  | { kind: "setPalette"; palette: string }
  | { kind: "toggleVisible" }
  | { kind: "petNow" }
  | { kind: "toss" }
  | { kind: "none" };

export interface UiOption {
  label: string;
  icon?: string;
  danger?: boolean;
  action: UiAction;
}

export interface ChoiceView {
  kind: "choice";
  title: string;
  message?: string;
  options: UiOption[];
}

export type PageSectionView =
  | { type: "text"; title?: string; text: string }
  | { type: "buttons"; title?: string; buttons: UiOption[] };

export interface PageView {
  kind: "page";
  title: string;
  sections: PageSectionView[];
}

export type View = ChoiceView | PageView;

export interface ViewContext {
  i18n: I18n;
  petName: string;
  petVisible: boolean;
  mock: boolean;
  palette: string;
}

export const ICONS = {
  status: "res://ic_mana_emoji_grinning_face_with_smiling_eyes",
  inventory: "res://ic_mana_experimental_lootbox",
  feed: "res://ic_mana_emoji_face_savoring_food",
  drink: "res://ic_mana_watering_can",
  sleep: "res://ic_mana_emoji_sleeping_face",
  play: "res://ic_mana_star_shooting",
  appearance: "res://ic_mana_paintbrush_thick",
  pet: "res://ic_mana_candy",
  visibility: "res://ic_mana_eye_plus",
} as const;

/**
 * Which item ids feed and which give water. The v1 contract carries only
 * item ids, so this mirrors the core's MVP definitions (PR #1: `oat-bar`,
 * `water-flask`). Unknown ids are still listed in the inventory; the core
 * remains the judge of what each item does.
 */
export const ITEM_ROLES: Readonly<Record<string, "feed" | "drink">> = {
  "oat-bar": "feed",
  "water-flask": "drink",
};

export const STAT_ORDER = ["health", "satiety", "hydration", "energy", "happiness"] as const;

/** Text meter that renders in any font: 10 cells. */
export function meter(value: number): string {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const filled = Math.round(v / 10);
  return "■".repeat(filled) + "□".repeat(10 - filled) + ` ${v}`;
}

export function itemLabel(i18n: I18n, itemId: string): string {
  return i18n.t(`item.${itemId}`, {}, itemId);
}

const dispatch = (action: PetAction): UiAction => ({ kind: "dispatch", action });
const menu = (m: MenuId, arg?: string): UiAction => ({ kind: "menu", menu: m, arg });

/** Known items with no stack in the inventory (what "Restock supplies" would recreate). */
export function missingSupplies(s: PetSnapshot): string[] {
  return Object.keys(ITEM_ROLES).filter((id) => !s.inventory.some((e) => e.itemId === id && e.quantity > 0));
}

const restock = (t: (k: string) => string): UiOption => ({ label: t("menu.resupply"), icon: ICONS.inventory, action: dispatch({ type: "resupply" }) });

export function buildView(id: MenuId, _arg: string | undefined, s: PetSnapshot, ctx: ViewContext): View {
  const { i18n } = ctx;
  const t = i18n.t.bind(i18n);
  const name = ctx.petName;
  switch (id) {
    case "main": {
      const options: UiOption[] = [
        { label: t("menu.status"), icon: ICONS.status, action: menu("status") },
        { label: t("menu.inventory"), icon: ICONS.inventory, action: menu("inventory") },
        { label: t("menu.feed"), icon: ICONS.feed, action: menu("feed") },
        { label: t("menu.drink"), icon: ICONS.drink, action: menu("drink") },
        s.condition === "sleeping"
          ? { label: t("menu.wake"), icon: ICONS.sleep, action: dispatch({ type: "wake" }) }
          : { label: t("menu.rest"), icon: ICONS.sleep, action: dispatch({ type: "rest" }) },
        { label: t("menu.pet"), icon: ICONS.pet, action: { kind: "petNow" } },
        { label: t("menu.play"), icon: ICONS.play, action: { kind: "toss" } },
        { label: t("menu.appearance"), icon: ICONS.appearance, action: menu("appearance") },
        { label: t(ctx.petVisible ? "menu.hidePet" : "menu.showPet"), icon: ICONS.visibility, action: { kind: "toggleVisible" } },
      ];
      // Appended, never inserted: indices 0-8 above stay stable (CORE-002 review).
      if (missingSupplies(s).length > 0) options.push(restock(t));
      return { kind: "choice", title: ctx.mock ? `${name} · ${t("plugin.mockBanner")}` : t("menu.title", { name }), options };
    }
    case "status": {
      const stats = STAT_ORDER.map((k) => `${t(`stat.${k}`)}\n${meter(s.stats[k])}`).join("\n");
      const sections: PageSectionView[] = [];
      if (ctx.mock) sections.push({ type: "text", text: t("plugin.mockBanner") });
      sections.push({ type: "text", title: t("status.vitals"), text: stats });
      sections.push({ type: "text", title: t("status.condition"), text: conditionText(s, i18n) });
      sections.push({
        type: "buttons",
        buttons: [
          { label: t("menu.feed"), icon: ICONS.feed, action: menu("feed") },
          { label: t("menu.drink"), icon: ICONS.drink, action: menu("drink") },
          s.condition === "sleeping"
            ? { label: t("menu.wake"), icon: ICONS.sleep, action: dispatch({ type: "wake" }) }
            : { label: t("menu.rest"), icon: ICONS.sleep, action: dispatch({ type: "rest" }) },
        ],
      });
      return { kind: "page", title: t("status.title", { name }), sections };
    }
    case "inventory": {
      if (s.inventory.length === 0)
        return { kind: "page", title: t("inventory.title"), sections: [{ type: "text", text: t("inventory.empty") }, { type: "buttons", buttons: [restock(t)] }] };
      const buttons: UiOption[] = s.inventory.map((it) => {
        const label = `${itemLabel(i18n, it.itemId)} ${t("inventory.quantity", { n: it.quantity })}`;
        const role = ITEM_ROLES[it.itemId];
        if (role === "feed") return { label, icon: ICONS.feed, action: dispatch({ type: "feed", itemId: it.itemId }) };
        if (role === "drink") return { label, icon: ICONS.drink, action: dispatch({ type: "drink", itemId: it.itemId }) };
        return { label, action: { kind: "none" } };
      });
      // Always offered here, so it can be discovered; the core refuses a no-op.
      buttons.push(restock(t));
      return { kind: "page", title: t("inventory.title"), sections: [{ type: "buttons", buttons }] };
    }
    case "feed":
    case "drink": {
      const items = s.inventory.filter((i) => ITEM_ROLES[i.itemId] === id && i.quantity > 0);
      return {
        kind: "choice",
        title: t(id === "feed" ? "feed.title" : "drink.title", { name }),
        message: items.length ? undefined : t(id === "feed" ? "feed.none" : "drink.none"),
        options: items.map((it) => ({
          label: `${itemLabel(i18n, it.itemId)} ${t("inventory.quantity", { n: it.quantity })}`,
          icon: id === "feed" ? ICONS.feed : ICONS.drink,
          action: dispatch({ type: id, itemId: it.itemId }),
        })),
      };
    }
    case "appearance":
      return {
        kind: "choice",
        title: t("appearance.title"),
        options: PALETTE_IDS.map((p) => ({
          label: p === ctx.palette ? `✓ ${t(`palette.${p}`)}` : t(`palette.${p}`),
          icon: ICONS.appearance,
          action: { kind: "setPalette", palette: p },
        })),
      };
  }
}

export function conditionText(s: PetSnapshot, i18n: I18n): string {
  const t = i18n.t.bind(i18n);
  const out = [t(`cond.${s.condition}`)];
  const missing = missingSupplies(s);
  if (missing.length > 0 && s.condition !== "dead") out.push(t("hint.resupply", { items: missing.map((id) => itemLabel(i18n, id)).join(", ") }));
  if (s.condition === "awake" || s.condition === "sleeping") {
    const hints: string[] = [];
    if (s.stats.satiety <= 30) hints.push(t("hint.hungry"));
    if (s.stats.hydration <= 25) hints.push(t("hint.thirsty"));
    if (s.stats.energy <= 25 && s.condition === "awake") hints.push(t("hint.tired"));
    out.push(hints.length ? hints.join(", ") : t("hint.ok"));
  }
  return out.join(" · ");
}
