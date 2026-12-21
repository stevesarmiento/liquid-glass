import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import "./playground.css";

import { preloadLiquidGlass } from "liquid-glass";

import { installDebugTrap } from "./debugTrap";

installDebugTrap();
// Build the shared WebGL context's shader programs while React mounts.
void preloadLiquidGlass();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
