import en from "../../locales/en.json";
import ko from "../../locales/ko.json";

export type Locale = "en" | "ko";
export type MessageKey = keyof typeof en;

const TABLES: Record<Locale, Record<string, string>> = { en, ko };

/** Maps Discord's locale string ("ko", "en-US", ...) to a supported locale. */
export function resolveLocale(pref: string | null | undefined): Locale {
  const p = (pref ?? "").toLowerCase();
  return p.startsWith("ko") ? "ko" : "en";
}

export class I18n {
  constructor(public locale: Locale = "en") {}

  has(key: string): boolean {
    return key in TABLES[this.locale] || key in TABLES.en;
  }

  /** Looks up `key`, falling back to English, then to `fallback` or the key. */
  t(key: MessageKey | (string & {}), params: Record<string, string | number> = {}, fallback?: string): string {
    const raw = TABLES[this.locale][key] ?? TABLES.en[key] ?? fallback ?? key;
    return raw.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
  }

  /** Label for simulation-provided text: prefer its key, else its raw label. */
  label(item: { labelKey?: string; label: string }): string {
    return item.labelKey && this.has(item.labelKey) ? this.t(item.labelKey) : item.label;
  }
}
