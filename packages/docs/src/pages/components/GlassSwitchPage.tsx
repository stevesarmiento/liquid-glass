import { GlassSwitch, GLASS_SWITCH_SIZE_PRESETS } from "@liquid-glass/design-system";
import styled from "styled-components";

import PreviewContainer from "../../components/PreviewContainer";
import PropsTable, { type PropRow } from "../../components/PropsTable";
import PresetTable from "../../components/PresetTable";

const PROP_ROWS: PropRow[] = [
  { name: "checked", type: "boolean", description: "Controlled checked state." },
  { name: "defaultChecked", type: "boolean", defaultValue: "false", description: "Initial checked state for uncontrolled switches." },
  { name: "onCheckedChange", type: "(checked: boolean) => void", description: "Boolean checked callback for controlled or uncontrolled usage." },
  { name: "onChange", type: "ChangeEventHandler<HTMLInputElement>", description: "Native change handler for the hidden checkbox input." },
  { name: "label", type: "ReactNode", description: "Text rendered beside the switch." },
  { name: "size", type: '"sm" | "md" | "lg" | "xl"', defaultValue: '"md"', description: "Preset size for the switch geometry. Manual sizing props override preset values." },
  { name: "fillColor", type: "string", defaultValue: "theme accent (#1a88f8)", description: "Color used for the switch fill when checked." },
  { name: "trackColor", type: "string", defaultValue: "theme track", description: "Color used for the unchecked switch track." },
  { name: "switchWidth", type: "number | string", defaultValue: "size preset", description: "Width of the switch control." },
  { name: "controlHeight", type: "number", defaultValue: "size preset", description: "Height of the switch interaction area." },
  { name: "trackHeight", type: "number", defaultValue: "size preset", description: "Height of the switch track." },
  { name: "active", type: "boolean", description: "Holds the active glass stage for demos or externally controlled interactions." },
  { name: "disabled", type: "boolean", defaultValue: "false", description: "Disables the switch." },
  { name: "glassLens", type: "Partial<LensParams>", description: "With the lens look: the resting thumb's width and height, and the library's own lens over the look (scaleX, scaleY, depth, dome, splay, maxSlope, chroma, glow, edge, blur; all off until set). With the classic look: full lens tuning for the thumb node." },
  {
    name: "thumbLook",
    type: '"lens" | "classic" | GlassThumbLookOptions',
    defaultValue: '"lens"',
    description:
      "How the thumb looks. \"lens\": a white thumb that lifts into a clear lens while held and pinches what is under it, inside a dark hairline over a soft shadow. A settings object is that look with numbers replaced (tune them in the playground's look lab, #look). \"classic\" is the earlier look: a clear pill over a displacement map.",
  },
  { name: "glassTint", type: "GlassTintName | GlassTintInput | GlassTint", description: "Colours the glass while it is held: a fill, a coloured border, a glow inside, saturation of what shows through, and the shadow's colour and strength. A name (\"aqua\"), your own colours, or a resolved tint. The thumb at rest stays white." },
  { name: "glassSurfaceBlur", type: "number | string", defaultValue: "0", description: "Blurs what shows through the glass, in px. With the lens look, glassLens.blur and thumbLook.blur take precedence over it." },
  { name: "materialDeformation", type: "boolean", defaultValue: "true", description: "Lets the glass stretch with its speed and when it is pulled past an end. false keeps its shape." },
  { name: "engineMode", type: "LiquidGlassEngineMode", defaultValue: '"auto"', description: "Classic look only: the engine that builds its displacement map. The lens look has no map." },
  { name: "renderer", type: "GlassRendererMode", description: "Renderer mode forwarded to liquid-glass." },
];

const Stack = styled.div`
  display: grid;
  gap: 30px;
`;

const SizeGrid = styled.div`
  display: flex;
  align-items: center;
  gap: 26px;
  flex-wrap: wrap;
`;

const SizeItem = styled.div`
  display: grid;
  justify-items: center;
  gap: 8px;
`;

const SizeLabel = styled.span`
  color: rgba(17, 17, 17, 0.54);
  font-size: 12px;
  font-weight: 650;
`;

const LensScene = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-evenly;
  gap: 26px;
  flex-wrap: wrap;
  min-height: 220px;
  padding: 24px;
  /* The thumbs find this picture themselves and refract it. */
  background-image: url(/images/rinaldo-armida.jpg);
  background-position: center;
  background-size: cover;
  border-radius: 8px;
`;

const CodeBlock = styled.pre`
  margin: 0;
  padding: 16px;
  overflow: auto;
  color: #111111;
  background: #f5f5f5;
  border: 1px solid rgba(17, 17, 17, 0.08);
  border-radius: 8px;
  font-size: 13px;
`;

export default function GlassSwitchPage() {
  return (
    <Stack>
      <div>
        <h1>Glass Switch</h1>
        <p>Boolean control with a draggable glass thumb node powered by the liquid-glass primitives.</p>
        <p>
          At rest the thumb is white. Press and hold it and it lifts into a clear lens that grows past
          the track and pinches what is under it; it stretches with its speed and springs back when let go. The look and
          the motion are ported from unzoid/liquid-glass, and every number of the look can be changed
          through the thumbLook prop.
        </p>
      </div>

      <PreviewContainer>
        <GlassSwitch defaultChecked size="md" />
      </PreviewContainer>

      <div>
        <h2>Sizes</h2>
        <PreviewContainer>
          <SizeGrid>
            {(["sm", "md", "lg", "xl"] as const).map((size) => (
              <SizeItem key={size}>
                <SizeLabel>{size}</SizeLabel>
                <GlassSwitch defaultChecked size={size} />
              </SizeItem>
            ))}
          </SizeGrid>
        </PreviewContainer>
      </div>

      <div>
        <h2>Color</h2>
        <PreviewContainer>
          <GlassSwitch
            defaultChecked
            fillColor="#7c3aed"
            size="md"
            trackColor="rgba(124, 58, 237, 0.18)"
          />
        </PreviewContainer>
      </div>

      <div>
        <h2>Look</h2>
        <p>
          Press and hold a thumb. First the default (the lens look), then the same look with a few
          numbers changed, then the default with the library&apos;s own lens over it (more bend, splay
          and colour separation, through glassLens), then the default under a tint (glassTint), and
          last thumbLook=&quot;classic&quot;, the look from before. The thumbs find the picture behind
          them and bend it.
        </p>
        <LensScene>
          <GlassSwitch defaultChecked size="lg" />
          <GlassSwitch
            defaultChecked
            size="lg"
            thumbLook={{ growX: 0.6, hairline: 0.6, shadow: 0.3, veil: 0.2 }}
          />
          <GlassSwitch
            defaultChecked
            glassLens={{ scaleX: 22, scaleY: 16, depth: 16, splay: 0.4, chroma: 2.5 }}
            size="lg"
          />
          <GlassSwitch defaultChecked glassTint="aqua" size="lg" />
          <GlassSwitch defaultChecked size="lg" thumbLook="classic" />
        </LensScene>
      </div>

      <div>
        <h2>Usage</h2>
        <CodeBlock>{`import { GlassSwitch } from "@liquid-glass/design-system";

<GlassSwitch
  defaultChecked
  fillColor="#1a88f8"
  size="md"
/>

// The lens look with some of its numbers changed:
<GlassSwitch thumbLook={{ growX: 0.6, hairline: 0.6, shadow: 0.3 }} />

// The library's own lens over the look: more bend, splay, colour separation.
// The same names and units as LensParams; all off until you set one.
<GlassSwitch glassLens={{ scaleX: 22, scaleY: 16, depth: 16, splay: 0.4, chroma: 2.5 }} />

// A tint over the held glass: a name, or your own colours.
<GlassSwitch glassTint="aqua" />
<GlassSwitch glassTint={{ color: "#1a88f8", opacity: 0.3, highlightOpacity: 0.35 }} />

// The look from before:
<GlassSwitch thumbLook="classic" />`}</CodeBlock>
      </div>

      <div>
        <h2>Props</h2>
        <PropsTable rows={PROP_ROWS} />
      </div>
      <div>
        <h2>Size presets</h2>
        <p>
          Generated from the shipped presets in sizes.ts. Tier optics derive from one ratio
          profile anchored at md, so every size renders the same material.
        </p>
        <PresetTable presets={GLASS_SWITCH_SIZE_PRESETS} />
      </div>
    </Stack>
  );
}
