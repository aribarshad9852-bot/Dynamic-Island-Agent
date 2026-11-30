/**
 * Compact island pill — 236 × 42 DIPs. One icon, one sentence, one glance.
 * Never streams model tokens; sensitive tasks show generic copy.
 */
import type { JSX } from "react";
import { useIsland } from "../state/IslandProvider.js";
import { Icon } from "../ui/icons.js";
import { compactSentence, STATE_VIEWS } from "./stateView.js";

export function Compact(): JSX.Element {
  const { snap, task, queue, islandMessage, actions } = useIsland();
  const { state, context } = snap;
  const view = STATE_VIEWS[state];

  const sentence = compactSentence({
    state,
    islandMessage,
    activityLabel: context.activityLabel,
    progress: context.progress,
    resultText: context.resultText,
    failureReason: context.failureReason,
    sensitive: task?.sensitive ?? false,
    redactCompact: true,
  });

  const busy = state === "running" || state === "planning" || state === "completing";

  return (
    <div className="compact" data-state={state}>
      <span className="mode-icon" data-tone={view.tone}>
        {state === "listening" ? (
          <Waveform reduced={false} />
        ) : (
          <Icon name={view.icon} size={20} />
        )}
        <span className="sr-only">{view.label}</span>
      </span>
      <span className="divider" aria-hidden="true" />
      <p className="sentence" data-swap={state} title={sentence}>
        {sentence}
      </p>
      <span className="tail">
        {queue.length > 0 && !(state === "complete" || state === "failed") ? (
          <span className="queue-count" aria-label={`${queue.length} tasks in queue`}>
            {queue.length}
          </span>
        ) : state === "listening" ? (
          <button
            type="button"
            className="btn ghost icon-only pressable"
            aria-label="Stop listening"
            onClick={actions.stopCapture}
          >
            <Icon name="stop" size={16} />
          </button>
        ) : busy ? (
          <button
            type="button"
            className="btn ghost icon-only pressable"
            aria-label="Stop task"
            onClick={actions.cancelTask}
          >
            <Icon name="stop" size={16} />
          </button>
        ) : state === "complete" && context.resultPhase === "quiet" ? (
          <span className="quiet-dot" aria-label="Task completed" />
        ) : (
          <Icon name="chevron" size={16} />
        )}
      </span>
    </div>
  );
}

/**
 * Waveform — animated ONLY while recording (spec §3: no decorative idle
 * loops). Reduced-motion is handled in CSS via [data-motion="reduced"].
 */
export function Waveform({ reduced }: { reduced: boolean }): JSX.Element {
  return (
    <span className="waveform" data-reduced={reduced ? "true" : undefined} aria-hidden="true">
      <span className="waveform-bar" />
      <span className="waveform-bar" />
      <span className="waveform-bar" />
      <span className="waveform-bar" />
      <span className="waveform-bar" />
    </span>
  );
}
