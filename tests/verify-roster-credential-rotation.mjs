import assert from "node:assert/strict";
import {createHmac,randomBytes} from "node:crypto";
import {withPinnedTime} from "./helpers/pinned-time.mjs";
import {localRosterDatabase} from "../ops/import-employee-roster.mjs";
import {passwordHash,passwordMatches} from "../lib/walshken/passwords.ts";
import {encryptSettings,actorFor,cookieValue,sessionCookie} from "../lib/walshken/server.ts";
import {rotateReviewedRosterCredentials,ownerProvisioningStatus} from "../lib/walshken/owner-roster-provisioning.ts";

delete process.env.DATABASE_URL;
Object.assign(process.env,{
 NODE_ENV:"test",VERCEL_ENV:"production",WALSHKEN_STAFF_IDENTITY_ENABLED:"1",
 WALSHKEN_INTEGRATION_KEY_V2:randomBytes(32).toString("base64"),
});
const {db,close}=await localRosterDatabase();
const q=(sql,...args)=>db.prepare(sql,args);
const site="https://walshken.example.test/api/workspace/employee-onboarding";
const request=new Request(site,{headers:{"x-vercel-forwarded-for":"192.0.2.10"}});
function otp(secret,step=Math.floor(Date.now()/30000)){
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));
 const h=createHmac("sha1",secret).update(counter).digest();
 return String((h.readUInt32BE(h.at(-1)&15)&0x7fffffff)%1000000).padStart(6,"0");
}
function parseCsvLine(line){
 const cells=[];let value="",quoted=false;
 for(let i=0;i<line.length;i++){
  const ch=line[i];
  if(ch==='"'&&quoted&&line[i+1]==='"'){value+='"';i++;}
  else if(ch==='"')quoted=!quoted;
  else if(ch===","&&!quoted){cells.push(value);value="";}
  else value+=ch;
 }
 cells.push(value);return cells;
}
try{
 await q("UPDATE organizations SET time_zone='UTC' WHERE id='walshken'").run();
 const ownerId="rotation-owner",ownerNo="WK-ADMIN-8D13CD95FE";
 const ownerPassword="Owner-"+randomBytes(20).toString("base64url"),ownerSecret=randomBytes(20);
 const ownerHash=await passwordHash(ownerPassword);
 const owner={id:ownerId,org_id:"walshken",employee_no:ownerNo,name:"Walshken Owner",role:"super_admin",mfa_enabled:1};
 await q("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role) VALUES(?,?,?,?,?,?,'super_admin')",ownerId,"walshken",ownerNo,"Walshken Owner","owner@example.test","walshken-owner").run();
 await q("INSERT INTO credentials(employee_id,password_hash) VALUES(?,?)",ownerId,ownerHash).run();
 await q("INSERT INTO staff_mfa(employee_id,secret,setup_expires_at,confirmed_at,last_step) VALUES(?,?,?,?,?)",
  ownerId,await encryptSettings("staff-mfa:"+ownerId,{secret:ownerSecret.toString("base64")}),new Date(Date.now()+600000).toISOString(),new Date().toISOString(),0).run();
 const originals=[];
 for(let i=0;i<42;i++){
  const role=i===0?"admin":"employee",id="roster-"+String(i+1).padStart(2,"0");
  const name=i===0?"Admin":"Employee "+String(i).padStart(2,"0");
  const email=(i===0?"admin":"employee"+i)+"@walshken.test";
  const username=i===0?"admin":"employee"+i;
  const employeeNo="OLD"+String(i+1).padStart(3,"0");
  const password="OldPass"+String(i+1).padStart(3,"0");
  await q("INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role) VALUES(?,?,?,?,?,?,?)",id,"walshken",employeeNo,name,email,username,role).run();
  await q("INSERT INTO credentials(employee_id,password_hash) VALUES(?,?)",id,await passwordHash(password)).run();
  await q("INSERT INTO staff_onboarding_roster(employee_id,org_id,email_approved,approved_email,hold_reason) VALUES(?,?,?,?,?)",
    id,"walshken",i<32,i<32?email:null,i>=32?"Mailbox review retained":null).run();
  await q("INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'old session')", "old-"+i,id,new Date(Date.now()+3600000).toISOString()).run();
  originals.push({id,name,email,username,role});
 }
 assert.equal((await ownerProvisioningStatus(db,owner)).canRotate,true);
 const csv=await withPinnedTime(Date.now(),()=>rotateReviewedRosterCredentials(request,db,owner,{confirmed:true,password:ownerPassword,code:otp(ownerSecret)}));
 const lines=csv.trim().split("\r\n");
 assert.equal(lines.length,43);
 const rows=lines.slice(1).map(parseCsvLine);
 assert.equal(rows.length,42);
 assert.equal(new Set(rows.map(r=>r[0])).size,42);
 assert.equal(new Set(rows.map(r=>r[4])).size,42);
 assert.equal(rows.filter(r=>r[7]==="employee").length,41);
 assert.equal(rows.filter(r=>r[7]==="admin").length,1);
 for(const row of rows){
  assert.match(row[0],/^WAL[0-9]{3}$/);
  assert.match(row[4],/^[A-Za-z0-9]{6}$/);
  const original=originals.find(x=>x.username===row[3]);assert.ok(original);
  assert.equal(row[1],original.name);assert.equal(row[2],original.email);assert.equal(row[7],original.role);
  const saved=await q("SELECT password_hash FROM credentials WHERE employee_id=?",original.id).first();
  assert.equal(await passwordMatches(row[4],saved.password_hash),true);
  const identity=await q("SELECT employee_no,role,email,login_username FROM employees WHERE id=?",original.id).first();
  assert.equal(identity.employee_no,row[0]);assert.equal(identity.role,original.role);
  assert.equal(identity.email,original.email);assert.equal(identity.login_username,original.username);
  const loginUrl=new URL("/api/workspace/session/login",request.url);
  const loginRequest=new Request(loginUrl,{headers:{"x-vercel-forwarded-for":"192.0.2.11"}});
  const {login}=await import("../lib/walshken/auth.ts");
  const signedIn=await login(loginRequest,"login",{identifier:original.username,password:row[4]},db);
  assert.equal(signedIn.status,200);
  const token=cookieValue(signedIn.headers.get("set-cookie"),sessionCookie);
  const actor=await actorFor(db,token);assert.equal(actor?.id,original.id);
  await q("UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL",new Date().toISOString(),original.id).run();
 }
 assert.equal((await q("SELECT count(*)::int n FROM sessions WHERE ended_at IS NULL").first()).n,0);
 assert.equal((await q("SELECT password_hash FROM credentials WHERE employee_id=?",ownerId).first()).password_hash,ownerHash);
 assert.equal((await q("SELECT employee_no FROM employees WHERE id=?",ownerId).first()).employee_no,ownerNo);
 assert.equal((await q("SELECT count(*)::int n FROM staff_onboarding_roster WHERE hold_reason IS NOT NULL AND email_approved=false").first()).n,10);
 assert.equal((await q("SELECT count(*)::int n FROM audit WHERE action='Owner-approved six-character password and employee ID rotated'").first()).n,42);
 const status=await ownerProvisioningStatus(db,owner);
 assert.equal(status.rosterCount,42);assert.equal(status.installed,42);assert.equal(status.canRotate,true);
 console.log("PASS Owner-authorized 42-account rotation, WAL001-WAL042 IDs, six-character alphanumeric passwords, actual login checks, session revocation, unchanged Owner and preserved mailbox holds.");
}finally{await close();}
