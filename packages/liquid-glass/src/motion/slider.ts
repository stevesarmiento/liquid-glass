/**
 * The value arithmetic of a slider: range → percent, pointer ratio → value,
 * and snapping to the step without floating-point dust.
 */

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Where `value` sits in `min..max`, as 0..100. An empty range is 0. */
export function sliderPercent(value: number, min: number, max: number): number {
  if (max <= min) return 0;
  return ((clamp(value, min, max) - min) / (max - min)) * 100;
}

/** Digits after the decimal point in the shortest form of `value` (handles `1e-7`). */
export function decimalPlaces(value: number): number {
  if (Number.isInteger(value)) return 0;

  const valueString = value.toString().toLowerCase();
  const exponentParts = valueString.split("e-");
  if (exponentParts.length === 2) return Number(exponentParts[1]);

  return valueString.split(".")[1]?.length ?? 0;
}

/**
 * Clamps `value` to `min..max` and snaps it to the nearest multiple of
 * `step` counted from `min`, rounded to the step's own precision (so 0.1
 * steps give 0.3, not 0.30000000000000004). `step` follows the `<input>`
 * attribute: a number, a numeric string, or "any" for no snapping; missing
 * means 1, and anything unusable means no snapping.
 */
export function snapSliderValue(
  value: number,
  min: number,
  max: number,
  step?: number | string,
): number {
  const clampedValue = clamp(value, min, max);

  // "any" is not a number, so it falls out here with every other unusable step.
  const stepValue = Number(step ?? 1);
  if (!Number.isFinite(stepValue) || stepValue <= 0) return clampedValue;

  const snappedValue = min + Math.round((clampedValue - min) / stepValue) * stepValue;
  const precision = Math.max(decimalPlaces(stepValue), decimalPlaces(min));

  return Number(clamp(snappedValue, min, max).toFixed(precision));
}

/** The stepped value at `ratio` (0..1) of the range. */
export function sliderValueAt(
  ratio: number,
  min: number,
  max: number,
  step?: number | string,
): number {
  return snapSliderValue(min + ratio * (max - min), min, max, step);
}
