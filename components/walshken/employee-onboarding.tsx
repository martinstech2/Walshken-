"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { roleNames, type Role } from "@/lib/walshken/catalog";
import { Icon } from "./brand";
import { api, dateText, Empty, Panel, Table, value, type RecordRow } from "./ui";
import styles from "./employee-onboarding.module.css";

type Row = {
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  department: string | null;
  designation: string | null;
  role: string;
  activationStatus: string;
  mailboxVerifiedAt?: string | null;
  deliveryStatus: string;
  lastError: string | null;
  lastAttemptAt: string | null;
  canResend: boolean;
  canApprove: boolean;
  holdReason?: string | null;
};
type Counts = { total: number; ready: number; accepted: number; delivered: number; failed: number; activated: number; held: number };
type Batch = { startedAt: string; finishedAt: string | null; sent: number; failed: number; interrupted: boolean };
type Onboarding = {
  canSend: boolean;
  providerConnected: boolean;
  awaitingTracking: boolean;
  batchRunning: boolean;
  lastBatch: Batch | null;
  rows: Row[];
  counts: Counts;
};
type Approval = { kind: "send-all" } | { kind: "resend" | "approve-recipient"; employee: Row };
type Result = { message?: string; sent: number; failed: number; skipped: number; remaining: number };

const endpoint = "employee-onboarding";
const summaries: Array<[keyof Counts, string]> = [
  ["total", "Onboarding roster"], ["ready", "Ready to invite"], ["accepted", "Accepted by Resend"],
  ["delivered", "Delivered"], ["activated", "Activated"], ["failed", "Delivery problems"], ["held", "On hold"],
];

function Badge({ children }: { children: ReactNode }) {
  const label = String(children ?? "");
  const tone = /fail|bounc|complain|block/i.test(label) ? " bad"
    : /^(delivered|verified|activated|complete)$/i.test(label) ? " good"
    : /hold|pending|queue|sending|accepted|delay|await|progress/i.test(label) ? " warn" : "";
  return <span className={`status-tag${tone}`}>{label || "—"}</span>;
}

function OnboardingDashboard({ timeZone }: { timeZone?: string }) {
  const [data, setData] = useState<Onboarding | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [delivery, setDelivery] = useState("");
  const [approval, setApproval] = useState<Approval | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const pending = useRef(false);
  const latestRead = useRef<AbortController | null>(null);
  const confirmation = useRef<HTMLElement>(null);

  async function load() {
    latestRead.current?.abort();
    const request = new AbortController();
    latestRead.current = request;
    setLoading(true);
    try {
      const result = await api(endpoint, undefined, request.signal) as Onboarding;
      if (!request.signal.aborted) setData(result);
    } catch (problem) {
      if (!request.signal.aborted) setError(problem instanceof Error ? problem.message : "The onboarding status is unavailable.");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    return () => latestRead.current?.abort();
  }, []);
  useEffect(() => { if (approval) confirmation.current?.focus(); }, [approval]);

  async function send() {
    if (!approval || pending.current || (approval.kind === "approve-recipient" ? !approval.employee.canApprove : !data?.canSend)) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    const request = approval.kind === "send-all"
      ? { action: approval.kind, confirmed: true }
      : { action: approval.kind, employeeId: approval.employee.id, recipientEmail: approval.employee.email, confirmed: true };
    setApproval(null);
    try {
      const result = await api(endpoint, request) as Result;
      const summary = result.message ?? (approval.kind === "approve-recipient"
        ? "Recipient approved for the next invitation send."
        : `${result.sent} accepted by Resend, ${result.failed} failed and ${result.skipped} skipped.`);
      setStatus(result.remaining > 0 ? `${summary} ${result.remaining} still ready for review.` : summary);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The invitation request could not be completed.");
    } finally {
      await load();
      pending.current = false;
      setBusy(false);
    }
  }

  const search = query.trim().toLowerCase();
  const options = Array.from(new Set(data?.rows.map(row => row.deliveryStatus) ?? [])).sort();
  const rows = data?.rows.filter(row =>
    (!delivery || row.deliveryStatus === delivery) && (!search
      || [row.name, row.email, row.username, row.department, row.designation].some(item => item?.toLowerCase().includes(search)))) ?? [];
  const displayRows: RecordRow[] = rows.map(({ canResend, canApprove, holdReason, mailboxVerifiedAt, ...row }) =>
    ({ ...row, holdReason: holdReason ?? null, mailboxVerifiedAt: mailboxVerifiedAt ?? null }));
  const selected = approval && approval.kind !== "send-all" ? approval.employee : null;
  const review = approval?.kind === "approve-recipient";

  return <div className={styles.dashboard} aria-busy={busy || loading || undefined}>
    <div className={styles.toolbar}>
      <button type="button" className="btn btn-blue btn-small" disabled={busy || loading || !data?.canSend || !data.counts.ready}
        onClick={() => setApproval({ kind: "send-all" })}><Icon name="mail" size={17}/>Send All Employee Invitations</button>
      <button type="button" className="btn btn-outline btn-small" disabled={busy || loading}
        onClick={() => { setError(""); void load(); }}>{loading ? "Checking…" : "Refresh status"}</button>
      {data && <Badge>{data.providerConnected ? "Resend connected" : "Resend setup pending"}</Badge>}
    </div>
    {data && !data.canSend && !data.batchRunning && <p className="form-note">{data.providerConnected
      ? "Invitation sending is unavailable in this environment."
      : "Connect a verified sender in Integrations before approving invitations."}</p>}
    {data?.providerConnected && data.awaitingTracking && <p className="form-note">Register the employee onboarding webhook for delivered and failed email updates.</p>}
    {approval && <section ref={confirmation} tabIndex={-1} className={styles.confirmation} aria-labelledby="onboarding-confirm-title">
      <h3 id="onboarding-confirm-title">{selected ? review ? `Approve ${selected.name} as a recipient?` : `Resend to ${selected.name}?` : "Approve this bulk invitation send?"}</h3>
      <p>{selected ? review
        ? `Confirm that ${selected.email ?? "the work email address"} belongs to this employee. Approval makes them eligible for a future send.`
        : `Send a secure activation link to ${selected.email ?? "the work email address"}.`
        : `Send individualized activation links to ${data?.counts.ready ?? 0} ready employees. This send includes eligible recipients awaiting their first invitation.`}</p>
      <div className="row-actions">
        <button type="button" className="btn btn-blue btn-small" onClick={() => void send()} disabled={busy}>{selected ? review ? "Confirm work email" : "Approve resend" : "Approve and send invitations"}</button>
        <button type="button" className="btn btn-outline btn-small" onClick={() => setApproval(null)}>Cancel</button>
      </div>
    </section>}
    {busy && <p role="status" className="form-note">Processing approved invitations…</p>}
    {status && <p role="status" className="form-success"><Icon name="success" size={16}/>{status}</p>}
    {error && <p role="alert" className="form-error"><Icon name="alert" size={16}/>{error}</p>}
    {data && <>
      <dl className={styles.summary}>{summaries.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{data.counts[key]}</dd></div>)}</dl>
      {data.lastBatch && <p className="form-note">
        {data.batchRunning ? "An approved invitation batch is processing."
          : data.lastBatch.interrupted ? "The last approved invitation batch was interrupted."
          : `Last batch completed ${dateText(data.lastBatch.finishedAt, true, timeZone)} with ${data.lastBatch.sent} accepted and ${data.lastBatch.failed} failed.`}
        {(data.batchRunning || data.lastBatch.interrupted) && ` Started ${dateText(data.lastBatch.startedAt, true, timeZone)}.`}
      </p>}
      {data.rows.length > 0 && <div className={`table-filter ${styles.filters}`}>
        <label>Find in roster<input type="search" value={query} maxLength={100} onChange={event => setQuery(event.target.value)}/></label>
        <label>Delivery status<select value={delivery} onChange={event => setDelivery(event.target.value)}>
          <option value="">All statuses</option>
          {options.map(option => <option key={option}>{option}</option>)}
        </select></label>
        <span role="status">{rows.length} of {data.rows.length} employees</span>
      </div>}
      {data.rows.length > 0
        ? <Table rows={displayRows} empty="No employees match these filters" columns={[
          { key: "name", title: "Employee", render: row => <span className={styles.employee}><strong>{row.name}</strong><small>{row.email ?? "Work email missing"}</small><small>{row.username}</small></span> },
          { key: "department", title: "Assignment", render: row => <span className={styles.employee}><strong>{row.department || "Unassigned"}</strong><small>{row.designation || "Designation pending"}</small></span> },
          { key: "role", title: "System role", render: row => roleNames[value(row, "role") as Role] ?? row.role },
          { key: "activationStatus", title: "Activation", render: row => <span className={styles.employee}>
            <Badge>{row.activationStatus}</Badge>
            {row.mailboxVerifiedAt && <small>Work email verified {dateText(row.mailboxVerifiedAt, true, timeZone)}</small>}
          </span> },
          { key: "deliveryStatus", title: "Invitation", render: row => <span className={styles.employee}><Badge>{row.deliveryStatus}</Badge>
            {row.lastAttemptAt && <small>{dateText(row.lastAttemptAt, true, timeZone)}</small>}
            {row.holdReason && <small>{row.holdReason}</small>}
            {row.lastError && <small>{row.lastError}</small>}</span> },
        ]} actions={row => {
          const employee = rows.find(item => item.id === row.id);
          if (employee?.canApprove) return <button type="button" className="btn btn-outline btn-small" disabled={busy || loading}
            aria-label={`Approve ${employee.name} as an invitation recipient`} onClick={() => setApproval({ kind: "approve-recipient", employee })}>Approve recipient</button>;
          return employee?.canResend ? <button type="button" className="btn btn-outline btn-small" disabled={!data.canSend || busy || loading}
            aria-label={`Resend invitation to ${employee.name}`} onClick={() => setApproval({ kind: "resend", employee })}>Resend invitation</button> : null;
        }}/>
        : <Empty title="No employees in the onboarding roster" body="Imported employees appear here for review before invitations are sent." icon="users"/>}
    </>}
  </div>;
}

export function EmployeeOnboarding({ timeZone }: { timeZone?: string }) {
  const [opened, setOpened] = useState(false);
  return <Panel title="Employee onboarding" note="Review the imported roster and track each employee’s invitation and activation.">
    <details className="disclosure" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
      <summary><Icon name="mail" size={17}/>Invitation dashboard</summary>
      <div>{opened && <OnboardingDashboard timeZone={timeZone}/>}</div>
    </details>
  </Panel>;
}
