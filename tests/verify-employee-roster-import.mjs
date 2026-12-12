import assert from "node:assert/strict";
import { passwordMatches } from "../lib/walshken/passwords.ts";
import { localRosterDatabase } from "../ops/import-employee-roster.mjs";
import { applyEmployeeRoster, planEmployeeRoster } from "../lib/walshken/employee-roster-import.ts";
import { login } from "../lib/walshken/auth.ts";
import { actorFor, needsStaffMfa, requireSuper, staffMfaAvailable } from "../lib/walshken/server.ts";

delete process.env.DATABASE_URL;
delete process.env.VERCEL_ENV;
process.env.NODE_ENV = "test";
process.env.WALSHKEN_STAFF_IDENTITY_ENABLED = "1";
const {db,driver,close} = await localRosterDatabase();
globalThis.walshkenLocal = Promise.resolve(driver);
try {
  await db.prepare(`INSERT INTO employees(id,org_id,employee_no,name,email,role)
    VALUES ('genuine','walshken','GEN','Genuine Employee','genuine@walshken.com','manager'),
      ('demo','walshken','DEMO','Reviewed Demo Employee','demo@example.test','employee'),
      ('linked','walshken','LINKED','Linked Record','keep@example.test','employee')`,[]).run();
  await db.prepare("UPDATE employees SET manager_id='linked' WHERE id='genuine'",[]).run();
  await db.prepare("INSERT INTO units(id,org_id,kind,name) VALUES('unused-unit','walshken','Office','Reviewed Demo Office')",[]).run();
  await db.prepare(`INSERT INTO staff_custom_roles(id,org_id,name,created_by) VALUES
    ('unused-role','walshken','Reviewed Demo Role','genuine'), ('linked-role','walshken','Genuine Role','genuine')`,[]).run();
  await db.prepare("INSERT INTO staff_custom_role_members(employee_id,org_id,role_id,assigned_by) VALUES('genuine','walshken','linked-role','genuine')",[]).run();
  const source = {
    rows: [
      {row:2,display_name:"First Employee",email:"new@walshken.com",title:"Analyst",department:"QA"},
      {row:3,display_name:"Second Employee",email:"new@walshkenimmi.com",title:null,department:"NA"},
      {row:4,display_name:"Genuine Employee",email:"genuine@walshken.com",title:null,department:null},
      {row:5,display_name:"Third Employee",email:"third@walshken.com",title:null,department:"QA"},
    ],
    approved_email_rows:[2],
    archive_employees:[
      {id:"demo",employee_no:"DEMO",name:"Reviewed Demo Employee",rationale:"Owner-approved disposable fixture"},
      {id:"linked",employee_no:"LINKED",name:"Linked Record",rationale:"Reviewed for planned cleanup"},
    ],
    pause_custom_roles:[
      {id:"unused-role",name:"Reviewed Demo Role",rationale:"Confirmed unused by the owner"},
      {id:"linked-role",name:"Genuine Role",rationale:"Reviewed for planned cleanup"},
    ],
    review_units:[{id:"unused-unit",name:"Reviewed Demo Office",rationale:"Reviewed for future cleanup"}],
  };
  const plan = await planEmployeeRoster(db,source,{dedicatedAdmin:true});
  assert.deepEqual(plan.selected.map(row=>Boolean(row.hold)),[false,true,true,false]);
  assert.equal(plan.selected[2].role,"manager");
  assert.deepEqual(plan.cleanup.map(row=>row.eligible),[true,false]);
  assert.deepEqual(plan.cleanupRoles.map(row=>row.eligible),[false,true]);
  assert.equal(plan.unitReview[0].classification,"Retained for separate unit review");
  await assert.rejects(applyEmployeeRoster(db,source,"0".repeat(64),{dedicatedAdmin:true},async()=>{}),/snapshot changed/);
  await assert.rejects(applyEmployeeRoster(db,source,plan.fingerprint,{dedicatedAdmin:true},async()=>{throw new Error("private report write failed");}),/private report write failed/);
  assert.equal((await db.prepare("SELECT COUNT(*)::int AS total FROM employees",[]).first()).total,3);
  let report;
  const result = await applyEmployeeRoster(db,source,plan.fingerprint,{dedicatedAdmin:true},async data=>{report=data;});
  assert.equal(result.archivedEmployees,1);
  assert.equal(result.pausedCustomRoles,1);
  assert.equal((await db.prepare("SELECT status FROM employees WHERE id='demo'",[]).first()).status,"Suspended");
  assert.equal((await db.prepare("SELECT status FROM employees WHERE id='linked'",[]).first()).status,"Active");
  assert.equal((await db.prepare("SELECT active FROM staff_custom_roles WHERE id='unused-role'",[]).first()).active,false);
  assert.equal((await db.prepare("SELECT active FROM staff_custom_roles WHERE id='linked-role'",[]).first()).active,true);
  assert.ok(await db.prepare("SELECT id FROM units WHERE id='unused-unit'",[]).first());
  assert.ok(!report.accounts.find(row=>row.row===3).initialPassword);
  for (const account of report.accounts.filter(row=>[2,null].includes(row.row))) {
    const password = account.initialPassword;
    assert.ok(password && password.length >= 24);
    const persisted = await db.prepare(`SELECT c.password_hash FROM credentials c JOIN employees e ON e.id=c.employee_id
      WHERE e.login_username=?`,[account.username]).first();
    assert.ok(await passwordMatches(password,persisted.password_hash));
    const incoming = new Request("https://walshken.example.test/api/workspace/session/login");
    const response = await login(incoming,"login",{identifier:account.username,password});
    assert.equal(response.status,200);
    const cookie = response.headers.get("set-cookie").split(";")[0].split("=")[1];
    const actor = await actorFor(db,cookie);
    assert.equal(actor.role,account.role);
    if (actor.role==="employee") assert.throws(()=>requireSuper(actor),/Super Admin access/);
    else if(actor.role==="super_admin"){
       assert.equal(needsStaffMfa(actor),false);
       assert.equal(staffMfaAvailable(actor),true);
       assert.equal(Boolean(actor.mfa_enabled),false);
       assert.doesNotThrow(()=>requireSuper(actor));
     }else assert.equal(needsStaffMfa(actor),true);
  }
  const repeat = await planEmployeeRoster(db,source,{dedicatedAdmin:true});
  let rerun;
  await applyEmployeeRoster(db,source,repeat.fingerprint,{dedicatedAdmin:true},async data=>{rerun=data;});
  assert.ok(rerun.accounts.every(row=>!row.initialPassword));
  assert.equal((await db.prepare("SELECT COUNT(*)::int AS total FROM staff_onboarding_roster",[]).first()).total,4);
  console.log("PASS roster matching, review holds, atomic permanent password issuance, stable repeat imports, protected cleanup, staff sign-in and optional Super Admin MFA in an isolated database");
} finally {
  delete globalThis.walshkenLocal;
  await close();
}

const second = await localRosterDatabase();
globalThis.walshkenLocal = Promise.resolve(second.driver);
try {
  const fixture = Array.from({length:42},(_,i)=>({row:i+2,display_name:"Fixture "+i,email:"fixture"+i+"@walshken.com",title:null,department:null}));
  for (let i=0;i<fixture.length;i++) {
    const r=fixture[i], identity="fixture-"+i;
    await second.db.prepare("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role) VALUES(?,?,?,?,?,?,'employee')",[identity,"walshken","F-"+i,r.display_name,r.email,"fixture"+i]).run();
    await second.db.prepare("INSERT INTO staff_onboarding_roster(employee_id,org_id,email_approved,approved_email,hold_reason) VALUES(?,?,?,?,?)",[identity,"walshken",i>=10,i>=10?r.email:null,i<10?"Mailbox review remains":null]).run();
  }
  const options={dedicatedAdmin:true,existingPreviewRoster:true};
  const input={rows:fixture};
  const plan=await planEmployeeRoster(second.db,input,options);
  assert.equal(plan.selected.filter(r=>r.mayIssue).length,42);
  assert.equal(plan.selected.filter(r=>r.hold).length,10);
  let report;
  const result=await applyEmployeeRoster(second.db,input,plan.fingerprint,options,async data=>{report=data;});
  assert.equal(result.createdEmployees,0);
  assert.equal(result.reusedEmployees,42);
  assert.equal(report.accounts.length,43);
  assert.equal(new Set(report.accounts.map(a=>a.initialPassword)).size,43);
  assert.equal((await second.db.prepare("SELECT count(*)::int AS total FROM staff_onboarding_roster WHERE hold_reason IS NOT NULL AND NOT email_approved AND email_verified_at IS NULL",[]).first()).total,10);
  assert.equal((await second.db.prepare("SELECT count(*)::int AS total FROM credentials",[]).first()).total,43);
  for (const account of report.accounts) {
    const request=new Request("https://walshken.example.test/api/workspace/session/login",{headers:{"x-vercel-forwarded-for":"fixture-"+account.username}});
    const response=await login(request,"login",{identifier:account.username,password:account.initialPassword});
    assert.equal(response.status,200);
    const token=response.headers.get("set-cookie").split(";")[0].split("=")[1];
    const actor=await actorFor(second.db,token);
    assert.equal(actor.role,account.role);
    if (account.role==="super_admin"){
       assert.equal(needsStaffMfa(actor),false);
       assert.equal(staffMfaAvailable(actor),true);
       assert.equal(Boolean(actor.mfa_enabled),false);
       assert.doesNotThrow(()=>requireSuper(actor));
     }
    else assert.throws(()=>requireSuper(actor),/Super Admin access/);
  }
  const repeat=await planEmployeeRoster(second.db,input,options);
  assert.equal(repeat.selected.filter(r=>r.mayIssue).length,0);
  console.log("PASS existing 42-profile provisioning, 10 unchanged email holds, 43 distinct initial passwords, sign-in and optional Super Admin MFA in disposable QA");
} finally { delete globalThis.walshkenLocal; await second.close(); }
