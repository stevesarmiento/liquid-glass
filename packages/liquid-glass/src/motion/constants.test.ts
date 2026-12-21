import { describe, expect, it } from "vitest";

import * as constants from "./constants";

/**
 * A tripwire, not a specification: these numbers are the feel of the glass.
 * Changing one is a design decision that wants a side-by-side look, so it has
 * to be made here as well as in `constants.ts`.
 */
describe("motion constants", () => {
  it("are the tuned values", () => {
    expect({ ...constants }).toEqual({
      GLASS_DEFORMATION_TRACK_SPRING: { stiffness: 600, damping: 38 },
      GLASS_DEFORMATION_RELEASE_SPRING: { stiffness: 380, damping: 16 },
      SPRING_MAX_SUBSTEP_MS: 32,
      SPRING_MAX_FRAME_MS: 128,
      SPRING_SETTLE_FRAME_S: 1 / 60,
      SPRING_SETTLE_EPSILON: 0.01,
      FIRST_FRAME_MS: 16,
      PRESS_HOLD_MS: 320,
      PRESS_TWEEN_IN_MS: 150,
      PRESS_TWEEN_OUT_MS: 260,
      PRESS_BOOST_SCALE: 1.15,
      PRESS_BOOST_GLOW: 0.45,
      PRESS_BOOST_MAX_GLOW: 2,
      DEFORMATION_MAX_PX: 10,
      DEFORMATION_FALLOFF_PX: 80,
      DEFORMATION_VOLUME_CONSERVATION: 0.65,
      DEFORMATION_TRANSLATE_RATIO: 0.55,
      DEFORMATION_STRETCH_RATIO: 0.9,
      DEFORMATION_MIN_SCALE: 0.01,
      DEFORMATION_LAG_MAX_RATIO: 0.4,
      DEFORMATION_LAG_VELOCITY_GAIN_MS: 3,
      DEFORMATION_LAG_FALLOFF_PX: 6,
      POINTER_VELOCITY_DECAY_MS: 60,
      POINTER_VELOCITY_SMOOTHING: 0.4,
      POINTER_MIN_SAMPLE_INTERVAL_MS: 0.5,
      DEFORMATION_SETTLE_EPSILON_PX: 0.05,
      GRAB_MAX_PX: 8,
      GRAB_FALLOFF_PX: 90,
      GRAB_STRETCH_FACTOR: 0.5,
      GRAB_VOLUME_CONSERVATION: 0.65,
      GRAB_TRANSLATE_FACTOR: 0.45,
      GRAB_MAX_STRETCH: 0.08,
      GRAB_SETTLE_EPSILON_PX: 0.05,
      GRAB_MIN_DEFLECTION_PX: 1e-3,
    });
  });
});
