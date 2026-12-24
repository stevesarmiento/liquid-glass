import GlassSwitchClassic from "./Classic";
import GlassSwitchLens from "./Lens";
import type { GlassSwitchProps } from "./types";

/**
 * An on/off switch. The lens look (the default, see `thumbLook`) and the
 * classic one are two implementations behind the same props.
 */
const GlassSwitch = ({ thumbLook, ...props }: GlassSwitchProps) =>
  thumbLook === "classic" ? (
    <GlassSwitchClassic {...props} />
  ) : (
    <GlassSwitchLens {...props} thumbLook={thumbLook} />
  );

GlassSwitch.displayName = "GlassSwitch";

export default GlassSwitch;
