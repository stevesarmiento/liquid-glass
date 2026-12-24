import { useState, type CSSProperties } from "react";
import { GlassModal, type GlassModalProps } from "@liquid-glass/design-system";
import styled from "styled-components";

import PreviewContainer from "../../components/PreviewContainer";
import PropsTable, { type PropRow } from "../../components/PropsTable";

const PAINTING_URL = "/images/rinaldo-armida.jpg";

const PROP_ROWS: PropRow[] = [
  { name: "isVisible", type: "boolean", description: "Controls modal visibility. Required." },
  { name: "onClose", type: "() => void", description: "Called when the modal requests to close (escape, backdrop, close button)." },
  { name: "dismissible", type: "boolean", defaultValue: "true", description: "Set to false to prevent backdrop, escape, and close-button dismissal." },
  { name: "header", type: "ReactNode", description: "Header content rendered above the modal body. Strings render as modal titles." },
  { name: "children", type: "ReactNode", description: "Modal body content." },
  { name: "footer", type: "ReactNode", description: "Footer content rendered below the modal body." },
  { name: "closeLabel", type: "string", defaultValue: '"Close modal"', description: "Accessible label for the close button and dismissible backdrop." },
  { name: "initialFocusRef", type: "RefObject<HTMLElement | null>", defaultValue: "dialog surface", description: "Ref focused when the modal opens." },
  { name: "width", type: "number | string", defaultValue: "380", description: "Modal width." },
  { name: "maxWidth", type: "number | string", defaultValue: '"calc(100vw - 32px)"', description: "Maximum modal width." },
  { name: "stackedOffset", type: "boolean | number", description: "Scales the modal back visually for stacked modal states." },
  { name: "portalId", type: "string", description: "Custom portal root id." },
  {
    name: "surfaceLook",
    type: '"glass" | "classic" | GlassSurfaceLookOptions',
    defaultValue: '"glass"',
    description:
      "How the modal looks. \"glass\": one body of floating glass (frosted, bent at the rim, lit, with a hairline and a deep shadow) that springs up as it opens. A settings object is that look with numbers replaced (every number is listed on GlassSurfaceLook), plus material (\"regular\" | \"clear\"), appearance (\"light\" | \"dark\") and tintAmount (0..1, default 0.5). \"classic\" is the modal as it was before: a clear panel over a displacement map.",
  },
  { name: "glassLens", type: "Partial<LensParams>", description: "With the glass look: the library's own lens over the look (scaleX, scaleY, depth, dome, splay, maxSlope, chroma, glow, edge, blur; all off until set), and radius, the corner radius (22 by default). With the classic look: full lens tuning for the modal surface; width, height, and radius are size-derived unless provided." },
  { name: "glassSettings", type: "Partial<GlassModalGlassSettings>", description: "Grouped modal glass tuning: lens, tint, surfaceBlur, surfaceTone. Direct glass props override this when both are provided. With the glass look its lens, tint and surfaceBlur act as glassLens, glassTint and glassSurfaceBlur do there, and its surfaceTone does nothing." },
  { name: "glassSource", type: "ReactNode", description: "Classic look only: viewport-sized source content refracted by the modal glass node. Overrides the default app DOM snapshot source. The glass look draws from glassDrawSource." },
  { name: "glassSourceSelector", type: "string", description: "Selector for the app DOM node the default source is taken from: the node the classic look clones, and the one whose backgrounds the default glassDrawSource draws. Without it: [data-lgds-glass-source], then #root, #__next, body." },
  { name: "glassDrawSource", type: "GlassCanvasSource", description: "With the glass look: what the glass looks through, drawn in viewport px under the scrim. Default: the backgrounds of the page's elements, their colours and CSS background images. With the classic look: the canvas source used by Safari/forced canvas rendering." },
  { name: "glassTint", type: "GlassTintName | GlassTintInput | GlassTint", description: "A tint over the glass. With the glass look there is none until one is given; with the classic look it is \"clear\" by default." },
  { name: "glassSurfaceBlur", type: "number | string", defaultValue: "0", description: "Blurs what shows through the glass, in px. With the glass look it is added to the frost, and glassLens.blur and surfaceLook.blur take precedence over it." },
  { name: "glassSurfaceTone", type: "GlassTone", defaultValue: '"clear"', description: "Classic look only: base glass surface tone forwarded to the modal node. The glass look's tone is its look's (lift, gain, curve)." },
  { name: "engineMode", type: "LiquidGlassEngineMode", defaultValue: '"auto"', description: "Classic look only: the engine that builds its displacement map. The glass look has no map." },
  { name: "renderer", type: "GlassRendererMode", description: "Renderer mode forwarded to liquid-glass. With the glass look \"canvas\" and \"webgl\" are honored and anything else draws like \"auto\"." },
  { name: "style", type: "CSSProperties", description: "Style applied to the modal surface." },
  { name: "className", type: "string", description: "Additional class name for the portal-rendered modal root." },
];

const Stack = styled.div`
  display: grid;
  gap: 30px;
`;

const ModalPreviewContainer = styled(PreviewContainer)`
  background-image:
    linear-gradient(rgba(15, 23, 42, 0.1), rgba(15, 23, 42, 0.1)),
    url(${PAINTING_URL});
  background-position: center;
  background-size: cover;
`;

const PreviewScene = styled.div`
  display: grid;
  place-items: center;
`;

const LookRow = styled.div`
  display: flex;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
`;

/** The looks the Look section opens the modal with, in the order its text lists them. */
const LOOKS: { label: string; title: string; note: string; props: Partial<GlassModalProps> }[] = [
  {
    label: "Default",
    title: "The glass look",
    note: "One body of floating glass: it frosts the page under the scrim and bends it at the rim.",
    props: {},
  },
  {
    label: "Less frost",
    title: "Less frost, more shadow",
    note: "The glass look with two of its numbers changed: frost 6 and shadow 0.4.",
    props: { surfaceLook: { frost: 6, shadow: 0.4 } },
  },
  {
    label: "Clear",
    title: "Clear glass",
    note: "No tone, a little frost for the text, and colours split at the rim.",
    props: { surfaceLook: { material: "clear" } },
  },
  {
    label: "Dark",
    title: "Dark glass",
    note: "Light or dark glass follows the text. This text is white, so the glass is dark.",
    props: { style: { "--lgds-modal-text": "#ffffff" } as CSSProperties },
  },
  {
    label: "Lens",
    title: "Our lens over it",
    note: "The library's own lens over the look: displacement and colour separation, through glassLens.",
    props: { glassLens: { scaleX: 18, scaleY: 18, chroma: 2 } },
  },
  {
    label: "Classic",
    title: "The classic look",
    note: "The modal as it was before: a clear panel over a displacement map.",
    props: { surfaceLook: "classic" },
  },
];

const ButtonRow = styled.div`
  display: flex;
  justify-content: flex-end;
  gap: 10px;
`;

const Button = styled.button<{ $primary?: boolean }>`
  min-height: 36px;
  padding: 0 14px;
  color: ${({ $primary }) => ($primary ? "#ffffff" : "#111827")};
  background: ${({ $primary }) => ($primary ? "#1a88f8" : "rgba(255, 255, 255, 0.74)")};
  border: 1px solid ${({ $primary }) => ($primary ? "transparent" : "rgba(15, 23, 42, 0.12)")};
  border-radius: 8px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 650;
`;

const ModalBody = styled.div`
  display: grid;
  gap: 12px;
  width: 100%;
  max-width: 320px;

  p {
    margin: 0;
    /* The modal's own text colour, not the docs' paragraph grey: the glass is light or dark by it. */
    color: inherit;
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

export default function GlassModalPage() {
  const [isVisible, setIsVisible] = useState(false);
  // Which look the Look section's modal has; it keeps it while it closes.
  const [look, setLook] = useState<number | null>(null);
  const [lookVisible, setLookVisible] = useState(false);
  const shown = look === null ? null : LOOKS[look];

  return (
    <Stack>
      <div>
        <h1>Glass Modal</h1>
        <p>
          Portal-rendered dialog of glass, with backdrop dismissal, escape handling, and body scroll
          lock.
        </p>
        <p>
          The panel is one body of floating glass: frosted, bent at the rim and lit, with a hairline
          and a deep shadow. It springs up from 0.88 of its size as it opens, fading in with the
          scrim, and fades out as it closes. The look and the motion are ported from
          unzoid/liquid-glass, and every number of the look can be changed through the surfaceLook
          prop. surfaceLook=&quot;classic&quot; is the modal as it was before: a clear panel over a
          displacement map.
        </p>
        <p>
          The glass looks through the page under the scrim: by default the backgrounds of the
          page&apos;s elements (their colours and CSS background images), or whatever
          glassDrawSource draws. Light or dark glass follows the modal&apos;s text colour: the
          default text is dark, so the glass is light.
        </p>
      </div>

      <ModalPreviewContainer>
        <PreviewScene>
          <Button $primary onClick={() => setIsVisible(true)} type="button">
            Open modal
          </Button>
        </PreviewScene>
      </ModalPreviewContainer>

      <GlassModal
        footer={
          <ButtonRow>
            <Button onClick={() => setIsVisible(false)} type="button">
              Cancel
            </Button>
            <Button $primary onClick={() => setIsVisible(false)} type="button">
              Confirm
            </Button>
          </ButtonRow>
        }
        header="Glass modal"
        isVisible={isVisible}
        onClose={() => setIsVisible(false)}
        width={380}
      >
        <ModalBody>
          <p>
            The panel is one body of floating glass. It frosts the page under the scrim and bends it
            at the rim.
          </p>
          <p>
            It looks through the backgrounds of the page: scroll the painting behind it and open it
            again.
          </p>
        </ModalBody>
      </GlassModal>

      <div>
        <h2>Look</h2>
        <p>
          Open a modal. First the default (the glass look), then the same look with a few numbers
          changed (less frost, a stronger shadow), then clear glass, then dark glass under white
          text, then the default with the library&apos;s own lens over it (displacement and colour
          separation, through glassLens), and last surfaceLook=&quot;classic&quot;, the look from
          before.
        </p>
        <ModalPreviewContainer>
          <LookRow>
            {LOOKS.map((entry, index) => (
              <Button
                key={entry.label}
                onClick={() => {
                  setLook(index);
                  setLookVisible(true);
                }}
                type="button"
              >
                {entry.label}
              </Button>
            ))}
          </LookRow>
        </ModalPreviewContainer>
      </div>

      {shown && (
        <GlassModal
          {...shown.props}
          header={shown.title}
          isVisible={lookVisible}
          onClose={() => setLookVisible(false)}
          width={380}
        >
          <ModalBody>
            <p>{shown.note}</p>
          </ModalBody>
        </GlassModal>
      )}

      <div>
        <h2>Usage</h2>
        <CodeBlock>{`import type { CSSProperties } from "react";
import { GlassModal } from "@liquid-glass/design-system";

<GlassModal
  header="Glass modal"
  isVisible={isVisible}
  onClose={() => setIsVisible(false)}
  width={380}
>
  Modal content
</GlassModal>

// The glass look with some of its numbers changed:
<GlassModal isVisible={isVisible} surfaceLook={{ frost: 6, shadow: 0.4 }} />

// Clear glass:
<GlassModal isVisible={isVisible} surfaceLook={{ material: "clear" }} />

// Dark glass: give the modal light text, or name the appearance.
<GlassModal isVisible={isVisible} style={{ "--lgds-modal-text": "#ffffff" } as CSSProperties} />
<GlassModal isVisible={isVisible} surfaceLook={{ appearance: "dark" }} />

// The library's own lens over the look: displacement, colour separation.
// The same names and units as LensParams; all off until you set one.
<GlassModal isVisible={isVisible} glassLens={{ scaleX: 18, scaleY: 18, chroma: 2 }} />

// A tint over the glass: a name, or your own colours.
<GlassModal isVisible={isVisible} glassTint="aqua" />

// The look from before:
<GlassModal isVisible={isVisible} surfaceLook="classic" />`}</CodeBlock>
      </div>

      <div>
        <h2>Props</h2>
        <PropsTable rows={PROP_ROWS} />
      </div>
    </Stack>
  );
}
