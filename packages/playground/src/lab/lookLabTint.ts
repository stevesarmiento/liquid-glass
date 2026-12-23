import { GLASS_TINTS, type GlassTintInput, type GlassTintName } from "liquid-glass";

/** No tint, one of the library's named tints, or the lab's own. */
export type LookLabTintMode = "none" | "preset" | "custom";

/** The lab's own tint: the part of `GlassTintInput` that has a control here. */
export interface LookLabCustomTint {
  color: string;
  opacity: number;
  borderOpacity: number;
  highlightColor: string;
  highlightOpacity: number;
  saturation: number;
  shadowOpacity: number;
}

/** The lab's tint: which kind is on, and what the other two were left at. */
export interface LookLabTint {
  mode: LookLabTintMode;
  name: GlassTintName;
  custom: LookLabCustomTint;
}

export type LookTintNumberKey = Exclude<keyof LookLabCustomTint, "color" | "highlightColor">;
export type LookTintColorKey = "color" | "highlightColor";

/** One slider of the lab's own tint. */
export interface LookTintControl {
  key: LookTintNumberKey;
  label: string;
  hint: string;
  min: number;
  max: number;
}

/** One colour of the lab's own tint. */
export interface LookTintColor {
  key: LookTintColorKey;
  label: string;
  hint: string;
}

export const LOOK_TINT_MODES: LookLabTintMode[] = ["none", "preset", "custom"];
export const LOOK_TINT_NAMES = Object.keys(GLASS_TINTS) as GlassTintName[];

export const LOOK_TINT_COLORS: LookTintColor[] = [
  { key: "color", label: "Colour", hint: "the colour laid over the glass and its border" },
  { key: "highlightColor", label: "Glow colour", hint: "the colour of the light inside the glass" },
];

export const LOOK_TINT_CONTROLS: LookTintControl[] = [
  { key: "opacity", label: "Fill", hint: "how much of the colour covers the glass", min: 0, max: 1 },
  { key: "borderOpacity", label: "Border", hint: "how strong the coloured border is", min: 0, max: 1 },
  { key: "highlightOpacity", label: "Glow", hint: "how strong the light inside is", min: 0, max: 1 },
  { key: "saturation", label: "Saturation", hint: "0 grey, 1 as it is, more is richer", min: 0, max: 3 },
  {
    key: "shadowOpacity",
    label: "Shadow",
    hint: "0.28 leaves the look's own shadow; less fades it, more deepens it",
    min: 0,
    max: 1,
  },
];

/** No tint, with a blue ready for when "Custom" is picked. */
export function defaultLookLabTint(): LookLabTint {
  return {
    mode: "none",
    name: "aqua",
    custom: {
      color: "#1a88f8",
      opacity: 0.3,
      borderOpacity: 0.6,
      highlightColor: "#ffffff",
      highlightOpacity: 0.35,
      saturation: 1.08,
      shadowOpacity: 0.28,
    },
  };
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Keeps a number of the tint inside its slider's range. Undefined when it is not a number. */
export function clampLookTintValue(key: LookTintNumberKey, value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const control = LOOK_TINT_CONTROLS.find((entry) => entry.key === key);
  if (!control) return undefined;
  return Math.min(control.max, Math.max(control.min, value));
}

/** The tint after one of its sliders is moved. A value that is not a number changes nothing. */
export function withLookTintValue(tint: LookLabTint, key: LookTintNumberKey, value: unknown): LookLabTint {
  const clamped = clampLookTintValue(key, value);
  if (clamped === undefined) return tint;
  return { ...tint, custom: { ...tint.custom, [key]: clamped } };
}

/** The tint after one of its colours is picked. Anything but `#rrggbb` changes nothing. */
export function withLookTintColor(tint: LookLabTint, key: LookTintColorKey, value: unknown): LookLabTint {
  if (typeof value !== "string" || !HEX.test(value)) return tint;
  return { ...tint, custom: { ...tint.custom, [key]: value.toLowerCase() } };
}

/**
 * A tint read back from storage. Anything unknown, out of range or of the
 * wrong type falls back to the default for that one field, so an old or
 * broken entry never breaks the page.
 */
export function parseLookLabTint(text: string | null | undefined): LookLabTint {
  let stored: unknown = null;
  try {
    stored = text ? JSON.parse(text) : null;
  } catch {
    // Broken text: the default.
  }
  const record = stored !== null && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  let tint = defaultLookLabTint();
  if (LOOK_TINT_MODES.includes(record.mode as LookLabTintMode)) {
    tint.mode = record.mode as LookLabTintMode;
  }
  if (LOOK_TINT_NAMES.includes(record.name as GlassTintName)) tint.name = record.name as GlassTintName;
  const custom =
    record.custom !== null && typeof record.custom === "object"
      ? (record.custom as Record<string, unknown>)
      : {};
  for (const control of LOOK_TINT_CONTROLS) tint = withLookTintValue(tint, control.key, custom[control.key]);
  for (const color of LOOK_TINT_COLORS) tint = withLookTintColor(tint, color.key, custom[color.key]);
  return tint;
}

/** What to hand a control as `glassTint`. Undefined for none: the look as shipped. */
export function lookLabTintProp(tint: LookLabTint): GlassTintName | GlassTintInput | undefined {
  if (tint.mode === "preset") return tint.name;
  if (tint.mode === "custom") return { ...tint.custom };
  return undefined;
}

const tidy = (value: number): number => Math.round(value * 10000) / 10000;

/** The tint as a prop to paste into code. Empty for none: there is nothing to write. */
export function formatLookLabTint(tint: LookLabTint): string {
  if (tint.mode === "preset") return `glassTint="${tint.name}"`;
  if (tint.mode !== "custom") return "";
  const lines = [
    `  color: "${tint.custom.color}",`,
    `  highlightColor: "${tint.custom.highlightColor}",`,
    ...LOOK_TINT_CONTROLS.map((control) => `  ${control.key}: ${tidy(tint.custom[control.key])},`),
  ];
  return `glassTint={{\n${lines.join("\n")}\n}}`;
}
