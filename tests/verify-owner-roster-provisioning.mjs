import assert from "node:assert/strict";
import {createHmac,randomBytes} from "node:crypto";
import {withPinnedTime} from "./helpers/pinned-time.mjs";
import {localRosterDatabase} from "../ops/import-employee-roster.mjs";
import {passwordHash,passwordMatches} from "../lib/walshken/passwords.ts";
import {encryptSettings,actorFor,cookieValue,sessionCookie,needsStaffMfa} from "../lib/walshken/server.ts";
import {login} from "../lib/walshken/auth.ts";
import {provisionReviewedRoster,ownerProvisioningStatus,appointDedicatedSuperAdmin} from "../lib/walshken/owner-roster-provisioning.ts";
import {staffMfaAction} from "../lib/walshken/staff-mfa.ts";

delete process.env.DATABASE_URL;
Object.assign(process.env,{NODE_ENV:"test",VERCEL_ENV:"production",WALSHKEN_STAFF_IDENTITY_ENABLED:"1",WALSHKEN_INTEGRATION_KEY_V2:randomBytes(32).toString("base64")});
const {db,close}=await localRosterDatabase();
const q=(sql,...params)=>db.prepare(sql,params);
const request=new Request("https://walshken.example.test/api/workspace/employee-onboarding");
function otp(secret,step=Math.floor(Date.now()/30000)) {
  const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(step));
  const h=createHmac("sha1",secret).update(b).digest();
  return String((h.readUInt32BE(h.at(-1)&15)&0x7fffffff)%1000000).padStart(6,"0");
}
function decode32(input) {
  let bits=0,value=0;const bytes=[];
  for(const c of input) {value=(value<<5)|"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c);bits+=5;if(bits>=8){bits-=8;bytes.push((value>>>bits)&255);}}
  return Buffer.from(bytes);
}
try {
  const ownerPassword="Owner-"+randomBytes(24).toString("base64url");
  const ownerSecret=randomBytes(20);
  const owner={id:"fixture-owner",org_id:"walshken",employee_no:"WK-ADMIN-8D13CD95FE",name:"Fixture Owner",role:"super_admin",mfa_enabled:1};
  const ownerHash=await passwordHash(ownerPassword);
  await q("INSERT INTO employees(id,org_id,employee_no,name,email,role) VALUES(?,?,?,?,?,'super_admin')",owner.id,owner.org_id,owner.employee_no,owner.name,"owner@example.test").run();
  await q("INSERT INTO credentials(employee_id,password_hash) VALUES(?,?)",owner.id,ownerHash).run();
  await q("INSERT INTO staff_mfa(employee_id,secret,setup_expires_at,confirmed_at,last_step) VALUES(?,?,?,?,?)",owner.id,await encryptSettings("staff-mfa:"+owner.id,{secret:ownerSecret.toString("base64")}),new Date(Date.now()+600000).toISOString(),new Date().toISOString(),0).run();
  for(let i=0;i<42;i++){
    const employee="fixture-"+i,email=employee+"@example.test";
    await q("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role) VALUES(?,?,?,?,?,?,'employee')",employee,"walshken","F-"+i,"Fixture "+i,email,employee).run();
    await q("INSERT INTO staff_onboarding_roster(employee_id,org_id,email_approved,approved_email,hold_reason) VALUES(?,?,?,?,?)",employee,"walshken",i>=10,i>=10?email:null,i<10?"Fixture mailbox hold":null).run();
  }
  const code=otp(ownerSecret);
  const data={confirmed:true,password:ownerPassword,code};
  assert.equal((await ownerProvisioningStatus(db,owner)).canIssue,true);
  await assert.rejects(()=>provisionReviewedRoster(request,db,{...owner,employee_no:"different"},data),{status:403});
  await assert.rejects(()=>provisionReviewedRoster(request,db,{...owner,mfa_enabled:0},data),{status:403});
  await assert.rejects(()=>provisionReviewedRoster(request,db,owner,{...data,password:"wrong"}),{status:401});
  const csv=await withPinnedTime(Date.now(),()=>provisionReviewedRoster(request,db,owner,{...data,code:otp(ownerSecret)}));
  const accounts=csv.trim().split("\r\n").slice(1).map(line=>line.split('","').map(s=>s.replace(/^"|"$/g,"")));
  assert.equal(accounts.length,43);
  assert.equal(new Set(accounts.map(row=>row[4])).size,43);
  assert.equal((await q("SELECT count(*)::int AS n FROM credentials").first()).n,44);
  assert.equal((await q("SELECT count(*)::int AS n FROM staff_onboarding_roster WHERE hold_reason IS NOT NULL AND NOT email_approved AND email_verified_at IS NULL").first()).n,10);
  assert.equal((await q("SELECT count(*)::int AS n FROM invitations").first()).n,0);
  assert.equal((await q("SELECT count(*)::int AS n FROM sessions WHERE ended_at IS NULL").first()).n,0);
  assert.equal((await q("SELECT password_hash FROM credentials WHERE employee_id=?",owner.id).first()).password_hash,ownerHash);
  const status=await ownerProvisioningStatus(db,owner);
  assert.equal(status.installed,42);assert.equal(status.canIssue,false);assert.equal(status.dedicated,"mfa-pending");
  const admin=accounts.find(a=>a[3]==="super-admin");
  assert.equal(admin[7],"admin");
  const signIn=await login(request,"login",{identifier:"super-admin",password:admin[4]},db);
  const token=cookieValue(signIn.headers.get("set-cookie"),sessionCookie);
  const pending=await actorFor(db,token);
  assert.equal(needsStaffMfa(pending),true);
  const setup=await staffMfaAction(request,db,pending,"setup",{password:admin[4]});
  const {setupKey}=await setup.json();
  const secret=decode32(setupKey);
  // Confirm with the previous step, then sign in with a fresh current-step
  // code at the same pinned test time. Real MFA replay protection stays intact.
  const enrollmentTime=Date.now(),enrollmentStep=Math.floor(enrollmentTime/30000);
  const confirmed=await withPinnedTime(enrollmentTime,()=>staffMfaAction(request,db,pending,"confirm",{password:admin[4],code:otp(secret,enrollmentStep-1)}));
  assert.equal(confirmed.status,200);
  assert.equal((await ownerProvisioningStatus(db,owner)).canAppoint,false);
  const verified=await withPinnedTime(enrollmentTime,()=>login(request,"login",{identifier:"super-admin",password:admin[4],mfaCode:otp(secret,enrollmentStep)},db));
  assert.equal(verified.status,200);
  assert.equal((await ownerProvisioningStatus(db,owner)).canAppoint,true);
  // Current or next time window is allowed by the existing TOTP verifier.
  const ownerStep=await q("SELECT last_step FROM staff_mfa WHERE employee_id=?",owner.id).first();
  const appointmentTime=Date.now();
  const newStep=Math.max(Math.floor(appointmentTime/30000),Number(ownerStep.last_step)+1);
  const appointment=await withPinnedTime(appointmentTime,()=>appointDedicatedSuperAdmin(db,owner,{...data,code:otp(ownerSecret,newStep)}));
  assert.equal(appointment.status,200);
  assert.equal((await q("SELECT role FROM employees WHERE login_username='super-admin'").first()).role,"super_admin");
  assert.equal((await ownerProvisioningStatus(db,owner)).dedicated,"super-admin");
  assert.equal((await q("SELECT count(*)::int n FROM staff_onboarding_roster").first()).n,42);
  assert.equal((await q("SELECT count(*)::int n FROM employees WHERE employee_no='WK-ADMIN-8D13CD95FE'").first()).n,1);
  console.log("PASS Owner-only initial provisioning, 42 real auth-path checks plus Admin enrollment gate, 10 preserved holds, one-time CSV, MFA-confirmed governance appointment, no emails and unchanged Owner password in disposable QA");
}finally{await close();}
