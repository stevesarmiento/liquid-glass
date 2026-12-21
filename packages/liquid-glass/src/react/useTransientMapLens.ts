import { useEffect, useMemo, useRef, useState } from "react";

import type { ResolvedLensParams } from "../engine/types";
import {
  DEFAULT_RESIZE_SETTLE_MS,
  createTransientLensState,
  mapLensAtSize,
  transientMapSize,
  type TransientLensState,
} from "../node/transient-lens";
import { countMapSettleRebuild, countMapTransientHold } from "../scene/perf-stats";

export { DEFAULT_RESIZE_SETTLE_MS };

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * Returns the lens to use for DISPLACEMENT-MAP lookups (never for geometry):
 * during a rapid resize burst — width/height changes closer together than
 * `settleMs` — the returned lens has its size snapped UP to a coarse
 * geometric grid (`quantizeLensSizeUp`), so a continuous morph touches a
 * handful of map cache keys instead of one per frame, and a repeat morph
 * between the same endpoints touches zero. All render paths sample the map
 * in normalized lens space, so the quantized map stretches over the exact
 * box for free. After `settleMs` of size stability the exact lens is
 * returned again (one final map generation).
 *
 * The first size change of a burst stays exact (one-off relayouts pay
 * nothing), press/deformation animations never enter transient mode (they
 * animate scaleX/scaleY and quantized glow, not the lens box), and
 * `settleMs <= 0` disables the behavior entirely.
 */
export function useTransientMapLens(
  lens: ResolvedLensParams,
  settleMs: number = DEFAULT_RESIZE_SETTLE_MS,
): ResolvedLensParams {
  const [, setSettledTick] = useState(0);
  const stateRef = useRef<TransientLensState | null>(null);
  stateRef.current ??= createTransientLensState(lens.width, lens.height);

  // Render-phase burst detection; comparison-guarded (inside `observe`) so
  // StrictMode's double render (same lens) never counts as a second change.
  const transient = stateRef.current.observe(lens.width, lens.height, now(), settleMs);
  const size = transientMapSize(lens, transient);

  const mapLens = useMemo(
    () => mapLensAtSize(lens, size.width, size.height),
    [lens, size.width, size.height],
  );

  // Settle timer: after `settleMs` without a size change, drop back to the
  // exact lens (the re-render regenerates one exact-size map).
  useEffect(() => {
    if (settleMs <= 0 || !stateRef.current?.transient) return;
    const id = setTimeout(() => {
      if (!stateRef.current?.settle()) return;
      countMapSettleRebuild();
      setSettledTick((tick) => tick + 1);
    }, settleMs);
    return () => clearTimeout(id);
  }, [lens.width, lens.height, settleMs]);

  useEffect(() => {
    if (mapLens !== lens) countMapTransientHold();
  }, [mapLens, lens]);

  return mapLens;
}
