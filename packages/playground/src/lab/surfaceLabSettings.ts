import {
  GLASS_SURFACE_LOOK_KEYS,
  glassSurfaceLook,
  type GlassSurfaceAppearance,
  type GlassSurfaceLook,
  type GlassSurfaceLookKey,
  type GlassSurfaceLookOptions,
  type GlassSurfaceMaterial,
} from "@liquid-glass/design-system";

import { LOOK_CONTROL_GROUPS } from "./lookLabSettings";

/** The surfaces of glass the lab edits: a button, a dropdown's menu, a modal's dialog. */
export type SurfaceLabKind = "button" | "menu" | "dialog";

export const SURFACE_KINDS: SurfaceLabKind[] = ["button", "menu", "dialog"];
export const SURFACE_MATERIALS: GlassSurfaceMaterial[] = ["regular", "clear"];
export const SURFACE_APPEARANCES: GlassSurfaceAppearance[] = ["light", "dark"];

/**
 * What was set for one kind of surface. A number that is not in `moved` is
 * the look's default; a material or an appearance that is not here is the
 * component's own choice; no tint amount is the default one.
 */
export interface SurfaceLabEntry {
  /** The numbers that were moved away from the look's defaults. */
  moved: Partial<GlassSurfaceLook>;
  material?: GlassSurfaceMaterial;
  appearance?: GlassSurfaceAppearance;
  tintAmount?: number;
}

/** The lab's state: what was set, per kind of surface. */
export type SurfaceLabSettings = Record<SurfaceLabKind, SurfaceLabEntry>;

/** One slider of the surface lab: which number it edits and over what range. */
export interface SurfaceControl {
  key: GlassSurfaceLookKey;
  label: string;
  hint: string;
  min: number;
  max: number;
}

export interface SurfaceControlGroup {
  title: string;
  controls: SurfaceControl[];
}

const isSurfaceKey = (key: string): key is GlassSurfaceLookKey =>
  (GLASS_SURFACE_LOOK_KEYS as string[]).includes(key);

/** The library's own lens over the look: the sliders the thumb lab has for it, as they are there. */
const OUR_LENS_GROUPS: SurfaceControlGroup[] = LOOK_CONTROL_GROUPS.filter((group) =>
  group.title.startsWith("Our lens"),
).map((group) => ({
  title: group.title,
  controls: group.controls.flatMap(({ key, label, hint, min, max }) =>
    isSurfaceKey(key) ? [{ key, label, hint, min, max }] : [],
  ),
}));

/** Grouped like `GlassSurfaceLook` (liquid-glass) lists its numbers. */
export const SURFACE_CONTROL_GROUPS: SurfaceControlGroup[] = [
  {
    title: "Shape",
    controls: [
      { key: "smoothing", label: "Smoothing", hint: "0 round corners, 1 continuous ones", min: 0, max: 1 },
    ],
  },
  {
    title: "What is behind",
    controls: [
      {
        key: "frost",
        label: "Frost",
        hint: "how far what is behind is blurred (px); 0 is sharp glass",
        min: 0,
        max: 40,
      },
      {
        key: "frostGamma",
        label: "Frost lean",
        hint: "above 1 the frost keeps the lighter detail, below 1 the darker",
        min: 0.25,
        max: 4,
      },
      { key: "dim", label: "Dim", hint: "a black layer between the page and the glass", min: 0, max: 1 },
    ],
  },
  {
    title: "The rim's bend",
    controls: [
      {
        key: "bezel",
        label: "Rim width",
        hint: "how far in from the edge the bend reaches (px)",
        min: 1,
        max: 60,
      },
      {
        key: "pull",
        label: "Rim bend",
        hint: "how far the very rim looks inward, as a share of the corner radius",
        min: 0,
        max: 1,
      },
      {
        key: "falloff",
        label: "Rim curve",
        hint: "how fast the bend dies away towards the inside",
        min: 0.5,
        max: 8,
      },
      { key: "dispersion", label: "Fringe", hint: "red and blue split at the rim", min: 0, max: 1 },
    ],
  },
  {
    title: "The face",
    controls: [
      {
        key: "lift",
        label: "Lift",
        hint: "light the face adds of its own; 0 is clear glass, with no tone at all",
        min: 0,
        max: 1,
      },
      {
        key: "gain",
        label: "Gain",
        hint: "how much of the light and dark behind comes through",
        min: 0,
        max: 2,
      },
      { key: "curve", label: "Curve", hint: "holds the brightest parts back", min: 0, max: 1 },
      {
        key: "saturation",
        label: "Saturation",
        hint: "0 grey, 1 as it is, more is richer",
        min: 0,
        max: 3,
      },
      {
        key: "tintColorR",
        label: "Colour red",
        hint: "the red of the colour laid over the face",
        min: 0,
        max: 1,
      },
      { key: "tintColorG", label: "Colour green", hint: "its green", min: 0, max: 1 },
      { key: "tintColorB", label: "Colour blue", hint: "its blue", min: 0, max: 1 },
      {
        key: "tintColor",
        label: "Colour amount",
        hint: "how much of that colour; 0 is none",
        min: 0,
        max: 1,
      },
    ],
  },
  {
    title: "Light",
    controls: [
      { key: "shine", label: "Shine", hint: "the thin bright rims at the top and bottom", min: 0, max: 1 },
      { key: "sheen", label: "Sheen", hint: "soft glow just inside the lit edges", min: 0, max: 0.5 },
      {
        key: "pressLight",
        label: "Press light",
        hint: "how far towards white a press takes the face",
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
      { key: "shadow", label: "Shadow", hint: "how dark the shadow is", min: 0, max: 1 },
      {
        key: "shadowX",
        label: "Shadow side",
        hint: "how far to the right (px); negative is to the left",
        min: -40,
        max: 40,
      },
      {
        key: "shadowY",
        label: "Shadow drop",
        hint: "how far below (px); negative is above",
        min: -40,
        max: 40,
      },
      { key: "shadowBlur", label: "Shadow blur", hint: "how soft (px)", min: 0, max: 96 },
      {
        key: "shadowSpread",
        label: "Shadow grow",
        hint: "how far it is grown before it is blurred (px); negative shrinks it",
        min: -20,
        max: 40,
      },
    ],
  },
  ...OUR_LENS_GROUPS,
];

const CONTROLS: SurfaceControl[] = SURFACE_CONTROL_GROUPS.flatMap((group) => group.controls);

/** The slider of the tint amount: an option of the look's defaults, not one of its numbers. */
export const SURFACE_TINT_AMOUNT = {
  label: "Tint amount",
  hint: "how tinted regular glass is: clearer below 0.5, milkier (light) or darker (dark) above",
  min: 0,
  max: 1,
  /** What the look takes when none is given. */
  base: 0.5,
} as const;

/**
 * What each component picks when the look leaves it open, with the design
 * system's default theme: regular glass, dark under the white label of a
 * button and of a dropdown, light under a modal's dark text. (A `ghost`
 * button is clear glass; the lab shows the numbers of the other two.)
 */
export const SURFACE_COMPONENT_CHOICE: Record<
  SurfaceLabKind,
  { material: GlassSurfaceMaterial; appearance: GlassSurfaceAppearance }
> = {
  button: { material: "regular", appearance: "dark" },
  menu: { material: "regular", appearance: "dark" },
  dialog: { material: "regular", appearance: "light" },
};

/**
 * The box each kind's defaults are worked out for. Only the shadow depends
 * on it: every size of button is small enough to cast the same one, and
 * floating glass (an open menu, a dialog) casts its own whatever its size.
 */
const SURFACE_BOX: Record<SurfaceLabKind, { width: number; height: number; floating: boolean }> = {
  button: { width: 104, height: 38, floating: false },
  menu: { width: 224, height: 200, floating: true },
  dialog: { width: 380, height: 240, floating: true },
};

/** What the look's defaults are worked out from (`glassSurfaceLook`'s options). */
export interface SurfaceLabSurface {
  material: GlassSurfaceMaterial;
  appearance: GlassSurfaceAppearance;
  width: number;
  height: number;
  floating: boolean;
  tintAmount: number | undefined;
}

/** The surface a kind's defaults are for: what was chosen in the lab, else what the component picks. */
export function surfaceLabSurface(kind: SurfaceLabKind, entry: SurfaceLabEntry): SurfaceLabSurface {
  const choice = SURFACE_COMPONENT_CHOICE[kind];
  return {
    material: entry.material ?? choice.material,
    appearance: entry.appearance ?? choice.appearance,
    ...SURFACE_BOX[kind],
    tintAmount: entry.tintAmount,
  };
}

/** A number that is one: `Number.isFinite` is false for everything else, strings included. */
const finite = (value: unknown): value is number => Number.isFinite(value);

/** Keeps a value inside its slider's range. Undefined when it is not a number: no setting. */
export function clampSurfaceValue(key: GlassSurfaceLookKey, value: unknown): number | undefined {
  if (!finite(value)) return undefined;
  const control = CONTROLS.find((entry) => entry.key === key);
  if (!control) return value;
  return Math.min(control.max, Math.max(control.min, value));
}

/** Nothing set: the look as shipped. */
export function defaultSurfaceLabSettings(): SurfaceLabSettings {
  return { button: { moved: {} }, menu: { moved: {} }, dialog: { moved: {} } };
}

/** The entry with this material chosen. Anything that is not a material: the component's choice. */
export function withSurfaceMaterial(entry: SurfaceLabEntry, material: unknown): SurfaceLabEntry {
  const { material: _before, ...rest } = entry;
  const chosen = SURFACE_MATERIALS.find((known) => known === material);
  return chosen ? { ...rest, material: chosen } : rest;
}

/** The entry with this appearance chosen. Anything that is not one: the component's choice. */
export function withSurfaceAppearance(entry: SurfaceLabEntry, appearance: unknown): SurfaceLabEntry {
  const { appearance: _before, ...rest } = entry;
  const chosen = SURFACE_APPEARANCES.find((known) => known === appearance);
  return chosen ? { ...rest, appearance: chosen } : rest;
}

/**
 * The entry with this tint amount, kept inside 0..1. Put back on the look's
 * own amount, or not a number, it stops being a setting.
 */
export function withSurfaceTintAmount(entry: SurfaceLabEntry, amount: unknown): SurfaceLabEntry {
  const { tintAmount: _before, ...rest } = entry;
  if (!finite(amount)) return rest;
  const clamped = Math.min(SURFACE_TINT_AMOUNT.max, Math.max(SURFACE_TINT_AMOUNT.min, amount));
  return clamped === SURFACE_TINT_AMOUNT.base ? rest : { ...rest, tintAmount: clamped };
}

/** The tint amount right now: the one that was set, else the look's own. */
export function surfaceTintAmount(entry: SurfaceLabEntry): number {
  return entry.tintAmount ?? SURFACE_TINT_AMOUNT.base;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

/**
 * Settings read back from storage or pasted text. Anything unknown, out of
 * range or of the wrong type is dropped or clamped, field by field, so an
 * old or broken entry never breaks the page.
 */
export function parseSurfaceLabSettings(text: string | null | undefined): SurfaceLabSettings {
  let stored: unknown = null;
  try {
    stored = text ? JSON.parse(text) : null;
  } catch {
    // Broken text: nothing stored.
  }
  const record = asRecord(stored);
  const settings = defaultSurfaceLabSettings();
  for (const kind of SURFACE_KINDS) {
    const values = asRecord(record[kind]);
    const numbers = asRecord(values.moved);
    let entry: SurfaceLabEntry = { moved: {} };
    for (const key of GLASS_SURFACE_LOOK_KEYS) {
      const value = clampSurfaceValue(key, numbers[key]);
      if (value !== undefined) entry.moved[key] = value;
    }
    entry = withSurfaceMaterial(entry, values.material);
    entry = withSurfaceAppearance(entry, values.appearance);
    entry = withSurfaceTintAmount(entry, values.tintAmount);
    settings[kind] = entry;
  }
  return settings;
}

/** What a number of the look is right now: the moved value, else the default for this surface. */
export function surfaceLookValue(
  surface: SurfaceLabSurface,
  moved: Partial<GlassSurfaceLook>,
  key: GlassSurfaceLookKey,
): number {
  return moved[key] ?? glassSurfaceLook(surface)[key];
}

/**
 * The moved numbers after a slider is moved. A value put back on the
 * default for this surface stops being a setting, so the look follows the
 * material, the appearance and the tint amount again.
 */
export function withSurfaceValue(
  surface: SurfaceLabSurface,
  moved: Partial<GlassSurfaceLook>,
  key: GlassSurfaceLookKey,
  value: unknown,
): Partial<GlassSurfaceLook> {
  const next = { ...moved };
  const clamped = clampSurfaceValue(key, value);
  if (clamped === undefined || clamped === glassSurfaceLook(surface)[key]) delete next[key];
  else next[key] = clamped;
  return next;
}

/** The numbers that were moved, in the look's own order. */
export function changedSurfaceKeys(moved: Partial<GlassSurfaceLook>): GlassSurfaceLookKey[] {
  return GLASS_SURFACE_LOOK_KEYS.filter((key) => moved[key] !== undefined);
}

/** How many things were set for this kind: the moved numbers and the choices. */
export function surfaceSettingCount(entry: SurfaceLabEntry): number {
  const choices = [entry.material, entry.appearance, entry.tintAmount].filter(
    (choice) => choice !== undefined,
  );
  return changedSurfaceKeys(entry.moved).length + choices.length;
}

const tidy = (value: number): number => Math.round(value * 10000) / 10000;

/** What to hand a component as `surfaceLook`: the plain glass look when nothing was set. */
export function surfaceLabLookProp(entry: SurfaceLabEntry): "glass" | GlassSurfaceLookOptions {
  if (surfaceSettingCount(entry) === 0) return "glass";
  const options: GlassSurfaceLookOptions = {};
  if (entry.material !== undefined) options.material = entry.material;
  if (entry.appearance !== undefined) options.appearance = entry.appearance;
  if (entry.tintAmount !== undefined) options.tintAmount = entry.tintAmount;
  for (const key of changedSurfaceKeys(entry.moved)) options[key] = entry.moved[key];
  return options;
}

/**
 * The settings as a snippet to paste into code: only what was set, the
 * choices first and then the moved numbers in the look's own order.
 */
export function formatSurfaceSettings(entry: SurfaceLabEntry): string {
  const look = surfaceLabLookProp(entry);
  if (look === "glass") return 'surfaceLook="glass"';
  const lines = Object.entries(look).map(
    ([key, value]) => `  ${key}: ${typeof value === "number" ? tidy(value) : JSON.stringify(value)},`,
  );
  return `surfaceLook={{\n${lines.join("\n")}\n}}`;
}
