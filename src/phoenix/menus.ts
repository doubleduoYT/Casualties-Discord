/**
 * Shows client view-models with Discord's own native components:
 *  - `ui.choose` (bottom sheet in the style of the message menu),
 *  - `ui.openPage` (full-screen native page with Back),
 *  - `ui.toast` for results.
 * All verified in phoenix.d.ts `Ui`.
 */
import type { I18n } from "../client/i18n";
import type { SimulationHost } from "../client/sim/simulationHost";
import { buildView, type MenuId, type UiAction, type View, type ViewContext } from "../client/ui/viewModels";
import type { PhoenixApi } from "./sunbird-api";

export interface MenuHost {
  sim: SimulationHost;
  i18n: I18n;
  isMock: boolean;
  petName(): string;
  palette(): string;
  setPalette(palette: string): void;
  petVisible(): boolean;
  togglePet(): void;
  petNow(): void;
  toss(): void;
}

export class MenuPresenter {
  private page: { close(): void } | null = null;
  private busy = false;

  constructor(
    private readonly px: PhoenixApi,
    private readonly host: MenuHost,
  ) {}

  private ctx(): ViewContext {
    return {
      i18n: this.host.i18n,
      petName: this.host.petName(),
      petVisible: this.host.petVisible(),
      mock: this.host.isMock,
      palette: this.host.palette(),
    };
  }

  view(id: MenuId, arg?: string): View {
    return buildView(id, arg, this.host.sim.snapshot(), this.ctx());
  }

  async open(id: MenuId = "main", arg?: string): Promise<void> {
    if (this.busy) return;
    const v = this.view(id, arg);
    if (v.kind === "page") {
      this.closePage();
      this.page = this.px.ui.openPage({
        title: v.title,
        sections: v.sections.map((s) =>
          s.type === "text"
            ? { type: "text" as const, title: s.title, text: s.text }
            : {
                type: "buttons" as const,
                title: s.title,
                buttons: s.buttons.map((b) => ({ label: b.label, icon: b.icon, danger: b.danger, onPress: () => void this.run(b.action) })),
              },
        ),
      });
      return;
    }
    if (v.options.length === 0) {
      if (v.message) this.px.ui.toast(v.message);
      return;
    }
    this.busy = true;
    let picked = -1;
    try {
      picked = await this.px.ui.choose({
        title: v.title,
        message: v.message,
        options: v.options.map((o) => ({ label: o.label, icon: o.icon, danger: o.danger })),
      });
    } catch (err) {
      this.px.log.warn("choose failed", String(err));
    } finally {
      this.busy = false;
    }
    if (picked >= 0 && picked < v.options.length) await this.run(v.options[picked].action);
  }

  async run(a: UiAction): Promise<void> {
    switch (a.kind) {
      case "menu":
        return this.open(a.menu, a.arg);
      case "toggleVisible":
        this.host.togglePet();
        return;
      case "petNow":
        this.host.petNow();
        return;
      case "toss":
        this.host.toss();
        return;
      case "setPalette":
        this.host.setPalette(a.palette);
        return;
      case "dispatch": {
        // The core validates; a refusal is shown with its reason code.
        const r = this.host.sim.dispatch(a.action);
        const i18n = this.host.i18n;
        const done = a.action.type === "resupply" ? i18n.t("action.resupplied") : i18n.t("action.done");
        this.px.ui.toast(r.ok ? done : i18n.t(`reason.${r.reason}`, { name: this.host.petName() }, i18n.t("action.refused")));
        if (this.page && r.ok) this.closePage();
        return;
      }
      case "none":
        return;
    }
  }

  closePage() {
    try {
      this.page?.close();
    } catch {
      /* already closed */
    }
    this.page = null;
  }
}
