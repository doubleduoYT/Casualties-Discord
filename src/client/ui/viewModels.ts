/**
 * Platform-neutral menus and pages built from a simulation snapshot. The
 * Phoenix layer turns them into `ui.choose` sheets and `ui.openPage` pages.
 * Icons are Mana drawables verified in Sunbird docs/phoenix-356207.json.
 */
import type { CharacterSnapshot, CharacterSummary, SimulationAction } from "../contracts/simulation";
import type { I18n } from "../i18n";
import { PALETTE_IDS } from "../sprites/palettes";

export type MenuId =
  | "main"
  | "status"
  | "health"
  | "inventory"
  | "feed"
  | "drink"
  | "treatPart"
  | "treatItem"
  | "explore"
  | "character"
  | "appearance";

export type UiAction =
  | { kind: "dispatch"; action: SimulationAction }
  | { kind: "menu"; menu: MenuId; arg?: string }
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
  petVisible: boolean;
  mock: boolean;
  characters: readonly CharacterSummary[];
}

export const ICONS = {
  status: "res://ic_mana_emoji_grinning_face_with_smiling_eyes",
  health: "res://ic_mana_emoji_face_with_head_bandage",
  inventory: "res://ic_mana_experimental_lootbox",
  feed: "res://ic_mana_emoji_face_savoring_food",
  drink: "res://ic_mana_watering_can",
  sleep: "res://ic_mana_emoji_sleeping_face",
  treat: "res://ic_mana_emoji_face_with_medical_mask",
  explore: "res://ic_mana_star_shooting",
  character: "res://ic_mana_new_user_simple",
  appearance: "res://ic_mana_paintbrush_thick",
  pet: "res://ic_mana_candy",
  visibility: "res://ic_mana_eye_plus",
} as const;

/** Text meter that renders in any font: 10 cells. */
export function meter(value: number): string {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const filled = Math.round(v / 10);
  return "■".repeat(filled) + "□".repeat(10 - filled) + ` ${v}`;
}

const dispatch = (action: SimulationAction): UiAction => ({ kind: "dispatch", action });
const menu = (m: MenuId, arg?: string): UiAction => ({ kind: "menu", menu: m, arg });

export function buildView(id: MenuId, arg: string | undefined, s: CharacterSnapshot, ctx: ViewContext): View {
  const { i18n } = ctx;
  const t = i18n.t.bind(i18n);
  const name = s.name;
  switch (id) {
    case "main": {
      const options: UiOption[] = [
        { label: t("menu.status"), icon: ICONS.status, action: menu("status") },
        { label: t("menu.health"), icon: ICONS.health, action: menu("health") },
        { label: t("menu.inventory"), icon: ICONS.inventory, action: menu("inventory") },
        { label: t("menu.feed"), icon: ICONS.feed, action: menu("feed") },
        { label: t("menu.drink"), icon: ICONS.drink, action: menu("drink") },
        s.status.sleeping
          ? { label: t("menu.wake"), icon: ICONS.sleep, action: dispatch({ type: "wake" }) }
          : { label: t("menu.sleep"), icon: ICONS.sleep, action: dispatch({ type: "sleep" }) },
        { label: t("menu.treat"), icon: ICONS.treat, action: menu("treatPart") },
        { label: t("menu.explore"), icon: ICONS.explore, action: menu("explore") },
        { label: t("menu.pet"), icon: ICONS.pet, action: { kind: "petNow" } },
        { label: t("menu.play"), icon: ICONS.explore, action: { kind: "toss" } },
        { label: t("menu.character"), icon: ICONS.character, action: menu("character") },
        { label: t("menu.appearance"), icon: ICONS.appearance, action: menu("appearance") },
        { label: t(ctx.petVisible ? "menu.hidePet" : "menu.showPet"), icon: ICONS.visibility, action: { kind: "toggleVisible" } },
      ];
      return { kind: "choice", title: ctx.mock ? `${name} · ${t("plugin.mockBanner")}` : t("menu.title", { name }), options };
    }
    case "status": {
      const v = s.vitals;
      const vitals = (["energy", "satiety", "hydration", "mood", "health", "pain"] as const)
        .map((k) => `${t(`vital.${k}`)}\n${meter(v[k])}`)
        .join("\n");
      const sections: PageSectionView[] = [];
      if (ctx.mock) sections.push({ type: "text", text: t("plugin.mockBanner") });
      sections.push({ type: "text", title: t("status.vitals"), text: vitals });
      sections.push({ type: "text", title: t("status.condition"), text: conditionText(s, i18n) });
      sections.push({
        type: "buttons",
        buttons: [
          { label: t("menu.feed"), icon: ICONS.feed, action: menu("feed") },
          { label: t("menu.drink"), icon: ICONS.drink, action: menu("drink") },
          { label: t("menu.health"), icon: ICONS.health, action: menu("health") },
        ],
      });
      return { kind: "page", title: t("status.title", { name }), sections };
    }
    case "health": {
      const lines = s.body.map((p) => {
        const flags = [
          p.bleeding && t("health.bleeding"),
          p.fractured && t("health.fractured"),
          p.bandaged && t("health.bandaged"),
        ].filter(Boolean) as string[];
        return `${i18n.label(p)} — ${Math.round(p.condition * 100)}% · ${flags.length ? flags.join(", ") : t("health.intact")}`;
      });
      const injured = s.body.some(needsTreatment);
      return {
        kind: "page",
        title: t("health.title", { name }),
        sections: [
          { type: "text", title: t("vital.health"), text: `${meter(s.vitals.health)}\n${t("vital.pain")}: ${meter(s.vitals.pain)}` },
          { type: "text", text: lines.join("\n") || t("health.noInjuries") },
          ...(injured ? [{ type: "buttons" as const, buttons: [{ label: t("menu.treat"), icon: ICONS.treat, action: menu("treatPart") }] }] : []),
        ],
      };
    }
    case "inventory": {
      if (s.inventory.length === 0) return { kind: "page", title: t("inventory.title"), sections: [{ type: "text", text: t("inventory.empty") }] };
      const buttons: UiOption[] = s.inventory.map((it) => {
        const label = `${i18n.label(it)} ${t("inventory.quantity", { n: it.quantity })}`;
        if (it.tags.includes("food")) return { label, icon: ICONS.feed, action: dispatch({ type: "feed", inventoryId: it.id }) };
        if (it.tags.includes("drink")) return { label, icon: ICONS.drink, action: dispatch({ type: "drink", inventoryId: it.id }) };
        if (it.tags.includes("medical")) return { label, icon: ICONS.treat, action: menu("treatPart") };
        return { label, action: { kind: "none" } };
      });
      return { kind: "page", title: t("inventory.title"), sections: [{ type: "buttons", buttons }] };
    }
    case "feed":
    case "drink": {
      const tag = id === "feed" ? "food" : "drink";
      const items = s.inventory.filter((i) => i.tags.includes(tag) && i.quantity > 0);
      return {
        kind: "choice",
        title: t(id === "feed" ? "feed.title" : "drink.title", { name }),
        message: items.length ? undefined : t(id === "feed" ? "feed.none" : "drink.none"),
        options: items.map((it) => ({
          label: `${i18n.label(it)} ${t("inventory.quantity", { n: it.quantity })}`,
          icon: id === "feed" ? ICONS.feed : ICONS.drink,
          action: dispatch(id === "feed" ? { type: "feed", inventoryId: it.id } : { type: "drink", inventoryId: it.id }),
        })),
      };
    }
    case "treatPart": {
      const parts = s.body.filter(needsTreatment);
      return {
        kind: "choice",
        title: t("treat.choosePart"),
        message: parts.length ? undefined : t("treat.noInjuries"),
        options: parts.map((p) => ({
          label: `${i18n.label(p)} (${[p.bleeding && t("health.bleeding"), p.fractured && t("health.fractured")].filter(Boolean).join(", ")})`,
          icon: ICONS.treat,
          action: menu("treatItem", p.id),
        })),
      };
    }
    case "treatItem": {
      const part = s.body.find((p) => p.id === arg);
      const items = part
        ? s.inventory.filter(
            (i) => i.quantity > 0 && ((part.bleeding && i.tags.includes("bandage")) || (part.fractured && i.tags.includes("splint")) || i.tags.includes("painkiller")),
          )
        : [];
      return {
        kind: "choice",
        title: t("treat.chooseItem"),
        message: items.length ? undefined : t("treat.noSupplies"),
        options: items.map((it) => ({
          label: `${i18n.label(it)} ${t("inventory.quantity", { n: it.quantity })}`,
          icon: ICONS.treat,
          action: dispatch({ type: "treat", partId: part!.id, inventoryId: it.id }),
        })),
      };
    }
    case "explore":
      return {
        kind: "choice",
        title: t("explore.title"),
        options: [5, 15, 30].map((n) => ({
          label: t("explore.minutes", { n }),
          icon: ICONS.explore,
          action: dispatch({ type: "explore", durationMinutes: n }),
        })),
      };
    case "character":
      return {
        kind: "choice",
        title: t("character.title"),
        options: ctx.characters.map((c) => ({
          label: c.characterId === s.characterId ? `✓ ${c.name}` : c.name,
          icon: ICONS.character,
          action: dispatch({ type: "selectCharacter", characterId: c.characterId }),
        })),
      };
    case "appearance":
      return {
        kind: "choice",
        title: t("appearance.title"),
        options: PALETTE_IDS.map((p) => ({
          label: p === s.appearance.palette ? `✓ ${t(`palette.${p}`)}` : t(`palette.${p}`),
          icon: ICONS.appearance,
          action: dispatch({ type: "setAppearance", appearance: { ...s.appearance, palette: p, customColors: undefined } }),
        })),
      };
  }
}

export function needsTreatment(p: { bleeding: boolean; fractured: boolean }) {
  return p.bleeding || p.fractured;
}

export function conditionText(s: CharacterSnapshot, i18n: I18n): string {
  const t = i18n.t.bind(i18n);
  const st = s.status;
  const out: string[] = [];
  if (st.dead) out.push(t("cond.dead"));
  else if (st.unconscious) out.push(t("cond.unconscious"));
  if (st.sleeping) out.push(t("cond.sleeping"));
  if (st.exploring) out.push(t("cond.exploring"));
  if (!st.canWalk && !st.sleeping && !st.dead) out.push(t("cond.cannotWalk"));
  else if (st.limp > 0.3) out.push(t("cond.limping"));
  return out.length ? out.join(", ") : t("cond.ok");
}
