import { all,audit,currentActor,fail,needsStaffMfa,one,orgId,run,staffActorWithAccess,throttle,type Actor,type Db } from "./server";
import {staffIdentityEnabled} from "./staff-identity-policy";
import {passwordMatches} from "./passwords";
import {verifyStaffMfa} from "./staff-mfa";
import {adminNav,staffNav,roleNames} from "./catalog";
import {canOpen} from "./views";
import {staffFeatureAllowed,workspaceActions,workspaceFeatures,type WorkspaceFeature} from "./workspace-features";
import {hasAction} from "./staff-authority";
import {staffActions,type StaffAction} from "./staff-permissions";

export const IT_SUPER_ADMIN="IT_SUPER_ADMIN" as const;
const ownerNo="WK-ADMIN-8D13CD95FE";
export const itSupportEnabled=()=>process.env.WALSHKEN_IT_SUPER_ADMIN_ENABLED==="1"&&staffIdentityEnabled();
export const designatedOwner=(actor:Actor)=>actor.org_id===orgId&&actor.employee_no===ownerNo&&actor.role==="super_admin"&&actor.status==="Active"&&actor.employment_status!=="Ended";
async function installed(db:Db){
 const state=await one<{present:boolean}>(db,"SELECT to_regclass('staff_it_super_admin_members') IS NOT NULL AS present");
 return state?.present===true;
}
export async function hasProtectedItGrant(db:Db,organization:string,employee:string){
 if(!await installed(db))return false;
 return Boolean(await one(db,"SELECT employee_id FROM staff_it_super_admin_members WHERE org_id=? AND employee_id=? AND role_key=? AND active=true",organization,employee,IT_SUPER_ADMIN));
}
export async function itAccess(db:Db,actor:Actor){
 if(!itSupportEnabled()||actor.org_id!==orgId||actor.role!=="super_admin"||actor.status!=="Active"||actor.employment_status==="Ended"||!actor.mfa_enabled||needsStaffMfa(actor)||!await installed(db))return null;
 const owner=designatedOwner(actor),member=await hasProtectedItGrant(db,actor.org_id,actor.id);
 return owner||member?{owner,member}:null;
}
export async function requireItActor(db:Db,request:Request){
 const actor=await currentActor(db,request);
 if(!actor)return fail(401,"Sign in using your own staff credentials.");
 const access=await itAccess(db,actor);
 if(!access)return fail(403,"An explicitly granted IT role or designated Owner session with MFA is required.");
 return {actor,access};
}
export async function itDirectory(db:Db,actor:Actor){
 const access=await itAccess(db,actor);
 if(!access)return fail(403,"IT support access is required.");
 const people=await all(db,`SELECT e.id,e.name,e.employee_no,e.role,e.status,e.employment_status,
 EXISTS(SELECT 1 FROM staff_mfa m WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL) AS mfa_confirmed,
 EXISTS(SELECT 1 FROM staff_it_super_admin_members r WHERE r.employee_id=e.id AND r.org_id=e.org_id AND r.active AND r.role_key=?) AS it_granted
 FROM employees e WHERE e.org_id=? ORDER BY e.name,e.id`,IT_SUPER_ADMIN,actor.org_id);
 const diagnostics=await one(db,`SELECT
 (SELECT count(*)::int FROM employees e WHERE e.org_id=? AND e.status='Active' AND e.employment_status<>'Ended') AS active_accounts,
 (SELECT count(*)::int FROM sessions s JOIN employees e ON e.id=s.employee_id WHERE e.org_id=? AND s.ended_at IS NULL AND s.expires_at>?) AS active_sessions,
 (SELECT count(*)::int FROM audit a WHERE a.org_id=? AND a.created_at>?) AS audit_events`,
 actor.org_id,actor.org_id,new Date().toISOString(),actor.org_id,new Date(Date.now()-86400000).toISOString());
 return {access,people,diagnostics};
}
const short=(v:unknown,max:number)=>typeof v==="string"?v.trim().slice(0,max):"";
export async function changeItGrant(db:Db,actor:Actor,data:Record<string,unknown>){
 const access=await itAccess(db,actor);
 if(!access?.owner)return fail(403,"Only the designated Owner can grant or revoke IT Super Admin.");
 const target=short(data.employee,80),action=data.action,reason=short(data.reason,240);
 const password=typeof data.password==="string"?data.password:"",code=short(data.code,10);
 if(!target||target===actor.id||!["grant","revoke"].includes(String(action))||reason.length<12||data.confirmed!==true||!password||password.length>160||!/^\d{6}$/.test(code))return fail(400,"Confirm the selected separate account, authorization reason, current Owner password and fresh MFA code.");
 await throttle(db,"it-role:"+actor.id,6,300000);
 return db.transaction(async tx=>{
  await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",actor.org_id);
  const owner=await one<{password_hash:string}>(tx,`SELECT c.password_hash FROM employees e JOIN credentials c ON c.employee_id=e.id
  WHERE e.id=? AND e.org_id=? AND e.employee_no=? AND e.role='super_admin' AND e.status='Active' AND e.employment_status<>'Ended' FOR UPDATE OF e,c`,actor.id,actor.org_id,ownerNo);
  if(!owner||!await passwordMatches(password,owner.password_hash))return fail(401,"Owner reauthentication failed.");
  await verifyStaffMfa(tx,actor.id,code,true);
  const person=await one<{role:string;status:string;employment_status:string;employee_no:string;mfa:boolean}>(tx,`SELECT e.role,e.status,e.employment_status,e.employee_no,
   EXISTS(SELECT 1 FROM staff_mfa m WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL) AS mfa FROM employees e WHERE e.org_id=? AND e.id=? FOR UPDATE OF e`,actor.org_id,target);
  if(!person||person.employee_no===ownerNo)return fail(404,"Separate account unavailable.");
  if(action==="grant"){
   if(person.role!=="super_admin"||person.status!=="Active"||person.employment_status==="Ended"||!person.mfa||!await one(tx,"SELECT employee_id FROM credentials WHERE employee_id=? AND temporary_password_expires_at IS NULL",target))return fail(409,"Complete the existing Super Admin appointment and MFA enrollment first.");
   await run(tx,`INSERT INTO staff_it_super_admin_members(employee_id,org_id,role_key,active,changed_by,changed_at) VALUES(?,?,?,true,?,now())
    ON CONFLICT(employee_id) DO UPDATE SET active=true,changed_by=EXCLUDED.changed_by,changed_at=EXCLUDED.changed_at WHERE staff_it_super_admin_members.org_id=EXCLUDED.org_id`,target,actor.org_id,IT_SUPER_ADMIN,actor.id);
  }else{
   const changed=await run(tx,"UPDATE staff_it_super_admin_members SET active=false,changed_by=?,changed_at=now() WHERE org_id=? AND employee_id=? AND role_key=? AND active=true",actor.id,actor.org_id,target,IT_SUPER_ADMIN);
   if(changed.count!==1)return fail(409,"No active IT grant.");
  }
  await run(tx,"UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL",new Date().toISOString(),target);
  await audit(tx,actor,IT_SUPER_ADMIN+" "+String(action)+": "+reason,"system role",target).run();
  return {ok:true,message:action==="grant"?"Granted. Sign in again with MFA.":"IT grant revoked. Base role preserved; sessions ended."};
 });
}
export async function inspectStaffAccess(db:Db,actor:Actor,data:Record<string,unknown>){
 if(!(await itAccess(db,actor))?.member)return fail(403,"Explicit IT Super Admin grant required.");
 const target=short(data.employee,80),reason=short(data.reason,240);
 if(!target||reason.length<12)return fail(400,"Choose an employee and record the support purpose.");
 await throttle(db,"it-inspect:"+actor.id,40,60000);
 return db.transaction(async tx=>{
  await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",actor.org_id);
  if(!(await itAccess(tx,actor))?.member)return fail(403,"The IT grant is unavailable.");
  const subject=await one<Actor>(tx,`SELECT e.*,CASE WHEN EXISTS(SELECT 1 FROM staff_mfa m WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL) THEN 1 ELSE 0 END AS mfa_enabled FROM employees e WHERE e.org_id=? AND e.id=?`,actor.org_id,target);
  if(!subject)return fail(404,"Staff account unavailable.");
  const effective=await staffActorWithAccess(tx,subject);
  const active=effective.status==="Active"&&effective.employment_status!=="Ended",enroll=needsStaffMfa(effective);
  const nav=[...staffNav.flatMap(g=>g.items.map(i=>({group:g.title,key:i[0],label:i[1]}))),...adminNav.map(i=>({group:"Administration",key:i[0],label:i[1]}))];
  // No notification, message, presence update, subject token, or subject session.
  // Retain normal security accountability under the actual authenticated operator.
  await audit(tx,actor,"IT support access inspection: "+reason,"employee",target).run();
  return {operator:{id:actor.id,name:actor.name,systemRole:IT_SUPER_ADMIN},subject:{id:effective.id,name:effective.name,employeeNo:effective.employee_no,role:roleNames[effective.role],customRole:effective.customRoleName??null,status:effective.status,requiresEnrollment:enroll},
   navigation:nav.map(n=>({...n,available:active&&(!enroll||n.key==="profile")&&canOpen(effective,n.key)})),
   featureGates:Object.entries(workspaceFeatures).map(([key,label])=>({feature:label,actions:workspaceActions.filter(action=>active&&!enroll&&staffFeatureAllowed(effective,key as WorkspaceFeature,action))})),
   scopedActions:Object.entries(staffActions).map(([key,label])=>({action:label,available:active&&!enroll&&hasAction(effective,key as StaffAction)}))};
 });
}
