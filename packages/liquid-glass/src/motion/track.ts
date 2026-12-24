/**
 * Where a pointer sits along the track of a sliding control (a slider's
 * thumb, a switch's knob). Pure geometry: the caller measures the track.
 */

export interface GlassTrackGeometry {
  /** Left edge of the track, in the pointer's coordinate space (client px). */
  left: number;
  /** Width of the track, in px. */
  width: number;
  /** Width of the thumb that travels along it, in px. */
  thumbWidth: number;
  /** Gap kept between the thumb and either end of the track, in px. Defaults to 0. */
  insetPx?: number;
}

export interface GlassTrackPosition {
  /** 0 at the start of the thumb's travel, 1 at its end; clamped. */
  ratio: number;
  /**
   * Signed px the pointer is past the thumb's clamp point: negative before
   * the start, positive past the end, 0 anywhere inside the travel. This is
   * the pull that deforms the thumb.
   */
  overshootPx: number;
}

/**
 * Maps a pointer x to the thumb's position, with the thumb's centre under
 * the pointer. The travel is the track minus both insets and the thumb, and
 * never less than 1px.
 */
export function trackPointer(pointerX: number, track: GlassTrackGeometry): GlassTrackPosition {
  const insetPx = track.insetPx ?? 0;
  const travel = Math.max(1, track.width - insetPx * 2 - track.thumbWidth);
  const offset = pointerX - track.left - insetPx - track.thumbWidth / 2;
  const overshootPx = offset < 0 ? offset : offset > travel ? offset - travel : 0;

  return { overshootPx, ratio: Math.min(Math.max(offset / travel, 0), 1) };
}
