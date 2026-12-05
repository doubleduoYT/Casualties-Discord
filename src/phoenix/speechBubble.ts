/**
 * DIALOGUE-001 native speech bubble for the static renderer (Sunbird 9823d96).
 *
 * One small tree, `view > text`, mounted next to the static pet with the same
 * guarded lifecycle (DiscreteMount). It is mounted once per complete line and
 * removed when the line ends: no per-character remounts (SpeechPresenter only
 * hands over whole lines), no in-place updates (mounted ids are unknown).
 *
 * Props are the ones Sunbird's own native text uses at the pin
 * (patches/banners.rs, patches/tabs.rs): `text`, `color` (ARGB I64),
 * `fontSize`, `fontWeight`, `lineHeight`, `maxLines`, `ellipsize`; container
 * `background` (I64), `radius`, `padding` (rect). All names are in
 * ui-mobile/src/props.in. NOT device-verified: wrap/height of an absolute
 * view without a height, the bubble's position next to the pet, and whether
 * `pointerEvents: "none"` lets taps pass through are DEVICE-001 checks.
 *
 * Plain text only: the line is passed as the `text` prop, never as spans or
 * markup. No message content, no Discord data.
 */
import type { RemountThrottle } from "../client/render/staticPose";
import { DiscreteMount, type DiscreteMountStats } from "./discreteMount";
import { PROP } from "./renderer";
import type { MountNode, PhoenixApi } from "./sunbird-api";
import type { Placement } from "./staticPet";

export interface BubbleAnchor {
  visible: boolean;
  placement: Placement;
  /** Pet's left edge, in points. */
  x: number;
  /** Pet size, in points. */
  size: number;
  /** Pet's distance from its edge, in points. */
  edgeOffset: number;
}

export interface SpeechBubbleOptions {
  idPrefix: string;
  now?: () => number;
  throttle?: RemountThrottle;
}

export const BUBBLE = {
  width: 180,
  gap: 6,
  maxChars: 160,
  maxLines: 3,
  /** Opaque-ish white and near-black text, ARGB above i32::MAX so wire.rs sends I64 like Sunbird's own. */
  background: 0xf2ffffff,
  color: 0xff1e1f22,
  fontSize: 13,
  lineHeight: 17,
} as const;

export class SpeechBubbleView {
  private readonly slot: DiscreteMount;
  private text: string | null = null;
  private anchor: BubbleAnchor | null = null;

  constructor(
    px: PhoenixApi,
    private readonly opts: SpeechBubbleOptions,
  ) {
    this.slot = new DiscreteMount(px, { name: "speech bubble", now: opts.now, throttle: opts.throttle });
  }

  get stats(): DiscreteMountStats {
    return this.slot.stats;
  }

  get isMounted(): boolean {
    return this.slot.isMounted;
  }

  get shownKey(): string | null {
    return this.slot.currentKey;
  }

  /** Shows `text` (a complete line) next to the pet, or hides the bubble with null. */
  show(text: string | null, anchor: BubbleAnchor) {
    this.text = text === null ? null : clampLine(text);
    this.anchor = { ...anchor };
    this.tick();
  }

  /** Re-checks root and pending replacement; cheap when nothing changed. */
  tick() {
    this.slot.sync(this.key(), () => this.tree());
  }

  dispose() {
    this.slot.dispose();
  }

  private key(): string | null {
    const a = this.anchor;
    if (!a || !a.visible || !this.text) return null;
    return [this.text, a.placement, Math.round(a.x), Math.round(a.size), Math.round(a.edgeOffset)].join("|");
  }

  private tree(): MountNode {
    const a = this.anchor!;
    const bottom = a.placement === "bottom";
    // Beside the pet's head: above it when the pet sits at the bottom, below it at the top.
    const offset = Math.round(a.edgeOffset) + Math.round(a.size) + BUBBLE.gap;
    return {
      kind: "view",
      props: {
        [PROP.absolute]: true,
        [PROP.gravity]: bottom ? "bottom|start" : "top|start",
        [PROP.translateX]: Math.max(0, Math.round(a.x)),
        [PROP.translateY]: bottom ? -offset : offset,
        [PROP.width]: BUBBLE.width,
        [PROP.zIndex]: 9001,
        [PROP.background]: BUBBLE.background,
        [PROP.radius]: 10,
        [PROP.padding]: [10, 6, 10, 6],
        [PROP.pointerEvents]: "none",
        [PROP.accessibilityId]: `${this.opts.idPrefix}speech`,
      },
      children: [
        {
          kind: "text",
          props: {
            [PROP.text]: this.text!,
            [PROP.color]: BUBBLE.color,
            [PROP.fontSize]: BUBBLE.fontSize,
            [PROP.fontWeight]: 400,
            [PROP.lineHeight]: BUBBLE.lineHeight,
            [PROP.maxLines]: BUBBLE.maxLines,
            [PROP.ellipsize]: "end",
          },
        },
      ],
    };
  }
}

/** Plain text, one paragraph, bounded; control characters become spaces. */
export function clampLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > BUBBLE.maxChars ? chars.slice(0, BUBBLE.maxChars - 1).join("") + "…" : flat;
}
