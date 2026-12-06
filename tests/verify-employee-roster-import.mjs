import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { localRosterDatabase } from "../ops/import-employee-roster.mjs";
import { applyEmployeeRoster, planEmployeeRoster } from "../lib/walshken/employee-roster-import.ts";
import { login } from "../lib/walshken/auth.ts";
import { actorFor, needsStaffMfa, requireSuper } from "../lib/walshken/server.ts";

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
  assert.ok(!report.accounts.find(row=>row.row===3).activationCode);
  for (const account of report.accounts.filter(row=>[2,null].includes(row.row))) {
    const password = randomBytes(24).toString("base64url");
    const persisted = await db.prepare(`SELECT i.code_hash FROM invitations i JOIN employees e ON e.id=i.employee_id
      WHERE e.login_username=?`,[account.username]).first();
    assert.equal(persisted.code_hash,createHash("sha256").update(account.activationCode).digest("hex"));
    const incoming = new Request("https://walshken.example.test/api/workspace/session/activate");
    assert.equal((await login(incoming,"activate",{identifier:account.username,password,code:account.activationCode})).status,200);
    const response = await login(incoming,"login",{identifier:account.username,password});
    assert.equal(response.status,200);
    const cookie = response.headers.get("set-cookie").split(";")[0].split("=")[1];
    const actor = await actorFor(db,cookie);
    assert.equal(actor.role,account.role);
    if (actor.role==="employee") assert.throws(()=>requireSuper(actor),/Super Admin access/);
    else assert.equal(needsStaffMfa(actor),true);
  }
  const repeat = await planEmployeeRoster(db,source,{dedicatedAdmin:true});
  let rerun;
  await applyEmployeeRoster(db,source,repeat.fingerprint,{dedicatedAdmin:true},async data=>{rerun=data;});
  assert.ok(rerun.accounts.every(row=>!row.activationCode));
  assert.equal((await db.prepare("SELECT COUNT(*)::int AS total FROM staff_onboarding_roster",[]).first()).total,4);
  console.log("PASS roster matching, review holds, atomic credential issuance, stable repeat imports, protected cleanup, live staff activation routes and Super Admin MFA enforcement in an isolated database");
} finally {
  delete globalThis.walshkenLocal;
  await close();
}
