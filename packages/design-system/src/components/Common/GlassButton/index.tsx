import GlassButtonClassic from "./Classic";
import type { GlassButtonProps } from "./types";

const GlassButton = (props: GlassButtonProps) => <GlassButtonClassic {...props} />;

GlassButton.displayName = "GlassButton";

export default GlassButton;
