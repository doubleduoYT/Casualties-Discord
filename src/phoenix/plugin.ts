/**
 * Casualties: Discord — Sunbird plugin entry.
 *
 * Wires the simulation provider, the native pet renderer, menus, settings,
 * storage and Discord activity together, and runs one adaptive loop on
 * `phoenix.sleep` (QuickJS has no setTimeout/requestAnimationFrame).
 * Everything runs locally; the plugin never sends messages or network calls.
 */
import { DiscordActivityBridge } from "../client/events/discordActivity";
import { I18n, resolveLocale, type Locale } from "../client/i18n";
import { frameIntervalMs, LifecycleHeuristic } from "../client/perf/adaptive";
import { PetController } from "../client/pet/petController";
import { SpriteLibrary } from "../client/sprites/library";
import type { MotionSettings } from "../client/anim/tween";
import type { SimulationEvent } from "../client/contracts/simulation";
import { attachDiscordEvents } from "./discordEvents";
import { MenuPresenter } from "./menus";
import { PhoenixRenderer } from "./renderer";
import { sanitize, settingsSchema, type SettingsValues } from "./settings";
import { createSimulation } from "./simulationProvider";
import { DebouncedStore, STORAGE_KEYS, type ClientSave } from "./storage";
import type { PhoenixApi, Remover } from "./sunbird-api";

const LOCALE_KEY = "client.locale";

export interface PluginHandle {
  stop(): void;
  /** Diagnostics for tests and the console. */
  readonly debug: {
    pet: PetController | null;
    renderer: PhoenixRenderer | null;
    store: DebouncedStore;
    frames: number;
    attachedEvents: string[];
  };
}

export function startPlugin(px: PhoenixApi): PluginHandle {
  const removers: Remover[] = [];
  const store = new DebouncedStore(px.storage, 30);
  const savedLocale = store.read<Locale>(LOCALE_KEY);
  const i18n = new I18n(savedLocale ?? "en");

  // ---------------------------------------------------------- simulation
  const provider = createSimulation();
  const sim = provider.api;
  const savedSim = store.read<unknown>(STORAGE_KEYS.sim);
  if (savedSim !== undefined) {
    try {
      sim.restore(savedSim);
    } catch (err) {
      px.log.warn("simulation restore failed", String(err));
    }
  }
  const clientSave: ClientSave = store.read<ClientSave>(STORAGE_KEYS.client) ?? { v: 1 };
  if (clientSave.lastSeenAt) {
    // Offline time is handed to the core, which owns clamping and rates.
    const away = (Date.now() - clientSave.lastSeenAt) / 1000;
    if (away > 0) sim.advance(away);
  }

  // ---------------------------------------------------------- settings
  let pet: PetController | null = null;
  let renderer: PhoenixRenderer | null = null;
  let menus: MenuPresenter | null = null;
  let activity: DiscordActivityBridge | null = null;
  const settings = px.settings.define(
    settingsSchema(i18n, {
      onLanguage: (v) => {
        applyLocale(v);
        px.ui.toast(i18n.t("settings.language") + " ✓");
      },
      onPetChange: () => applyPetSettings(),
      onMotionChange: () => undefined, // read live through motion()
      onDiscordEvents: (v) => {
        if (activity) activity.enabled = v;
      },
      openMenu: () => void menus?.open("main"),
      resetPosition: () => {
        if (pet) pet.setPosition(renderer?.getBounds().width ? renderer.getBounds().width / 2 : 180);
      },
    }),
  ) as unknown as SettingsValues;

  function applyLocale(choice: string) {
    if (choice === "en" || choice === "ko") {
      i18n.locale = choice;
      store.write(LOCALE_KEY, choice);
      store.flush();
    } else {
      px.discord
        ?.me()
        .then((u) => {
          const loc = resolveLocale((u as { locale?: string } | null)?.locale);
          i18n.locale = loc;
          store.write(LOCALE_KEY, loc);
        })
        .catch(() => undefined);
    }
  }
  applyLocale(settings.language);

  const motion = (): MotionSettings => ({
    speed: sanitize(settings).speed,
    reducedMotion: !!settings.reducedMotion,
  });

  // ---------------------------------------------------------- renderer + pet
  const lifecycle = new LifecycleHeuristic(Date.now());
  const library = new SpriteLibrary(3);
  try {
    renderer = new PhoenixRenderer(px, {
      idPrefix: `cdx.${Math.floor(Math.random() * 1e9).toString(36)}.`,
      pixelate: true,
      fallbackBounds: { width: 360, height: 740 },
      onFirstGesturePayload: (ev, payload) => {
        let keys = "";
        try {
          keys = Object.keys((payload ?? {}) as object).join(",");
        } catch {
          /* ignore */
        }
        px.log.info(`[device-validation] first ${ev} payload keys: ${keys}`);
      },
      onUiEvent: () => {
        if (lifecycle.uiEvent(Date.now()) === "foreground") activity?.record("appForeground");
      },
    });
    const s = sanitize(settings);
    pet = new PetController(renderer, library, sim, motion, {
      size: s.size,
      opacity: s.opacity,
      floorOffset: s.floorOffset,
      wander: settings.wander,
    });
    if (typeof clientSave.petX === "number") pet.setPosition(clientSave.petX);
    pet.setVisible(settings.showPet && clientSave.visible !== false);
    removers.push(pet.on("menu", () => void menus?.open("main")));
  } catch (err) {
    // Desktop clients or a missing `hooks` grant: menus still work.
    px.log.warn("pet rendering unavailable, menus only:", String(err));
    renderer = null;
    pet = null;
  }

  function applyPetSettings() {
    if (!pet) return;
    const s = sanitize(settings);
    pet.setConfig({ size: s.size, opacity: s.opacity, floorOffset: s.floorOffset, wander: settings.wander });
    pet.setVisible(settings.showPet && clientSave.visible !== false);
  }

  // ---------------------------------------------------------- menus
  menus = new MenuPresenter(px, {
    sim,
    i18n,
    isMock: provider.isMock,
    petVisible: () => pet?.isVisible ?? false,
    togglePet: () => {
      if (!pet) return;
      clientSave.visible = !pet.isVisible;
      pet.setVisible(clientSave.visible && settings.showPet);
    },
    petNow: () => pet?.pet(),
    toss: () => pet?.toss(),
  });

  try {
    removers.push(
      px.ui.addHeaderButton({
        icon: "res://ic_mana_candy",
        label: i18n.t("header.label"),
        onPress: (ctx) => {
          events.noteChannel(ctx.channelId);
          void menus?.open("main");
        },
      }),
    );
  } catch (err) {
    px.log.warn("header button unavailable", String(err));
  }
  try {
    removers.push(
      px.commands.register({
        name: "pet",
        description: i18n.t("command.description"),
        // Returns nothing, so nothing is sent to Discord.
        execute: (_args, ctx) => {
          events.noteChannel(ctx.channelId);
          void menus?.open("main");
        },
      }),
    );
  } catch (err) {
    px.log.warn("slash command unavailable", String(err));
  }

  // ---------------------------------------------------------- Discord activity
  activity = new DiscordActivityBridge(sim);
  activity.enabled = settings.discordEvents;
  removers.push(activity.onRecord((k) => pet?.notice(k)));
  const events = attachDiscordEvents(px, (k) => activity?.record(k), () => !!settings.discordEvents);
  px.log.info("discord events attached:", events.attached.join(", ") || "none");

  // ---------------------------------------------------------- notifications
  removers.push(
    sim.onEvent((e: SimulationEvent) => {
      if (!settings.notifications) return;
      const name = sim.getSnapshot().name;
      if (e.type === "explorationFinished") px.ui.notify({ title: i18n.t("plugin.name"), body: i18n.t("notify.explorationFinished", { name }), icon: "res://ic_mana_star_shooting" });
      if (e.type === "injured" && e.severity >= 0.8) px.ui.notify({ title: i18n.t("plugin.name"), body: i18n.t("notify.injured", { name }), icon: "res://ic_mana_emoji_face_with_head_bandage" });
    }),
  );

  // ---------------------------------------------------------- loop
  let stopped = false;
  let frames = 0;
  const persist = () => {
    try {
      store.write(STORAGE_KEYS.sim, sim.serialize());
    } catch (err) {
      px.log.warn("serialize failed", String(err));
    }
    const pos = pet?.getPosition();
    store.write(STORAGE_KEYS.client, { ...clientSave, v: 1, petX: pos?.x, lastSeenAt: Date.now() } satisfies ClientSave);
  };

  const loop = async () => {
    let last = Date.now();
    let persistTimer = 0;
    while (!stopped) {
      const level = pet ? pet.activity() : "hidden";
      const intended = frameIntervalMs(level, { batterySaver: !!settings.batterySaver, maxFps: sanitize(settings).maxFps }, lifecycle.isBackground);
      await px.sleep(intended);
      if (stopped) break;
      const now = Date.now();
      const elapsedMs = now - last;
      last = now;
      const dt = elapsedMs / 1000;
      const change = lifecycle.tick(now, intended, elapsedMs);
      if (change === "background") {
        activity?.record("appBackground");
        persist();
        store.flush();
      } else if (change === "foreground") activity?.record("appForeground");
      try {
        sim.advance(dt);
        activity?.update(dt);
        if (pet && pet.isVisible) pet.update(dt);
        persistTimer += dt;
        if (persistTimer >= 30) {
          persistTimer = 0;
          persist();
        }
        store.update(dt);
        frames++;
      } catch (err) {
        px.log.error("frame failed", String(err));
      }
    }
  };
  void loop();

  // ---------------------------------------------------------- unload
  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      activity?.flush();
      persist();
      store.flush();
    } catch (err) {
      px.log.warn("final save failed", String(err));
    }
    menus?.closePage();
    for (const r of removers) {
      try {
        r();
      } catch {
        /* already removed by the runtime */
      }
    }
    pet?.dispose();
    renderer?.dispose();
    library.clear();
  };
  px.onUnload(stop);

  return {
    stop,
    debug: {
      get pet() {
        return pet;
      },
      get renderer() {
        return renderer;
      },
      store,
      get frames() {
        return frames;
      },
      attachedEvents: events.attached,
    },
  };
}
