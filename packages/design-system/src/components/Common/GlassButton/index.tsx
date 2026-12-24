import GlassButtonClassic from "./Classic";
import GlassButtonSurface from "./Surface";
import type { GlassButtonProps } from "./types";

/**
 * A button. The glass look (the default, see `surfaceLook`) and the classic
 * one are two implementations behind the same props.
 */
const GlassButton = ({ surfaceLook, ...props }: GlassButtonProps) =>
  surfaceLook === "classic" ? (
    <GlassButtonClassic {...props} />
  ) : (
    <GlassButtonSurface {...props} surfaceLook={surfaceLook} />
  );

GlassButton.displayName = "GlassButton";

export default GlassButton;
