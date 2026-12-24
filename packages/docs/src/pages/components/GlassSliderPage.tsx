import { useState } from "react";
import { GlassSlider, GLASS_SLIDER_SIZE_PRESETS } from "@liquid-glass/design-system";
import styled from "styled-components";

import PreviewContainer from "../../components/PreviewContainer";
import PropsTable, { type PropRow } from "../../components/PropsTable";
import PresetTable from "../../components/PresetTable";

const PROP_ROWS: PropRow[] = [
  { name: "value", type: "number", description: "Controlled slider value." },
  { name: "defaultValue", type: "number", defaultValue: "min", description: "Initial value for uncontrolled sliders." },
  { name: "min", type: "number", defaultValue: "0", description: "Minimum slider value." },
  { name: "max", type: "number", defaultValue: "100", description: "Maximum slider value." },
  { name: "step", type: 'number | "any"', defaultValue: "1", description: "Step between values." },
  { name: "onValueChange", type: "(value: number) => void", description: "Numeric value callback for controlled or uncontrolled usage." },
  { name: "onChange", type: "ChangeEventHandler<HTMLInputElement>", description: "Native change handler for the underlying range input." },
  { name: "label", type: "ReactNode", description: "Label rendered above the slider." },
  { name: "showValue", type: "boolean", defaultValue: "false", description: "Displays the current value beside the label." },
  { name: "valueFormatter", type: "(value: number) => ReactNode", description: "Formats the displayed value when showValue is enabled; string results also feed aria-valuetext." },
  { name: "size", type: '"sm" | "md" | "lg" | "xl"', defaultValue: '"md"', description: "Preset size for the slider geometry. Manual sizing props override preset values." },
  { name: "fillColor", type: "string", defaultValue: "theme accent (#1a88f8)", description: "Color used for the filled portion of the slider track." },
  { name: "trackColor", type: "string", defaultValue: "theme track", description: "Color used for the unfilled slider track." },
  { name: "sliderWidth", type: "number | string", defaultValue: "size preset", description: "Width of the full slider control." },
  { name: "controlHeight", type: "number", defaultValue: "size preset", description: "Height of the slider interaction area." },
  { name: "trackHeight", type: "number", defaultValue: "size preset", description: "Height of the slider track." },
  { name: "disabled", type: "boolean", defaultValue: "false", description: "Disables the slider." },
  { name: "glassLens", type: "Partial<LensParams>", description: "With the lens look: the resting thumb's width and height, and the library's own lens over the look (scaleX, scaleY, depth, dome, splay, maxSlope, chroma, glow, edge, blur; all off until set). With the classic look: full lens tuning for the thumb node." },
  {
    name: "thumbLook",
    type: '"lens" | "classic" | GlassThumbLookOptions',
    defaultValue: '"lens"',
    description:
      "How the thumb looks. \"lens\": a white thumb that lifts into a clear lens while held and bends what is under it at the rim, inside a dark hairline over a soft shadow. A settings object is that look with numbers replaced (tune them in the playground's look lab, #look). \"classic\" is the earlier look: a clear pill over a displacement map.",
  },
  { name: "glassTint", type: "GlassTintName | GlassTintInput | GlassTint", description: "Colours the glass while it is held: a fill, a coloured border, a glow inside, saturation of what shows through, and the shadow's colour and strength. A name (\"aqua\"), your own colours, or a resolved tint. The thumb at rest stays white." },
  { name: "glassSurfaceBlur", type: "number | string", defaultValue: "0", description: "Blurs what shows through the glass, in px. With the lens look, glassLens.blur and thumbLook.blur take precedence over it." },
  { name: "materialDeformation", type: "boolean", defaultValue: "true", description: "Lets the glass stretch with its speed and when it is pulled past an end. false keeps its shape." },
  { name: "materialLag", type: "boolean", defaultValue: "true", description: "Lets the glass trail behind a fast drag and wobble when it stops. Needs materialDeformation." },
  { name: "engineMode", type: "LiquidGlassEngineMode", defaultValue: '"auto"', description: "Classic look only: the engine that builds its displacement map. The lens look has no map." },
  { name: "renderer", type: "GlassRendererMode", description: "Renderer mode forwarded to liquid-glass." },
];

const Stack = styled.div`
  display: grid;
  gap: 30px;
`;

const SizeGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px 28px;
  align-items: center;
`;

const SizeItem = styled.div`
  display: grid;
  gap: 8px;
`;

const SizeLabel = styled.span`
  color: rgba(17, 17, 17, 0.54);
  font-size: 12px;
  font-weight: 650;
`;

const LensScene = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: center;
  gap: 26px;
  min-height: 220px;
  padding: 24px;
  /* The thumbs find this picture themselves and refract it. */
  background-image: url(/images/rinaldo-armida.jpg);
  background-position: center;
  background-size: cover;
  border-radius: 8px;

  @media (max-width: 720px) {
    grid-template-columns: minmax(0, 1fr);
  }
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

export default function GlassSliderPage() {
  const [value, setValue] = useState(58);

  return (
    <Stack>
      <div>
        <h1>Glass Slider</h1>
        <p>Range input with a glass thumb node powered by the liquid-glass primitives.</p>
        <p>
          At rest the thumb is white. Press and hold it and it lifts into a clear lens that grows past
          the track and bends what is under it at the rim; it stretches with its speed and springs back when let go. The look and
          the motion are ported from unzoid/liquid-glass, and every number of the look can be changed
          through the thumbLook prop.
        </p>
      </div>

      <PreviewContainer>
        <GlassSlider
          label="Exposure"
          onValueChange={setValue}
          showValue
          value={value}
        />
      </PreviewContainer>

      <div>
        <h2>Sizes</h2>
        <PreviewContainer>
          <SizeGrid>
            {(["sm", "md", "lg", "xl"] as const).map((size) => (
              <SizeItem key={size}>
                <SizeLabel>{size}</SizeLabel>
                <GlassSlider defaultValue={58} size={size} />
              </SizeItem>
            ))}
          </SizeGrid>
        </PreviewContainer>
      </div>

      <div>
        <h2>Color</h2>
        <PreviewContainer>
          <GlassSlider
            defaultValue={58}
            fillColor="#7c3aed"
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
          <GlassSlider defaultValue={58} size="lg" />
          <GlassSlider
            defaultValue={58}
            size="lg"
            thumbLook={{ growX: 0.6, hairline: 0.6, shadow: 0.3, veil: 0.2 }}
          />
          <GlassSlider
            defaultValue={58}
            glassLens={{ scaleX: 22, scaleY: 16, depth: 16, splay: 0.4, chroma: 2.5 }}
            size="lg"
          />
          <GlassSlider defaultValue={58} glassTint="aqua" size="lg" />
          <GlassSlider defaultValue={58} size="lg" thumbLook="classic" />
        </LensScene>
      </div>

      <div>
        <h2>Usage</h2>
        <CodeBlock>{`import { GlassSlider } from "@liquid-glass/design-system";

<GlassSlider
  label="Exposure"
  size="md"
  fillColor="#1a88f8"
  showValue
  value={value}
  onValueChange={setValue}
/>

// The lens look with some of its numbers changed:
<GlassSlider thumbLook={{ rimBend: 0.4, dispersion: 0.06 }} />

// The library's own lens over the look: more bend, splay, colour separation.
// The same names and units as LensParams; all off until you set one.
<GlassSlider glassLens={{ scaleX: 22, scaleY: 16, depth: 16, splay: 0.4, chroma: 2.5 }} />

// A tint over the held glass: a name, or your own colours.
<GlassSlider glassTint="aqua" />
<GlassSlider glassTint={{ color: "#1a88f8", opacity: 0.3, highlightOpacity: 0.35 }} />

// The look from before:
<GlassSlider thumbLook="classic" />`}</CodeBlock>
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
        <PresetTable presets={GLASS_SLIDER_SIZE_PRESETS} />
      </div>
    </Stack>
  );
}
