/**
 * IslandProvider — owns the island state machine, interprets its effects
 * (window presentation, timers, announcements, task submission), and bridges
 * the shell event stream into machine events.
 *
 * The machine is the single source of truth for island state. Shell events
 * only ever drive machine events; components never set state directly.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AgentTask, ApprovalRequest, ApprovalChoice, ResultCard, TaskQueueItem } from "@agent-island/contracts";
import {
  initialSnapshot,
  reduce,
  type IslandMachineEvent,
  type MachineEffect,
  type MachineSnapshot,
} from "@agent-island/core";
import { MOTION } from "../motion/motion.js";
import { createTransport, type IslandTransport, type ShellEvent, type UiCommand } from "../transport/transport.js";

export interface IslandActions {
  submitObjective(objective: string, origin: "voice" | "text"): void;
  cancelTask(): void;
  pauseTask(): void;
  resumeTask(): void;
  retryTask(): void;
  decideApproval(approvalId: string, choice: ApprovalChoice): void;
  /** Pointer entered/left the island — expands after the 100 ms intent delay. */
  hoverIntent(inside: boolean): void;
  openTextEntry(): void;
  /** Begin capture from the UI mic button (shell hotkey drives it too). */
  startCapture(): void;
  escape(): void;
  stopCapture(): void;
  dismissResult(): void;
}

export interface IslandStateBundle {
  snap: MachineSnapshot;
  task: AgentTask | null;
  approval: ApprovalRequest | null;
  result: ResultCard | null;
  queue: TaskQueueItem[];
  /** Latest glanceable sentence from the daemon (IslandEvent.message). */
  islandMessage: string;
  announcement: string;
  announcementAssertive: boolean;
  transport: IslandTransport;
  actions: IslandActions;
  /** Development gallery driver: dispatch raw machine events. */
  dispatchForDev(event: IslandMachineEvent): void;
}

const IslandContext = createContext<IslandStateBundle | null>(null);

export function useIsland(): IslandStateBundle {
  const ctx = useContext(IslandContext);
  if (!ctx) throw new Error("useIsland must be used inside <IslandProvider>");
  return ctx;
}

const FALLBACK_TRANSPORT: IslandTransport = {
  mode: "mock",
  send: () => undefined,
  onEvent: () => () => undefined,
};

export function IslandProvider({
  children,
  transport: injectedTransport,
}: {
  children: ReactNode;
  /** Injected transport (gallery stages, UI tests). Defaults to the
      environment transport: Tauri IPC in the app, Mock in the browser. */
  transport?: IslandTransport;
}): ReactNode {
  const [snap, setSnap] = useState<MachineSnapshot>(initialSnapshot);
  const [task, setTask] = useState<AgentTask | null>(null);
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [result, setResult] = useState<ResultCard | null>(null);
  const [queue, setQueue] = useState<TaskQueueItem[]>([]);
  const [islandMessage, setIslandMessage] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [announcementAssertive, setAnnouncementAssertive] = useState(false);
  const [transport, setTransport] = useState<IslandTransport | null>(null);

  const snapRef = useRef(snap);
  snapRef.current = snap;
  const resultRef = useRef<ResultCard | null>(null);
  const transportRef = useRef<IslandTransport | null>(null);
  const timerRefs = {
    collapse: useRef<ReturnType<typeof setTimeout> | null>(null),
    result: useRef<ReturnType<typeof setTimeout> | null>(null),
    quiet: useRef<ReturnType<typeof setTimeout> | null>(null),
    hover: useRef<ReturnType<typeof setTimeout> | null>(null),
  };

  const send = useCallback((cmd: UiCommand) => {
    transportRef.current?.send(cmd);
  }, []);

  /** Interpret machine effects: presentation, timers, submission, a11y. */
  const interpretEffects = useCallback(
    (effects: MachineEffect[]) => {
      for (const fx of effects) {
        switch (fx.type) {
          case "expand":
            send({ kind: "presentation", mode: "expanded" });
            break;
          case "collapse":
            send({ kind: "presentation", mode: "compact" });
            break;
          case "scheduleCollapse":
            if (timerRefs.collapse.current) clearTimeout(timerRefs.collapse.current);
            timerRefs.collapse.current = setTimeout(
              () => dispatch({ type: "collapseTimerFired" }),
              fx.ms,
            );
            break;
          case "scheduleTimer":
            if (fx.kind === "result") {
              if (timerRefs.result.current) clearTimeout(timerRefs.result.current);
              timerRefs.result.current = setTimeout(
                () => dispatch({ type: "resultTimerFired" }),
                fx.ms,
              );
            } else {
              if (timerRefs.quiet.current) clearTimeout(timerRefs.quiet.current);
              timerRefs.quiet.current = setTimeout(
                () => dispatch({ type: "quietTimerFired" }),
                fx.ms,
              );
            }
            break;
          case "clearTimers":
            for (const key of ["collapse", "result", "quiet"] as const) {
              if (timerRefs[key].current) clearTimeout(timerRefs[key].current);
              timerRefs[key].current = null;
            }
            break;
          case "submitTask":
            send({
              kind: "task.create",
              objective: fx.objective,
              origin: fx.origin,
              sensitive: false,
            });
            break;
          case "cancelTask":
            if (fx.taskId) send({ kind: "task.cancel", taskId: fx.taskId });
            break;
          case "retryTask":
            if (fx.taskId) send({ kind: "task.retry", taskId: fx.taskId });
            break;
          case "announce":
            setAnnouncement(fx.text);
            setAnnouncementAssertive(fx.assertive);
            break;
          default:
            // startCapture/stopCapture are driven by the shell hotkey;
            // focusInput/returnFocus are handled by the Island component.
            break;
        }
      }
    },
    // dispatch is hoisted below; the closure stays stable across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [send],
  );

  const dispatch = useCallback((event: IslandMachineEvent) => {
    const next = reduce(snapRef.current, event);
    snapRef.current = next;
    setSnap(next);
    interpretEffects(next.effects);
  }, [interpretEffects]);

  /** Translate the shell event stream into machine events. */
  const handleShellEvent = useCallback(
    (e: ShellEvent) => {
      switch (e.kind) {
        case "island": {
          const ev = e.event;
          setIslandMessage(ev.message);
          const cur = snapRef.current;
          if (ev.state === "running" && ev.taskId && ev.taskId === cur.context.taskId) {
            dispatch({
              type: "progress",
              taskId: ev.taskId,
              completed: ev.progress?.completed ?? cur.context.progress?.completed ?? 0,
              total: ev.progress?.total ?? cur.context.progress?.total ?? 1,
            });
          }
          break;
        }
        case "task": {
          const t = e.task;
          setTask(t);
          const cur = snapRef.current;
          if (t.state === "planning") {
            if (cur.context.taskId !== t.id) {
              // New task: the objective is the user's own words unless the
              // task is marked sensitive (compact island never shows it).
              dispatch({
                type: "taskSubmitted",
                objective: t.sensitive ? t.safeTitle : t.objective,
                taskId: t.id,
              });
            }
          } else if (t.state === "running") {
            if (cur.state === "planning") {
              dispatch({
                type: "workflowPlanned",
                taskId: t.id,
                stepCount: t.progress?.total ?? 1,
              });
            }
            // Always mirror progress/activity to the machine (the planned
            // transition above leaves the activity label unset otherwise).
            if (cur.context.taskId === t.id || cur.state === "planning") {
              dispatch({
                type: "progress",
                taskId: t.id,
                completed: t.progress?.completed ?? 0,
                total: t.progress?.total ?? 1,
                activityLabel: t.activityLabel,
              });
            }
          } else if (t.state === "completing" && t.id === cur.context.taskId) {
            dispatch({ type: "taskCompleting", taskId: t.id });
          } else if (t.state === "complete" && t.id === cur.context.taskId) {
            dispatch({
              type: "taskComplete",
              taskId: t.id,
              resultText: resultRef.current?.text ?? t.safeTitle,
            });
          } else if (t.state === "failed" && t.id === cur.context.taskId) {
            dispatch({ type: "taskFailed", taskId: t.id, reason: t.failureReason ?? "Task failed" });
          } else if (t.state === "cancelled" && t.id === cur.context.taskId) {
            dispatch({ type: "taskCancelled", taskId: t.id });
          }
          break;
        }
        case "approval":
          setApproval(e.approval);
          dispatch({ type: "approvalRequested", approval: e.approval });
          break;
        case "result":
          resultRef.current = e.card;
          setResult(e.card);
          break;
        case "queue":
          setQueue(e.items);
          dispatch({ type: "queueChanged", length: e.length });
          break;
        case "ptt":
          dispatch(e.active ? { type: "pushToTalkStart" } : { type: "pushToTalkEnd", hadAudio: true });
          break;
        case "transcript":
          dispatch({ type: "transcriptDelta", text: e.text });
          break;
        default:
          // settings / grants / history / diag / secret.settled are consumed
          // by the settings window.
          break;
      }
    },
    [dispatch],
  );

  // Attach the transport once (Tauri in the app; Mock in the browser;
  // injected for gallery stages and UI tests).
  useEffect(() => {
    let disposed = false;
    let detach: (() => void) | undefined;
    const attach = (t: IslandTransport) => {
      if (disposed) return;
      transportRef.current = t;
      setTransport(t);
      detach = t.onEvent(handleShellEvent);
      t.send({ kind: "settings.get" });
    };
    if (injectedTransport) {
      attach(injectedTransport);
    } else {
      void createTransport().then(attach);
    }
    return () => {
      disposed = true;
      detach?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- attach once.
  }, []);

  // ---- Public actions ----

  const actions = useMemo<IslandActions>(() => {
    return {
      submitObjective: (objective, origin) => {
        const trimmed = objective.trim();
        if (!trimmed) return;
        if (origin === "voice") {
          dispatch({ type: "transcriptReady", objective: trimmed });
        } else {
          // Text entry: move the machine into planning now, then submit.
          // The daemon acks with a real task id via the task snapshot.
          dispatch({
            type: "taskSubmitted",
            objective: trimmed,
            taskId: `pending_${Date.now().toString(36)}`,
          });
          send({ kind: "task.create", objective: trimmed, origin: "text", sensitive: false });
        }
      },
      cancelTask: () => dispatch({ type: "stopClicked" }),
      pauseTask: () => {
        const id = snapRef.current.context.taskId;
        if (id) send({ kind: "task.pause", taskId: id });
      },
      resumeTask: () => {
        const id = snapRef.current.context.taskId;
        if (id) send({ kind: "task.resume", taskId: id });
      },
      retryTask: () => dispatch({ type: "retryRequested" }),
      decideApproval: (approvalId, choice) => {
        setApproval(null);
        dispatch({ type: "approvalDecided", approvalId, accepted: choice !== "reject" });
        send({ kind: "approval.decide", approvalId, choice });
      },
      hoverIntent: (inside) => {
        if (timerRefs.hover.current) clearTimeout(timerRefs.hover.current);
        const fire = () => dispatch(inside ? { type: "hoverStart" } : { type: "hoverEnd" });
        timerRefs.hover.current = setTimeout(fire, MOTION.hoverIntentDelayMs);
      },
      openTextEntry: () => dispatch({ type: "textEntryOpen" }),
      startCapture: () => dispatch({ type: "pushToTalkStart" }),
      escape: () => dispatch({ type: "escapePressed" }),
      stopCapture: () =>
        dispatch({
          type: "pushToTalkEnd",
          hadAudio: snapRef.current.context.transcript.length > 0,
        }),
      dismissResult: () => dispatch({ type: "dismissed" }),
    };
  }, [dispatch, send]);

  const value = useMemo<IslandStateBundle>(
    () => ({
      snap,
      task,
      approval,
      result,
      queue,
      islandMessage,
      announcement,
      announcementAssertive,
      transport: transport ?? FALLBACK_TRANSPORT,
      actions,
      dispatchForDev: dispatch,
    }),
    [snap, task, approval, result, queue, islandMessage, announcement, announcementAssertive, transport, actions, dispatch],
  );

  return <IslandContext.Provider value={value}>{children}</IslandContext.Provider>;
}
