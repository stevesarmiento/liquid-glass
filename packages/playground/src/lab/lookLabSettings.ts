import {
  GLASS_THUMB_LENS_LOOKS,
  type GlassThumbKind,
  type GlassThumbLookSettings,
} from "@liquid-glass/design-system";

/** The lab's state: one set of numbers per kind of control. */
export type LookLabSettings = Record<GlassThumbKind, GlassThumbLookSettings>;

export const LOOK_KINDS: GlassThumbKind[] = ["switch", "slider"];

const SETTING_KEYS = Object.keys(GLASS_THUMB_LENS_LOOKS.switch) as Array<keyof GlassThumbLookSettings>;

/** One slider of the look lab: which setting it edits and over what range. */
export interface LookControl {
  key: keyof GlassThumbLookSettings;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
}

export interface LookControlGroup {
  title: string;
  controls: LookControl[];
}

export const LOOK_CONTROL_GROUPS: LookControlGroup[] = [
  {
    title: "Optics",
    controls: [
      { key: "scaleX", label: "Bend X", hint: "negative draws it smaller", min: -3, max: 3, step: 0.01 },
      { key: "scaleY", label: "Bend Y", hint: "negative draws it smaller", min: -3, max: 3, step: 0.01 },
      { key: "depth", label: "Depth", hint: "how far in the bend runs", min: 0, max: 1, step: 0.01 },
      { key: "dome", label: "Dome", hint: "bulge of the face", min: 0, max: 2, step: 0.01 },
      { key: "splay", label: "Splay", hint: "bend across the corners", min: 0.01, max: 1, step: 0.01 },
      { key: "chroma", label: "Fringe", hint: "colour split at the rim", min: 0, max: 2, step: 0.01 },
      { key: "blur", label: "Blur", hint: "softens what is seen", min: 0, max: 0.3, step: 0.005 },
      {
        key: "maxSlope",
        label: "Max slope",
        hint: "low stops the rim folding",
        min: 0.5,
        max: 100,
        step: 0.5,
      },
      { key: "sourceZoom", label: "Zoom", hint: "below 1 draws it smaller", min: 0.4, max: 1.4, step: 0.01 },
    ],
  },
  {
    title: "Finish",
    controls: [
      { key: "hairline", label: "Hairline", hint: "dark outline", min: 0, max: 1, step: 0.01 },
      { key: "hairlineWidth", label: "Hairline px", hint: "its width", min: 0, max: 3, step: 0.05 },
      { key: "gleam", label: "Gleam", hint: "lit edge, top and bottom", min: 0, max: 1, step: 0.01 },
      { key: "reflect", label: "Reflect", hint: "rim in the track's colour", min: 0, max: 1, step: 0.01 },
      { key: "shade", label: "Shade", hint: "dark inside the rim", min: 0, max: 1, step: 0.01 },
      {
        key: "shadeDepth",
        label: "Shade depth",
        hint: "how far in it reaches",
        min: 0,
        max: 0.6,
        step: 0.01,
      },
      { key: "veil", label: "Veil", hint: "white over the face", min: 0, max: 0.6, step: 0.01 },
      { key: "shadow", label: "Shadow", hint: "under the thumb", min: 0, max: 1, step: 0.01 },
      { key: "shadowOffset", label: "Shadow drop", hint: "how far below", min: 0, max: 0.8, step: 0.01 },
      { key: "shadowBlur", label: "Shadow blur", hint: "how soft", min: 0, max: 1.5, step: 0.01 },
    ],
  },
];

const CONTROLS: LookControl[] = LOOK_CONTROL_GROUPS.flatMap((group) => group.controls);

/** Keeps a value inside its control's range; the kind's default when it is not a number. */
export function clampLookValue(
  kind: GlassThumbKind,
  key: keyof GlassThumbLookSettings,
  value: unknown,
): number {
  const control = CONTROLS.find((entry) => entry.key === key);
  if (typeof value !== "number" || !Number.isFinite(value)) return GLASS_THUMB_LENS_LOOKS[kind][key];
  if (!control) return value;
  return Math.min(control.max, Math.max(control.min, value));
}

/** The lens look as shipped, as a fresh copy. */
export function defaultLookLabSettings(): LookLabSettings {
  return { switch: { ...GLASS_THUMB_LENS_LOOKS.switch }, slider: { ...GLASS_THUMB_LENS_LOOKS.slider } };
}

/**
 * Settings read back from storage or pasted text. Anything missing, out of
 * range or not a number falls back, key by key, so an old or broken entry
 * never breaks the page.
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
    for (const key of SETTING_KEYS) settings[kind][key] = clampLookValue(kind, key, values[key]);
  }
  return settings;
}

/** The settings that differ from the lens look of this kind. */
export function changedLookKeys(
  kind: GlassThumbKind,
  settings: GlassThumbLookSettings,
): Array<keyof GlassThumbLookSettings> {
  return SETTING_KEYS.filter((key) => settings[key] !== GLASS_THUMB_LENS_LOOKS[kind][key]);
}

/** The settings as a snippet to paste into code: only what differs from the lens look. */
export function formatLookSettings(kind: GlassThumbKind, settings: GlassThumbLookSettings): string {
  const changed = changedLookKeys(kind, settings);
  if (changed.length === 0) return 'thumbLook="lens"';
  const lines = changed.map((key) => `  ${key}: ${settings[key]},`);
  return `thumbLook={{\n  ...GLASS_THUMB_LENS_LOOKS.${kind},\n${lines.join("\n")}\n}}`;
}
