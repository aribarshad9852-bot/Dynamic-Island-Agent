/**
 * Entry point. One bundle, three windows (hash-routed):
 *   (default)  the island overlay
 *   #settings  the settings window
 *   #gallery   the development state gallery
 * The Tauri shell opens each window with the matching URL fragment.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles/tokens.css";
import "../styles/island.css";
import { IslandProvider } from "./state/IslandProvider.js";
import { Island } from "./island/Island.js";
import { StateGallery } from "./gallery/StateGallery.js";
import { SettingsApp } from "./settings/SettingsApp.js";
import { applyMotionMode, systemReducedMotion } from "./motion/motion.js";

function route(): "island" | "settings" | "gallery" {
  const hash = window.location.hash.replace(/^#/, "");
  if (hash === "settings") return "settings";
  if (hash === "gallery") return "gallery";
  if (hash === "island") return "island";
  // Default: the desktop shell opens the island. In a plain browser (dev,
  // Docker demo) the gallery is the landing page — it explains the product
  // and links to the live island.
  return "__TAURI_INTERNALS__" in window ? "island" : "gallery";
}

// Motion: honor the OS preference from the first paint (settings can override
// later via applyMotionMode once the snapshot arrives).
applyMotionMode(systemReducedMotion());

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing #root");
const root = createRoot(rootEl);

function renderRoute(): void {
  const r = route();
  const app =
    r === "settings" ? (
      <SettingsApp />
    ) : r === "gallery" ? (
      <StateGallery />
    ) : (
      <IslandProvider>
        <Island />
      </IslandProvider>
    );
  root.render(<StrictMode>{app}</StrictMode>);
}

// Hash navigation: in the browser (and the Docker demo) moving between
// #gallery and #settings is a hashchange on the same document — re-render.
// The Tauri shell opens each window with its own URL, so this is inert there.
window.addEventListener("hashchange", renderRoute);
renderRoute();
