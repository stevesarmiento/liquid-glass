import {
  GLASS_THUMB_LOOK_KEYS,
  glassThumbLook,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLook,
  type GlassThumbLookKey,
} from "@liquid-glass/design-system";

/**
 * The lab's state: per kind of control, the numbers that were moved away
 * from the look's defaults. A number that is not here is the default for
 * the surface the control sits on (light or dark).
 */
export type LookLabSettings = Record<GlassThumbKind, Partial<GlassThumbLook>>;

export const LOOK_KINDS: GlassThumbKind[] = ["switch", "slider"];

/** One slider of the look lab: which number it edits and over what range. */
export interface LookControl {
  key: GlassThumbLookKey;
  label: string;
  hint: string;
  min: number;
  max: number;
  /** The kinds of control this number does something for; all of them when left out. */
  kinds?: GlassThumbKind[];
}

export interface LookControlGroup {
  title: string;
  controls: LookControl[];
}

const SWITCH: GlassThumbKind[] = ["switch"];
const SLIDER: GlassThumbKind[] = ["slider"];

export const LOOK_CONTROL_GROUPS: LookControlGroup[] = [
  {
    title: "Shape",
    controls: [
      {
        key: "growX",
        label: "Grow along",
        hint: "how far the lens grows past the thumb, each end",
        min: 0,
        max: 1,
      },
      { key: "growY", label: "Grow across", hint: "how far it grows above and below", min: 0, max: 1 },
      { key: "smoothing", label: "Smoothing", hint: "0 round corners, 1 continuous ones", min: 0, max: 1 },
    ],
  },
  {
    title: "Bend",
    controls: [
      {
        key: "pinchX",
        label: "Pinch X",
        hint: "how far the shoulders look outward, sideways",
        min: 0,
        max: 1,
        kinds: SWITCH,
      },
      {
        key: "pinchY",
        label: "Pinch Y",
        hint: "how far they look outward, up and down",
        min: 0,
        max: 1,
        kinds: SWITCH,
      },
      { key: "squeeze", label: "Squeeze", hint: "draws the middle shorter", min: 0, max: 0.6, kinds: SWITCH },
      {
        key: "enter",
        label: "Ease in",
        hint: "depth over which the pinch starts",
        min: 0.01,
        max: 1,
        kinds: SWITCH,
      },
      {
        key: "rimBand",
        label: "Rim width",
        hint: "width of the bending rim",
        min: 0.01,
        max: 0.5,
        kinds: SLIDER,
      },
      {
        key: "rimBend",
        label: "Rim bend",
        hint: "how far the rim pulls inward",
        min: 0,
        max: 1,
        kinds: SLIDER,
      },
      {
        key: "dispersion",
        label: "Fringe",
        hint: "red and blue split at the rim",
        min: 0,
        max: 0.2,
        kinds: SLIDER,
      },
    ],
  },
  {
    title: "Face",
    controls: [
      { key: "veil", label: "Veil", hint: "white over the face", min: 0, max: 0.6 },
      { key: "vivid", label: "Vivid", hint: "colour kept through the glass", min: 0, max: 1 },
      {
        key: "shoulderShade",
        label: "Shoulder shade",
        hint: "dark under the lit shoulder",
        min: 0,
        max: 0.6,
      },
      { key: "endShade", label: "End shade", hint: "dark at the two ends", min: 0, max: 0.6 },
      {
        key: "reflect",
        label: "Reflect",
        hint: "the backdrop's colour on the rim",
        min: 0,
        max: 2,
        kinds: SWITCH,
      },
    ],
  },
  {
    title: "Light",
    controls: [
      { key: "shine", label: "Shine", hint: "the thin bright rims", min: 0, max: 1 },
      { key: "sheen", label: "Sheen", hint: "glow inside the top and bottom", min: 0, max: 0.5 },
      { key: "rimShade", label: "Rim shade", hint: "darkens the outermost pixel", min: 0, max: 1 },
      {
        key: "dark",
        label: "Dark",
        hint: "1 for a dark surface: the shade follows the flanks",
        min: 0,
        max: 1,
      },
    ],
  },
  {
    title: "Outline and shadow",
    controls: [
      { key: "hairline", label: "Hairline", hint: "dark outline, strongest on the flanks", min: 0, max: 1 },
      {
        key: "hairlineCap",
        label: "Hairline caps",
        hint: "how much of it stays at top and bottom",
        min: 0,
        max: 1,
      },
      { key: "hairlineWidth", label: "Hairline px", hint: "its width", min: 0, max: 3 },
      { key: "shadow", label: "Shadow", hint: "strength of the ring of shadow", min: 0, max: 1 },
      {
        key: "shadowOffset",
        label: "Shadow drop",
        hint: "how far below, on a lens 84 px tall",
        min: 0,
        max: 40,
      },
      { key: "shadowBlur", label: "Shadow blur", hint: "how soft, on a lens 84 px tall", min: 0, max: 30 },
      {
        key: "shadowWidth",
        label: "Shadow ring",
        hint: "the ring's width, on a lens 84 px tall",
        min: 0,
        max: 40,
      },
    ],
  },
  // The library's own lens, over the look. Off until one of the amounts is moved off 0.
  {
    title: "Our lens: bend",
    controls: [
      {
        key: "scaleX",
        label: "Scale X",
        hint: "how far our lens moves what is behind it, sideways (px); negative looks outward",
        min: -60,
        max: 60,
      },
      { key: "scaleY", label: "Scale Y", hint: "the same, up and down (px)", min: -60, max: 60 },
      {
        key: "depth",
        label: "Depth",
        hint: "how far in from the edge the bend reaches (px)",
        min: 0,
        max: 60,
      },
      { key: "dome", label: "Dome", hint: "0 a rim, up to a full dome over the face", min: 0, max: 100 },
      {
        key: "splay",
        label: "Splay",
        hint: "1 bends straight in from the edge; less turns it to face the corners",
        min: 0.001,
        max: 1,
      },
      {
        key: "chroma",
        label: "Chroma",
        hint: "red and green looked up further along the whole bend than blue",
        min: 0,
        max: 8,
      },
      {
        key: "maxSlope",
        label: "Fold cap",
        hint: "how steep the bend may get before it is held back; high lets it fold",
        min: 0.05,
        max: 20,
      },
    ],
  },
  {
    title: "Our lens: light and blur",
    controls: [
      { key: "glow", label: "Glow", hint: "light across the face, along the light's axis", min: 0, max: 4 },
      { key: "edge", label: "Edge", hint: "light on the very edge", min: 0, max: 4 },
      {
        key: "glowSpread",
        label: "Glow spread",
        hint: "how much of the face the glow covers",
        min: 0.05,
        max: 2,
      },
      { key: "glowExponent", label: "Glow curve", hint: "how fast the glow rises", min: 0.1, max: 8 },
      { key: "edgeExponent", label: "Edge curve", hint: "how fast the edge light rises", min: 0.1, max: 8 },
      {
        key: "specularRotation",
        label: "Light angle",
        hint: "where the light comes from, in degrees",
        min: -180,
        max: 180,
      },
      { key: "blur", label: "Blur", hint: "blurs what shows through the lens (px)", min: 0, max: 12 },
    ],
  },
];

const CONTROLS: LookControl[] = LOOK_CONTROL_GROUPS.flatMap((group) => group.controls);

/** The groups with only the sliders that do something for this kind. Every group has some for each kind. */
export function lookControlGroupsFor(kind: GlassThumbKind): LookControlGroup[] {
  return LOOK_CONTROL_GROUPS.map((group) => ({
    ...group,
    controls: group.controls.filter((control) => !control.kinds || control.kinds.includes(kind)),
  }));
}

/** Keeps a value inside its slider's range. Undefined when it is not a number: no setting. */
export function clampLookValue(key: GlassThumbLookKey, value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const control = CONTROLS.find((entry) => entry.key === key);
  if (!control) return value;
  return Math.min(control.max, Math.max(control.min, value));
}

/** Nothing moved: the look as shipped. */
export function defaultLookLabSettings(): LookLabSettings {
  return { switch: {}, slider: {} };
}

/**
 * Settings read back from storage or pasted text. Anything unknown, out of
 * range or not a number is dropped or clamped, key by key, so an old or
 * broken entry never breaks the page.
 */
export function parseLookLabSettings(text: string | null | undefined): LookLabSettings {
  let stored: unknown = null;
  try {
    stored = text ? JSON.parse(text) : null;
  } catch {
    stored = null;
  }
  const record = stored !== null && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const settings = defaultLookLabSettings();
  for (const kind of LOOK_KINDS) {
    const entry = record[kind];
    const values = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    for (const key of GLASS_THUMB_LOOK_KEYS) {
      const value = clampLookValue(key, values[key]);
      if (value !== undefined) settings[kind][key] = value;
    }
  }
  return settings;
}

/** What a number of the look is right now: the moved value, else the default for this surface. */
export function lookValue(
  kind: GlassThumbKind,
  appearance: GlassThumbAppearance,
  moved: Partial<GlassThumbLook>,
  key: GlassThumbLookKey,
): number {
  return moved[key] ?? glassThumbLook(kind, appearance)[key];
}

/**
 * The settings after a slider is moved. A value put back on the default for
 * this surface stops being a setting, so the look follows the surface again.
 */
export function withLookValue(
  kind: GlassThumbKind,
  appearance: GlassThumbAppearance,
  moved: Partial<GlassThumbLook>,
  key: GlassThumbLookKey,
  value: unknown,
): Partial<GlassThumbLook> {
  const next = { ...moved };
  const clamped = clampLookValue(key, value);
  if (clamped === undefined || clamped === glassThumbLook(kind, appearance)[key]) delete next[key];
  else next[key] = clamped;
  return next;
}

/** The numbers that were moved, in the look's own order. */
export function changedLookKeys(moved: Partial<GlassThumbLook>): GlassThumbLookKey[] {
  return GLASS_THUMB_LOOK_KEYS.filter((key) => moved[key] !== undefined);
}

const tidy = (value: number): number => Math.round(value * 10000) / 10000;

/** The settings as a snippet to paste into code: only what was moved. */
export function formatLookSettings(moved: Partial<GlassThumbLook>): string {
  const changed = changedLookKeys(moved);
  if (changed.length === 0) return 'thumbLook="lens"';
  const lines = changed.map((key) => `  ${key}: ${tidy(moved[key] as number)},`);
  return `thumbLook={{\n${lines.join("\n")}\n}}`;
}
