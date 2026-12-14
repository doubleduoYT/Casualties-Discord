import { DEFAULT_POOLS, type Trigger } from "../client/dialogue/engine";
import { SpeechPresenter } from "../client/render/speechPresenter";
import { present } from "../client/presentation/mapper";
import { SpeechBubbleView } from "./speechBubble";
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
import { SavePersistence, saveKeyFor, type LoadOutcome } from "../client/sim/persistence";
import { SimulationHost, type OutcomeEvent } from "../client/sim/simulationHost";
import { PALETTE_IDS } from "../client/sprites/palettes";
import { attachDiscordEvents } from "./discordEvents";
import { MenuPresenter } from "./menus";
import { formatDiag, startRendererDiagnostic, type DiagReport, type DiagRun } from "./diagnostic";
import { PhoenixRenderer } from "./renderer";
import { SkinRegistry } from "../client/skins/registry";
import { ArticulatedPicture } from "./articulatedPet";
import { StaticPetView } from "./staticPet";
import { sanitize, settingsSchema, type SettingsValues } from "./settings";
import type { SimulationProvider } from "./provider";
import { DebouncedStore, PhoenixStoragePort, STORAGE_KEYS, type ClientSave } from "./storage";
import type { PhoenixApi, Remover } from "./sunbird-api";

const LOCALE_KEY = "client.locale";

export interface PluginHandle {
  stop(): void;
  /** Diagnostics for tests and the console. */
  readonly debug: {
    pet: PetController | null;
    /** CLIENT-003 static fallback view (default render mode). */
    staticPet: StaticPetView | null;
    speech: SpeechPresenter | null;
    bubble: SpeechBubbleView | null;
    renderer: PhoenixRenderer | null;
    store: DebouncedStore;
    sim: SimulationHost;
    persistence: SavePersistence;
    menus: MenuPresenter;
    /** Resolves once the saved game was read (or rejected). */
    ready: Promise<LoadOutcome>;
    frames: number;
    attachedEvents: string[];
    /** Last renderer diagnostic report (CLIENT-003), if one ran. */
    lastDiag: DiagReport | null;
  };
}

export interface PluginOptions {
  /**
   * Default for the "Pet drawing" setting when the user never chose one.
   * Production keeps the legacy sprite; the device-test preview defaults to
   * the experimental articulated character so it shows in normal use.
   */
  defaultRenderMode?: SettingsValues["renderMode"];
}

export function startPlugin(px: PhoenixApi, provider: SimulationProvider, options: PluginOptions = {}): PluginHandle {
  const removers: Remover[] = [];
  const store = new DebouncedStore(px.storage, 30);
  const savedLocale = store.read<Locale>(LOCALE_KEY);
  const i18n = new I18n(savedLocale ?? "en");
  /** Unique per load; every node we mount carries it. */
  const idPrefix = `cdx.${Math.floor(Math.random() * 1e9).toString(36)}.`;
  let diagRunning = false;
  let diagRun: DiagRun | null = null;
  let lastDiag: DiagReport | null = null;

  // ---------------------------------------------------------- simulation
  // The core (or, until INT-001, the mock) owns all gameplay state. The
  // client only schedules time, dispatches actions and persists save().
  const sim = new SimulationHost(provider.port);
  const persistence = new SavePersistence(new PhoenixStoragePort(px.storage), sim, saveKeyFor(provider.isMock));
  const clientSave: ClientSave = store.read<ClientSave>(STORAGE_KEYS.client) ?? { v: 1 };
  const palette = () => (clientSave.palette && PALETTE_IDS.includes(clientSave.palette) ? clientSave.palette : "slate");
  const petName = () => i18n.t("pet.defaultName");

  // ---------------------------------------------------------- settings
  let pet: PetController | null = null;
  let staticPet: StaticPetView | null = null;
  let speech: SpeechPresenter | null = null;
  let bubble: SpeechBubbleView | null = null;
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
      onSpeech: (v) => { speech?.setMuted(!v); syncSpeech(); },
      onMotionChange: () => undefined, // read live through motion()
      onDiscordEvents: (v) => {
        if (activity) activity.enabled = v;
      },
      openMenu: () => void menus?.open("main"),
      resetPosition: () => {
        if (pet) pet.setPosition(renderer?.getBounds().width ? renderer.getBounds().width / 2 : 180);
      },
      discardSave: () => {
        if (!persistence.writesBlocked) return;
        persistence.allowOverwrite();
        void persistence.save().then((outcome) => {
          if (stopped) return;
          px.ui.toast(i18n.t(outcome.ok ? "save.discarded" : "save.discardFailed"));
        });
      },
      onRenderMode: () => px.ui.toast(i18n.t("settings.renderMode.reload")),
      onPlacement: () => applyPetSettings(),
      defaultRenderMode: options.defaultRenderMode,
      rendererDiagnostic: () => {
        if (diagRunning || stopped) {
          if (diagRunning) px.ui.toast(i18n.t("diag.busy"));
          return;
        }
        diagRunning = true;
        px.ui.toast(i18n.t("diag.running"));
        const body = library.get({ palette: "slate" }).body;
        diagRun = startRendererDiagnostic(px, {
          idPrefix,
          atlasUri: body.uri,
          atlasFrame: { width: body.frameWidth, height: body.frameHeight, atlasWidth: body.width, atlasHeight: body.height },
          isStopped: () => stopped,
        });
        void diagRun.done.then((r) => {
          diagRunning = false;
          diagRun = null;
          lastDiag = r;
          const summary = formatDiag(r);
          px.log.info("[device-validation] renderer-diag", summary, ...r.errors);
          if (!stopped) px.ui.toast(i18n.t("diag.result", { summary }));
        });
      },
    }),
  ) as unknown as SettingsValues;

  function applyLocale(choice: string) {
    if (choice === "en" || choice === "ko") {
      i18n.locale = choice;
      speech?.setPools(DEFAULT_POOLS[i18n.locale]);
      store.write(LOCALE_KEY, choice);
      store.flush();
    } else {
      px.discord
        ?.me()
        .then((u) => {
          const loc = resolveLocale((u as { locale?: string } | null)?.locale);
          i18n.locale = loc;
          speech?.setPools(DEFAULT_POOLS[i18n.locale]);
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
  const renderMode = settings.renderMode === "animated" ? "animated" : settings.renderMode === "articulated" ? "articulated" : "static";
  const staticConfig = () => {
    const s = sanitize(settings);
    return {
      size: s.size,
      opacity: s.opacity,
      edgeOffset: s.floorOffset,
      x: typeof clientSave.petX === "number" ? Math.max(0, Math.min(320, clientSave.petX)) : 16,
      visible: !!settings.showPet && clientSave.visible !== false,
      palette: palette(),
      placement: settings.placement === "top" ? ("top" as const) : ("bottom" as const),
    };
  };
  const skins = new SkinRegistry((id, errors) => px.log.warn(`skin "${id}" rejected; keeping the default look:`, errors.slice(0, 5).join("; ")));
  if (renderMode === "static" || renderMode === "articulated") {
    try {
      // Exactly one picture per view: the legacy sprite, or (experimental) the
      // articulated character. Both share the verified discrete lifecycle.
      const picture = renderMode === "articulated"
        ? new ArticulatedPicture({
            idPrefix,
            strollEnabled: () => !!settings.wander && !settings.reducedMotion && !settings.batterySaver,
            // No verified way to measure the window from mounted nodes yet, so
            // autonomous walking stays off and placement is clamped into an
            // ESTIMATED width (ASSUMED_MIN_WIDTH): a narrower window (split
            // screen, freeform) is not detected and could still clip the pet.
            viewportWidth: () => null,
            rotation: () => (settings.limbRotation === "native" ? "centre-cw-degrees" : "raster"),
            skin: () => skins.get(settings.skin),
            onSkinRejected: (id, where) => px.log.warn(`skin "${id}" artwork leaves the pet box (${where}); keeping the default look`),
          })
        : undefined;
      staticPet = new StaticPetView(px, sim, library, { idPrefix, label: "pet.body", onTap: () => void menus?.open("main"), picture }, staticConfig());
      speech = new SpeechPresenter(DEFAULT_POOLS[i18n.locale]);
      speech.setMuted(settings.speech === false);
      bubble = new SpeechBubbleView(px, { idPrefix });
      px.log.info(`[device-validation] pet render mode: ${renderMode}${picture ? " (experimental, discrete stills)" : ""}`);
    } catch (err) {
      px.log.warn("pet rendering unavailable, menus only:", String(err));
      staticPet = null;
    }
  } else try {
    renderer = new PhoenixRenderer(px, {
      idPrefix,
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
      appearance: { palette: palette() },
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

  function syncSpeech() {
    if (!speech || !bubble || !staticPet) return;
    const p = present(sim.snapshot()), c = staticPet.config;
    speech.setSleeping(p.sleeping || p.incapacitated || p.dead || lifecycle.isBackground);
    const anchor = !lifecycle.isBackground && staticPet.speechAnchor;
    if (anchor) bubble.show(speech.current(), anchor);
    else bubble.show(null, { ...c, visible: false });
  }

  function say(trigger: Trigger, priority = false) {
    syncSpeech();
    speech?.say(trigger, priority);
    syncSpeech();
  }

  function applyPetSettings() {
    staticPet?.setConfig(staticConfig());
    syncSpeech();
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
    petName,
    palette,
    setPalette: (p) => {
      clientSave.palette = p;
      pet?.setAppearance({ palette: p });
      staticPet?.setConfig({ palette: p });
      store.write(STORAGE_KEYS.client, { ...clientSave });
    },
    petVisible: () => (staticPet ? staticPet.config.visible : (pet?.isVisible ?? false)),
    togglePet: () => {
      if (staticPet) {
        clientSave.visible = !staticPet.config.visible;
        staticPet.setConfig({ visible: clientSave.visible && !!settings.showPet });
        syncSpeech();
        return;
      }
      if (!pet) return;
      clientSave.visible = !pet.isVisible;
      pet.setVisible(clientSave.visible && settings.showPet);
    },
    petNow: () => { if (staticPet) { staticPet.react("pet"); say("pet", true); } else pet?.pet(); },
    toss: () => (staticPet ? staticPet.react("pet") : pet?.toss()),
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
  activity = new DiscordActivityBridge();
  activity.enabled = settings.discordEvents;
  removers.push(activity.onRecord((k) => pet?.notice(k)));
  // `phoenix.on` returns no remover (phoenix.d.ts); listeners go inert after stop().
  const events = attachDiscordEvents(px, (k) => activity?.record(k), () => !stopped && !!settings.discordEvents);
  px.log.info("discord events attached:", events.attached.join(", ") || "none");

  // ---------------------------------------------------------- notifications
  removers.push(
    sim.onEvent((e: OutcomeEvent) => {
      if (e.type === "ate") staticPet?.react("eat");
      if (e.type === "drank") staticPet?.react("drink");
      if (e.type === "recovered") staticPet?.react("recover");
      if (!lifecycle.isBackground) staticPet?.tick();
      if (e.type === "ate") say("EatOk", true);
      if (e.type === "drank") say("drank", true);
      if (e.type === "recovered") say("recovered", true);
      if (e.type === "wokeUp") say("wokeUp", true);
      if (e.type === "refused" && e.reason === "stat-full" && (e.action === "feed" || e.action === "drink")) say("Full", true);
      syncSpeech();
      if (!settings.notifications) return;
      const name = petName();
      if (e.type === "incapacitated") px.ui.notify({ title: i18n.t("plugin.name"), body: i18n.t("notify.incapacitated", { name }), icon: "res://ic_mana_emoji_face_with_head_bandage" });
      if (e.type === "recovered") px.ui.notify({ title: i18n.t("plugin.name"), body: i18n.t("notify.recovered", { name }), icon: "res://ic_mana_emoji_grinning_face_with_smiling_eyes" });
    }),
  );

  // ---------------------------------------------------------- loop
  let stopped = false;
  let frames = 0;
  // SavePersistence itself refuses to write before load() finished or while a
  // rejected save is protected, so persist() is safe to call at any time.
  const persist = (final = false) => {
    if (final) {
      const r = persistence.saveFinal();
      if (!r.ok && r.reason !== "blocked" && r.reason !== "not-loaded") px.log.warn("final save not confirmed:", r.reason, r.error ?? "");
    } else {
      void persistence.save().then((r) => {
        if (!r.ok && r.reason === "write-failed") px.log.warn("save failed, will retry:", r.error ?? "");
      });
    }
    const pos = staticPet ? { x: staticPet.config.x } : pet?.getPosition();
    store.write(STORAGE_KEYS.client, { ...clientSave, v: 1, petX: pos?.x, lastSeenAt: Date.now() } satisfies ClientSave);
  };

  const ready = (async (): Promise<LoadOutcome> => {
    const outcome = await persistence.load();
    if (outcome.kind === "restored" && clientSave.lastSeenAt) {
      // Time the plugin did not see, deliberately capped (SimulationHost).
      const applied = sim.catchUp((Date.now() - clientSave.lastSeenAt) / 1000);
      px.log.info(`offline catch-up: ${Math.round(applied)} s`);
    }
    if (outcome.kind === "rejected" || outcome.kind === "unavailable") {
      px.log.warn("save not loaded:", outcome.reason);
      px.ui.toast(i18n.t("save.rejected"));
    }
    return outcome;
  })();

  const loop = async () => {
    await ready;
    if (stopped) return;
    say("start");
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
        sim.tick(dt);
        activity?.update(dt);
        if (pet && pet.isVisible) pet.update(dt);
        if (!lifecycle.isBackground) {
          staticPet?.tick();
          speech?.tick(dt, sim.snapshot().stats);
        }
        syncSpeech();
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
      persist(true);
      store.flush();
    } catch (err) {
      px.log.warn("final save failed", String(err));
    }
    menus?.closePage();
    diagRun?.cancel(); // synchronous: pending promises may never run after unload
    for (const r of removers) {
      try {
        r();
      } catch {
        /* already removed by the runtime */
      }
    }
    pet?.dispose();
    bubble?.dispose();
    staticPet?.dispose();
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
      get speech() { return speech; },
      get bubble() { return bubble; },
      get staticPet() {
        return staticPet;
      },
      get renderer() {
        return renderer;
      },
      store,
      sim,
      persistence,
      menus: menus!,
      ready,
      get lastDiag() {
        return lastDiag;
      },
      get frames() {
        return frames;
      },
      attachedEvents: events.attached,
    },
  };
}
