import styled from "styled-components";

import { Input } from "./styles";

/**
 * The lens look's own pieces. The container, the header and the range input
 * are the classic ones (`./styles`): only what moves inside the control
 * differs.
 */

/** The white thumb at rest, with its shadow. The frame loop places it. */
export const LensFace = styled.span`
  position: absolute;
  top: calc(50% - var(--lgds-slider-lens-height) / 2);
  left: calc(var(--lgds-slider-ratio, 0) * (100% - var(--lgds-slider-lens-width)));
  z-index: 2;
  width: var(--lgds-slider-lens-width);
  height: var(--lgds-slider-lens-height);
  pointer-events: none;
  background: var(--lgds-slider-thumb-bg, #ffffff);
  border-radius: 999px;
  box-shadow: 0 1px 10px rgb(0 0 0 / 0.15);
`;

export const LensControl = styled.span<{ $disabled?: boolean }>`
  position: relative;
  display: block;
  height: var(--lgds-slider-hit-area);
  cursor: ${({ $disabled }) => ($disabled ? "not-allowed" : "pointer")};
  /* A sideways drag is the slider's; the page keeps scrolling up and down. */
  touch-action: pan-y;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;

  &:has(${Input}:focus-visible) ${LensFace} {
    outline: 2px solid color-mix(in srgb, var(--lgds-slider-fill-bg) 62%, white);
    outline-offset: 4px;
  }
`;

/**
 * A flat track between the two places the thumb's centre can be. The frame
 * loop stretches it towards a pull past an end, and thins it.
 */
export const LensTrack = styled.span`
  position: absolute;
  top: calc(50% - var(--lgds-slider-track-height) / 2);
  right: calc(var(--lgds-slider-lens-width) / 2);
  left: calc(var(--lgds-slider-lens-width) / 2);
  height: var(--lgds-slider-track-height);
  overflow: hidden;
  pointer-events: none;
  background: var(--lgds-slider-track-bg);
  border-radius: 999px;
`;

/** The filled part, up to the thumb's centre. */
export const LensFill = styled.span`
  display: block;
  width: var(--lgds-slider-percent);
  height: 100%;
  background: var(--lgds-slider-fill-bg);
  border-radius: inherit;
`;
