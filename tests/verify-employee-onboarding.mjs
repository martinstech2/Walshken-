import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST as workspacePost } from "../app/api/workspace/[...parts]/route.ts";
import { GET as onboardingRoute } from "../app/api/workspace/employee-onboarding/route.ts";
import { POST as resendWebhook } from "../app/api/client-email/resend/route.ts";
import { workspaceDatabase } from "../lib/walshken/database.ts";
import { approveEmployeeOnboardingAddress, employeeOnboardingStatus, sendEmployeeOnboarding } from "../lib/walshken/employee-onboarding.ts";
import { digest, encryptSettings } from "../lib/walshken/server.ts";

assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.DATABASE_URL, undefined, "Onboarding tests run against an isolated database");
const sandbox = mkdtempSync(join(tmpdir(), "walshken-onboarding-test-"));
mkdirSync(join(sandbox, "supabase", "migrations"), { recursive: true });
symlinkSync(join(process.cwd(), "drizzle"), join(sandbox, "drizzle"), "dir");
for (const migration of [
  "20261127090000_client_identity.sql",
  "20261128105000_client_preferences_and_mfa.sql",
  "20261201000050_communication_email_delivery.sql",
  "20261201110000_custom_staff_roles.sql",
  "20261201110500_staff_username_identity.sql",
  "20261201110501_staff_username_identifier_required.sql",
  "20261206090000_staff_employee_onboarding.sql",
]) copyFileSync(join("supabase", "migrations", migration), join(sandbox, "supabase", "migrations", migration));
process.chdir(sandbox);
process.on("exit", () => rmSync(sandbox, { recursive: true, force: true }));
const site = "https://onboarding.walshken.test";
const signingKey = randomBytes(32);
Object.assign(process.env, {
  WALSHKEN_INTEGRATION_KEY_V2: randomBytes(32).toString("base64"),
  WALSHKEN_STAFF_IDENTITY_ENABLED: "1",
  WALSHKEN_STAFF_EMAIL_ORIGIN: site,
  WALSHKEN_CLIENT_PORTAL_ENABLED: "1",
  WALSHKEN_EMPLOYEE_ONBOARDING_SEND_ENABLED: "1",
  VERCEL_ENV: "production",
});
const db = workspaceDatabase();
assert.ok(db);
const query = (sql, ...args) => db.prepare(sql, args);

await query("INSERT INTO organizations(id,name,time_zone) VALUES('walshken','Walshken','UTC')").run();
await query("INSERT INTO units (id,org_id,kind,name) VALUES('ops','walshken','Department','Operations')").run();
const actor = { id: "test-super", org_id: "walshken", role: "super_admin", mfa_enabled: 1 };
const addStaff = (id, name, email, role) => query(`INSERT INTO employees
  (id,org_id,employee_no,name,email,login_username,role,title,department_id)
  VALUES (?,'walshken',?,?,?,?,?,'Analyst','ops')`, id, id, name, email, id, role).run();
await addStaff(actor.id, "QA Super Admin", "admin@example.test", actor.role);
await addStaff("employee-one", "One Employee", "one@example.test", "employee");
await addStaff("employee-two", "Two Employee", "two@example.test", "employee");
await addStaff("employee-held", "Held Employee", "held@example.test", "employee");
await addStaff("employee-existing", "Existing Staff", "existing@example.test", "employee");
await query("INSERT INTO credentials(employee_id,password_hash) VALUES ('employee-existing','test-only-existing')").run();
await query(`INSERT INTO staff_onboarding_roster(employee_id,org_id,email_approved,approved_email,hold_reason) VALUES
 ('employee-one','walshken',true,'one@example.test',NULL),('employee-two','walshken',true,'two@example.test',NULL),
 ('employee-held','walshken',false,NULL,'Mailbox owner needs review'),('employee-existing','walshken',true,'existing@example.test',NULL)`).run();
await query("INSERT INTO integrations(id,configuration,enabled) VALUES('resend',?,1)", await encryptSettings("resend", {
  apiKey: "re_00000000000000000000", from: "staff@example.test", webhookSecret: "whsec_" + signingKey.toString("base64"),
})).run();

const manualCode = randomBytes(27).toString("base64url");
await query("INSERT INTO invitations(id,employee_id,code_hash,expires_at) VALUES('manual-invite','employee-one',?,?)",
  await digest(manualCode), new Date(Date.now() + 60_000 * 60).toISOString()).run();

const sent = [];
let replayReady = false;
const fake = async (_settings, payload, key) => {
  const message = JSON.parse(payload);
  sent.push({ payload, message, key });
  return message.to[0] === "two@example.test" && !replayReady
    ? { receipt: null, error: "transport_unavailable", retryable: true, retryAfterMs: 0 }
    : { receipt: "fixture-" + message.to[0].split("@")[0], error: null, retryable: false, retryAfterMs: 0 };
};
const lookup = async () => new Map((await employeeOnboardingStatus(db, actor)).rows.map(row => [row.id, row]));

assert.equal((await onboardingRoute(new Request(site + "/api/workspace/employee-onboarding"))).status, 401);
await assert.rejects(() => employeeOnboardingStatus(db, { ...actor, role: "admin" }), { status: 403 });
await assert.rejects(() => employeeOnboardingStatus(db, { ...actor, mfa_enabled: 0 }), { status: 403 });
await assert.rejects(() => sendEmployeeOnboarding(db, actor, { action: "send-all", confirmed: true }), { status: 409 });
await assert.rejects(() => sendEmployeeOnboarding(db, actor, { action: "send-all" }, fake), { status: 400 });
assert.equal(sent.length, 0);

const { counts, canSend } = await employeeOnboardingStatus(db, actor);
assert.equal(canSend, false, "A test runner cannot use the real transport");
assert.deepEqual(counts, { total: 4, ready: 2, accepted: 0, delivered: 0, failed: 0, activated: 1, held: 1 });

const [job, duplicateJob] = await Promise.allSettled([
  sendEmployeeOnboarding(db, actor, { action: "send-all", confirmed: true }, fake),
  sendEmployeeOnboarding(db, actor, { action: "send-all", confirmed: true }, fake),
]);
const successful = [job, duplicateJob].filter(result => result.status === "fulfilled").map(result => result.value);
assert.equal(successful.reduce((total, result) => total + result.sent, 0), 1);
assert.equal(successful.reduce((total, result) => total + result.failed, 0), 1);
assert.equal(sent.length, 2);
const firstAttempt = sent.find(entry => entry.message.to[0] === "two@example.test");
assert.match(sent[0].message.html, /Activate your Walshken staff account/);
const firstLink = sent.find(entry => entry.message.to[0] === "one@example.test").message.text.match(/https:\/\/[^\s]+/)[0];
const parsed = new URL(firstLink);
assert.equal(parsed.pathname, "/staff/activate");
assert.equal(parsed.search, "");
const claim = JSON.parse(Buffer.from(new URLSearchParams(parsed.hash.slice(1)).get("claim"), "base64url").toString());
assert.equal(claim.email, "one@example.test");
assert.match(claim.code, /^[A-Za-z0-9_-]{36}$/);
assert.equal((await query("SELECT consumed_at FROM invitations WHERE id='manual-invite'").first()).consumed_at, null);
assert.equal((await lookup()).get("employee-two").deliveryStatus, "Failed");
assert.equal((await lookup()).get("employee-one").deliveryStatus, "Accepted");

await query(`UPDATE staff_onboarding_deliveries SET last_attempt_at=now()-interval '2 minutes',retry_after=now()
  WHERE employee_id='employee-two'`).run();
replayReady = true;
const retry = await sendEmployeeOnboarding(db, actor, {
  action: "resend", employeeId: "employee-two", recipientEmail: "two@example.test", confirmed: true,
}, fake);
assert.equal(retry.sent, 1);
assert.equal(sent.at(-1).key, firstAttempt.key, "Ambiguous delivery failures reuse the provider idempotency key");
assert.equal(sent.at(-1).payload, firstAttempt.payload, "The retried provider request is byte-for-byte identical");
assert.deepEqual(await query(`SELECT attempts,(encrypted_payload IS NULL) AS erased
  FROM staff_onboarding_deliveries WHERE employee_id='employee-two'`).first(), { attempts: 2, erased: true });
assert.equal((await sendEmployeeOnboarding(db, actor, { action: "send-all", confirmed: true }, fake)).sent, 0);

const event = JSON.stringify({ type: "email.delivered", created_at: new Date().toISOString(), data: { email_id: "fixture-one" } });
const stamp = String(Math.floor(Date.now() / 1_000)), receiptEvent = randomUUID();
const signature = createHmac("sha256", signingKey).update(receiptEvent + "." + stamp + "." + event).digest("base64");
const callback = sig => resendWebhook(new Request(site + "/api/client-email/resend", {
  method: "POST", body: event,
  headers: { "svix-id": receiptEvent, "svix-timestamp": stamp, "svix-signature": "v1," + sig },
}));
assert.equal((await callback("invalid")).status, 401);
assert.equal((await callback(signature)).status, 200);
assert.equal((await callback(signature)).status, 200);
assert.equal((await lookup()).get("employee-one").deliveryStatus, "Delivered");

const password = randomBytes(18).toString("base64url");
const access = (action, body) => workspacePost(new Request(site + "/api/workspace/session/" + action, {
  method: "POST", headers: { origin: site, "content-type": "application/json" }, body: JSON.stringify(body),
}), { params: Promise.resolve({ parts: ["session", action] }) });
assert.equal((await access("activate", { email: claim.email, code: manualCode, password, onboardingActivation: true })).status, 409);
assert.equal((await query("SELECT consumed_at FROM invitations WHERE id='manual-invite'").first()).consumed_at, null);
await query("UPDATE employees SET email='reassigned@example.test' WHERE id='employee-one'").run();
assert.equal((await access("activate", { email: "reassigned@example.test", code: claim.code, password, onboardingActivation: true })).status, 409);
await query("UPDATE employees SET email='one@example.test' WHERE id='employee-one'").run();
assert.equal((await access("activate", { email: claim.email, code: claim.code, password, onboardingActivation: true })).status, 200);
assert.equal((await access("activate", { email: claim.email, code: manualCode, password })).status, 403);
assert.equal((await access("login", { identifier: "employee-one", password })).status, 200);
assert.equal((await lookup()).get("employee-one").activationStatus, "Activated");
assert.ok((await lookup()).get("employee-one").mailboxVerifiedAt);
await assert.rejects(() => sendEmployeeOnboarding(db, actor, {
  action: "resend", employeeId: "employee-one", recipientEmail: "one@example.test", confirmed: true,
}, fake), { status: 409 });

const otherManualCode = randomBytes(27).toString("base64url");
await query("INSERT INTO invitations(id,employee_id,code_hash,expires_at) VALUES('manual-two','employee-two',?,?)",
  await digest(otherManualCode), new Date(Date.now() + 60_000 * 60).toISOString()).run();
assert.equal((await access("activate", { email: "two@example.test", code: otherManualCode, password })).status, 200);
assert.equal((await lookup()).get("employee-two").mailboxVerifiedAt, null, "An administrator-issued manual code does not verify mailbox ownership");

await assert.rejects(() => approveEmployeeOnboardingAddress(db, actor, "employee-held", "stale@example.test"), { status: 409 });
await approveEmployeeOnboardingAddress(db, actor, "employee-held", "held@example.test");
assert.equal((await lookup()).get("employee-held").deliveryStatus, "Ready");
await query("UPDATE employees SET email='new@example.test' WHERE id='employee-held'").run();
assert.equal((await lookup()).get("employee-held").deliveryStatus, "Held", "Approval follows the reviewed address, not just the employee ID");
assert.equal(sent.length, 3);
console.log("PASS staff onboarding scopes, approved sends, duplicate prevention, signed delivery, idempotent retry and live auth-path semantics");
