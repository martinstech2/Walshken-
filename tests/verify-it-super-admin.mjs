import assert from "node:assert/strict";
import {randomBytes,createHmac} from "node:crypto";
import {localRosterDatabase} from "../ops/import-employee-roster.mjs";
import {passwordHash} from "../lib/walshken/passwords.ts";
import {encryptSettings} from "../lib/walshken/server.ts";
import {itAccess,itDirectory,changeItGrant,inspectStaffAccess,hasProtectedItGrant,IT_SUPER_ADMIN} from "../lib/walshken/it-super-admin.ts";
delete process.env.DATABASE_URL;
Object.assign(process.env,{NODE_ENV:"test",WALSHKEN_IT_SUPER_ADMIN_ENABLED:"1",WALSHKEN_STAFF_IDENTITY_ENABLED:"1",WALSHKEN_INTEGRATION_KEY_V2:randomBytes(32).toString("base64")});
const {db,close}=await localRosterDatabase(["ops/it-super-admin/install.sql"]);
const q=(sql,...args)=>db.prepare(sql,args);
const secret=randomBytes(20),pw="Fixture-"+randomBytes(24).toString("base64url");
function otp(step){const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(step));const h=createHmac("sha1",secret).update(b).digest();return String((h.readUInt32BE(h.at(-1)&15)&0x7fffffff)%1000000).padStart(6,"0");}
try{
 const owner={id:"fixture-owner",org_id:"walshken",employee_no:"WK-ADMIN-8D13CD95FE",name:"Fixture Owner",role:"super_admin",status:"Active",employment_status:"Active",mfa_enabled:1};
 const support={...owner,id:"fixture-support",employee_no:"IT-1",name:"Support"};
 const ordinary={...owner,id:"fixture-other",employee_no:"ADMIN-1",name:"Other admin"};
 const employee={...owner,id:"fixture-employee",employee_no:"EMP-1",name:"Employee",role:"employee",mfa_enabled:0};
 for(const p of [owner,support,ordinary,employee]){
 await q("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role) VALUES(?,?,?,?,?,?,?)",p.id,p.org_id,p.employee_no,p.name,p.id+"@example.test",p.id,p.role).run();
 if(p.role==="super_admin"){await q("INSERT INTO credentials(employee_id,password_hash) VALUES(?,?)",p.id,await passwordHash(pw)).run();
 await q("INSERT INTO staff_mfa(employee_id,secret,setup_expires_at,confirmed_at,last_step) VALUES(?,?,?,?,0)",p.id,await encryptSettings("staff-mfa:"+p.id,{secret:secret.toString("base64")}),new Date(Date.now()+600000).toISOString(),new Date().toISOString()).run();}
 }
 assert.equal(await itAccess(db,support),null);
 assert.equal(await itAccess(db,ordinary),null);
 assert.equal(await itAccess(db,employee),null);
 assert.deepEqual(await itAccess(db,owner),{owner:true,member:false});
 const step=Math.floor(Date.now()/30000),data={employee:support.id,action:"grant",reason:"Authorized support assignment",password:pw,code:otp(step),confirmed:true};
 await assert.rejects(()=>changeItGrant(db,ordinary,data),{status:403});
 await assert.rejects(()=>changeItGrant(db,{...owner,mfa_enabled:0},data),{status:403});
 await assert.rejects(()=>inspectStaffAccess(db,ordinary,{employee:employee.id,reason:"Authorized support investigation"}),{status:403});
 await changeItGrant(db,owner,data);
 assert.deepEqual(await itAccess(db,support),{owner:false,member:true});
 assert.equal(await itAccess(db,{...support,mfa_enabled:0}),null);
 assert.equal(await hasProtectedItGrant(db,"walshken",support.id),true);
 await assert.rejects(()=>changeItGrant(db,support,{...data,employee:ordinary.id}),{status:403});
 const result=await inspectStaffAccess(db,support,{employee:employee.id,reason:"Authorized support investigation"});
 assert.equal(result.operator.id,support.id);assert.equal(result.operator.systemRole,IT_SUPER_ADMIN);assert.equal(result.subject.id,employee.id);
 assert.equal(result.navigation.find(n=>n.key==="roles")?.available,false);
 assert.equal((await q("SELECT actor_id FROM audit WHERE action LIKE 'IT support access inspection:%'").first()).actor_id,support.id);
 assert.equal((await q("SELECT count(*)::int n FROM sessions").first()).n,0);
 assert.equal((await q("SELECT count(*)::int n FROM notifications").first()).n,0);
 assert.equal((await itDirectory(db,support)).people.length,4);
 const last=await q("SELECT last_step FROM staff_mfa WHERE employee_id=?",owner.id).first();
 const next=Math.max(Math.floor(Date.now()/30000),Number(last.last_step)+1);
 await changeItGrant(db,owner,{...data,action:"revoke",code:otp(next)});
 assert.equal(await itAccess(db,support),null);
 assert.equal(await hasProtectedItGrant(db,"walshken",support.id),false);
 assert.equal((await q("SELECT role FROM employees WHERE id=?",support.id).first()).role,"super_admin");
 console.log("PASS Owner-only IT grant, MFA gating, audited access inspection, no subject session or notification, revocation and preserved base roles");
}finally{await close();}
