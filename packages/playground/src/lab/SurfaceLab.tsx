import { useMemo, useRef, useState } from "react";

import {
  LabStage,
  LabToggle,
  Picker,
  SIZES,
  SliderRow,
  SnippetFooter,
  TintSection,
  useStored,
  type LabView,
} from "./labParts";
import { formatLookLabTint, lookLabTintProp, parseLookLabTint } from "./lookLabTint";
import { SurfaceColumns } from "./SurfaceColumns";
import {
  SURFACE_APPEARANCES,
  SURFACE_COMPONENT_CHOICE,
  SURFACE_CONTROL_GROUPS,
  SURFACE_KINDS,
  SURFACE_MATERIALS,
  SURFACE_TINT_AMOUNT,
  defaultSurfaceLabSettings,
  formatSurfaceSettings,
  parseSurfaceLabSettings,
  surfaceLabLookProp,
  surfaceLabSurface,
  surfaceLookValue,
  surfaceSettingCount,
  surfaceTintAmount,
  withSurfaceAppearance,
  withSurfaceMaterial,
  withSurfaceTintAmount,
  withSurfaceValue,
  type SurfaceLabEntry,
  type SurfaceLabKind,
} from "./surfaceLabSettings";

const STORAGE_KEY = "liquid-glass-surface-lab";
const TINT_STORAGE_KEY = "liquid-glass-surface-lab-tint";

/** The first choice of a picker: leave it to the component. */
const ITS_OWN = "own";

/** What a kind does when it is left to itself, and what the sliders show of it. */
const KIND_NOTES: Record<SurfaceLabKind, string> = {
  button:
    "The ghost button is clear glass, with defaults of its own: choose Clear to see and move those. " +
    "The tinted one lays the accent under the colour set here.",
  menu: "The shadow's numbers are the open menu's: the closed button casts a fainter one until they are moved.",
  dialog: "It opens over the stage only, so the sliders can be moved while it is open.",
};

/**
 * The surfaces half: the classic button, dropdown or modal next to the
 * glass one, with every number of the glass look on a slider. The numbers
 * are `GlassSurfaceLook` (liquid-glass); "Copy" gives the `surfaceLook` to
 * paste into code, holding only what was set, and the `glassTint` when one
 * is on. The tint goes to both columns.
 */
export function SurfaceLab({ view }: { view: LabView }) {
  const [settings, setSettings] = useStored(STORAGE_KEY, parseSurfaceLabSettings);
  const [tint, setTint] = useStored(TINT_STORAGE_KEY, parseLookLabTint);
  const [kind, setKind] = useState<SurfaceLabKind>("button");
  const stageRef = useRef<HTMLElement>(null);

  const entry = settings[kind];
  const choice = SURFACE_COMPONENT_CHOICE[kind];
  // What the look's defaults are worked out for: the sliders show those until they are moved.
  const surface = surfaceLabSurface(kind, entry);
  // One object while the settings stand still.
  const look = useMemo(() => surfaceLabLookProp(entry), [entry]);
  const tintProp = useMemo(() => lookLabTintProp(tint), [tint]);
  const snippet = useMemo(
    () => [formatSurfaceSettings(entry), formatLookLabTint(tint)].filter(Boolean).join("\n"),
    [entry, tint],
  );

  const change = (next: (current: SurfaceLabEntry) => SurfaceLabEntry) =>
    setSettings((current) => ({ ...current, [kind]: next(current[kind]) }));

  return (
    <div className="lookLab">
      <LabStage
        bar={
          kind === "button" ? (
            <>
              <Picker label="Size" onChange={view.setSize} options={SIZES} value={view.size} />
              <LabToggle checked={view.held} onChange={view.setHeld}>
                Hold pressed
              </LabToggle>
            </>
          ) : kind === "menu" ? (
            <LabToggle checked={view.held} onChange={view.setHeld}>
              Hold open
            </LabToggle>
          ) : null
        }
        stageRef={stageRef}
        view={view}
      >
        <SurfaceColumns anchor={stageRef} kind={kind} look={look} tint={tintProp} view={view} />
      </LabStage>
      <aside className="lookPanel">
        <header>
          <h1>Glass look</h1>
          <p>
            The default look of the button, the dropdown and the modal: one body of glass. Move a number and
            it becomes a setting; the rest keep following the material, the glass (light or dark) and the tint
            amount.
          </p>
          <Picker
            className="lookKinds"
            label="Surface"
            onChange={setKind}
            options={SURFACE_KINDS}
            value={kind}
          />
        </header>
        <fieldset>
          <legend>Glass</legend>
          <div className="lookChoice" title="regular glass is frosted and toned; clear glass is neither">
            <span>Material</span>
            <Picker
              className="lookChoices"
              label="Material"
              onChange={(value) => change((current) => withSurfaceMaterial(current, value))}
              options={[ITS_OWN, ...SURFACE_MATERIALS]}
              text={(option) => (option === ITS_OWN ? `Its own (${choice.material})` : option)}
              value={entry.material ?? ITS_OWN}
            />
          </div>
          <div
            className="lookChoice"
            title="which defaults to start from; left to itself a surface is dark glass under light text"
          >
            <span>Light or dark</span>
            <Picker
              className="lookChoices"
              label="Appearance"
              onChange={(value) => change((current) => withSurfaceAppearance(current, value))}
              options={[ITS_OWN, ...SURFACE_APPEARANCES]}
              text={(option) => (option === ITS_OWN ? `Its own (${choice.appearance})` : option)}
              value={entry.appearance ?? ITS_OWN}
            />
          </div>
          <SliderRow
            // Clear glass has no tone to make more or less of.
            disabled={surface.material === "clear"}
            hint={SURFACE_TINT_AMOUNT.hint}
            label={SURFACE_TINT_AMOUNT.label}
            max={SURFACE_TINT_AMOUNT.max}
            min={SURFACE_TINT_AMOUNT.min}
            moved={entry.tintAmount !== undefined}
            onChange={(value) => change((current) => withSurfaceTintAmount(current, value))}
            value={surfaceTintAmount(entry)}
          />
          <p className="lookNote">{KIND_NOTES[kind]}</p>
        </fieldset>
        {SURFACE_CONTROL_GROUPS.map((group) => (
          <fieldset key={group.title}>
            <legend>{group.title}</legend>
            {group.controls.map((control) => (
              <SliderRow
                hint={control.hint}
                key={control.key}
                label={control.label}
                max={control.max}
                min={control.min}
                moved={entry.moved[control.key] !== undefined}
                onChange={(value) =>
                  change((current) => ({
                    ...current,
                    // Against the defaults of what is chosen now, not of what was when this render was made.
                    moved: withSurfaceValue(
                      surfaceLabSurface(kind, current),
                      current.moved,
                      control.key,
                      value,
                    ),
                  }))
                }
                value={surfaceLookValue(surface, entry.moved, control.key)}
              />
            ))}
          </fieldset>
        ))}
        <TintSection onChange={setTint} tint={tint} />
        <SnippetFooter
          changes={surfaceSettingCount(entry)}
          onReset={() => change(() => defaultSurfaceLabSettings()[kind])}
          snippet={snippet}
        />
      </aside>
    </div>
  );
}
