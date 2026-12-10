import {recordSignInFailure} from "./staff-oversight";
import {AppError} from "./server";
import { timingSafeEqual } from "node:crypto";
import { verifyStaffMfa } from "./staff-mfa";
import { passwordHash, passwordMatches } from "./passwords";
import { divisions, homepage } from "./catalog";
import { type Actor, type Db, audit, database, digest, email, expiredSession, fail, id, issueSession, json, notify, now, one, orgId, run, stmt, str, throttle } from "./server";
import { loginUsernamePattern, staffIdentityEnabled, staffMfaChallengeApplies } from "./staff-identity-policy";

type StaffCredential = Actor & { password_hash: string; temporary_password_expires_at?: string | null };

function staffIdentifier(value: unknown, identity: boolean) {
  const input = str(value, "work email or username", 254).toLowerCase();
  if (!identity || input.includes("@")) return { input: email(input), username: false };
  if (!loginUsernamePattern.test(input)) return fail(400, "Enter a valid work email or username.");
  return { input, username: true };
}

async function rosterPasswordAccount(db:Db,employeeId:string){
  const table=await one<{present:string|null}>(db,"SELECT to_regclass('staff_onboarding_roster')::text AS present");
  if(!table?.present)return false;
  const row=await one<{role:string}>(db,"SELECT e.role FROM employees e JOIN staff_onboarding_roster r ON r.employee_id=e.id AND r.org_id=e.org_id WHERE e.id=? AND e.org_id=?",employeeId,orgId);
  return Boolean(row&&["employee","admin"].includes(row.role));
}
function assertNewPasswordPolicy(password:string,shortRosterPassword:boolean){
  if(shortRosterPassword){if(!/^[A-Za-z0-9]{6}$/.test(password))return fail(400,"Use exactly 6 alphanumeric characters for this roster account.");}
  else if(password.length<12||password.length>160)return fail(400,"Use a password between 12 and 160 characters for this protected account.");
}
function newStaffPassword(current:string,data:Record<string,unknown>,shortRosterPassword:boolean){
  const {newPassword,confirmPassword}=data;
  if(typeof newPassword!=="string")return fail(400,"Enter a valid new password.");
  assertNewPasswordPolicy(newPassword,shortRosterPassword);
  if(newPassword!==confirmPassword)return fail(400,"The new passwords must match.");
  if(newPassword===current)return fail(400,"Choose a different password.");
  return newPassword;
}

async function codeMatches(input: string, expected: string) {
  const [a,b] = await Promise.all([digest(input),digest(expected)]);
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
export const setupAllowed = () => Boolean(process.env.WALSHKEN_ADMIN_EMAIL && (process.env.WALSHKEN_SETUP_CODE?.length ?? 0) >= 24);

export async function login(request: Request, action: string, data: Record<string, unknown>, db: Db = database()) {
  const identity = staffIdentityEnabled();
  const { input: mailbox, username } = staffIdentifier(data.identifier ?? data.email, identity && action !== "bootstrap");
  const identifierColumn = username ? "login_username" : "email";
  const invalidPassword = identity ? "Username, email or password is incorrect." : "Email or password is incorrect.";
  const invalidRecovery = identity ? "Sign-in name or recovery code is incorrect." : "Email or recovery code is incorrect.";
  const password = data.password;
  if (typeof password !== "string" || !password || password.length > 160) return fail(400,"Enter a valid password.");
  const ip = request.headers.get("x-vercel-forwarded-for") ?? "local";
  const accountThrottle = identity ? `staff-identifier:${await digest(mailbox)}` : `login-email:${mailbox}`;
  if (action === "login" || (identity && action === "first-password")) {
    let employeeId: string | undefined;
    try {
      await throttle(db, `login-ip:${ip}`, 240, 300_000);
      await throttle(db, accountThrottle, 6, 300_000);
      const itEnabled = process.env.WALSHKEN_IT_SUPER_ADMIN_ENABLED === "1";
      const actor = await one<StaffCredential>(db, `SELECT e.*,c.password_hash,to_jsonb(c)->>'temporary_password_expires_at' AS temporary_password_expires_at,
        ${itEnabled ? "EXISTS (SELECT 1 FROM staff_it_super_admin_members it WHERE it.org_id=e.org_id AND it.employee_id=e.id AND it.role_key='IT_SUPER_ADMIN' AND it.active)" : "FALSE"} AS it_super_admin
        FROM employees e JOIN credentials c ON c.employee_id=e.id WHERE e.org_id=? AND e.${identifierColumn}=?`, orgId, mailbox);
      employeeId = actor?.id;
      if (identity && actor) await throttle(db, `staff-credential:${actor.id}`, 10, 300_000);
      if (!await passwordMatches(password, actor?.password_hash) || !actor || actor.status !== "Active" || actor.employment_status === "Ended") return fail(401,invalidPassword);
      if (action === "first-password") return await replaceTemporaryPassword(db, actor, password, data);
      if (actor.temporary_password_expires_at) {
        if (!identity) return fail(401,"Ask your administrator to reset your staff access.");
        if (actor.temporary_password_expires_at <= now()) return fail(401, "This temporary password expired. Ask your administrator to issue a new one.");
        return json({passwordChangeRequired:true,passwordPolicy:await rosterPasswordAccount(db,actor.id)?"six-alphanumeric":"standard"},428);
      }
      if (identity && staffMfaChallengeApplies(actor) && (typeof data.mfaCode !== "string" || !data.mfaCode.trim()) &&
        await one(db,"SELECT employee_id FROM staff_mfa WHERE employee_id=? AND confirmed_at IS NOT NULL",actor.id)) {
        return json({ authenticatorRequired: true }, 428);
      }
      return await issueSession(request,db,actor,actor.password_hash,tx=>verifyStaffMfa(tx,actor.id,data.mfaCode));
    } catch (error) {
      if (error instanceof AppError) await recordSignInFailure(db,mailbox,error.status,employeeId,username);
      throw error;
    }
  }
  await throttle(db, `login-ip:${ip}`, 240, 300_000);
  await throttle(db, accountThrottle, 6, 300_000);

  if(action==="bootstrap"&&password.length<12)return fail(400,"Use a password with at least 12 characters.");
  const code = str(data.code, "setup code", 180);
  if (action === "bootstrap") {
    if (!setupAllowed() || mailbox !== process.env.WALSHKEN_ADMIN_EMAIL?.trim().toLowerCase() || !await codeMatches(code, process.env.WALSHKEN_SETUP_CODE!)) {
      return fail(403, "The workspace setup details are incorrect.");
    }
    const employee = id();
    const name = str(data.name, "full name", 100);
    const hash = await passwordHash(password);
    await db.batch([
      stmt(db, "INSERT INTO organizations (id,name,time_zone) VALUES (?,?,?) ON CONFLICT DO NOTHING", orgId, "Walshken", "UTC"),
      stmt(db, "SELECT id FROM organizations WHERE id=? FOR UPDATE", orgId),
      stmt(db, `INSERT INTO employees (id,org_id,employee_no,name,email,role,title,activated_at,country,jurisdiction,time_zone)
        SELECT ?,?,?,?,?,'super_admin','Workspace administrator',?,'ZZ','','UTC' WHERE NOT EXISTS (SELECT 1 FROM employees)`,
        employee, orgId, "WK-001", name, mailbox, now()),
      stmt(db, "INSERT INTO credentials (employee_id,password_hash) SELECT id,? FROM employees WHERE id=?", hash, employee),
      stmt(db, "INSERT INTO site_content (id,title,description,about) VALUES ('home',?,?,?) ON CONFLICT DO NOTHING", homepage.title, homepage.description, homepage.about),
      ...divisions.map((entry, index) => stmt(db, "INSERT INTO services (id,name,description,icon,sort) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING", entry.id, entry.name, entry.description, entry.icon, index + 1)),
      stmt(db, "INSERT INTO audit (id,org_id,actor_id,action,entity,target_id) SELECT ?,org_id,id,'Workspace initialized','organization',org_id FROM employees WHERE id=?", id(), employee),
    ]);
    const actor = await one<Actor>(db, "SELECT * FROM employees WHERE id=?", employee);
    if (!actor) return fail(409, "The workspace is already initialized.");
    return issueSession(request, db, actor, hash);
  }

  if (action === "recover") {
    const normalized = code.toLowerCase();
    if (!/^[a-f0-9]{24}$/.test(normalized)) return fail(400,"Enter an unused recovery code.");
    const prior = await one<Actor>(db,`SELECT * FROM employees WHERE org_id=? AND ${identifierColumn}=? AND status='Active' AND employment_status<>'Ended'`,orgId,mailbox);
    if (!prior) return fail(403,invalidRecovery);
    if (identity) await throttle(db, `staff-credential:${prior.id}`, 10, 300_000);
    assertNewPasswordPolicy(password,await rosterPasswordAccount(db,prior.id));
    const hash = await passwordHash(password);
    const at = now();
    await db.transaction(async (tx) => {
      const existing=await one<{pending:string|null}>(tx,"SELECT to_jsonb(c)->>'temporary_password_expires_at' AS pending FROM credentials c WHERE c.employee_id=? FOR UPDATE",prior.id);
      const active = await one(tx,`SELECT id FROM employees WHERE id=? AND ${identifierColumn}=? AND status='Active' AND employment_status<>'Ended' FOR UPDATE`,prior.id,mailbox);
      if (!active) return fail(403,invalidRecovery);
      const used = await run(tx,"DELETE FROM staff_recovery_codes WHERE employee_id=? AND code_hash=?",prior.id,await digest(normalized));
      if (used.count!==1) return fail(403,invalidRecovery);
      await run(tx,`UPDATE credentials SET password_hash=?,updated_at=?${identity || existing?.pending ? ",temporary_password_expires_at=NULL" : ""} WHERE employee_id=?`,hash,at,prior.id);
      await run(tx,"UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL",at,prior.id);
      await run(tx,"UPDATE invitations SET consumed_at=? WHERE employee_id=? AND consumed_at IS NULL",at,prior.id);
      await audit(tx,prior,"Password reset with recovery code","identity",prior.id).run();
    });
    return json({ok:true,signInRequired:true});
  }

  const codeHash = await digest(code);
  const invite = await one<{ id: string; employee_id: string }>(db, `SELECT i.id,i.employee_id FROM invitations i JOIN employees e ON e.id=i.employee_id
    WHERE i.code_hash=? AND i.consumed_at IS NULL AND i.expires_at>? AND e.org_id=? AND e.${identifierColumn}=? AND e.status='Active' AND e.employment_status<>'Ended'`, codeHash, now(), orgId, mailbox);
  if (!invite) return fail(403, "The invitation is invalid or has expired.");
  const consumed = now();
  await db.transaction(async (tx) => {
    const existing = await one<{pending:string|null}>(tx,"SELECT to_jsonb(c)->>'temporary_password_expires_at' AS pending FROM credentials c WHERE c.employee_id=? FOR UPDATE",invite.employee_id);
    const active = await one(tx,`SELECT id FROM employees WHERE id=? AND ${identifierColumn}=? AND status='Active' AND employment_status<>'Ended' FOR UPDATE`,invite.employee_id,mailbox);
    if (!active) return fail(403,"The invitation is invalid or has expired.");
    const changed = await run(tx,"UPDATE invitations SET consumed_at=? WHERE id=? AND consumed_at IS NULL AND expires_at>?",consumed,invite.id,consumed);
    if (!changed.count) return fail(409, "This invitation was already used.");
    if (data.onboardingActivation === true) {
      const verified = await run(tx,`UPDATE staff_onboarding_roster roster SET verified_email=delivery.to_email,email_verified_at=?::timestamptz
        FROM staff_onboarding_deliveries delivery JOIN employees e ON e.id=delivery.employee_id AND e.org_id=delivery.org_id
        WHERE roster.employee_id=? AND roster.org_id=? AND roster.email_approved
          AND delivery.employee_id=roster.employee_id AND delivery.org_id=roster.org_id
          AND delivery.invitation_id=? AND delivery.state='Accepted' AND delivery.provider_receipt IS NOT NULL
          AND delivery.to_email=roster.approved_email AND delivery.to_email=lower(trim(e.email))`,
        consumed,invite.employee_id,orgId,invite.id);
      if (!verified.count) return fail(409,"This email invitation is unavailable. Ask your administrator to check the invitation status.");
    }
    assertNewPasswordPolicy(password,await rosterPasswordAccount(tx,invite.employee_id));
    const hash=await passwordHash(password);
    await run(tx,"UPDATE invitations SET consumed_at=? WHERE employee_id=? AND consumed_at IS NULL",consumed,invite.employee_id);
    await run(tx, `INSERT INTO credentials (employee_id,password_hash) VALUES (?,?)
      ON CONFLICT(employee_id) DO UPDATE SET password_hash=excluded.password_hash,updated_at=excluded.updated_at${identity || existing?.pending ? ",temporary_password_expires_at=NULL" : ""}`, invite.employee_id, hash);
    await run(tx, "UPDATE employees SET activated_at=COALESCE(activated_at,?) WHERE id=?",consumed,invite.employee_id);
    await run(tx, "UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL", consumed, invite.employee_id);
    await run(tx,`INSERT INTO audit (id,org_id,actor_id,action,entity,target_id)
      SELECT ?,org_id,id,?,'identity',id FROM employees WHERE id=?`,id(),existing?"Password reset":"Account activated",invite.employee_id);
  });
  return json({ ok: true, signInRequired: true });
}

async function replaceTemporaryPassword(db: Db, actor: StaffCredential, current: string, data: Record<string, unknown>) {
  if (!actor.temporary_password_expires_at || actor.temporary_password_expires_at <= now()) return fail(401, "Use a valid temporary password issued by your administrator.");
  const shortRosterPassword=await rosterPasswordAccount(db,actor.id);
  const changed = await passwordHash(newStaffPassword(current,data,shortRosterPassword));
  await db.transaction(async tx => {
    const credential = await one<{ password_hash: string; temporary_password_expires_at: string | null }>(tx,
      "SELECT password_hash,temporary_password_expires_at FROM credentials WHERE employee_id=? FOR UPDATE", actor.id);
    const active = await one(tx, `SELECT id FROM employees WHERE id=? AND org_id=? AND status='Active' AND employment_status<>'Ended'
      AND email IS NOT DISTINCT FROM ? AND login_username IS NOT DISTINCT FROM ? FOR UPDATE`, actor.id, actor.org_id, actor.email, actor.login_username ?? null);
    const at = now();
    if (!active || credential?.password_hash !== actor.password_hash || !credential.temporary_password_expires_at || credential.temporary_password_expires_at <= at) return fail(401, "Use a valid temporary password issued by your administrator.");
    await run(tx, "UPDATE credentials SET password_hash=?,updated_at=?,temporary_password_expires_at=NULL WHERE employee_id=?", changed, at, actor.id);
    await run(tx, "UPDATE employees SET activated_at=COALESCE(activated_at,?) WHERE id=?", at, actor.id);
    await run(tx, "UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL", at, actor.id);
    await run(tx, "UPDATE invitations SET consumed_at=? WHERE employee_id=? AND consumed_at IS NULL", at, actor.id);
    await audit(tx, actor, "Temporary password replaced", "credentials", actor.id).run();
  });
  return json({ ok: true, signInRequired: true });
}

export async function changePassword(request: Request, db: Db, actor: Actor, data: Record<string, unknown>) {
  const { currentPassword } = data;
  if (typeof currentPassword !== "string" || !currentPassword || currentPassword.length > 160) {
    return fail(400, "Enter your current password.");
  }
  const shortRosterPassword=await rosterPasswordAccount(db,actor.id);
  const newPassword = newStaffPassword(currentPassword,data,shortRosterPassword);

  await throttle(db, `password-change:${actor.id}`, 6, 300_000);
  const changed = await passwordHash(newPassword);
  await db.transaction(async (tx) => {
    const credential = await one<{ password_hash: string }>(tx, "SELECT password_hash FROM credentials WHERE employee_id=? FOR UPDATE", actor.id);
    if (!credential || !await passwordMatches(currentPassword, credential.password_hash)) return fail(401, "Current password is incorrect.");
    const at = now();
    await run(tx, "UPDATE credentials SET password_hash=?,updated_at=? WHERE employee_id=?", changed, at, actor.id);
    await run(tx, "UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL", at, actor.id);
    await audit(tx, actor, "Password changed", "credentials", actor.id).run();
  });
  await notify(db,actor.id,"Staff password changed","If you did not change your password, contact your Walshken administrator.","/staff/profile").run().catch(()=>undefined);

  return expiredSession(request);
}
