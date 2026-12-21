import { createRoot } from "react-dom/client";

import { preloadLiquidGlass } from "liquid-glass";

import App from "./App";

// Build the shared WebGL context's shader programs while React mounts.
void preloadLiquidGlass();

createRoot(document.getElementById("root")!).render(<App />);

