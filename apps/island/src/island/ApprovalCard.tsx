/**
 * Approval card — the consent moment (spec §2/§6).
 * States exactly WHAT will happen, WHERE it will happen, and WHAT data or
 * action is involved, in plain language. Buttons: Allow once (primary),
 * Always allow <capability> (secondary), Cancel.
 */
import { useEffect, useRef, type JSX } from "react";
import type { ApprovalRequest } from "@agent-island/contracts";
import { Icon } from "../ui/icons.js";

const CAPABILITY_LABEL: Record<string, string> = {
  write: "Write files",
  send: "Send messages",
  destructive: "Delete or destroy",
  uiAutomation: "Visible UI automation",
  read: "Read",
  draft: "Draft",
};

export function ApprovalCard({
  approval,
  onDecide,
}: {
  approval: ApprovalRequest;
  onDecide: (approvalId: string, choice: "allowOnce" | "alwaysAllowCapability" | "reject") => void;
}): JSX.Element {
  const capLabel = CAPABILITY_LABEL[approval.capability] ?? approval.capability;
  // Focus the safe default (Cancel) when the approval arrives — a plain
  // autoFocus attribute scrolls the page to the card (wrong in the gallery
  // and browser demo); preventScroll keeps the a11y behavior without
  // moving the viewport.
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    cancelRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      className="approval-card anim-arrival"
      role="region"
      aria-roledescription="approval card"
      aria-label={`Approval needed: ${approval.toolTitle}`}
    >
      <header className="approval-title">
        <Icon name="approval" size={16} />
        <span>Approval needed</span>
        <span className="badge" data-tone="warn">{capLabel}</span>
      </header>

      <p className="approval-facts" style={{ margin: 0 }}>
        <span>
          <b>{approval.summary}</b>
        </span>
      </p>

      <dl className="approval-facts" style={{ margin: 0 }}>
        <div>
          <dt className="sr-only">Where</dt>
          <dd style={{ margin: 0 }}>
            <b>Where:</b> {approval.target}
          </dd>
        </div>
        <div>
          <dt className="sr-only">Data involved</dt>
          <dd style={{ margin: 0 }}>
            <b>Data:</b> {approval.dataInvolved}
          </dd>
        </div>
        <div>
          <dt className="sr-only">Consequence</dt>
          <dd style={{ margin: 0 }}>
            <b>Effect:</b> {approval.consequence}
          </dd>
        </div>
      </dl>

      <div className="approval-actions">
        <button
          type="button"
          ref={cancelRef}
          className="btn ghost pressable"
          onClick={() => onDecide(approval.id, "reject")}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn pressable"
          onClick={() => onDecide(approval.id, "alwaysAllowCapability")}
          title={`Pre-approve ${capLabel.toLowerCase()} for this tool in the future`}
        >
          Always {capLabel.toLowerCase()}
        </button>
        <button
          type="button"
          className="btn approve pressable"
          onClick={() => onDecide(approval.id, "allowOnce")}
        >
          Allow once
        </button>
      </div>
    </section>
  );
}
