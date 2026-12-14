/**
 * Plugin settings on Sunbird's plugin page (`phoenix.settings.define`).
 * Titles are fixed when defined, so they use the language chosen at load; a
 * language change applies after the plugin reloads (we say so in a toast).
 * Each property of the returned object reads the user's current value.
 */
import type { I18n } from "../client/i18n";
import type { SettingSpec } from "./sunbird-api";

export interface SettingsValues {
  readonly language: "auto" | "en" | "ko";
  readonly showPet: boolean;
  readonly size: number;
  readonly opacity: number;
  readonly floorOffset: number;
  readonly wander: boolean;
  readonly speed: "0.5" | "0.75" | "1" | "1.5" | "2";
  readonly reducedMotion: boolean;
  readonly batterySaver: boolean;
  readonly maxFps: "15" | "24" | "30";
  readonly discordEvents: boolean;
  readonly notifications: boolean;
  readonly speech: boolean;
  /**
   * CLIENT-003: "static" draws the legacy still sprite that Sunbird 9823d96 can show (default, compatibility).
   * "articulated" (experimental, LIMB-RENDER-003) draws the 16-part character as discrete stills.
   * "animated" needs node ids Sunbird does not expose.
   */
  readonly renderMode: "static" | "articulated" | "animated";
  readonly placement: "bottom" | "top";
  /** Articulated renderer: "software" pre-rotates part images (default); "native" uses unverified native rotation. */
  readonly limbRotation: "software" | "native";
  /** Articulated renderer skin: "default" placeholder or a built-in pack. */
  readonly skin: "default" | "patchwork" | "frost";
}

export interface SettingsHandlers {
  onLanguage(v: string): void;
  onPetChange(): void;
  onMotionChange(): void;
  onSpeech?(v: boolean): void;
  onDiscordEvents(v: boolean): void;
  openMenu(): void;
  resetPosition(): void;
  discardSave(): void;
  rendererDiagnostic(): void;
  /** Build-flavour default for renderMode (legacy "static" when absent). */
  defaultRenderMode?: SettingsValues["renderMode"];
  onRenderMode(v: string): void;
  onPlacement(v: string): void;
}

export function settingsSchema(i18n: I18n, h: SettingsHandlers): Record<string, SettingSpec> {
  const t = i18n.t.bind(i18n);
  return {
    language: {
      type: "select",
      title: `${t("settings.language")} / Language / 언어`,
      options: [
        { value: "auto", label: t("settings.language.auto") },
        { value: "en", label: "English" },
        { value: "ko", label: "한국어" },
      ],
      default: "auto",
      onChange: h.onLanguage,
    },
    showPet: { type: "switch", title: t("settings.showPet"), description: t("settings.showPet.desc"), default: true, onChange: h.onPetChange },
    size: { type: "number", title: t("settings.size"), description: t("settings.size.desc"), default: 72, onChange: h.onPetChange },
    opacity: { type: "number", title: t("settings.opacity"), description: t("settings.opacity.desc"), default: 100, onChange: h.onPetChange },
    floorOffset: { type: "number", title: t("settings.floorOffset"), description: t("settings.floorOffset.desc"), default: 120, onChange: h.onPetChange },
    wander: { type: "switch", title: t("settings.wander"), default: true, onChange: h.onPetChange },
    speed: {
      type: "select",
      title: t("settings.speed"),
      options: [
        { value: "0.5", label: "0.5×" },
        { value: "0.75", label: "0.75×" },
        { value: "1", label: "1×" },
        { value: "1.5", label: "1.5×" },
        { value: "2", label: "2×" },
      ],
      default: "1",
      onChange: h.onMotionChange,
    },
    reducedMotion: { type: "switch", title: t("settings.reducedMotion"), description: t("settings.reducedMotion.desc"), default: false, onChange: h.onMotionChange },
    batterySaver: { type: "switch", title: t("settings.batterySaver"), description: t("settings.batterySaver.desc"), default: false, onChange: h.onMotionChange },
    maxFps: {
      type: "select",
      title: t("settings.maxFps"),
      options: [
        { value: "15", label: "15" },
        { value: "24", label: "24" },
        { value: "30", label: "30" },
      ],
      default: "24",
      onChange: h.onMotionChange,
    },
    discordEvents: { type: "switch", title: t("settings.discordEvents"), description: t("settings.discordEvents.desc"), default: true, onChange: h.onDiscordEvents },
    speech: { type: "switch", title: t("settings.speech"), description: t("settings.speech.desc"), default: true, onChange: h.onSpeech },
    notifications: { type: "switch", title: t("settings.notifications"), default: true },
    openMenu: { type: "button", title: t("settings.openMenu"), onPress: h.openMenu },
    resetPosition: { type: "button", title: t("settings.resetPosition"), onPress: h.resetPosition },
    discardSave: { type: "button", title: t("settings.discardSave"), description: t("settings.discardSave.desc"), onPress: h.discardSave },
    renderMode: {
      type: "select",
      title: t("settings.renderMode"),
      description: t("settings.renderMode.desc"),
      options: [
        { value: "static", label: t("settings.renderMode.static") },
        { value: "articulated", label: t("settings.renderMode.articulated") },
        { value: "animated", label: t("settings.renderMode.animated") },
      ],
      default: h.defaultRenderMode ?? "static",
      onChange: h.onRenderMode,
    },
    skin: {
      type: "select",
      title: t("settings.skin"),
      description: t("settings.skin.desc"),
      options: [
        { value: "default", label: t("settings.skin.default") },
        { value: "patchwork", label: t("settings.skin.patchwork") },
        { value: "frost", label: t("settings.skin.frost") },
      ],
      default: "default",
      onChange: h.onPetChange,
    },
    limbRotation: {
      type: "select",
      title: t("settings.limbRotation"),
      description: t("settings.limbRotation.desc"),
      options: [
        { value: "software", label: t("settings.limbRotation.software") },
        { value: "native", label: t("settings.limbRotation.native") },
      ],
      default: "software",
      onChange: h.onPetChange,
    },
    placement: {
      type: "select",
      title: t("settings.placement"),
      description: t("settings.placement.desc"),
      options: [
        { value: "bottom", label: t("settings.placement.bottom") },
        { value: "top", label: t("settings.placement.top") },
      ],
      default: "bottom",
      onChange: h.onPlacement,
    },
    rendererDiagnostic: { type: "button", title: t("settings.rendererDiag"), description: t("settings.rendererDiag.desc"), onPress: h.rendererDiagnostic },
  };
}

/** Clamps user-entered numbers into safe ranges. */
export function sanitize(v: SettingsValues) {
  const n = (x: unknown, lo: number, hi: number, d: number) => (typeof x === "number" && Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d);
  return {
    size: n(v.size, 40, 128, 72),
    opacity: n(v.opacity, 20, 100, 100) / 100,
    floorOffset: n(v.floorOffset, 0, 400, 120),
    speed: Math.max(0.25, Math.min(3, parseFloat(v.speed) || 1)),
    maxFps: parseInt(v.maxFps, 10) || 24,
  };
}
