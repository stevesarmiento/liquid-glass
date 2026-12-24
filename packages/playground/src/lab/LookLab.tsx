import type { GlassTintInput, GlassTintName } from "liquid-glass";
import { useMemo, useState } from "react";
import {
  GlassSlider,
  GlassSwitch,
  type GlassComponentSize,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLookProp,
} from "@liquid-glass/design-system";

import {
  LabStage,
  LabToggle,
  Picker,
  SIZES,
  SliderRow,
  SnippetFooter,
  TintSection,
  parseLabMode,
  useStored,
  type BackdropId,
  type LabView,
} from "./labParts";
import {
  LOOK_KINDS,
  changedLookKeys,
  defaultLookLabSettings,
  formatLookSettings,
  lookControlGroupsFor,
  lookValue,
  parseLookLabSettings,
  withLookValue,
} from "./lookLabSettings";
import { formatLookLabTint, lookLabTintProp, parseLookLabTint } from "./lookLabTint";
import { SurfaceLab } from "./SurfaceLab";
import "./lookLab.css";

// "-2": the first lab stored numbers of another look under the same names.
const STORAGE_KEY = "liquid-glass-look-lab-2";
const TINT_STORAGE_KEY = "liquid-glass-look-lab-tint";
const MODE_STORAGE_KEY = "liquid-glass-look-lab-mode";

const CLASSIC: Record<GlassThumbKind, GlassThumbLookProp> = { switch: "classic", slider: "classic" };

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
 * The thumbs half: the classic thumb and the lens thumb side by side over
 * the same backdrop, with every number of the lens look on a slider. The
 * numbers are `GlassThumbLook` (liquid-glass); "Copy" gives the `thumbLook`
 * to paste into code, holding only what was moved, and the `glassTint` when
 * one is on. The tint goes to both columns.
 */
function ThumbLab({ view }: { view: LabView }) {
  const [settings, setSettings] = useStored(STORAGE_KEY, parseLookLabSettings);
  const [tint, setTint] = useStored(TINT_STORAGE_KEY, parseLookLabTint);
  const [kind, setKind] = useState<GlassThumbKind>("switch");
  const { backdrop, size, held } = view;

  // The look's defaults depend on the surface; the controls work that out the same way.
  const appearance: GlassThumbAppearance = backdrop === "dark" ? "dark" : "light";
  const snippet = useMemo(
    () => [formatLookSettings(settings[kind]), formatLookLabTint(tint)].filter(Boolean).join("\n"),
    [kind, settings, tint],
  );
  // One object while the tint stands still: a new one each render would look like a new tint.
  const tintProp = useMemo(() => lookLabTintProp(tint), [tint]);

  return (
    <div className="lookLab">
      <LabStage
        bar={
          <>
            <Picker label="Size" onChange={view.setSize} options={SIZES} value={size} />
            <LabToggle checked={held} onChange={view.setHeld}>
              Hold pressed
            </LabToggle>
          </>
        }
        view={view}
      >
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
      </LabStage>
      <aside className="lookPanel">
        <header>
          <h1>Lens look</h1>
          <p>
            The default look of the switch and the slider. Move a number and it becomes a setting; the rest
            keep following the surface (light or dark).
          </p>
          <Picker
            className="lookKinds"
            label="Control"
            onChange={setKind}
            options={LOOK_KINDS}
            value={kind}
          />
        </header>
        {lookControlGroupsFor(kind).map((group) => (
          <fieldset key={group.title}>
            <legend>{group.title}</legend>
            {group.controls.map((control) => (
              <SliderRow
                hint={control.hint}
                key={control.key}
                label={control.label}
                max={control.max}
                min={control.min}
                moved={settings[kind][control.key] !== undefined}
                onChange={(value) =>
                  setSettings((current) => ({
                    ...current,
                    [kind]: withLookValue(kind, appearance, current[kind], control.key, value),
                  }))
                }
                value={lookValue(kind, appearance, settings[kind], control.key)}
              />
            ))}
          </fieldset>
        ))}
        <TintSection onChange={setTint} tint={tint} />
        <SnippetFooter
          changes={changedLookKeys(settings[kind]).length}
          onReset={() => setSettings((current) => ({ ...current, [kind]: defaultLookLabSettings()[kind] }))}
          snippet={snippet}
        />
      </aside>
    </div>
  );
}

/**
 * Look lab: a look next to the classic one over the same backdrop, with
 * every number of it on a slider and the settings as code to paste. Two
 * halves share the stage: the thumbs (switch, slider) and the surfaces
 * (button, dropdown, modal).
 */
export function LookLab() {
  const [mode, setMode] = useStored(MODE_STORAGE_KEY, parseLabMode);
  const [backdrop, setBackdrop] = useState<BackdropId>("painting");
  const [size, setSize] = useState<GlassComponentSize>("lg");
  const [held, setHeld] = useState(true);
  const view: LabView = { mode, setMode, backdrop, setBackdrop, size, setSize, held, setHeld };
  return mode === "surfaces" ? <SurfaceLab view={view} /> : <ThumbLab view={view} />;
}
