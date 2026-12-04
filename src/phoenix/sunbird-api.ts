/**
 * The subset of Sunbird's plugin API this plugin uses, described in our own
 * words. Every member was checked against sunbird-tools/sunbird@9823d96
 * `crates/runtime/phoenix.d.ts` and the mobile runtime sources; see
 * docs/handoffs/claude.md "Verified platform facts". We do not vendor
 * phoenix.d.ts (EUPL-1.2); these declarations only describe its shape.
 *
 * Members marked optional may be absent on a given build or permission set
 * and are always feature-checked before use.
 */

export type Remover = (() => void) & { update?(id?: string): void };

/** Opaque gateway hook point, compared by identity by the runtime. */
export interface Sig<P> {
  readonly __payload?: P;
}

export interface GatewayHooks<P> {
  before?(payload: P): P | false | void;
  after?(payload: P, ok: boolean): void;
}

export interface UiContext {
  channelId: string | null;
  currentUserId: string | null;
  reply(text: string): string;
}

export interface MountNode {
  kind?: string;
  props?: Record<string, unknown>;
  children?: MountNode[];
  onPress?(): void;
  onDismiss?(): void;
}

export interface ViewEvent {
  readonly node: number;
  readonly event: string;
  readonly payload: unknown;
  readonly accessibilityId: string | null;
}

export type NodeMatch = string | { exact: string } | { prefix: string };

export interface NodeInfo {
  readonly id: number;
  readonly accessibilityId: string | null;
}

export type PageSection =
  | { type: "code"; title?: string; text: string; monospace?: boolean; highlight?: boolean }
  | { type: "text"; title?: string; text: string }
  | { type: "buttons"; title?: string; buttons: { label: string; icon?: string; danger?: boolean; onPress(): void }[] };

export interface ChooseOption {
  label: string;
  icon?: string;
  danger?: boolean;
}

export interface Ui {
  addHeaderButton(options: { icon: string; label: string; tint?: number; priority?: number; onPress(ctx: UiContext): void }): Remover;
  choose(options: { title?: string; message?: string; options?: (string | ChooseOption)[] }): Promise<number>;
  openPage(options: { title: string; sections: PageSection[] }): { close(): void };
  notify(options: { title: string; body?: string; icon?: string; accent?: number; durationMs?: number; onPress?(): void }): () => void;
  toast(text: string): void;
  // Raw view tree: present with the `hooks` permission.
  mount?(parentId: number | "root", node: MountNode, options?: { before?: "start" | "end" | number }): Remover;
  update?(node: number, props: Record<string, unknown>): void;
  find?(match: NodeMatch): number[];
  onNode?(match: NodeMatch, handler: (node: NodeInfo) => void): Remover;
  onEvent?(event: string, handler: (ev: ViewEvent) => boolean | void, options?: { intercept?: boolean }): Remover;
  /** Root view id from the Mirror, or null before the host has drawn one (js/view.rs `root` -> patches::root_id). */
  root?(): number | null;
}

export interface Storage {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): string[];
}

export type SettingSpec =
  | { type: "switch"; title: string; description?: string; default?: boolean; onChange?(v: boolean): void }
  | { type: "number"; title: string; description?: string; default?: number; onChange?(v: number): void }
  | { type: "select"; title: string; description?: string; options: readonly { value: string; label?: string }[]; default?: string; onChange?(v: string): void }
  | { type: "button"; title: string; description?: string; onPress(): void };

export interface Commands {
  register(options: { name: string; description?: string; icon?: string; execute(args: string, ctx: UiContext): string | void | Promise<unknown> }): Remover;
}

export interface PhoenixApi {
  readonly gateway: Readonly<Record<string, Sig<unknown> | undefined>>;
  on<P>(sig: Sig<P>, listener: (payload: P) => void): void;
  hook<P>(sig: Sig<P>, hooks: GatewayHooks<P>): void;
  readonly ui: Ui;
  readonly platform: string;
  readonly commands: Commands;
  readonly log: { debug(...a: unknown[]): void; info(...a: unknown[]): void; warn(...a: unknown[]): void; error(...a: unknown[]): void };
  readonly storage: Storage;
  readonly settings: { define(schema: Record<string, SettingSpec>): Record<string, unknown> };
  onUnload(cleanup: () => void): void;
  sleep(ms: number): Promise<void>;
  readonly discord?: { me(): Promise<{ id: string; locale?: string } | null> };
}

/** Gateway payload fields we read. Only ids for self-comparison, never content. */
export interface MessageCreatePayload {
  author?: { id?: string };
  mentions?: { id?: string }[];
  mention_everyone?: boolean;
}

export interface ReactionAddPayload {
  user_id?: string;
}

export interface VoiceStatePayload {
  user_id?: string;
  channel_id?: string | null;
}

// Sunbird compiles the entire bundle as Function("phoenix", source) and
// invokes it with a per-plugin API. It does NOT install a global property.
// Source: pinned crates/runtime/src/js/mod.rs, compile() and plugin load.
declare const phoenix: PhoenixApi;

export function getPhoenix(): PhoenixApi {
  if (typeof phoenix === "undefined" || !phoenix) {
    throw new Error("Casualties: Discord: missing injected Phoenix API");
  }
  return phoenix;
}
