/**
 * Discord activity -> DiscordActivityBridge, observe-only.
 *
 * - Uses `phoenix.on` (after-handlers), never `hook`, so payloads are never
 *   changed or dropped.
 * - Reads only `author.id`, `mentions[].id`, `channel_id`, `user_id` to tell
 *   "mine" from "theirs"; content, names and attachments are never read.
 *   The last channel id is held in memory for change detection only.
 * - Gateway handles are camelCase names of Phoenix's registry entries
 *   (crates/runtime/src/js/mod.rs `registry`), and "any event can be missing
 *   from a given build" (phoenix.d.ts), so each is feature-checked.
 *
 * Verified typed events: ready, userUpdate, messageCreate.
 * Looked up by registry name, present only if the build has them:
 * messageReactionAdd, voiceStateUpdate.
 * Channel changes have no gateway event; they are inferred from the channel
 * of the user's own outgoing messages and from UI contexts (header button,
 * slash command) — see handoff "Known limitations".
 */
import type { DiscordActivityKind } from "../client/events/discordActivity";
import type { MessageCreatePayload, PhoenixApi, ReactionAddPayload, Sig, VoiceStatePayload } from "./sunbird-api";

export interface DiscordEventsResult {
  /** Which sources were attached on this build. */
  attached: string[];
  noteChannel(channelId: string | null | undefined): void;
  setCurrentUser(id: string | null | undefined): void;
}

export function attachDiscordEvents(px: PhoenixApi, record: (k: DiscordActivityKind) => void, isEnabled: () => boolean): DiscordEventsResult {
  let me: string | null = null;
  let lastChannel: string | null = null;
  let inVoice: string | null = null;
  const attached: string[] = [];
  const gw = px.gateway ?? {};

  const emit = (k: DiscordActivityKind) => {
    if (isEnabled()) record(k);
  };
  const noteChannel = (id: string | null | undefined) => {
    if (!id) return;
    if (lastChannel !== null && lastChannel !== id) emit("channelChanged");
    lastChannel = id;
  };
  const setCurrentUser = (id: string | null | undefined) => {
    if (id) me = id;
  };

  const on = <P>(name: string, fn: (p: P) => void) => {
    const sig = gw[name] as Sig<P> | undefined;
    if (!sig) return;
    try {
      px.on(sig, (p: P) => {
        try {
          fn(p);
        } catch (err) {
          px.log.warn(`${name} handler`, String(err));
        }
      });
      attached.push(name);
    } catch (err) {
      px.log.warn(`cannot observe ${name}`, String(err));
    }
  };

  on<{ user?: { id?: string } }>("ready", (p) => setCurrentUser(p.user?.id));
  on<{ id?: string }>("userUpdate", (p) => setCurrentUser(p.id));

  on<MessageCreatePayload & { channel_id?: string }>("messageCreate", (m) => {
    const author = m.author?.id;
    if (me && author === me) {
      emit("messageSent");
      noteChannel(m.channel_id);
      return;
    }
    emit("messageReceived");
    if (me && m.mentions?.some((u) => u.id === me)) emit("mentionReceived");
  });

  on<ReactionAddPayload>("messageReactionAdd", (r) => {
    if (me && r.user_id === me) emit("reactionAdded");
  });

  on<VoiceStatePayload>("voiceStateUpdate", (v) => {
    if (!me || v.user_id !== me) return;
    const ch = v.channel_id ?? null;
    if (ch && ch !== inVoice) emit("voiceJoined");
    if (!ch && inVoice) emit("voiceLeft");
    inVoice = ch;
  });

  // Best effort: the signed-in user from the app's local cache.
  px.discord
    ?.me()
    .then((u) => setCurrentUser(u?.id))
    .catch(() => undefined);

  return { attached, noteChannel, setCurrentUser };
}
