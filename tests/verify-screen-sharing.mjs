import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {localRosterDatabase} from "../ops/import-employee-roster.mjs";
import {screenSharingAction} from "../lib/walshken/screen-sharing.ts";
delete process.env.DATABASE_URL;
Object.assign(process.env,{NODE_ENV:"test",WALSHKEN_STAFF_IDENTITY_ENABLED:"1",WALSHKEN_SCREEN_SHARING_ENABLED:"1"});
const {db,close}=await localRosterDatabase(["ops/screen-sharing/install.sql"]);
const q=(sql,...args)=>db.prepare(sql,args);
const people=[
{id:"owner",employee_no:"WK-ADMIN-8D13CD95FE",role:"super_admin",name:"Owner",department_id:null,division_id:null,manager_id:null},
{id:"admin",employee_no:"ADMIN-1",role:"admin",name:"Admin",department_id:"d1",division_id:null,manager_id:null},
{id:"manager",employee_no:"MANAGER-1",role:"manager",name:"Manager",department_id:"d1",division_id:null,manager_id:null},
{id:"employee",employee_no:"EMP-1",role:"employee",name:"Employee",department_id:"d1",division_id:null,manager_id:"manager"},
{id:"other",employee_no:"EMP-2",role:"employee",name:"Other",department_id:"d2",division_id:null,manager_id:"manager"}];
const actor=p=>({id:p.id,org_id:"walshken",name:p.name,role:p.role,status:"Active",employment_status:"Active",employee_no:p.employee_no,department_id:p.department_id,division_id:p.division_id,manager_id:p.manager_id,mfa_enabled:1,time_zone:"UTC"});
try{
 await q("INSERT INTO organizations(id,name) VALUES('walshken','Walshken') ON CONFLICT(id) DO NOTHING").run();
 await q("INSERT INTO units(id,org_id,kind,name) VALUES('d1','walshken','Department','One'),('d2','walshken','Department','Two')").run();
 for(const p of people)await q("INSERT INTO employees(id,org_id,employee_no,name,role,department_id,manager_id) VALUES(?,?,?,?,?,?,?)",p.id,"walshken",p.employee_no,p.name,p.role,p.department_id,p.manager_id).run();
 const allowed=await screenSharingAction(db,actor(people[3]),"consent",{decision:"Allowed"});
 assert.equal(allowed.status,"Allowed");
 const status=await screenSharingAction(db,actor(people[3]),"status",{});
 assert.equal(status.own.status,"Allowed");
 const adminStatus=await screenSharingAction(db,actor(people[1]),"status",{});
 assert.equal(adminStatus.team.length,1);assert.equal(adminStatus.team[0].employee_id,"employee");
 const ownerStatus=await screenSharingAction(db,actor(people[0]),"status",{});
 assert.equal(ownerStatus.team.length,1);
 await assert.rejects(()=>screenSharingAction(db,actor(people[4]),"join",{sessionId:status.own.id}),{status:403});
 const denied=await screenSharingAction(db,actor(people[4]),"consent",{decision:"Denied"});
 assert.equal(denied.status,"Denied");
 assert.equal((await q("SELECT count(*)::int n FROM notifications WHERE employee_id='admin'").first()).n,1);
 const req=await screenSharingAction(db,actor(people[1]),"request-again",{employee:"employee",reason:"Please share your work screen for support."});
 const inbox=await screenSharingAction(db,actor(people[3]),"status",{});
 assert.equal(inbox.inbox.length,1);
 const accepted=await screenSharingAction(db,actor(people[3]),"respond",{requestId:req.requestId,decision:"Allowed"});
 assert.equal(accepted.decision,"Allowed");
 assert.equal((await q("SELECT count(*)::int n FROM staff_screen_share_audit").first()).n>=3,true);
 assert.equal((await q("SELECT count(*)::int n FROM notifications WHERE employee_id='employee'").first()).n,1);
 console.log("PASS daily consent, denial notifications, department scoping, repeat request and employee response. LiveKit browser capture is tested in deployed Preview.");
}finally{await close();}
