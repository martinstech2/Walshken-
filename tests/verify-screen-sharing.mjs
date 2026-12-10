import assert from "node:assert/strict";
import {localRosterDatabase} from "../ops/import-employee-roster.mjs";
import {screenSharingAction,screenConsentVersion} from "../lib/walshken/screen-sharing.ts";
delete process.env.DATABASE_URL;
Object.assign(process.env,{NODE_ENV:"test",VERCEL_ENV:"preview",WALSHKEN_STAFF_IDENTITY_ENABLED:"1",WALSHKEN_SCREEN_SHARING_ENABLED:"1",WALSHKEN_IT_SUPER_ADMIN_ENABLED:"1",WALSHKEN_WORK_DATASET:"preview"});
const {db,close}=await localRosterDatabase(["ops/screen-sharing/install.sql","ops/screen-sharing/002-consent-lifecycle.sql"]);
const q=(sql,...args)=>db.prepare(sql,args);
const people=[
{id:"owner",employee_no:"WK-ADMIN-8D13CD95FE",role:"super_admin",name:"Owner",department_id:null,division_id:null,manager_id:null},
{id:"admin",employee_no:"ADMIN-1",role:"admin",name:"Admin",department_id:"d1",division_id:null,manager_id:null},
{id:"manager",employee_no:"MANAGER-1",role:"manager",name:"Manager",department_id:"d1",division_id:null,manager_id:null},
{id:"employee",employee_no:"EMP-1",role:"employee",name:"Employee",department_id:"d1",division_id:null,manager_id:"manager"},
{id:"other",employee_no:"EMP-2",role:"employee",name:"Other",department_id:"d2",division_id:null,manager_id:"manager"}];
const actor=p=>({id:p.id,org_id:"walshken",name:p.name,role:p.role,status:"Active",employment_status:"Active",employee_no:p.employee_no,department_id:p.department_id,division_id:p.division_id,manager_id:p.manager_id,mfa_enabled:1,time_zone:"UTC",permissions:[],workspaceRules:[]});
const ctx=p=>({actor:actor(p),auth:{id:"auth-"+p.id,expires_at:new Date(Date.now()+3600000).toISOString(),mfa_verified_at:new Date().toISOString()}});
try{
 await q("INSERT INTO organizations(id,name) VALUES('walshken','Walshken') ON CONFLICT(id) DO NOTHING").run();
 await q("INSERT INTO units(id,org_id,kind,name) VALUES('d1','walshken','Department','One'),('d2','walshken','Department','Two') ON CONFLICT(id) DO NOTHING").run();
 for(const p of people)await q("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role,department_id,manager_id,time_zone) VALUES(?,?,?,?,?,?,?,?,?,?)",p.id,"walshken",p.employee_no,p.name,p.id+"@example.test",p.id,p.role,p.department_id,p.manager_id,"UTC").run();
 const itAdmin={id:"it-admin",employee_no:"IT-1",role:"super_admin",name:"Private IT Operator",department_id:null,division_id:null,manager_id:null};
 await q("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role,time_zone) VALUES(?,?,?,?,?,?,?,?)",itAdmin.id,"walshken",itAdmin.employee_no,itAdmin.name,"it@example.test","it-admin","super_admin","UTC").run();
 await q("INSERT INTO staff_it_super_admin_members(employee_id,org_id,role_key,active,changed_by) VALUES('it-admin','walshken','IT_SUPER_ADMIN',true,'owner')").run();
 const itContext={actor:{...actor(itAdmin),it_super_admin:true,mfa_enabled:0},auth:{...ctx(itAdmin).auth,mfa_verified_at:null}};
 const allowed=await screenSharingAction(db,ctx(people[3]),"consent",{decision:"Allowed",consentVersion:screenConsentVersion});
 assert.equal(allowed.decision,"Allowed");
 const status=await screenSharingAction(db,ctx(people[3]),"status",{});
 assert.equal(status.own.decision,"Allowed");
 const adminStatus=await screenSharingAction(db,ctx(people[1]),"dashboard",{});
 assert.equal(adminStatus.team.length,1);
 assert.equal(adminStatus.team[0].employeeId,"employee");
 const itStatus=await screenSharingAction(db,itContext,"dashboard",{});
 assert.equal(itStatus.it,true);assert.equal(itStatus.canManage,true);assert.equal(itStatus.team.length,2);
 await assert.rejects(()=>screenSharingAction(db,itContext,"grant",{kind:"it"}),{status:403});
 const ordinary=await screenSharingAction(db,ctx(people[3]),"dashboard",{});
 assert.equal(ordinary.team.length,0);assert.equal(ordinary.it,false);
 await assert.rejects(()=>screenSharingAction(db,ctx(people[4]),"join",{sessionId:status.own.id}),{status:403});
 const denied=await screenSharingAction(db,ctx(people[4]),"consent",{decision:"Denied",consentVersion:screenConsentVersion});
 assert.equal(denied.decision,"Denied");
 assert.equal((await q("SELECT count(*)::int n FROM staff_screen_share_alerts WHERE recipient_id='admin'").first()).n,0);
 assert.equal((await q("SELECT count(*)::int n FROM staff_screen_share_alerts WHERE recipient_id='it-admin' AND employee_id='other'").first()).n,1);
 await q("UPDATE staff_screen_share_sessions SET decision_at=now()-interval '2 minutes' WHERE employee_id='other'").run();
 await screenSharingAction(db,itContext,"request-again",{employee:"other",reason:"Optional IT support request for this shift."});
 const itInbox=await screenSharingAction(db,ctx(people[4]),"status",{});
 assert.equal(itInbox.pending.requesterLabel,"Walshken IT");
 assert.equal(JSON.stringify(itInbox).includes("Private IT Operator"),false);
 assert.equal(JSON.stringify(itInbox).includes("it@example.test"),false);
 await screenSharingAction(db,ctx(people[4]),"respond",{requestId:itInbox.pending.id,decision:"Denied",consentVersion:screenConsentVersion});
 await q("UPDATE staff_screen_share_sessions SET decision_at=now()-interval '2 minutes' WHERE employee_id='other'").run();
 await screenSharingAction(db,itContext,"request-again",{employee:"other",reason:"A second optional technical support request."});
 const second=await screenSharingAction(db,ctx(people[4]),"status",{});
 assert.notEqual(second.pending.id,itInbox.pending.id);
 const actualAudit=await screenSharingAction(db,itContext,"audit",{employee:"other"});
 assert.ok(actualAudit.rows.some(row=>row.actor_id==="it-admin"));
 await assert.rejects(()=>screenSharingAction(db,ctx(people[4]),"audit",{employee:"employee"}),{status:403});
 const employee2={id:"employee2",employee_no:"EMP-3",role:"employee",name:"Employee Two",department_id:"d1",division_id:null,manager_id:"manager"};
 await q("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role,department_id,manager_id,time_zone) VALUES(?,?,?,?,?,?,?,?,?,?)","employee2","walshken","EMP-3","Employee Two","employee2@example.test","employee2","employee","d1","manager","UTC").run();
 const employeeDenied=await screenSharingAction(db,ctx(employee2),"consent",{decision:"Denied",consentVersion:screenConsentVersion});
 assert.equal(employeeDenied.decision,"Denied");
 assert.equal((await q("SELECT count(*)::int n FROM staff_screen_share_alerts WHERE recipient_id='admin' AND employee_id='employee2'").first()).n,1);
 await q("UPDATE staff_screen_share_sessions SET decision_at=now()-interval '2 minutes' WHERE employee_id='employee2'").run();
 const req=await screenSharingAction(db,ctx(people[1]),"request-again",{employee:"employee2",reason:"Please share your work screen for technical support."});
 assert.equal(req.ok,true);
 const inbox=await screenSharingAction(db,ctx(employee2),"status",{});
 assert.equal(inbox.pending.reason,"Please share your work screen for technical support.");
 const accepted=await screenSharingAction(db,ctx(employee2),"respond",{requestId:inbox.pending.id,decision:"Allowed",consentVersion:screenConsentVersion});
 assert.equal(accepted.decision,"Allowed");
 const revoked=await screenSharingAction(db,ctx(employee2),"revoke",{});
 assert.equal(revoked.decision,"Denied");
 const revokedStatus=await screenSharingAction(db,ctx(employee2),"status",{});
 assert.equal(revokedStatus.own.decision,"Denied");
 await assert.rejects(()=>screenSharingAction(db,ctx(employee2),"start",{sessionId:revokedStatus.own.id}),{status:409});
 assert.equal((await q("SELECT count(*)::int n FROM staff_screen_share_audit").first()).n>=5,true);
 await assert.rejects(()=>screenSharingAction(db,ctx(people[4]),"request-again",{employee:"employee2",reason:"Unauthorized request must fail."}),{status:403});
 console.log("PASS isolated screen-sharing consent, denial, scoped administrator alert, repeat request, response, audit and unauthorized access tests.");
}finally{await close();}
