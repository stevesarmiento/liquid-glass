import styled from "styled-components";

/**
 * The lens look's own pieces. The container, the hidden input and the label
 * are the classic ones (`./styles`): only the control and what moves inside
 * it differ.
 */

export const LensControl = styled.button<{ $disabled?: boolean }>`
  position: relative;
  display: block;
  width: var(--lgds-switch-width);
  height: var(--lgds-switch-hit-area);
  padding: 0;
  overflow: visible;
  appearance: none;
  background: transparent;
  border: 0;
  color: inherit;
  cursor: ${({ $disabled }) => ($disabled ? "not-allowed" : "pointer")};
  /* A sideways drag is the switch's; the page keeps scrolling up and down. */
  touch-action: pan-y;
  -webkit-tap-highlight-color: transparent;

  &:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--lgds-switch-fill-bg) 62%, white);
    outline-offset: 4px;
    border-radius: 999px;
  }
`;

/** A flat track: the lens over it draws the same pixels from a canvas. */
export const LensTrack = styled.span`
  position: absolute;
  top: calc(50% - var(--lgds-switch-track-height) / 2);
  right: var(--lgds-switch-track-inset-x);
  left: var(--lgds-switch-track-inset-x);
  height: var(--lgds-switch-track-height);
  overflow: hidden;
  pointer-events: none;
  background: var(--lgds-switch-track-bg);
  border-radius: 999px;
`;

/** The "on" colour. The frame loop writes its opacity; the variable is where it starts. */
export const LensFill = styled.span`
  position: absolute;
  inset: 0;
  display: block;
  background: var(--lgds-switch-fill-bg);
  opacity: var(--lgds-switch-color-opacity);
`;

/**
 * The thumb at rest: its shadow. The frame loop places it; until it has,
 * the variables put it on its side.
 */
export const LensFace = styled.span`
  position: absolute;
  top: calc(50% - var(--lgds-switch-thumb-height) / 2);
  left: calc(
    var(--lgds-switch-thumb-inset-x) + var(--lgds-switch-color-opacity) *
      (100% - 2 * var(--lgds-switch-thumb-inset-x) - var(--lgds-switch-thumb-width))
  );
  z-index: 2;
  width: var(--lgds-switch-thumb-width);
  height: var(--lgds-switch-thumb-height);
  pointer-events: none;
  border-radius: 999px;
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.1);
`;

/** The white of the thumb, clipped to its outline so the shadow above is not. */
export const LensFacePaint = styled.span`
  position: absolute;
  inset: 0;
  background: var(--lgds-switch-thumb-bg, #ffffff);
  border-radius: inherit;
`;
