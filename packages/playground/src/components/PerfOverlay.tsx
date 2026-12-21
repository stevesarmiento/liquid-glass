import { type CSSProperties, useEffect, useRef, useState } from "react";
import {
  getGlassPerfSnapshot,
  setGlassGpuTimingEnabled,
  type GlassPerfSnapshot,
} from "liquid-glass";

import { formatPerfOverlay } from "./perfOverlayText";

const POLL_MS = 500;

const overlayStyle: CSSProperties = {
  position: "fixed",
  bottom: 12,
  left: 12,
  zIndex: 9999,
  padding: "8px 10px",
  borderRadius: 8,
  background: "rgba(10, 12, 16, 0.78)",
  color: "rgba(235, 240, 248, 0.92)",
  font: "11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace",
  pointerEvents: "none",
  whiteSpace: "pre",
};

/**
 * Live glass pipeline counters (rates derived by diffing monotonic totals).
 * Healthy idle state: every per-second rate at 0. The same data is available
 * in the console via `__LIQUID_GLASS_PERF__.snapshot()`.
 */
export function PerfOverlay() {
  const [text, setText] = useState("glass perf —");
  const lastRef = useRef<{ snap: GlassPerfSnapshot; at: number } | null>(null);

  useEffect(() => {
    const tick = () => {
      const snap = getGlassPerfSnapshot();
      const at = performance.now();
      const last = lastRef.current;
      lastRef.current = { snap, at };
      if (!last) return;

      setText(formatPerfOverlay(last.snap, snap, (at - last.at) / 1000));
    };

    // GPU timer queries are opt-in; only pay for them while the overlay is up.
    setGlassGpuTimingEnabled(true);
    tick();
    const id = window.setInterval(tick, POLL_MS);
    return () => {
      window.clearInterval(id);
      setGlassGpuTimingEnabled(false);
    };
  }, []);

  return (
    <div aria-hidden="true" style={overlayStyle}>
      {text}
    </div>
  );
}
