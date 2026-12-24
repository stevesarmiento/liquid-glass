import type { GlassTintInput, GlassTintName } from "liquid-glass";
import { useMemo, useState, type RefObject } from "react";
import {
  GlassButton,
  GlassDropdown,
  GlassModal,
  type GlassButtonBackdrop,
  type GlassButtonVariant,
  type GlassComponentSize,
  type GlassDropdownItem,
  type GlassSurfaceLookProp,
} from "@liquid-glass/design-system";

import { labBackdrop, type LabView } from "./labParts";
import type { SurfaceLabKind } from "./surfaceLabSettings";

/** Where the dialogs open: over the stage only, so the panel's sliders stay in reach. */
const DIALOG_PORTAL_ID = "look-lab-dialogs";

const VARIANTS: Array<{ variant: GlassButtonVariant; label: string }> = [
  { variant: "glass", label: "Glass" },
  { variant: "tinted", label: "Tinted" },
  { variant: "ghost", label: "Ghost" },
];

const MENU_ITEMS: GlassDropdownItem[] = [
  { id: "rename", label: "Rename" },
  { id: "duplicate", label: "Duplicate" },
  { id: "share", label: "Share" },
  { id: "archive", label: "Archive", disabled: true },
];

type Tint = GlassTintName | GlassTintInput | undefined;

/** What a column hands every surface in it. */
interface Shared {
  /** "Classic" or "Glass": also what tells the two columns' controls apart by name. */
  title: string;
  look: GlassSurfaceLookProp;
  tint: Tint;
  /** The stage's picture, for the surfaces that have to be told what they sit on. */
  backdrop: GlassButtonBackdrop | undefined;
}

function Buttons({
  title,
  look,
  tint,
  backdrop,
  size,
  held,
}: Shared & { size: GlassComponentSize; held: boolean }) {
  return (
    <div className="lookSurfaces">
      {VARIANTS.map(({ variant, label }) => (
        <GlassButton
          glassBackdrop={backdrop}
          glassTint={tint}
          key={variant}
          size={size}
          surfaceLook={look}
          variant={variant}
        >
          {label}
        </GlassButton>
      ))}
      {held ? (
        <GlassButton
          active
          aria-label={`${title} held`}
          glassBackdrop={backdrop}
          glassTint={tint}
          size={size}
          surfaceLook={look}
        >
          Held
        </GlassButton>
      ) : null}
    </div>
  );
}

function Menu({ title, look, tint, backdrop, held }: Shared & { held: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="lookSurfaces">
      <GlassDropdown
        glassBackdrop={backdrop}
        glassTint={tint}
        items={MENU_ITEMS}
        label={`${title} menu`}
        onOpenChange={setOpen}
        // Held open, it stays while the sliders are moved; otherwise it is the page's to open and close.
        open={held || open}
        placement="bottom"
        surfaceLook={look}
      />
    </div>
  );
}

function Dialog({ title, look, tint, backdrop, size }: Shared & { size: GlassComponentSize }) {
  const [open, setOpen] = useState(false);
  // The buttons around the dialog keep to their column's look, without the dialog's settings.
  const buttonLook = look === "classic" ? "classic" : "glass";
  return (
    <div className="lookSurfaces">
      <GlassButton
        aria-label={`Open ${title.toLowerCase()} dialog`}
        glassBackdrop={backdrop}
        onClick={() => setOpen(true)}
        size={size}
        surfaceLook={buttonLook}
      >
        Open dialog
      </GlassButton>
      <GlassModal
        footer={
          <GlassButton onClick={() => setOpen(false)} size="sm" surfaceLook={buttonLook} variant="tinted">
            Done
          </GlassButton>
        }
        glassTint={tint}
        header={`${title} dialog`}
        isVisible={open}
        onClose={() => setOpen(false)}
        portalId={DIALOG_PORTAL_ID}
        surfaceLook={look}
        width={360}
      >
        <p className="lookDialogText">A line of text on the glass, to read against what is behind it.</p>
      </GlassModal>
    </div>
  );
}

function Column({
  kind,
  note,
  size,
  held,
  ...shared
}: Shared & { kind: SurfaceLabKind; note: string; size: GlassComponentSize; held: boolean }) {
  return (
    <section className="lookColumn">
      <header>
        <strong>{shared.title}</strong>
        <span>{note}</span>
      </header>
      {kind === "button" ? (
        <Buttons {...shared} held={held} size={size} />
      ) : kind === "menu" ? (
        <Menu {...shared} held={held} />
      ) : (
        <Dialog {...shared} size={size} />
      )}
    </section>
  );
}

/**
 * The stage of the surfaces half: the classic surface next to the glass one
 * with the lab's settings, for one kind of surface. `anchor` is the element
 * the backdrop's picture covers.
 */
export function SurfaceColumns({
  kind,
  look,
  tint,
  view,
  anchor,
}: {
  kind: SurfaceLabKind;
  look: GlassSurfaceLookProp;
  tint: Tint;
  view: LabView;
  anchor: RefObject<HTMLElement | null>;
}) {
  const { backdrop, size, held } = view;
  const image = labBackdrop(backdrop).image;
  // The classic dropdown only bends a picture it is told about; both columns get the same one.
  const glassBackdrop = useMemo(() => (image ? { image, anchor } : undefined), [anchor, image]);
  // Keyed by what moves or repaints a column: a surface reads what is behind it when it mounts.
  const key = `${kind}-${backdrop}-${size}-${held}`;
  return (
    <>
      <div className="lookColumns">
        <Column
          backdrop={glassBackdrop}
          held={held}
          key={`classic-${key}`}
          kind={kind}
          look="classic"
          note="the look from before"
          size={size}
          tint={tint}
          title="Classic"
        />
        <Column
          backdrop={glassBackdrop}
          held={held}
          key={`glass-${key}`}
          kind={kind}
          look={look}
          note="the default, with the settings on the right"
          size={size}
          tint={tint}
          title="Glass"
        />
      </div>
      <div className="lookDialogs" id={DIALOG_PORTAL_ID} />
    </>
  );
}
