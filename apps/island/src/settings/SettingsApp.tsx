/**
 * Settings window — eight sections (spec §5): Provider, Permissions,
 * Appearance & Motion, Voice, Notifications, History, Privacy, Diagnostics.
 * Talks to the shell/daemon through the same typed transport as the island.
 */
import { useEffect, useState, type JSX } from "react";
import type { AppSettings, PermissionGrant, AgentTask, ResultCard } from "@agent-island/contracts";
import { createTransport, type DiagnosticsReport, type IslandTransport, type ShellEvent } from "../transport/transport.js";
import { Icon, type IconName } from "../ui/icons.js";

type SectionId = "provider" | "permissions" | "appearance" | "voice" | "notifications" | "history" | "privacy" | "diagnostics";

const SECTIONS: Array<{ id: SectionId; title: string; icon: IconName }> = [
  { id: "provider", title: "Provider", icon: "cloud" },
  { id: "permissions", title: "Permissions", icon: "approval" },
  { id: "appearance", title: "Appearance & Motion", icon: "working" },
  { id: "voice", title: "Voice", icon: "mic" },
  { id: "notifications", title: "Notifications", icon: "send" },
  { id: "history", title: "History", icon: "history" },
  { id: "privacy", title: "Privacy", icon: "folder" },
  { id: "diagnostics", title: "Diagnostics", icon: "gear" },
];

const DEFAULT_SETTINGS: AppSettings = {
  provider: { active: "mock", claudeCodeMode: false },
  appearance: { reduceMotion: "system", position: "topCenter", compactRedaction: true },
  voice: { pushToTalkHotkey: "Ctrl+Shift+Space", enabled: true },
  notifications: { onFailure: true, onApprovalNeeded: true, onImportantCompletion: false },
  privacy: { historyRetentionDays: 30, sendObjectiveToProvider: true },
};

export function SettingsApp(): JSX.Element {
  const [section, setSection] = useState<SectionId>("provider");
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [grants, setGrants] = useState<PermissionGrant[]>([]);
  const [history, setHistory] = useState<{ tasks: AgentTask[]; cards: ResultCard[] }>({ tasks: [], cards: [] });
  const [diag, setDiag] = useState<DiagnosticsReport | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [keyStatus, setKeyStatus] = useState("");
  const [transport, setTransport] = useState<IslandTransport | null>(null);

  useEffect(() => {
    let disposed = false;
    let detach: (() => void) | undefined;
    void createTransport().then((t) => {
      if (disposed) return;
      setTransport(t);
      detach = t.onEvent(onEvent);
      t.send({ kind: "settings.get" });
      t.send({ kind: "grants.list" });
      t.send({ kind: "history.list", limit: 50 });
    });
    return () => {
      disposed = true;
      detach?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- attach once.
  }, []);

  const onEvent = (e: ShellEvent): void => {
    if (e.kind === "settings") setSettings(e.settings);
    else if (e.kind === "grants") setGrants(e.grants);
    else if (e.kind === "history") setHistory({ tasks: e.tasks, cards: e.cards });
    else if (e.kind === "diag") setDiag(e.report);
  };

  const update = (patch: (s: AppSettings) => AppSettings): void => {
    setSettings((prev) => {
      const next = patch(prev);
      transport?.send({ kind: "settings.update", patch: next });
      return next;
    });
  };

  return (
    <div className="settings-root">
      <nav className="settings-nav" aria-label="Settings sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-current={section === s.id}
            onClick={() => setSection(s.id)}
          >
            <Icon name={s.icon} size={16} />
            {s.title}
          </button>
        ))}
      </nav>

      <div className="settings-body">
        {section === "provider" && (
          <section aria-labelledby="h-provider">
            <h2 id="h-provider">Provider</h2>
            <p className="section-lede">
              Choose the model provider for planning and summaries. Keys are stored
              in Windows Credential Manager — never on disk, never in logs.
            </p>
            <div className="setting-row">
              <div>
                <div>Active provider</div>
                <div className="desc">The local workflow engine runs every provider; live adapters are opt-in.</div>
              </div>
              <select
                value={settings.provider.active}
                onChange={(e) =>
                  update((s) => ({ ...s, provider: { ...s.provider, active: e.target.value as AppSettings["provider"]["active"] } }))
                }
              >
                <option value="mock">Local mock (deterministic, no key needed)</option>
                <option value="anthropic">Anthropic (Claude)</option>
                <option value="openai">OpenAI</option>
                <option value="gemini">Google Gemini</option>
                <option value="openai-compatible">OpenAI-compatible (BYO base URL)</option>
              </select>
            </div>
            <div className="setting-row">
              <div>
                <div>Model</div>
                <div className="desc">Optional model id, e.g. <code>claude-sonnet-4-5</code>.</div>
              </div>
              <input
                type="text"
                value={settings.provider.model ?? ""}
                placeholder="(provider default)"
                onChange={(e) => update((s) => ({ ...s, provider: { ...s.provider, model: e.target.value || undefined } }))}
              />
            </div>
            <div className="setting-row">
              <div>
                <div>Base URL (OpenAI-compatible)</div>
                <div className="desc">Used only by the OpenAI-compatible adapter.</div>
              </div>
              <input
                type="text"
                value={settings.provider.baseUrl ?? ""}
                placeholder="https://api.example.com/v1"
                onChange={(e) => update((s) => ({ ...s, provider: { ...s.provider, baseUrl: e.target.value || undefined } }))}
              />
            </div>
            <div className="setting-row">
              <div>
                <div>API key</div>
                <div className="desc">
                  Stored in Windows Credential Manager under your provider account.
                  On non-Windows development machines it lives in the OS keychain.
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="password"
                  value={apiKey}
                  placeholder="paste key, then save"
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <button
                  type="button"
                  className="btn primary pressable"
                  disabled={!apiKey || !transport}
                  onClick={() => {
                    transport?.send({ kind: "secret.set", account: settings.provider.active, secret: apiKey });
                    setApiKey("");
                    setKeyStatus("Saved to Windows Credential Manager.");
                  }}
                >
                  Save key
                </button>
              </div>
            </div>
            {keyStatus && <p className="desc" role="status">{keyStatus}</p>}
            <div className="setting-row">
              <div>
                <div>Claude Code Mode (opt-in acceleration)</div>
                <div className="desc">
                  Off by default. When on, Claude may use programmatic tool calling
                  for read-only, idempotent tools only. Writes, sends, deletions,
                  credentials, and UI automation are never on the programmatic path.
                  See Privacy for retention details.
                </div>
              </div>
              <select
                value={settings.provider.claudeCodeMode ? "on" : "off"}
                onChange={(e) => update((s) => ({ ...s, provider: { ...s.provider, claudeCodeMode: e.target.value === "on" } }))}
              >
                <option value="off">Off (default)</option>
                <option value="on">On</option>
              </select>
            </div>
          </section>
        )}

        {section === "permissions" && (
          <section aria-labelledby="h-perm">
            <h2 id="h-perm">Permissions</h2>
            <p className="section-lede">
              Capability grants the agent may use. High-risk capabilities always
              ask first; “always allow” grants created from approvals are listed
              here and can be revoked at any time.
            </p>
            {grants.length === 0 ? (
              <p className="desc">No grants yet. Approvals and onboarding create them.</p>
            ) : (
              grants.map((g) => (
                <div className="setting-row" key={g.id}>
                  <div>
                    <div>
                      <span className="badge">{g.kind}</span>{" "}
                      <b style={{ color: "var(--text-primary)" }}>{g.subject}</b>
                      {g.devOnly && <span className="badge" data-tone="warn">dev only</span>}
                    </div>
                    <div className="desc">
                      Scope: {g.scope ?? "—"} · Source: {g.source}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn danger pressable"
                    onClick={() => transport?.send({ kind: "grants.revoke", grantId: g.id })}
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </section>
        )}

        {section === "appearance" && (
          <section aria-labelledby="h-app">
            <h2 id="h-app">Appearance &amp; Motion</h2>
            <p className="section-lede">
              The island is dark, top-center, and calm by default. Motion follows
              Windows unless you override it.
            </p>
            <div className="setting-row">
              <div>
                <div>Reduce motion</div>
                <div className="desc">Follows the Windows “Show animations” setting by default.</div>
              </div>
              <select
                value={settings.appearance.reduceMotion}
                onChange={(e) =>
                  update((s) => ({ ...s, appearance: { ...s.appearance, reduceMotion: e.target.value as "system" | "on" | "off" } }))
                }
              >
                <option value="system">Follow system</option>
                <option value="on">Always reduce</option>
                <option value="off">Never reduce</option>
              </select>
            </div>
            <div className="setting-row">
              <div>
                <div>Redact sensitive task titles on the compact island</div>
                <div className="desc">Recommended. The compact pill shows generic wording for sensitive tasks.</div>
              </div>
              <select
                value={settings.appearance.compactRedaction ? "on" : "off"}
                onChange={(e) => update((s) => ({ ...s, appearance: { ...s.appearance, compactRedaction: e.target.value === "on" } }))}
              >
                <option value="on">On (recommended)</option>
                <option value="off">Off</option>
              </select>
            </div>
            <div className="setting-row">
              <div>
                <div>Position</div>
                <div className="desc">V1 supports top-center on the primary monitor.</div>
              </div>
              <select value={settings.appearance.position} onChange={() => undefined} disabled>
                <option value="topCenter">Top center</option>
              </select>
            </div>
          </section>
        )}

        {section === "voice" && (
          <section aria-labelledby="h-voice">
            <h2 id="h-voice">Voice</h2>
            <p className="section-lede">
              Push-to-talk only — the microphone is never hot. In V1 the
              push-to-talk key opens the island’s listening state; on-device
              transcription ships in V1.5.
            </p>
            <div className="setting-row">
              <div>
                <div>Push-to-talk hotkey</div>
                <div className="desc">Global combination handled by the shell.</div>
              </div>
              <input
                type="text"
                value={settings.voice.pushToTalkHotkey}
                onChange={(e) => update((s) => ({ ...s, voice: { ...s.voice, pushToTalkHotkey: e.target.value } }))}
              />
            </div>
            <div className="setting-row">
              <div>
                <div>Voice input enabled</div>
                <div className="desc">Turn off to rely on keyboard entry only.</div>
              </div>
              <select
                value={settings.voice.enabled ? "on" : "off"}
                onChange={(e) => update((s) => ({ ...s, voice: { ...s.voice, enabled: e.target.value === "on" } }))}
              >
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </div>
          </section>
        )}

        {section === "notifications" && (
          <section aria-labelledby="h-notif">
            <h2 id="h-notif">Notifications</h2>
            <p className="section-lede">
              Toasts are quiet and never steal focus. The island itself always
              shows approval cards and failures regardless of these settings.
            </p>
            <div className="setting-row">
              <div>
                <div>On failure</div>
                <div className="desc">Toast when a task fails.</div>
              </div>
              <select
                value={settings.notifications.onFailure ? "on" : "off"}
                onChange={(e) => update((s) => ({ ...s, notifications: { ...s.notifications, onFailure: e.target.value === "on" } }))}
              >
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </div>
            <div className="setting-row">
              <div>
                <div>When approval is needed</div>
                <div className="desc">Toast in addition to the island card.</div>
              </div>
              <select
                value={settings.notifications.onApprovalNeeded ? "on" : "off"}
                onChange={(e) => update((s) => ({ ...s, notifications: { ...s.notifications, onApprovalNeeded: e.target.value === "on" } }))}
              >
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </div>
            <div className="setting-row">
              <div>
                <div>Important completions only</div>
                <div className="desc">Toast only when the daemon marks a result important.</div>
              </div>
              <select
                value={settings.notifications.onImportantCompletion ? "on" : "off"}
                onChange={(e) => update((s) => ({ ...s, notifications: { ...s.notifications, onImportantCompletion: e.target.value === "on" } }))}
              >
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </div>
          </section>
        )}

        {section === "history" && (
          <section aria-labelledby="h-hist">
            <h2 id="h-hist">History</h2>
            <p className="section-lede">
              Tasks, results, and audit events live in the local SQLite database
              (WAL mode). Nothing is synced anywhere.
            </p>
            <div className="setting-row">
              <div>
                <div>Clear history older than</div>
                <div className="desc">Days (0 keeps everything).</div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="text"
                  value={String(settings.privacy.historyRetentionDays)}
                  onChange={(e) => {
                    const n = Number(e.target.value.replace(/\D/g, "")) || 0;
                    update((s) => ({ ...s, privacy: { ...s.privacy, historyRetentionDays: Math.min(365, n) } }));
                  }}
                  style={{ width: 80 }}
                />
                <button
                  type="button"
                  className="btn pressable"
                  onClick={() => transport?.send({ kind: "history.clear", olderThanDays: settings.privacy.historyRetentionDays })}
                >
                  Clear now
                </button>
              </div>
            </div>
            {history.tasks.length === 0 ? (
              <p className="desc">No completed tasks yet.</p>
            ) : (
              history.tasks.slice(0, 20).map((t) => {
                const card = history.cards.find((c) => c.taskId === t.id);
                return (
                  <div className="setting-row" key={t.id}>
                    <div>
                      <div style={{ color: "var(--text-primary)" }}>{t.safeTitle}</div>
                      <div className="desc">
                        {new Date(t.createdAt).toLocaleString()} · {t.state}
                        {card ? ` · ${card.text.slice(0, 80)}` : ""}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </section>
        )}

        {section === "privacy" && (
          <section aria-labelledby="h-priv">
            <h2 id="h-priv">Privacy</h2>
            <p className="section-lede">
              Planning prompts receive only the current objective and the tool
              manifest — never your full task history.
            </p>
            <div className="setting-row">
              <div>
                <div>Send objective text to provider</div>
                <div className="desc">
                  Off sends only a redacted summary to plan with (limits quality).
                </div>
              </div>
              <select
                value={settings.privacy.sendObjectiveToProvider ? "on" : "off"}
                onChange={(e) => update((s) => ({ ...s, privacy: { ...s.privacy, sendObjectiveToProvider: e.target.value === "on" } }))}
              >
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </div>
            <p className="desc">
              Claude Code Mode note (verified against Anthropic's "advanced tool
              use" announcement, Nov 2025): when enabled, Claude may call
              read-only, idempotent tools from code it writes. That code runs
              in Anthropic's server-side sandbox; tool inputs and results
              transit Anthropic's systems, and only the script's final output
              reaches the model's context. Anthropic's announcement documents
              no sandbox data-retention policy — review Anthropic's platform
              terms before enabling this mode. The local engine remains the
              default and this mode can be switched off at any time; writes,
              sends, deletions, credentials, and UI automation are never
              eligible.
            </p>
          </section>
        )}

        {section === "diagnostics" && (
          <section aria-labelledby="h-diag">
            <h2 id="h-diag">Diagnostics</h2>
            <p className="section-lede">
              A health snapshot for support. Contains no task content and no
              secrets.
            </p>
            <button type="button" className="btn primary pressable" onClick={() => transport?.send({ kind: "diag.snapshot" })}>
              Run diagnostics
            </button>
            {diag ? (
              <dl style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.9 }}>
                <div><dt style={{ display: "inline" }}>Daemon version: </dt><dd style={{ display: "inline", color: "var(--text-primary)" }}>{diag.daemonVersion}</dd></div>
                <div><dt style={{ display: "inline" }}>Node: </dt><dd style={{ display: "inline", color: "var(--text-primary)" }}>{diag.nodeVersion}</dd></div>
                <div><dt style={{ display: "inline" }}>Uptime: </dt><dd style={{ display: "inline", color: "var(--text-primary)" }}>{Math.round(diag.uptimeMs / 1000)}s</dd></div>
                <div><dt style={{ display: "inline" }}>Database: </dt><dd style={{ display: "inline", color: "var(--text-primary)" }}>{diag.dbPath} ({(diag.dbSizeBytes / 1024).toFixed(0)} KB)</dd></div>
                <div><dt style={{ display: "inline" }}>Active tasks: </dt><dd style={{ display: "inline", color: "var(--text-primary)" }}>{diag.activeTasks}</dd></div>
                <div><dt style={{ display: "inline" }}>Registered tools: </dt><dd style={{ display: "inline", color: "var(--text-primary)" }}>{diag.toolCount}</dd></div>
                <div><dt style={{ display: "inline" }}>Last error: </dt><dd style={{ display: "inline", color: "var(--text-primary)" }}>{diag.lastError ?? "none"}</dd></div>
              </dl>
            ) : (
              <p className="desc">Run diagnostics to populate.</p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
