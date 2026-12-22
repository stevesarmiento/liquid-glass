import GlassSliderClassic from "./Classic";
import GlassSliderLens from "./Lens";
import type { GlassSliderProps } from "./types";

/**
 * A slider. The lens look (the default, see `thumbLook`) and the classic
 * one are two implementations behind the same props.
 */
const GlassSlider = ({ thumbLook, ...props }: GlassSliderProps) =>
  thumbLook === "classic" ? (
    <GlassSliderClassic {...props} />
  ) : (
    <GlassSliderLens {...props} thumbLook={thumbLook} />
  );

GlassSlider.displayName = "GlassSlider";

export default GlassSlider;
