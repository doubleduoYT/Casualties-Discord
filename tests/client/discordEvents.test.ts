import { describe, expect, it, vi } from "vitest";
import { DiscordActivityBridge, type DiscordActivityKind } from "../../src/client/events/discordActivity";
import { attachDiscordEvents } from "../../src/phoenix/discordEvents";
import { createFakePhoenix } from "./fakes/fakePhoenix";

/** A message whose private fields throw if anything reads them. */
function guardedMessage(authorId: string, mentions: string[] = [], channel = "c1") {
  const trap = () => {
    throw new Error("private field read");
  };
  return Object.defineProperties(
    { author: { id: authorId }, mentions: mentions.map((id) => ({ id })), channel_id: channel },
    {
      content: { get: trap },
      attachments: { get: trap },
      embeds: { get: trap },
      member: { get: trap },
    },
  );
}

describe("Discord event bridge", () => {
  it("classifies own, received and mention events without reading content", () => {
    const fake = createFakePhoenix();
    const got: DiscordActivityKind[] = [];
    const r = attachDiscordEvents(fake.px, (k) => got.push(k), () => true);
    fake.emitGateway("ready", { user: { id: "me" } });
    fake.emitGateway("messageCreate", guardedMessage("me"));
    fake.emitGateway("messageCreate", guardedMessage("other"));
    fake.emitGateway("messageCreate", guardedMessage("other", ["me"]));
    fake.emitGateway("messageCreate", guardedMessage("me", [], "c2"));
    expect(got).toEqual(["messageSent", "messageReceived", "messageReceived", "mentionReceived", "messageSent", "channelChanged"]);
    expect(r.attached).toContain("messageCreate");
    expect(fake.logs.join("\n")).not.toMatch(/private field/);
  });

  it("only observes; never hooks or modifies gateway payloads", () => {
    const fake = createFakePhoenix();
    const hook = vi.spyOn(fake.px, "hook");
    attachDiscordEvents(fake.px, () => undefined, () => true);
    expect(hook).not.toHaveBeenCalled();
  });

  it("attaches reactions and voice only when the build has those registry entries", () => {
    const without = createFakePhoenix();
    expect(attachDiscordEvents(without.px, () => undefined, () => true).attached).not.toContain("voiceStateUpdate");

    const fake = createFakePhoenix({ gatewayEvents: ["ready", "messageCreate", "messageReactionAdd", "voiceStateUpdate"] });
    const got: DiscordActivityKind[] = [];
    const r = attachDiscordEvents(fake.px, (k) => got.push(k), () => true);
    r.setCurrentUser("me");
    fake.emitGateway("messageReactionAdd", { user_id: "me" });
    fake.emitGateway("messageReactionAdd", { user_id: "x" });
    fake.emitGateway("voiceStateUpdate", { user_id: "me", channel_id: "v1" });
    fake.emitGateway("voiceStateUpdate", { user_id: "x", channel_id: "v1" });
    fake.emitGateway("voiceStateUpdate", { user_id: "me", channel_id: null });
    expect(got).toEqual(["reactionAdded", "voiceJoined", "voiceLeft"]);
  });

  it("respects the off switch", () => {
    const fake = createFakePhoenix();
    const got: string[] = [];
    attachDiscordEvents(fake.px, (k) => got.push(k), () => false);
    fake.emitGateway("messageCreate", guardedMessage("x"));
    expect(got).toEqual([]);
  });
});

describe("DiscordActivityBridge", () => {
  it("rate-limits cosmetic reactions per window and never reaches the simulation", () => {
    const b = new DiscordActivityBridge(5, 3);
    const seen: DiscordActivityKind[] = [];
    b.onRecord((k) => seen.push(k));
    for (let i = 0; i < 50; i++) b.record("messageReceived");
    b.record("mentionReceived");
    expect(seen.filter((k) => k === "messageReceived")).toHaveLength(3);
    expect(seen).toContain("mentionReceived");
    b.update(5.1);
    b.record("messageReceived");
    expect(seen.filter((k) => k === "messageReceived")).toHaveLength(4);
    // The bridge has no simulation dependency at all (constructor takes only limits).
    expect(DiscordActivityBridge.length).toBe(0);
  });
  it("does nothing when disabled", () => {
    const b = new DiscordActivityBridge();
    const cb = vi.fn();
    b.onRecord(cb);
    b.enabled = false;
    b.record("messageSent");
    expect(cb).not.toHaveBeenCalled();
  });
});
