/**
 * Expanded island — 640 × 344 DIPs, three regions:
 *   glance rail (left) · active-task center · actions/queue rail (right).
 * The center swaps content by state; it is a calm status surface, never a
 * chat transcript.
 */
import { useState, type JSX } from "react";
import { useIsland } from "../state/IslandProvider.js";
import { Icon } from "../ui/icons.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { STATE_VIEWS, nodeIcon } from "./stateView.js";

export function Expanded(): JSX.Element {
  const { snap, task, approval, result, queue, actions } = useIsland();
  const { state, context } = snap;
  const [draft, setDraft] = useState("");
  const view = STATE_VIEWS[state];

  const objective = task?.sensitive ? task.safeTitle : context.objective || task?.safeTitle || "What can I do for you?";
  const showInput = state === "hovered" || state === "dormant" || context.textEntryActive || state === "complete" || state === "failed" || state === "cancelled";

  return (
    <div className="expanded" data-state={state} data-columns={state === "awaitingApproval" ? "one" : undefined}>
      {/* ---------------- Glance rail ---------------- */}
      <aside className="rail" aria-label="At a glance">
        <div className="rail-title">Status</div>
        <div className="glance-item">
          <span data-tone={view.tone}><Icon name={view.icon} size={16} /></span>
          <span className="glance-value">{view.label}</span>
        </div>
        <div className="rail-title">Provider</div>
        <div className="glance-item">
          <Icon name="cloud" size={16} />
          <span className="glance-value">{task?.providerId === "mock" || !task ? "Local mock" : (task?.providerId ?? "—")}</span>
        </div>
        <div className="rail-title">Mode</div>
        <div className="glance-item">
          <Icon name="folder" size={16} />
          <span className="glance-value">Private device</span>
        </div>
      </aside>

      {/* ---------------- Center panel ---------------- */}
      <div className="center-panel" data-swap={state}>
        {state === "awaitingApproval" && approval ? (
          <ApprovalCard approval={approval} onDecide={actions.decideApproval} />
        ) : state === "complete" ? (
          <ResultView />
        ) : state === "failed" ? (
          <section className="result-card anim-settle" role="alert">
            <div className="activity-line" data-tone="error">
              <Icon name="error" size={16} />
              <span>{context.failureReason ?? "The task failed"}</span>
            </div>
            <p style={{ color: "var(--text-secondary)", fontSize: 12, margin: "8px 0 0" }}>
              Nothing was sent or written. You can retry or dismiss.
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button type="button" className="btn primary pressable" onClick={actions.retryTask}>
                <Icon name="history" size={16} /> Retry
              </button>
              <button type="button" className="btn ghost pressable" onClick={actions.dismissResult}>
                Dismiss
              </button>
            </div>
          </section>
        ) : state === "cancelled" ? (
          <section className="result-card" role="status">
            <div className="activity-line">
              <Icon name="cancelled" size={16} />
              <span>Cancelled — nothing was sent or written.</span>
            </div>
          </section>
        ) : (
          <>
            <h2 className="objective" title={objective}>{objective}</h2>
            {(state === "running" || state === "planning" || state === "completing") && (
              <>
                <div className="activity-line">
                  <Icon name={view.icon} size={16} />
                  <span>{context.activityLabel ?? islandActivityFallback(state)}</span>
                </div>
                <div className="progress-row">
                  <span className="progress-count" aria-hidden="true">
                    {context.progress ? `${context.progress.completed}/${context.progress.total}` : "…"}
                  </span>
                  <div
                    className="progress-track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={context.progress?.total ?? 1}
                    aria-valuenow={context.progress?.completed ?? 0}
                    aria-label="Task progress"
                  >
                    <div
                      className="progress-fill"
                      data-tone={state === "completing" ? "success" : undefined}
                      style={{
                        width: context.progress
                          ? `${Math.round((context.progress.completed / Math.max(1, context.progress.total)) * 100)}%`
                          : "0%",
                      }}
                    />
                  </div>
                </div>
                <ol className="step-list" aria-label="Steps">
                  {(task?.nodeRuns ?? []).slice(0, 6).map((n) => (
                    <li key={n.nodeId} className="step-row" data-state={n.state}>
                      <span className="step-icon"><Icon name={nodeIcon(n.state)} size={16} /></span>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {n.title}
                        {n.resultLabel ? <span style={{ color: "var(--text-disabled)" }}> — {n.resultLabel}</span> : null}
                      </span>
                    </li>
                  ))}
                </ol>
              </>
            )}
            {(state === "listening" || state === "transcribing") && (
              <div className="activity-line">
                <Icon name="mic" size={16} />
                <span>{state === "listening" ? "Listening — release the key when done" : "Turning that into a task…"}</span>
              </div>
            )}
          </>
        )}

        {/* Text entry — always one keystroke away, never a chat wall */}
        {showInput && (
          <form
            className="input-row"
            style={{ marginTop: "auto" }}
            onSubmit={(e) => {
              e.preventDefault();
              actions.submitObjective(draft, "text");
              setDraft("");
            }}
          >
            <input
              type="text"
              value={draft}
              placeholder="Ask your agent…"
              aria-label="Task for your agent"
              onChange={(e) => setDraft(e.target.value)}
              onFocus={() => !context.textEntryActive && actions.openTextEntry()}
            />
            <button
              type="button"
              className="btn ghost icon-only pressable"
              aria-label={context.capturing ? "Stop listening" : "Start push-to-talk"}
              title="Push to talk"
              onClick={() => (context.capturing ? actions.stopCapture() : actions.startCapture())}
            >
              <Icon name="mic" size={16} />
            </button>
            <button type="submit" className="btn primary pressable" disabled={!draft.trim()}>
              <Icon name="send" size={16} /> Run
            </button>
          </form>
        )}
      </div>

      {/* ---------------- Actions & queue rail ---------------- */}
      <aside className="rail" aria-label="Actions and queue">
        {(state === "running" || state === "planning" || state === "completing" || state === "failed" || state === "complete") && (
          <div className="rail-title">Actions</div>
        )}
        {state === "running" || state === "planning" || state === "completing" ? (
          <>
            <button type="button" className="btn ghost pressable" style={{ justifyContent: "flex-start" }} onClick={actions.pauseTask}>
              <Icon name="pause" size={16} /> Pause
            </button>
            <button type="button" className="btn ghost pressable" style={{ justifyContent: "flex-start" }} onClick={actions.cancelTask}>
              <Icon name="stop" size={16} /> Stop
            </button>
          </>
        ) : state === "failed" ? (
          <button type="button" className="btn ghost pressable" style={{ justifyContent: "flex-start" }} onClick={actions.retryTask}>
            <Icon name="history" size={16} /> Retry
          </button>
        ) : state === "complete" ? (
          <button type="button" className="btn ghost pressable" style={{ justifyContent: "flex-start" }} onClick={actions.dismissResult}>
            <Icon name="close" size={16} /> Dismiss
          </button>
        ) : null}

        <div className="rail-title" style={{ marginTop: 8 }}>Queue</div>
        {queue.length === 0 ? (
          <div className="glance-item glance-empty"><Icon name="queue" size={16} /><span className="glance-value">Empty</span></div>
        ) : (
          queue.slice(0, 3).map((q) => (
            <div className="glance-item" key={q.taskId} title={q.safeTitle}>
              <Icon name="queue" size={16} />
              <span className="glance-value">{q.safeTitle}</span>
            </div>
          ))
        )}
        {queue.length > 3 && (
          <div className="glance-item"><span className="glance-value">+{queue.length - 3} more</span></div>
        )}
      </aside>
    </div>
  );
}

function islandActivityFallback(state: string): string {
  if (state === "planning") return "Planning your task";
  if (state === "completing") return "Preparing your result";
  return "Working";
}

/** Result card shown on completion: title, summary text, outputs. */
function ResultView(): JSX.Element {
  const { result, actions, snap } = useIsland();
  const card = result;
  if (!card) {
    return (
      <section className="result-card" role="status">
        <div className="activity-line">
          <Icon name="success" size={16} />
          {/* Safe one-line result (safeTitle for sensitive tasks). */}
          <span>{snap.context.resultText || "Done."}</span>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button type="button" className="btn ghost pressable" onClick={actions.dismissResult}>
            Dismiss
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="result-card" role="status" aria-label={card.title}>
      <div className="activity-line" data-tone="success" style={{ marginBottom: 8 }}>
        <Icon name="success" size={16} />
        <b style={{ color: "var(--text-primary)" }}>{card.title}</b>
      </div>
      <p style={{ margin: "0 0 8px", whiteSpace: "pre-wrap" }}>{card.text}</p>
      {card.outputs.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
              {card.outputs.map((o) => (
                <li key={o.id} style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                  {o.location ? `${o.text} — ${o.location}` : o.text}
                </li>
              ))}
        </ul>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button type="button" className="btn ghost pressable" onClick={actions.dismissResult}>
          Dismiss
        </button>
      </div>
    </section>
  );
}
