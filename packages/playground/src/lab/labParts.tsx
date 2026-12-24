/**
 * What the two halves of the look lab share: the stage with its bar, and
 * the pieces of the panel.
 */

import {
  useEffect,
  useState,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type Ref,
  type SetStateAction,
} from "react";
import type { GlassComponentSize } from "@liquid-glass/design-system";

import { PerfOverlay } from "../components/PerfOverlay";
import {
  LOOK_TINT_COLORS,
  LOOK_TINT_CONTROLS,
  LOOK_TINT_NAMES,
  withLookTintColor,
  withLookTintValue,
  type LookLabTint,
} from "./lookLabTint";

export type LabMode = "thumbs" | "surfaces";
export const LAB_MODES: LabMode[] = ["thumbs", "surfaces"];
const LAB_MODE_LABELS: Record<LabMode, string> = { thumbs: "Thumbs", surfaces: "Surfaces" };

/** The half that was open last. Anything but the surfaces is the thumbs. */
export function parseLabMode(text: string | null | undefined): LabMode {
  return text === JSON.stringify("surfaces") ? "surfaces" : "thumbs";
}

export type BackdropId = "painting" | "portrait" | "landscape" | "light" | "dark";

export interface LabBackdrop {
  id: BackdropId;
  label: string;
  /** The picture, for a control that has to be told what it sits on. None for a flat colour. */
  image?: string;
  style: CSSProperties;
}

const picture = (image: string): Pick<LabBackdrop, "image" | "style"> => ({
  image,
  style: { backgroundImage: `url(${image})` },
});

const flat = (color: string): Pick<LabBackdrop, "style"> => ({
  style: { background: color, "--lgds-source-bg": color } as CSSProperties,
});

export const BACKDROPS: LabBackdrop[] = [
  { id: "painting", label: "Painting", ...picture("/images/rinaldo-armida.jpg") },
  { id: "landscape", label: "Landscape", ...picture("/images/photo-1452570053594-1b985d6ea890.jpeg") },
  { id: "portrait", label: "Photo", ...picture("/images/IMG_5299.jpeg") },
  // No picture to refract: the controls are told the colour they sit on.
  { id: "light", label: "Light", ...flat("#f4f5f7") },
  { id: "dark", label: "Dark", ...flat("#15171c") },
];

const BACKDROP_IDS = BACKDROPS.map((entry) => entry.id);

export const labBackdrop = (id: BackdropId): LabBackdrop =>
  BACKDROPS.find((entry) => entry.id === id) ?? BACKDROPS[0];

export const SIZES: GlassComponentSize[] = ["sm", "md", "lg", "xl"];

export const shown = (value: number): string => String(Math.round(value * 1000) / 1000);

/** What is on the stage: the same for both halves, so switching between them keeps it. */
export interface LabView {
  mode: LabMode;
  setMode: (mode: LabMode) => void;
  backdrop: BackdropId;
  setBackdrop: (backdrop: BackdropId) => void;
  size: GlassComponentSize;
  setSize: (size: GlassComponentSize) => void;
  held: boolean;
  setHeld: (held: boolean) => void;
}

/**
 * State kept in localStorage under `key`, as JSON. `parse` reads the stored
 * text back and gives the default for none or for text it cannot read.
 */
export function useStored<T>(
  key: string,
  parse: (text: string | null) => T,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      return parse(window.localStorage.getItem(key));
    } catch {
      return parse(null);
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Private mode: it just does not persist.
    }
  }, [key, value]);
  return [value, setValue];
}

/** One choice out of a few, as a row of buttons. */
export function Picker<T extends string>({
  label,
  options,
  value,
  onChange,
  text,
  className,
}: {
  /** What is being chosen, for a screen reader. */
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  /** What a choice is called on its button; itself when left out. */
  text?: (option: T) => string;
  className?: string;
}) {
  return (
    <div
      className={className ? `lookPicker ${className}` : "lookPicker"}
      role="radiogroup"
      aria-label={label}
    >
      {options.map((option) => (
        <button
          aria-checked={option === value}
          className={option === value ? "active" : ""}
          key={option}
          onClick={() => onChange(option)}
          role="radio"
          type="button"
        >
          {text ? text(option) : option}
        </button>
      ))}
    </div>
  );
}

/** A switch in the stage's bar. */
export function LabToggle({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="lookToggle">
      <input checked={checked} onChange={(event) => onChange(event.target.checked)} type="checkbox" />
      {children}
    </label>
  );
}

/**
 * The stage: the backdrop, the bar over it (which half, which backdrop, and
 * what the half adds in `bar`), and the half's columns.
 */
export function LabStage({
  view,
  bar,
  stageRef,
  children,
}: {
  view: LabView;
  bar?: ReactNode;
  stageRef?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <main
      className={view.backdrop === "dark" ? "lookStage dark" : "lookStage"}
      ref={stageRef}
      style={labBackdrop(view.backdrop).style}
    >
      <nav className="lookBar">
        <a href="#">← Playground</a>
        <Picker
          label="Lab"
          onChange={view.setMode}
          options={LAB_MODES}
          text={(mode) => LAB_MODE_LABELS[mode]}
          value={view.mode}
        />
        <Picker
          label="Backdrop"
          onChange={view.setBackdrop}
          options={BACKDROP_IDS}
          text={(id) => labBackdrop(id).label}
          value={view.backdrop}
        />
        {bar}
      </nav>
      {children}
      <PerfOverlay />
    </main>
  );
}

/** One number on a slider, with what it is now. `moved` marks one that is a setting. */
export function SliderRow({
  label,
  hint,
  name = label,
  min,
  max,
  value,
  moved = false,
  disabled = false,
  onChange,
}: {
  label: string;
  hint: string;
  /** The slider's accessible name; the label when left out. */
  name?: string;
  min: number;
  max: number;
  value: number;
  moved?: boolean;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="lookRow" title={hint}>
      <span>{label}</span>
      <input
        aria-label={name}
        disabled={disabled}
        max={max}
        min={min}
        onChange={(event) => onChange(Number(event.target.value))}
        step="any"
        type="range"
        value={value}
      />
      <output className={moved ? "moved" : ""}>{shown(value)}</output>
    </label>
  );
}

/** The tint: none, one of the library's, or the lab's own with its colours and numbers. */
export function TintSection({
  tint,
  onChange,
}: {
  tint: LookLabTint;
  onChange: Dispatch<SetStateAction<LookLabTint>>;
}) {
  return (
    <fieldset>
      <legend>Tint</legend>
      <div className="lookPicker lookTints" role="radiogroup" aria-label="Tint">
        <button
          aria-checked={tint.mode === "none"}
          className={tint.mode === "none" ? "active" : ""}
          onClick={() => onChange((current) => ({ ...current, mode: "none" }))}
          role="radio"
          type="button"
        >
          None
        </button>
        {LOOK_TINT_NAMES.map((name) => {
          const on = tint.mode === "preset" && tint.name === name;
          return (
            <button
              aria-checked={on}
              className={on ? "active" : ""}
              key={name}
              onClick={() => onChange((current) => ({ ...current, mode: "preset", name }))}
              role="radio"
              type="button"
            >
              {name}
            </button>
          );
        })}
        <button
          aria-checked={tint.mode === "custom"}
          className={tint.mode === "custom" ? "active" : ""}
          onClick={() => onChange((current) => ({ ...current, mode: "custom" }))}
          role="radio"
          type="button"
        >
          Custom
        </button>
      </div>
      {tint.mode === "custom" ? (
        <>
          {LOOK_TINT_COLORS.map((color) => (
            <label className="lookRow" key={color.key} title={color.hint}>
              <span>{color.label}</span>
              <input
                aria-label={color.label}
                onChange={(event) =>
                  onChange((current) => withLookTintColor(current, color.key, event.target.value))
                }
                type="color"
                value={tint.custom[color.key]}
              />
              <output>{tint.custom[color.key]}</output>
            </label>
          ))}
          {LOOK_TINT_CONTROLS.map((control) => (
            <SliderRow
              hint={control.hint}
              key={control.key}
              label={control.label}
              max={control.max}
              min={control.min}
              name={`Tint ${control.label.toLowerCase()}`}
              onChange={(value) => onChange((current) => withLookTintValue(current, control.key, value))}
              value={tint.custom[control.key]}
            />
          ))}
        </>
      ) : null}
    </fieldset>
  );
}

/** The settings as code, with "Copy" and a "Reset" that counts what there is to reset. */
export function SnippetFooter({
  snippet,
  changes,
  onReset,
}: {
  snippet: string;
  changes: number;
  onReset: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(snippet).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      },
      () => undefined,
    );
  };
  return (
    <footer>
      <pre>{snippet}</pre>
      <div className="lookActions">
        <button onClick={copy} type="button">
          {copied ? "Copied" : "Copy"}
        </button>
        <button disabled={changes === 0} onClick={onReset} type="button">
          Reset{changes > 0 ? ` (${changes})` : ""}
        </button>
      </div>
    </footer>
  );
}
