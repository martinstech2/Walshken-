import { randomBytes } from "node:crypto";
import { login } from "./auth";
import { passwordHash, passwordMatches } from "./passwords";
import { verifyStaffMfa } from "./staff-mfa";
import { governanceAction } from "./staff-governance";
import { loginUsernamePattern, optionalAdminMfaEnabled, staffIdentityEnabled } from "./staff-identity-policy";
import { actorFor, all, audit, cookieValue, endSession, fail, id, needsStaffMfa, now, one, orgId, requireSuper, run, sessionCookie, staffMfaRequired, throttle, type Actor, type Db } from "./server";

// One-time, Owner-authenticated initial enrollment. No new authentication system,
// no provider calls, no credential recovery or replacement of existing accounts.
const ownerNumber = "WK-ADMIN-8D13CD95FE";
const adminNumber = "WK-ONBOARDING-ADMIN";
const adminUsername = "super-admin";
const expectedCount = 42;
const expectedHolds = 10;
const enabled = () => process.env.VERCEL_ENV === "production" && staffIdentityEnabled();
const ownerAccess = (actor: Actor) => actor.org_id === orgId && actor.employee_no === ownerNumber &&
  actor.role === "super_admin" && Boolean(actor.mfa_enabled) && !needsStaffMfa(actor);

function requireOwner(actor: Actor) {
  requireSuper(actor);
  if (!enabled() || !ownerAccess(actor)) fail(403, "Only the existing, MFA-authenticated Walshken Owner can authorize initial Production provisioning.");
}

async function assertProductionTarget(db: Db) {
  const target = await one<{ schema_name: string; login_name: string }>(db,
    "SELECT current_schema() AS schema_name, current_user AS login_name");
  if (target?.schema_name !== "public" ||
      (process.env.NODE_ENV !== "test" && target?.login_name !== "walshken_production_app")) {
    fail(409, "The existing restricted Production database connection is required.");
  }
}

type Employee = {
  id: string; employee_no: string; name: string; email: string | null; username: string;
  department: string | null; designation: string; role: string; status: string; employment_status: string;
  hold_reason: string | null; email_approved: boolean; verified_email: string | null; email_verified_at: string | null;
  auth_id: string | null; activated_at: string | null; has_credential: boolean; has_invitation: boolean;
};

async function roster(db: Db, lock = false) {
  return all<Employee>(db, `SELECT e.id,e.employee_no,e.name,e.email,e.login_username AS username,u.name AS department,
    e.title AS designation,e.role,e.status,e.employment_status,e.auth_id,e.activated_at,
    r.hold_reason,r.email_approved,r.verified_email,r.email_verified_at,
    EXISTS(SELECT 1 FROM credentials c WHERE c.employee_id=e.id) AS has_credential,
    EXISTS(SELECT 1 FROM invitations i WHERE i.employee_id=e.id AND i.consumed_at IS NULL AND i.expires_at>?) AS has_invitation
    FROM staff_onboarding_roster r JOIN employees e ON e.id=r.employee_id AND e.org_id=r.org_id
    LEFT JOIN units u ON u.id=e.department_id AND u.org_id=e.org_id
    WHERE r.org_id=? ORDER BY e.id ${lock ? "FOR UPDATE OF e,r" : ""}`, now(), orgId);
}

function rosterMatches(rows: Employee[]) {
  return rows.length === expectedCount && new Set(rows.map(row=>row.id)).size === expectedCount &&
    new Set(rows.map(row=>row.username)).size === expectedCount &&
    new Set(rows.map(row=>row.email?.toLowerCase())).size === expectedCount &&
    rows.filter(row=>row.hold_reason).length === expectedHolds &&
    rows.every(row=>row.role==="employee" && row.status==="Active" && row.employment_status!=="Ended" &&
      !row.auth_id && Boolean(row.email) && loginUsernamePattern.test(row.username) &&
      row.username!==adminUsername && row.employee_no!==ownerNumber && row.employee_no!==adminNumber &&
      (row.hold_reason ? !row.email_approved && !row.verified_email && !row.email_verified_at : row.email_approved));
}

type Dedicated = { id: string; employee_no: string; login_username: string | null; role: string; status: string;
  has_credential: boolean; mfa_confirmed: boolean; mfa_login: boolean };
async function dedicatedAccount(db: Db, lock = false) {
  const rows=await all<Dedicated>(db,`SELECT e.id,e.employee_no,e.login_username,e.role,e.status,
    EXISTS(SELECT 1 FROM credentials c WHERE c.employee_id=e.id) AS has_credential,
    EXISTS(SELECT 1 FROM staff_mfa m WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL) AS mfa_confirmed,
    EXISTS(SELECT 1 FROM sessions s WHERE s.employee_id=e.id AND s.mfa_verified_at IS NOT NULL) AS mfa_login
    FROM employees e WHERE e.org_id=? AND (e.login_username=? OR e.employee_no=?)
    ORDER BY e.id ${lock ? "FOR UPDATE OF e" : ""}`,orgId,adminUsername,adminNumber);
  if(rows.length>1 || rows.some(e=>e.employee_no!==adminNumber || e.login_username!==adminUsername || !["admin","super_admin"].includes(e.role))) {
    fail(409,"The dedicated administrator identity is occupied or ambiguous. No accounts changed.");
  }
  return rows[0] ?? null;
}

export async function ownerProvisioningStatus(db: Db, actor: Actor) {
  if (!enabled() || !ownerAccess(actor)) return null;
  await assertProductionTarget(db);
  const [rows,dedicated]=await Promise.all([roster(db),dedicatedAccount(db)]);
  const installed=rows.filter(row=>row.has_credential).length;
  return { rosterCount:rows.length, installed, held:rows.filter(row=>row.hold_reason).length,
    canIssue:rosterMatches(rows)&&!dedicated&&rows.every(row=>!row.has_credential&&!row.activated_at&&!row.has_invitation),
    dedicated:!dedicated?"not-created":dedicated.role==="super_admin"?"super-admin":dedicated.mfa_confirmed?"mfa-enrolled":"mfa-pending",
    canAppoint:Boolean(dedicated?.role==="admin"&&dedicated.status==="Active"&&dedicated.has_credential&&dedicated.mfa_confirmed&&dedicated.mfa_login),
  };
}

type CredentialRow = { employeeNo:string; name:string; email:string|null; username:string; password:string;
  department:string|null; designation:string; role:string; status:string; emailStatus:string; id:string };
function csvCell(value: string | null) {
  const s=String(value??"");
  return '"'+(/^[=+\-@\t\r]/.test(s)?"'"+s:s).replaceAll('"','""')+'"';
}
function privateCsv(accounts:CredentialRow[]) {
  const headings=["Employee ID","Employee name","Official email","Login username","Permanent initial password","Department","Designation","System role","Account status","Email verification status"];
  return [headings.map(csvCell).join(","),...accounts.map(a=>[
    a.employeeNo,a.name,a.email,a.username,a.password,a.department,a.designation,a.role,a.status,a.emailStatus,
  ].map(csvCell).join(","))].join("\r\n")+"\r\n";
}

async function confirmOwner(db: Db, actor: Actor, data: Record<string,unknown>) {
  const password=typeof data.password==="string"?data.password:"";
  const code=typeof data.code==="string"?data.code.trim():"";
  if(data.confirmed!==true || !password || password.length>160 || !/^\d{6}$/.test(code)) {
    fail(400,"Confirm the roster operation using your current Owner password and a fresh six-digit authenticator code.");
  }
  const owner=await one<{password_hash:string;role:string;employee_no:string;status:string}>(db,
    `SELECT c.password_hash,e.role,e.employee_no,e.status FROM employees e JOIN credentials c ON c.employee_id=e.id
     WHERE e.id=? AND e.org_id=? AND e.employment_status<>'Ended' FOR UPDATE OF e,c`,actor.id,orgId);
  if(!owner || owner.employee_no!==ownerNumber || owner.role!=="super_admin" || owner.status!=="Active" ||
    !await passwordMatches(password,owner.password_hash)) fail(401,"Owner reauthentication failed.");
  await verifyStaffMfa(db,actor.id,code,true);
}

export async function provisionReviewedRoster(request: Request, db: Db, actor: Actor, data: Record<string,unknown>) {
  requireOwner(actor);
  await throttle(db,"owner-initial-roster:"+actor.id,5,300_000);
  return db.transaction(async tx=>{
    await assertProductionTarget(tx);
    await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",orgId);
    await confirmOwner(tx,actor,data);
    const rows=await roster(tx,true);
    if(!rosterMatches(rows) || rows.some(row=>row.has_credential||row.activated_at||row.has_invitation) || await dedicatedAccount(tx,true)) {
      fail(409,"The reviewed 42-person initial enrollment snapshot changed. Existing credentials and invitations will not be replaced.");
    }
    const accounts: CredentialRow[]=[];
    const used=new Set<string>();
    async function issue(employee:Omit<CredentialRow,"password">) {
      let password:string;
      do { password="Wk-"+randomBytes(24).toString("base64url"); } while(used.has(password));
      used.add(password);
      const saved=await run(tx,"INSERT INTO credentials(employee_id,password_hash,updated_at) VALUES(?,?,?) ON CONFLICT(employee_id) DO NOTHING",employee.id,await passwordHash(password),now());
      if(saved.count!==1) fail(409,"A concurrent credential change was detected. Nothing was provisioned.");
      await audit(tx,actor,"Owner-approved permanent initial password issued","employee",employee.id).run();
      accounts.push({...employee,password});
    }
    for(const row of rows) await issue({id:row.id,employeeNo:row.employee_no,name:row.name,email:row.email,username:row.username,
      department:row.department,designation:row.designation,role:"employee",status:"Password installed; sign-in verified",
      emailStatus:row.hold_reason?"Mailbox review required":row.email_verified_at?"Verified":"Not verified"});
    const adminId=id();
    await run(tx,`INSERT INTO employees(id,org_id,employee_no,name,login_username,role,title,country,jurisdiction,time_zone,employment_type,expected_hours,break_policy)
      VALUES(?,?,?,'Walshken dedicated administrator',?,'admin','Workspace administrator','ZZ','','UTC','Unspecified',0,'unassigned')`,adminId,orgId,adminNumber,adminUsername);
    await audit(tx,actor,optionalAdminMfaEnabled()?"Dedicated Admin created; optional login MFA, protected appointment":"Dedicated Admin created; MFA and Super Admin appointment required","employee",adminId).run();
    await issue({id:adminId,employeeNo:adminNumber,name:"Walshken dedicated administrator",email:null,username:adminUsername,
      department:null,designation:"Workspace administrator",role:"admin",status:optionalAdminMfaEnabled()?"Password sign-in verified; MFA optional for regular sign-in; protected appointment required":"Password sign-in verified; MFA enrollment and Super Admin appointment required",emailStatus:"Username-only; not applicable"});

    // Use the exact production sign-in implementation, including throttles, role
    // checks, session creation, and MFA-enrollment gating. All checks and writes
    // share this transaction. A failed check rolls back ALL issued passwords.
    const headers=new Headers({"user-agent":"Walshken Owner-authorized initial account verification"});
    const ip=request.headers.get("x-vercel-forwarded-for");
    if(ip) headers.set("x-vercel-forwarded-for",ip);
    const signInUrl=new URL("/api/workspace/session/login",request.url);
    for(const account of accounts) {
      const signInRequest=new Request(signInUrl,{headers});
      const result=await login(signInRequest,"login",{identifier:account.username,password:account.password},tx);
      const token=cookieValue(result.headers.get("set-cookie"),sessionCookie);
      const signed=await actorFor(tx,token);
      if(result.status!==200 || !token || !signed || signed.id!==account.id || signed.role!==account.role ||
        needsStaffMfa(signed)!==staffMfaRequired(signed)) {
        return fail(409,"A real sign-in or access-policy check failed; no credentials were committed.");
      }
      const signOutHeaders=new Headers(headers);
      signOutHeaders.set("cookie",sessionCookie+"="+token);
      await endSession(new Request(signInUrl,{headers:signOutHeaders}),tx,signed);
      if(await actorFor(tx,token)) fail(409,"A verification session could not be closed; no credentials were committed.");
      await audit(tx,actor,"Initial password sign-in verified; verification session closed","employee",account.id).run();
    }
    const finalRows=await roster(tx);
    if(!rosterMatches(finalRows)||finalRows.some(row=>!row.has_credential)) fail(409,"Final roster verification failed; nothing was provisioned.");
    return privateCsv(accounts);
  });
}

export async function appointDedicatedSuperAdmin(db:Db,actor:Actor,data:Record<string,unknown>) {
  requireOwner(actor);
  if(data.confirmed!==true || typeof data.code!=="string" || !/^\d{6}$/.test(data.code.trim())) fail(400,"Confirm appointment using your current Owner password and fresh authenticator code.");
  return db.transaction(async tx=>{
    await assertProductionTarget(tx);
    await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",orgId);
    const candidate=await dedicatedAccount(tx,true);
    if(!candidate || candidate.role!=="admin" || candidate.status!=="Active" || !candidate.has_credential || !candidate.mfa_confirmed || !candidate.mfa_login) {
      fail(409,"The dedicated administrator must enroll an authenticator and successfully sign in with MFA before appointment.");
    }
    // Existing governance requires the incumbent Owner password, fresh MFA,
    // receiving Admin's enrolled factor, and session revocation on appointment.
    return governanceAction(tx,actor,"appoint-super",{employee:candidate.id,password:data.password,code:data.code});
  });
}
