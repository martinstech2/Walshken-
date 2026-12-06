import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { deliverResend, renderWalshkenEmail, resendPayload, resendSettings, staffEmailOrigin } from "./resend";
import { resendWebhookSecret } from "./resend-settings";
import { all, audit, decryptSettings, digest, email, encryptSettings, fail, id, needsStaffMfa, now, one, requireSuper, run, str, throttle, type Actor, type Db } from "./server";

const invitationMs = 48 * 3_600_000;
// Resend retains provider idempotency keys for 24 hours. Stop ambiguous replays well before then.
const retryWindowMs = 23 * 3_600_000;
const batchSize = 50;
const leaseMs = 6 * 60_000;
const cooldownMs = 60_000;
const batchIntervalMs = 1_100;
const at = (time: number) => new Date(time).toISOString();

export const employeeOnboardingSendEnabled = () => process.env.VERCEL_ENV === "production"
  && process.env.NODE_ENV !== "test" && process.env.WALSHKEN_EMPLOYEE_ONBOARDING_SEND_ENABLED === "1";

type StaffRecipient = {
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  department: string | null;
  designation: string;
  role: string;
  status: string;
  employment_status: string;
  activated_at: string | null;
  has_credentials: boolean;
  email_approved: boolean;
  approved_email: string | null;
  verified_email: string | null;
  email_verified_at: string | null;
  hold_reason: string | null;
  delivery_id: string | null;
  delivery_email: string | null;
  invitation_id: string | null;
  invitation_consumed_at: string | null;
  invitation_expires_at: string | null;
  last_attempt_at: string | null;
  retry_after: string | null;
  retry_until: string | null;
  delivery_state: "Sending" | "Accepted" | "Failed" | null;
  receipt_state: "Delivered" | "Delayed" | "Bounced" | "Complained" | "Failed" | null;
  error_code: string | null;
  retry_payload: boolean;
};

function requireOnboardingAccess(actor: Actor) {
  requireSuper(actor);
  if (!actor.mfa_enabled || needsStaffMfa(actor)) {
    return fail(403, "Complete authenticator enrollment before managing invitations.");
  }
}

function provisionable(row: StaffRecipient) {
  return row.status === "Active" && row.employment_status !== "Ended" && !["super_admin", "guest"].includes(row.role);
}

function officialAddress(row: StaffRecipient) {
  const address = row.email?.trim().toLowerCase() ?? "";
  return address.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) ? address : null;
}

function approvedAddress(row: StaffRecipient) {
  const email = officialAddress(row);
  return row.email_approved && email === row.approved_email ? email : null;
}

const hasAccess = (row: StaffRecipient) => Boolean(row.activated_at || row.has_credentials);
const belongsToAddress = (row: StaffRecipient, address: string | null) => Boolean(address && row.delivery_email === address);
const dateMs = (value: string | null) => value ? Date.parse(value) : 0;
const activeInvite = (row: StaffRecipient, stamp: number) => row.invitation_id
  && !row.invitation_consumed_at && dateMs(row.invitation_expires_at) > stamp;

function canResend(row: StaffRecipient, stamp: number) {
  const address = approvedAddress(row);
  if (!provisionable(row) || hasAccess(row) || !address || !row.delivery_id) return false;
  if (!belongsToAddress(row, address)) return true;
  if (row.receipt_state === "Complained" || dateMs(row.retry_after) > stamp
    || dateMs(row.last_attempt_at) + cooldownMs > stamp) return false;
  if (row.retry_payload && dateMs(row.retry_until) <= stamp && activeInvite(row, stamp)) return false;
  return row.delivery_state !== "Sending" || dateMs(row.last_attempt_at) + leaseMs <= stamp;
}

async function recipients(db: Db, organization: string, target: string | null = null) {
  return all<StaffRecipient>(db, `SELECT e.id,e.name,e.email,e.login_username AS username,u.name AS department,
    e.title AS designation,e.role,e.status,e.employment_status,e.activated_at,
    EXISTS(SELECT 1 FROM credentials c WHERE c.employee_id=e.id) AS has_credentials,
    r.email_approved,r.approved_email,r.verified_email,r.email_verified_at,r.hold_reason,d.id AS delivery_id,d.to_email AS delivery_email,
    d.invitation_id,i.consumed_at AS invitation_consumed_at,i.expires_at AS invitation_expires_at,
    d.last_attempt_at,d.retry_after,d.retry_until,d.state AS delivery_state,receipt.state AS receipt_state,d.error_code,
    (d.encrypted_payload IS NOT NULL) AS retry_payload
    FROM staff_onboarding_roster r JOIN employees e ON e.id=r.employee_id AND e.org_id=r.org_id
    LEFT JOIN units u ON u.id=e.department_id AND u.org_id=e.org_id
    LEFT JOIN LATERAL (SELECT *
      FROM staff_onboarding_deliveries delivery
      WHERE delivery.org_id=r.org_id AND delivery.employee_id=r.employee_id
      ORDER BY delivery.created_at DESC,delivery.id DESC LIMIT 1) d ON true
    LEFT JOIN invitations i ON i.id=d.invitation_id AND i.employee_id=e.id
    LEFT JOIN walshken_email_receipts receipt ON receipt.receipt_id=d.provider_receipt
    WHERE r.org_id=? AND e.id=COALESCE(?,e.id)
    ORDER BY e.name,e.id`, organization, target);
}

function readyForFirstSend(row: StaffRecipient) {
  return provisionable(row) && !hasAccess(row) && Boolean(approvedAddress(row)) && !row.delivery_id;
}

async function savedSender(db: Db) {
  return resendSettings(db).catch(() => null);
}

export async function employeeOnboardingStatus(db: Db, actor: Actor) {
  requireOnboardingAccess(actor);
  const [roster, sender, webhookSecret, recentBatch] = await Promise.all([
    recipients(db, actor.org_id),
    savedSender(db),
    resendWebhookSecret(db).catch(() => null),
    one<{ id: string; started_at: string; finished_at: string | null; lease_expires_at: string;
      accepted_count: number; failed_count: number; interrupted: boolean }>(db, `SELECT id,started_at,finished_at,
      lease_expires_at,accepted_count,failed_count,interrupted FROM staff_onboarding_batches
      WHERE org_id=? ORDER BY started_at DESC,id DESC LIMIT 1`, actor.org_id),
  ]);
  const stamp = Date.now();
  const rows = roster.map(row => {
    const active = provisionable(row);
    const approved = approvedAddress(row);
    const stalled = row.delivery_state === "Sending" && dateMs(row.last_attempt_at) + leaseMs <= stamp;
    const deliveryStatus = active && hasAccess(row) && !row.delivery_id ? "Existing access"
      : !active || !approved ? "Held" : !belongsToAddress(row, approved)
      ? (row.delivery_id ? "Failed" : "Ready")
      : row.receipt_state ?? (stalled ? "Failed" : row.delivery_state) ?? "Ready";
    return {
      id: row.id, name: row.name, email: row.email, username: row.username, department: row.department,
      designation: row.designation, role: row.role,
      activationStatus: !active ? "Inactive" : hasAccess(row) ? "Activated" : "Pending",
      mailboxVerifiedAt: row.verified_email === officialAddress(row) ? row.email_verified_at : null,
      deliveryStatus,
      holdReason: !active ? "Account is not eligible for staff onboarding." : !officialAddress(row)
        ? "Official email is missing or invalid." : !approved ? row.hold_reason || "Review this official address before sending." : null,
      lastAttemptAt: row.last_attempt_at,
      lastError: stalled ? "Previous request was interrupted." : row.error_code,
      canApprove: active && !hasAccess(row) && Boolean(officialAddress(row)) && !approved,
      canResend: canResend(row, stamp),
    };
  });
  const batchRunning = Boolean(recentBatch && !recentBatch.finished_at && dateMs(recentBatch.lease_expires_at) > stamp);
  return {
    providerConnected: Boolean(sender),
    canSend: employeeOnboardingSendEnabled() && Boolean(sender && staffEmailOrigin()) && !batchRunning,
    awaitingTracking: !webhookSecret && !process.env.WALSHKEN_ONBOARDING_RESEND_WEBHOOK_SECRET,
    batchRunning,
    lastBatch: recentBatch ? {
      id: recentBatch.id, startedAt: recentBatch.started_at, finishedAt: recentBatch.finished_at,
      sent: recentBatch.accepted_count, failed: recentBatch.failed_count,
      interrupted: recentBatch.interrupted || (!batchRunning && !recentBatch.finished_at),
    } : null,
    rows,
    counts: {
      total: rows.length,
      ready: roster.filter(readyForFirstSend).length,
      accepted: rows.filter(row => row.deliveryStatus === "Accepted").length,
      delivered: rows.filter(row => row.deliveryStatus === "Delivered").length,
      failed: rows.filter(row => ["Failed", "Bounced", "Complained"].includes(row.deliveryStatus)).length,
      activated: rows.filter(row => row.activationStatus === "Activated").length,
      held: rows.filter(row => row.deliveryStatus === "Held").length,
    },
  };
}

async function lockedRecipient(db: Db, organization: string, employeeId: string) {
  const row = await one(db, `SELECT e.id FROM staff_onboarding_roster r JOIN employees e
    ON e.id=r.employee_id AND e.org_id=r.org_id WHERE r.org_id=? AND e.id=? FOR UPDATE OF e`, organization, employeeId);
  if (!row) return null;
  return (await recipients(db, organization, employeeId))[0] ?? null;
}

export async function approveEmployeeOnboardingAddress(db: Db, actor: Actor, employeeId: string, reviewedEmail: string) {
  requireOnboardingAccess(actor);
  await db.transaction(async tx => {
    const row = await lockedRecipient(tx, actor.org_id, employeeId);
    if (!row || !provisionable(row) || hasAccess(row)) return fail(404, "Pending imported employee unavailable.");
    const address = officialAddress(row);
    if (!address || address !== reviewedEmail) return fail(409, "Review the employee’s current official work email before approving.");
    if (approvedAddress(row)) return;
    await run(tx, `UPDATE staff_onboarding_roster SET email_approved=true,approved_email=?,hold_reason=NULL
      WHERE employee_id=? AND org_id=?`, address, row.id, actor.org_id);
    await audit(tx, actor, "Approved official email recipient for employee onboarding", "employee", row.id).run();
  });
  return { message: "Official work email approved." };
}

type Transport = typeof deliverResend;
type Sender = NonNullable<Awaited<ReturnType<typeof resendSettings>>>;
type Delivery = { id: string; payload: string };
type Job = "send-all" | "resend";

function invitationPayload(sender: Sender, row: StaffRecipient, address: string, origin: string, code: string) {
  const url = new URL("/staff/activate", origin);
  const claim = Buffer.from(JSON.stringify({ email: address, code }), "utf8").toString("base64url");
  url.hash = "claim=" + claim;
  const message = renderWalshkenEmail("Activate your Walshken staff account", [
    `Hello ${row.name},`,
    "Walshken has created your staff portal account. Open your personal link from your work inbox to confirm this address and choose your permanent password.",
    `Sign in with ${row.username || address} once you have created your password. Set up an authenticator if the portal asks.`,
  ], { label: "Activate Walshken access", url: url.href },
  "This one-use link expires in 48 hours. Keep it private and contact your Walshken administrator if you did not expect this invitation.");
  return JSON.stringify(resendPayload(sender.from, address, message));
}

async function prepareDelivery(db: Db, actor: Actor, batchId: string, selected: StaffRecipient, action: Job, sender: Sender, origin: string): Promise<Delivery | null> {
  return db.transaction(async tx => {
    const row = await lockedRecipient(tx, actor.org_id, selected.id);
    if (!row) return null;
    const address = approvedAddress(row);
    const stamp = Date.now();
    if (!address || address !== approvedAddress(selected)
      || (action === "send-all" ? !readyForFirstSend(row) : !canResend(row, stamp))) return null;
    if (row.delivery_id && row.retry_payload && belongsToAddress(row, address)
      && activeInvite(row, stamp) && dateMs(row.retry_until) > stamp) {
      const existing = await one<{ encrypted_payload: string }>(tx,
        "SELECT encrypted_payload FROM staff_onboarding_deliveries WHERE id=? AND org_id=?", row.delivery_id, actor.org_id);
      if (!existing?.encrypted_payload) return fail(409, "Refresh the invitation dashboard before retrying.");
      const clear = await decryptSettings("staff-onboarding/" + row.delivery_id, existing.encrypted_payload);
      await run(tx, `UPDATE staff_onboarding_deliveries SET batch_id=?,last_attempt_at=?,attempts=attempts+1,
        state='Sending',error_code=NULL WHERE id=? AND org_id=?`, batchId, at(stamp), row.delivery_id, actor.org_id);
      return { id: row.delivery_id, payload: clear.payload };
    }

    const deliveryId = id();
    const invitationId = id();
    const code = randomBytes(27).toString("base64url");
    const payload = invitationPayload(sender, row, address, origin, code);
    const encrypted = await encryptSettings("staff-onboarding/" + deliveryId, { payload });
    if (row.invitation_id && activeInvite(row, stamp)) {
      // Replace only a previously emailed onboarding link. Separate manual access codes are retained.
      await run(tx, "UPDATE invitations SET consumed_at=? WHERE id=? AND employee_id=? AND consumed_at IS NULL",
        at(stamp), row.invitation_id, row.id);
    }
    if (row.delivery_id && row.retry_payload) {
      await run(tx, "UPDATE staff_onboarding_deliveries SET encrypted_payload=NULL WHERE id=? AND org_id=?",
        row.delivery_id, actor.org_id);
    }
    await run(tx, "INSERT INTO invitations(id,employee_id,code_hash,expires_at) VALUES(?,?,?,?)",
      invitationId, row.id, await digest(code), at(stamp + invitationMs));
    await run(tx, `INSERT INTO staff_onboarding_deliveries(id,org_id,employee_id,batch_id,invitation_id,to_email,
      created_at,last_attempt_at,retry_after,retry_until,state,encrypted_payload)
      VALUES(?,?,?,?,?,?,?,?,?,?,'Sending',?)`, deliveryId, actor.org_id, row.id, batchId, invitationId, address,
      at(stamp), at(stamp), at(stamp), at(stamp + retryWindowMs), encrypted);
    return { id: deliveryId, payload };
  });
}

async function deliverInvitation(db: Db, actor: Actor, batchId: string, selected: StaffRecipient, action: Job, sender: Sender, origin: string, transport: Transport) {
  const delivery = await prepareDelivery(db, actor, batchId, selected, action, sender, origin);
  if (!delivery) return "skipped";
  const result = await transport(sender, delivery.payload, "staff-onboarding/" + delivery.id, 7_500);
  const keepPayload = !result.receipt && result.retryable;
  const confirmed = await run(db, `UPDATE staff_onboarding_deliveries
    SET state=?,error_code=?,provider_receipt=?,retry_after=?,encrypted_payload=CASE WHEN ? THEN encrypted_payload ELSE NULL END
    WHERE id=? AND org_id=? AND batch_id=? AND state='Sending'`,
    result.receipt ? "Accepted" : "Failed", result.error, result.receipt,
    at(Date.now() + Math.max(cooldownMs, Math.min(3_600_000, result.retryAfterMs))), keepPayload,
    delivery.id, actor.org_id, batchId);
  if (!confirmed.count) return fail(409, "The invitation job changed before the result was recorded.");
  return result.receipt ? "sent" : "failed";
}

async function startBatch(db: Db, actor: Actor, action: Job) {
  return db.transaction(async tx => {
    const stamp = now();
    await run(tx, `UPDATE staff_onboarding_batches SET finished_at=?,interrupted=true
      WHERE org_id=? AND finished_at IS NULL AND lease_expires_at<=?`, stamp, actor.org_id, stamp);
    const job = await one<{ id: string }>(tx, `INSERT INTO staff_onboarding_batches(id,org_id,approved_by,action,lease_expires_at)
      VALUES(?,?,?,?,?) ON CONFLICT (org_id) WHERE finished_at IS NULL DO NOTHING RETURNING id`,
      id(), actor.org_id, actor.id, action, at(Date.now() + leaseMs));
    if (!job) return fail(409, "An invitation job is already running.");
    await audit(tx, actor, action === "send-all" ? "Approved bulk employee onboarding email" : "Approved employee onboarding email resend",
      "staff onboarding batch", job.id).run();
    return job.id;
  });
}

export async function sendEmployeeOnboarding(db: Db, actor: Actor, data: Record<string, unknown>, transport: Transport = deliverResend) {
  requireOnboardingAccess(actor);
  if (!employeeOnboardingSendEnabled() && !(process.env.NODE_ENV === "test" && transport !== deliverResend)) {
    return fail(409, "Employee invitation email is disabled on this deployment.");
  }
  if (data.confirmed !== true) return fail(400, "Confirm this invitation send before continuing.");
  if (data.action !== "send-all" && data.action !== "resend") return fail(400, "Choose an invitation action.");
  const action = data.action;
  const target = action === "resend" ? str(data.employeeId, "employee", 80) : null;
  const reviewedEmail = target ? email(data.recipientEmail) : null;
  await throttle(db, "staff-onboarding:" + actor.id, 12, 5 * 60_000);
  const sender = await savedSender(db);
  const origin = staffEmailOrigin();
  if (!sender || !origin) return fail(409, "Connect a verified Resend sender and staff portal URL before sending.");
  await encryptSettings("staff-onboarding-readiness", {});
  const list = await recipients(db, actor.org_id, target);
  const eligible = action === "send-all" ? list.filter(readyForFirstSend)
    : list.filter(row => approvedAddress(row) === reviewedEmail && canResend(row, Date.now()));
  if (target && !eligible.length) return fail(409, "This employee is not ready for another invitation.");
  const batch = eligible.slice(0, batchSize);
  if (!batch.length) return { sent: 0, failed: 0, skipped: 0, remaining: 0, message: "No new invitations are ready to send." };
  const batchId = await startBatch(db, actor, action);
  const summary = { sent: 0, failed: 0, skipped: 0 };
  let completed = false;
  try {
    for (let offset = 0; offset < batch.length; offset += 2) {
      const startedAt = Date.now();
      const results = await Promise.allSettled(batch.slice(offset, offset + 2)
        .map(row => deliverInvitation(db, actor, batchId, row, action, sender, origin, transport)));
      for (const result of results) {
        if (result.status === "fulfilled") summary[result.value]++;
        else summary.failed++;
      }
      if (offset + 2 < batch.length && process.env.NODE_ENV !== "test") {
        await wait(Math.max(0, batchIntervalMs - (Date.now() - startedAt)));
      }
    }
    completed = true;
  } finally {
    await run(db, `UPDATE staff_onboarding_batches SET finished_at=?,accepted_count=?,failed_count=?,interrupted=?
      WHERE id=? AND org_id=? AND finished_at IS NULL`, now(), summary.sent, summary.failed, !completed, batchId, actor.org_id);
  }
  const remaining = Math.max(0, eligible.length - batch.length);
  return { ...summary, remaining, message: `Resend accepted ${summary.sent}. Failed ${summary.failed}. Skipped ${summary.skipped}.` };
}
