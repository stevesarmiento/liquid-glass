import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { LookLab } from "./lab/LookLab";
import "./playground.css";

import { preloadLiquidGlass } from "liquid-glass";

import { installDebugTrap } from "./debugTrap";

installDebugTrap();
// Build the shared WebGL context's shader programs while React mounts.
void preloadLiquidGlass();

/** `#look` opens the look lab; anything else is the playground. */
function Root() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return hash === "#look" ? <LookLab /> : <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
