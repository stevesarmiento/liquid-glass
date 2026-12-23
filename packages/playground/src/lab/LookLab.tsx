import type { GlassTintInput, GlassTintName } from "liquid-glass";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  GlassSlider,
  GlassSwitch,
  type GlassComponentSize,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLookProp,
} from "@liquid-glass/design-system";

import { PerfOverlay } from "../components/PerfOverlay";
import {
  LOOK_KINDS,
  changedLookKeys,
  defaultLookLabSettings,
  formatLookSettings,
  lookControlGroupsFor,
  lookValue,
  parseLookLabSettings,
  withLookValue,
  type LookLabSettings,
} from "./lookLabSettings";
import {
  LOOK_TINT_COLORS,
  LOOK_TINT_CONTROLS,
  LOOK_TINT_NAMES,
  defaultLookLabTint,
  formatLookLabTint,
  lookLabTintProp,
  parseLookLabTint,
  withLookTintColor,
  withLookTintValue,
  type LookLabTint,
} from "./lookLabTint";
import "./lookLab.css";

// "-2": the first lab stored numbers of another look under the same names.
const STORAGE_KEY = "liquid-glass-look-lab-2";
const TINT_STORAGE_KEY = "liquid-glass-look-lab-tint";

type BackdropId = "painting" | "portrait" | "landscape" | "light" | "dark";

const flat = (color: string): CSSProperties =>
  ({ background: color, "--lgds-source-bg": color }) as CSSProperties;

const BACKDROPS: Array<{ id: BackdropId; label: string; style: CSSProperties }> = [
  { id: "painting", label: "Painting", style: { backgroundImage: "url(/images/rinaldo-armida.jpg)" } },
  {
    id: "landscape",
    label: "Landscape",
    style: { backgroundImage: "url(/images/photo-1452570053594-1b985d6ea890.jpeg)" },
  },
  { id: "portrait", label: "Photo", style: { backgroundImage: "url(/images/IMG_5299.jpeg)" } },
  // No picture to refract: the thumbs are told the colour they sit on.
  { id: "light", label: "Light", style: flat("#f4f5f7") },
  { id: "dark", label: "Dark", style: flat("#15171c") },
];

const SIZES: GlassComponentSize[] = ["sm", "md", "lg", "xl"];
const CLASSIC: Record<GlassThumbKind, GlassThumbLookProp> = { switch: "classic", slider: "classic" };

const shown = (value: number): string => String(Math.round(value * 1000) / 1000);

function readStored(): LookLabSettings {
  try {
    return parseLookLabSettings(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return defaultLookLabSettings();
  }
}

function readStoredTint(): LookLabTint {
  try {
    return parseLookLabTint(window.localStorage.getItem(TINT_STORAGE_KEY));
  } catch {
    return defaultLookLabTint();
  }
}

function Column({
  title,
  note,
  looks,
  size,
  held,
  tint,
}: {
  title: string;
  note: string;
  looks: Record<GlassThumbKind, GlassThumbLookProp>;
  size: GlassComponentSize;
  held: boolean;
  tint: GlassTintName | GlassTintInput | undefined;
}) {
  const [checked, setChecked] = useState(true);
  const [value, setValue] = useState(58);
  return (
    <section className="lookColumn">
      <header>
        <strong>{title}</strong>
        <span>{note}</span>
      </header>
      <div className="lookControl">
        <GlassSwitch
          active={held || undefined}
          aria-label={`${title} switch`}
          checked={checked}
          fillColor="#34c759"
          glassTint={tint}
          onCheckedChange={setChecked}
          size={size}
          thumbLook={looks.switch}
        />
      </div>
      <div className="lookControl">
        <GlassSlider
          active={held || undefined}
          aria-label={`${title} slider`}
          glassTint={tint}
          onValueChange={setValue}
          size={size}
          thumbLook={looks.slider}
          value={value}
        />
      </div>
    </section>
  );
}

/**
 * Look lab: the classic thumb and the lens thumb side by side over the same
 * backdrop, with every number of the lens look on a slider. The numbers are
 * `GlassThumbLook` (liquid-glass); "Copy" gives the `thumbLook` to paste
 * into code, holding only what was moved, and the `glassTint` when one is on.
 * The tint goes to both columns.
 */
export function LookLab() {
  const [settings, setSettings] = useState<LookLabSettings>(readStored);
  const [tint, setTint] = useState<LookLabTint>(readStoredTint);
  const [kind, setKind] = useState<GlassThumbKind>("switch");
  const [backdrop, setBackdrop] = useState<BackdropId>("painting");
  const [size, setSize] = useState<GlassComponentSize>("lg");
  const [held, setHeld] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Private mode: the settings just do not persist.
    }
  }, [settings]);

  useEffect(() => {
    try {
      window.localStorage.setItem(TINT_STORAGE_KEY, JSON.stringify(tint));
    } catch {
      // Private mode: the tint just does not persist.
    }
  }, [tint]);

  // The look's defaults depend on the surface; the controls work that out the same way.
  const appearance: GlassThumbAppearance = backdrop === "dark" ? "dark" : "light";
  const snippet = useMemo(
    () => [formatLookSettings(settings[kind]), formatLookLabTint(tint)].filter(Boolean).join("\n"),
    [kind, settings, tint],
  );
  // One object while the tint stands still: a new one each render would look like a new tint.
  const tintProp = useMemo(() => lookLabTintProp(tint), [tint]);
  const changes = changedLookKeys(settings[kind]).length;
  const activeBackdrop = BACKDROPS.find((entry) => entry.id === backdrop) ?? BACKDROPS[0];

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
    <div className="lookLab">
      <main className={backdrop === "dark" ? "lookStage dark" : "lookStage"} style={activeBackdrop.style}>
        <nav className="lookBar">
          <a href="#">← Playground</a>
          <div className="lookPicker" role="radiogroup" aria-label="Backdrop">
            {BACKDROPS.map((entry) => (
              <button
                aria-checked={entry.id === backdrop}
                className={entry.id === backdrop ? "active" : ""}
                key={entry.id}
                onClick={() => setBackdrop(entry.id)}
                role="radio"
                type="button"
              >
                {entry.label}
              </button>
            ))}
          </div>
          <div className="lookPicker" role="radiogroup" aria-label="Size">
            {SIZES.map((entry) => (
              <button
                aria-checked={entry === size}
                className={entry === size ? "active" : ""}
                key={entry}
                onClick={() => setSize(entry)}
                role="radio"
                type="button"
              >
                {entry}
              </button>
            ))}
          </div>
          <label className="lookToggle">
            <input checked={held} onChange={(event) => setHeld(event.target.checked)} type="checkbox" />
            Hold pressed
          </label>
        </nav>
        <div className="lookColumns">
          {/* Keyed by backdrop: the controls look for the picture behind them when they mount. */}
          <Column
            held={held}
            key={`classic-${backdrop}`}
            looks={CLASSIC}
            note="the look from before"
            size={size}
            tint={tintProp}
            title="Classic"
          />
          <Column
            held={held}
            key={`lens-${backdrop}`}
            looks={settings}
            note="the default, with the settings on the right"
            size={size}
            tint={tintProp}
            title="Lens"
          />
        </div>
        <PerfOverlay />
      </main>
      <aside className="lookPanel">
        <header>
          <h1>Lens look</h1>
          <p>
            The default look of the switch and the slider. Move a number and it becomes a setting; the rest
            keep following the surface (light or dark).
          </p>
          <div className="lookPicker lookKinds" role="radiogroup" aria-label="Control">
            {LOOK_KINDS.map((entry) => (
              <button
                aria-checked={entry === kind}
                className={entry === kind ? "active" : ""}
                key={entry}
                onClick={() => setKind(entry)}
                role="radio"
                type="button"
              >
                {entry}
              </button>
            ))}
          </div>
        </header>
        {lookControlGroupsFor(kind).map((group) => (
          <fieldset key={group.title}>
            <legend>{group.title}</legend>
            {group.controls.map((control) => {
              const value = lookValue(kind, appearance, settings[kind], control.key);
              return (
                <label className="lookRow" key={control.key} title={control.hint}>
                  <span>{control.label}</span>
                  <input
                    aria-label={control.label}
                    max={control.max}
                    min={control.min}
                    onChange={(event) =>
                      setSettings((current) => ({
                        ...current,
                        [kind]: withLookValue(
                          kind,
                          appearance,
                          current[kind],
                          control.key,
                          Number(event.target.value),
                        ),
                      }))
                    }
                    step="any"
                    type="range"
                    value={value}
                  />
                  <output className={settings[kind][control.key] === undefined ? "" : "moved"}>
                    {shown(value)}
                  </output>
                </label>
              );
            })}
          </fieldset>
        ))}
        <fieldset>
          <legend>Tint</legend>
          <div className="lookPicker lookTints" role="radiogroup" aria-label="Tint">
            <button
              aria-checked={tint.mode === "none"}
              className={tint.mode === "none" ? "active" : ""}
              onClick={() => setTint((current) => ({ ...current, mode: "none" }))}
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
                  onClick={() => setTint((current) => ({ ...current, mode: "preset", name }))}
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
              onClick={() => setTint((current) => ({ ...current, mode: "custom" }))}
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
                      setTint((current) => withLookTintColor(current, color.key, event.target.value))
                    }
                    type="color"
                    value={tint.custom[color.key]}
                  />
                  <output>{tint.custom[color.key]}</output>
                </label>
              ))}
              {LOOK_TINT_CONTROLS.map((control) => (
                <label className="lookRow" key={control.key} title={control.hint}>
                  <span>{control.label}</span>
                  <input
                    aria-label={`Tint ${control.label.toLowerCase()}`}
                    max={control.max}
                    min={control.min}
                    onChange={(event) =>
                      setTint((current) =>
                        withLookTintValue(current, control.key, Number(event.target.value)),
                      )
                    }
                    step="any"
                    type="range"
                    value={tint.custom[control.key]}
                  />
                  <output>{shown(tint.custom[control.key])}</output>
                </label>
              ))}
            </>
          ) : null}
        </fieldset>
        <footer>
          <pre>{snippet}</pre>
          <div className="lookActions">
            <button onClick={copy} type="button">
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              disabled={changes === 0}
              onClick={() =>
                setSettings((current) => ({ ...current, [kind]: defaultLookLabSettings()[kind] }))
              }
              type="button"
            >
              Reset{changes > 0 ? ` (${changes})` : ""}
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
