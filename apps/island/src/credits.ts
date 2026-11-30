/**
 * Credits — one place to set the author name shown in the gallery demo,
 * the settings About page, README, and CREDITS.md.
 *
 * >>> EDIT THIS LINE to your name before submitting. <<<
 * Until then the UI falls back to "Independent builder" so judges never
 * see a placeholder.
 */
export const AUTHOR_NAME = "【Your Name】";

/** Effort summary shown in credits surfaces. */
export const PROJECT_STORY =
  "Built in 4–5 days and nights of continuous iteration — one person working " +
  "hands-on with an AI coding agent, running loop after loop, debugging failures " +
  "until every state, animation, and test came out right.";

export const AUTHOR_DISPLAY: string = (() => {
  const raw = AUTHOR_NAME.trim();
  return raw.length > 0 && !raw.includes("【") ? raw : "Independent builder";
})();
