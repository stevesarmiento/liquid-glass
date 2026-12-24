import { useMemo } from "react";
import { GlassButton, GlassModal } from "@liquid-glass/design-system";
import type { GlassTintInput, GlassTintName, LensParams, LiquidGlassEngineMode, LiquidGlassRenderer, ResolvedLensParams } from "liquid-glass";

import { forwardLensOptics, pickLensOptics } from "../playgroundUtils";

interface GlassPreviewModalProps {
  engineMode: LiquidGlassEngineMode;
  /** The tint laid over the modal's own look: undefined until a tint control is moved. */
  glassTint: GlassTintName | GlassTintInput | undefined;
  isVisible: boolean;
  lens: ResolvedLensParams;
  /** The stage lens settings the person has moved: what the modal takes over its own look. */
  movedLensKeys: ReadonlySet<keyof LensParams>;
  onClose: () => void;
  renderer: LiquidGlassRenderer;
}

export function GlassPreviewModal({
  engineMode,
  glassTint,
  isVisible,
  lens,
  movedLensKeys,
  onClose,
  renderer,
}: GlassPreviewModalProps) {
  // The modal draws the glass look; the stage's settings go over it only once they are moved.
  const modalLens = useMemo<Partial<Omit<LensParams, "width" | "height">> | undefined>(() => {
    const optics = pickLensOptics(forwardLensOptics(lens), movedLensKeys);
    if (!movedLensKeys.has("radius")) return optics;
    return { radius: lens.radius, ...optics };
  }, [lens, movedLensKeys]);

  return (
    <GlassModal
      footer={
        <GlassButton onClick={onClose} size="sm" variant="tinted">
          Done
        </GlassButton>
      }
      glassSettings={{
        lens: modalLens,
        tint: glassTint,
      }}
      header="Glass modal"
      isVisible={isVisible}
      onClose={onClose}
      renderer={renderer}
      engineMode={engineMode}
      width={380}
    >
      <div className="modalPreviewBody">
        <p>Use the playground controls to tune this modal glass.</p>
        <p>Tint, lens, optics, and light settings are forwarded into the modal.</p>
      </div>
    </GlassModal>
  );
}
