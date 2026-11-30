/**
 * Island — the morphing window root.
 *
 * Presentation (compact 236×42 / expanded 640×344) is owned by the machine;
 * the Rust shell resizes the OS window on `presentation` effects and this
 * component animates the inner shape. Only transform/opacity are animated.
 * Hover uses a 100 ms intent debounce; Escape collapses without stealing
 * focus back from the user's previous app (handled by the shell).
 */
import { useEffect, useRef, type JSX } from "react";
import { useIsland } from "../state/IslandProvider.js";
import { Compact } from "./Compact.js";
import { Expanded } from "./Expanded.js";

export function Island(): JSX.Element {
  const { snap, announcement, announcementAssertive, actions } = useIsland();
  const { presentation } = snap.context;
  const prevPresentation = useRef(presentation);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Escape handling — global for this window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        actions.escape();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions]);

  // Focus the text input when text entry opens (focus is borrowed only now).
  // preventScroll: in the gallery, stages deep in the page open text entry on
  // mount — a plain focus() scrolls the whole scroll container and lands the
  // page mid-scrolled (the real island window never scrolls, so this is
  // inert there and essential in the browser demo).
  useEffect(() => {
    if (snap.context.textEntryActive) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [snap.context.textEntryActive]);

  // Animation class for the morph: expand or contract, then settle.
  const morphClass =
    presentation !== prevPresentation.current
      ? presentation === "expanded"
        ? "anim expand"
        : "anim contract"
      : "";
  if (presentation !== prevPresentation.current) {
    prevPresentation.current = presentation;
  }

  return (
    <div className="window-root">
      <section
        className={`island ${morphClass}`}
        data-presentation={presentation}
        data-state={snap.state}
        role="region"
        aria-label="Agent Island"
        tabIndex={-1}
        // Hover intent via mouseover/out + containment (React delegates these;
        // enter/leave semantics are computed here so child elements don't
        // re-trigger the intent timer).
        onMouseOver={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) actions.hoverIntent(true);
        }}
        onMouseOut={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) actions.hoverIntent(false);
        }}
      >
        {presentation === "compact" ? <Compact /> : <Expanded />}

        {/* Screen-reader status announcements (polite by default,
            assertive for listening/approval/failure). */}
        <span
          className="sr-only"
          role="status"
          aria-live={announcementAssertive ? "assertive" : "polite"}
          aria-atomic="true"
        >
          {announcement}
        </span>
      </section>
    </div>
  );
}
