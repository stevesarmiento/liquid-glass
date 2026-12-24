import { useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { GlassButton, GLASS_BUTTON_SIZE_PRESETS, type GlassButtonBackdrop } from "@liquid-glass/design-system";
import styled from "styled-components";

import PreviewContainer from "../../components/PreviewContainer";
import PropsTable, { type PropRow } from "../../components/PropsTable";
import PresetTable from "../../components/PresetTable";

const BACKDROP_IMAGE = "/images/rinaldo-armida.jpg";

const PROP_ROWS: PropRow[] = [
  { name: "children", type: "ReactNode", description: "Button label content." },
  { name: "variant", type: '"glass" | "tinted" | "ghost"', defaultValue: '"glass"', description: "The material of the glass; the button has no CSS face of its own. With the glass look: glass = regular glass (frosted and toned), ghost = clear glass (neither, and colours split at its rim), tinted = regular glass under the theme accent. With the classic look: a tint. glass = frosty white, tinted = theme accent, ghost = fully clear; an explicit glassTint replaces it." },
  { name: "size", type: '"sm" | "md" | "lg" | "xl"', defaultValue: '"md"', description: "Preset size for the button geometry: height, padding, font size and corner radius. The presets' lens optics are the classic look's." },
  { name: "fullWidth", type: "boolean", defaultValue: "false", description: "Stretches the button to fill its container width." },
  { name: "loading", type: "boolean", defaultValue: "false", description: "Shows a spinner, sets aria-busy, and ignores activation while pending; the glass takes no press meanwhile. With the classic look refraction is also paused so the spinner stays readable." },
  { name: "disabled", type: "boolean", defaultValue: "false", description: "Disables the button. The glass stays but is dimmed, and takes no press. With the classic look refraction is also turned off to save work." },
  { name: "type", type: '"button" | "submit" | "reset"', defaultValue: '"button"', description: "Native button type." },
  { name: "onClick", type: "MouseEventHandler<HTMLButtonElement>", description: "Native click handler. Ignored while loading." },
  { name: "active", type: "boolean", description: "Holds the press for demos or externally controlled interactions: the body stays grown and lit (classic look: the pressed optics boost)." },
  {
    name: "surfaceLook",
    type: '"glass" | "classic" | GlassSurfaceLookOptions',
    defaultValue: '"glass"',
    description:
      "How the button looks. \"glass\": one body of glass, frosted, bent at the rim and lit, with a hairline and a shadow, that grows, lights up and is pulled toward the pointer while pressed. A settings object is that look with numbers replaced (every number is listed on GlassSurfaceLook), plus material (\"regular\" | \"clear\"), appearance (\"light\" | \"dark\") and tintAmount (0..1, default 0.5). \"classic\" is the button as it was before: a clear pill over a displacement map.",
  },
  { name: "glassBackdrop", type: "{ image: string; anchor?: RefObject<HTMLElement | null> }", description: "The image the glass looks through: a same-origin image placed with CSS background-size: cover semantics against the anchor element (default: the button's offsetParent), so the button shows exactly the slice visually behind it. Without it the button uses the first opaque background colour up the tree and an ancestor's CSS background image. With the classic look it forces the pixel renderer (WebGL, CPU canvas fallback) when renderer is auto." },
  { name: "glassLens", type: "Partial<LensParams>", description: "With the glass look: the library's own lens over the look (scaleX, scaleY, depth, dome, splay, maxSlope, chroma, glow, edge, blur; all off until set), and radius, the corner radius. With the classic look: full lens tuning for the face node; pressing boosts scaleX/scaleY and glow on top of these resting optics." },
  { name: "glassTint", type: "GlassTintName | GlassTintInput | GlassTint", description: "A tint over the glass: a name (\"aqua\"), your own colours, or a resolved tint. With the glass look it lies over the variant's material; with the classic look it replaces the variant's tint." },
  { name: "glassSurfaceBlur", type: "number | string", defaultValue: "0", description: "Blurs what shows through the glass, in px. With the glass look it is added to the frost, and glassLens.blur and surfaceLook.blur take precedence over it." },
  { name: "pressHighlight", type: '"natural" | "additive"', defaultValue: '"natural"', description: "Classic look only: \"additive\" adds an overexposure bloom to the press. In the glass look a press lights the glass itself." },
  { name: "engineMode", type: "LiquidGlassEngineMode", defaultValue: '"auto"', description: "Classic look only: the engine that builds its displacement map. The glass look has no map." },
  { name: "renderer", type: "GlassRendererMode", description: "Renderer mode forwarded to liquid-glass. With the glass look \"canvas\" and \"webgl\" are honored and anything else draws like \"auto\". With the classic look explicit values are honored even with glassBackdrop (note: the svg renderer cannot paint the backdrop image)." },
];

const Stack = styled.div`
  display: grid;
  gap: 30px;
`;

const Row = styled.div`
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
`;

const SizeItem = styled.div`
  display: grid;
  justify-items: center;
  gap: 8px;
`;

const SizeLabel = styled.span<{ $onImage?: boolean }>`
  color: ${({ $onImage }) => ($onImage ? "rgba(255, 255, 255, 0.92)" : "rgba(17, 17, 17, 0.54)")};
  font-size: 12px;
  font-weight: 650;
  ${({ $onImage }) => ($onImage ? "text-shadow: 0 1px 8px rgba(0, 0, 0, 0.55);" : "")}
`;

const FullWidthFrame = styled.div`
  width: min(420px, 100%);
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

const BackdropPanel = styled.div`
  position: relative;
  display: grid;
  place-items: center;
  min-height: 260px;
  padding: 40px;
  overflow: hidden;
  background-image: url(${BACKDROP_IMAGE});
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
  border: 1px solid rgba(17, 17, 17, 0.1);
  border-radius: 8px;
`;

const LookScene = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-evenly;
  gap: 26px;
  flex-wrap: wrap;
  min-height: 220px;
  padding: 24px;
  /* The buttons find this picture themselves and look through it. */
  background-image: url(${BACKDROP_IMAGE});
  background-position: center;
  background-size: cover;
  border-radius: 8px;
`;

/** A dark label: the glass under it is then light glass. */
const DARK_LABEL = { "--lgds-button-text": "#111827" } as CSSProperties;

/**
 * Image preview panel: owns the anchor ref and hands children a ready-made
 * glassBackdrop wired to it, so each button refracts the exact slice of the
 * painting that is visually behind it.
 */
function BackdropPreview({
  children,
}: {
  children: (backdrop: GlassButtonBackdrop) => ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  return (
    <BackdropPanel ref={panelRef}>
      {children({ image: BACKDROP_IMAGE, anchor: panelRef as RefObject<HTMLElement | null> })}
    </BackdropPanel>
  );
}

export default function GlassButtonPage() {
  return (
    <Stack>
      <div>
        <h1>Glass Button</h1>
        <p>Native button that is one body of glass: the glass is the surface, not a press effect.</p>
        <p>
          The body is frosted, bent at the rim and lit, inside a hairline over a faint shadow. Press
          it (pointer or keyboard) and it grows and lights up; under a pointer it also follows it a
          little, and the label goes with it. The look and the motion are ported from
          unzoid/liquid-glass, and every number of the look can be changed through the surfaceLook
          prop. surfaceLook=&quot;classic&quot; is the button as it was before: a clear pill over a
          displacement map.
        </p>
        <p>
          The glass looks through what is behind the button: the first opaque background colour up
          the tree and an ancestor&apos;s CSS background image, or the image given as glassBackdrop.
          Light or dark glass follows the label&apos;s colour: the default label is white, so the
          glass is dark.
        </p>
      </div>

      <BackdropPreview>
        {(backdrop) => (
          <GlassButton glassBackdrop={backdrop} size="md">
            Press me
          </GlassButton>
        )}
      </BackdropPreview>

      <div>
        <h2>Sizes</h2>
        <BackdropPreview>
          {(backdrop) => (
            <Row>
              {(["sm", "md", "lg", "xl"] as const).map((size) => (
                <SizeItem key={size}>
                  <SizeLabel $onImage>{size}</SizeLabel>
                  <GlassButton glassBackdrop={backdrop} size={size}>
                    Liquid
                  </GlassButton>
                </SizeItem>
              ))}
            </Row>
          )}
        </BackdropPreview>
      </div>

      <div>
        <h2>Variants</h2>
        <p>
          With the glass look the variants are materials: glass is regular glass (frosted and
          toned), tinted is regular glass under the theme accent, and ghost is clear glass (no
          frost, no tone, colours split at its rim).
        </p>
        <BackdropPreview>
          {(backdrop) => (
            <Row>
              <GlassButton glassBackdrop={backdrop} variant="glass">
                Glass
              </GlassButton>
              <GlassButton glassBackdrop={backdrop} variant="tinted">
                Tinted
              </GlassButton>
              <GlassButton glassBackdrop={backdrop} variant="ghost">
                Ghost
              </GlassButton>
            </Row>
          )}
        </BackdropPreview>
      </div>

      <div>
        <h2>States</h2>
        <PreviewContainer>
          <Row>
            <GlassButton disabled>Disabled</GlassButton>
            <GlassButton loading>Saving</GlassButton>
          </Row>
        </PreviewContainer>
      </div>

      <div>
        <h2>Full width</h2>
        <PreviewContainer>
          <FullWidthFrame>
            <GlassButton fullWidth>Continue</GlassButton>
          </FullWidthFrame>
        </PreviewContainer>
      </div>

      <div>
        <h2>Custom tint</h2>
        <p>
          glassTint lays a tint over the glass, whatever the variant: a name, or your own colours.
        </p>
        <BackdropPreview>
          {(backdrop) => (
            <Row>
              <GlassButton glassBackdrop={backdrop} glassTint="aqua">
                Aqua
              </GlassButton>
              <GlassButton
                glassBackdrop={backdrop}
                glassTint={{ color: "#7c3aed", opacity: 0.3, highlightOpacity: 0.35 }}
              >
                Violet
              </GlassButton>
            </Row>
          )}
        </BackdropPreview>
      </div>

      <div>
        <h2>Look</h2>
        <p>
          Press a button. First the default (the glass look), then the same look with a few numbers
          changed (less frost, a stronger shadow), then clear glass, then light glass under a dark
          label, then the default with the library&apos;s own lens over it (displacement and colour
          separation, through glassLens; under this much frost they are faint, and show more the
          clearer the glass), and last surfaceLook=&quot;classic&quot;, the look from before. The
          buttons find the picture behind them and look through it.
        </p>
        <LookScene>
          <GlassButton size="lg">Default</GlassButton>
          <GlassButton size="lg" surfaceLook={{ frost: 6, shadow: 0.4 }}>
            Less frost
          </GlassButton>
          <GlassButton size="lg" surfaceLook={{ material: "clear" }}>
            Clear
          </GlassButton>
          <GlassButton size="lg" style={DARK_LABEL}>
            Light
          </GlassButton>
          <GlassButton glassLens={{ scaleX: 18, scaleY: 18, chroma: 2 }} size="lg">
            Lens
          </GlassButton>
          <GlassButton size="lg" surfaceLook="classic">
            Classic
          </GlassButton>
        </LookScene>
      </div>

      <div>
        <h2>Usage</h2>
        <CodeBlock>{`import { useRef, type CSSProperties } from "react";
import { GlassButton } from "@liquid-glass/design-system";

// The glass look. The button finds the picture behind it: the first opaque
// background colour up the tree and an ancestor's CSS background image.
<div style={{ backgroundImage: "url(/images/hero.jpg)", backgroundSize: "cover" }}>
  <GlassButton size="md" variant="glass" onClick={() => console.log("pressed")}>
    Press me
  </GlassButton>
</div>

// A picture that is not an ancestor's CSS background: say which, and what it covers.
const heroRef = useRef<HTMLDivElement>(null);

<div ref={heroRef} className="hero">
  <img alt="" className="hero__cover" src="/images/hero.jpg" />
  <GlassButton glassBackdrop={{ image: "/images/hero.jpg", anchor: heroRef }}>
    Press me
  </GlassButton>
</div>

// The glass look with some of its numbers changed:
<GlassButton surfaceLook={{ frost: 6, shadow: 0.4 }}>Press me</GlassButton>

// Clear glass instead of the variant's material:
<GlassButton surfaceLook={{ material: "clear" }}>Press me</GlassButton>

// Light glass: give the label a dark colour, or name the appearance.
<GlassButton style={{ "--lgds-button-text": "#111827" } as CSSProperties}>
  Press me
</GlassButton>
<GlassButton surfaceLook={{ appearance: "light" }}>Press me</GlassButton>

// The library's own lens over the look: displacement, colour separation.
// The same names and units as LensParams; all off until you set one.
<GlassButton glassLens={{ scaleX: 18, scaleY: 18, chroma: 2 }}>Press me</GlassButton>

// A tint over the glass: a name, or your own colours.
<GlassButton glassTint="aqua">Press me</GlassButton>
<GlassButton glassTint={{ color: "#7c3aed", opacity: 0.3, highlightOpacity: 0.35 }}>
  Press me
</GlassButton>

// The look from before:
<GlassButton surfaceLook="classic">Press me</GlassButton>`}</CodeBlock>
      </div>

      <div>
        <h2>Props</h2>
        <PropsTable rows={PROP_ROWS} />
      </div>
      <div>
        <h2>Size presets</h2>
        <p>
          Generated from the shipped presets in sizes.ts. Tier optics derive from one ratio
          profile anchored at md, so every size renders the same material. These optics are the
          classic look&apos;s: the glass look takes a preset&apos;s height, padding, font size and
          corner radius, and no lens unless glassLens names one.
        </p>
        <PresetTable presets={GLASS_BUTTON_SIZE_PRESETS} />
      </div>
    </Stack>
  );
}
