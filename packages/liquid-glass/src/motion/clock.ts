/** Monotonic-ish clock that works in browsers, jsdom, and SSR. */
export const now = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();
