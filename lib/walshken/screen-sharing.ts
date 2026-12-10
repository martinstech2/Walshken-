import {AccessToken,TrackSource} from "livekit-server-sdk";
import {liveKitSettings,roomClient,providerCall,isMissing} from "./livekit";
import {all,audit,cookieValue,currentActor,digest,fail,id,needsStaffMfa,now,one,run,scope,staffActorWithAccess,str,throttle,type Actor,type Db} from "./server";
import {staffIdentityEnabled} from "./staff-identity-policy";
import {staffFeatureAllowed} from "./workspace-features";
import {permissionScope} from "./staff-permissions";
import {passwordMatches} from "./passwords";
import {verifyStaffMfa} from "./staff-mfa";

export const screenConsentVersion="work-tab-sharing-v2";
export const screenSharingEnabled=()=>process.env.WALSHKEN_SCREEN_SHARING_ENABLED==="1"&&staffIdentityEnabled();
const org="walshken";
const ownerNumber="WK-ADMIN-8D13CD95FE";
const stage=()=>process.env.WALSHKEN_WORK_DATASET==="preview"?"preview":"production";
const millis=(v:unknown)=>v instanceof Date?v.getTime():Date.parse(String(v));
const day=(a:Pick<Actor,"time_zone">)=>new Intl.DateTimeFormat("en-CA",{timeZone:a.time_zone||"UTC",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const at=(ms:number)=>new Date(ms).toISOString();
type AuthSession={id:string;expires_at:string;mfa_verified_at:string|null};
export type ScreenContext={actor:Actor;auth:AuthSession};
type Daily={id:string;org_id:string;employee_id:string;consent_date:string;decision:"Allowed"|"Denied";status:string;request_version:number;decision_at:string;expires_at:string;provider_room:string|null;publisher_identity:string|null;publisher_auth_session_id:string|null;attendance_id:string|null;consent_version:string|null;consent_auth_session_id:string|null;heartbeat_at:string|null;updated_at:string};
type Person=Actor & {mfa_enabled:number};
type Work={id:string;starts_at:string;shift_end:string|null};
type ViewLease={id:string;session_id:string;actor_id:string;auth_session_id:string;provider_identity:string;lease_expires_at:string;ended_at:string|null};
const enabled=()=>{if(!screenSharingEnabled())return fail(404,"Work-tab sharing is unavailable.");};
const mfaViewer=(ctx:ScreenContext)=>!!ctx.auth.mfa_verified_at&&!!ctx.actor.mfa_enabled&&["admin","super_admin","manager"].includes(ctx.actor.role);
const isOwner=(ctx:ScreenContext)=>mfaViewer(ctx)&&ctx.actor.role==="super_admin"&&ctx.actor.employee_no===ownerNumber;
export const itViewerLabel="Walshken IT";
async function activeIt(db:Db,a:Actor){
 if(process.env.WALSHKEN_IT_SUPER_ADMIN_ENABLED!=="1"||a.org_id!==org||a.role!=="super_admin"||a.employee_no===ownerNumber)return false;
 return Boolean(await one(db,"SELECT m.employee_id FROM staff_it_super_admin_members m JOIN employees e ON e.id=m.employee_id AND e.org_id=m.org_id WHERE m.org_id=? AND m.employee_id=? AND m.role_key='IT_SUPER_ADMIN' AND m.active AND e.role='super_admin' AND e.status='Active' AND e.employment_status<>'Ended'",org,a.id));
}
async function entitled(db:Db,ctx:ScreenContext){return await activeIt(db,ctx.actor)||mfaViewer(ctx);}
async function adminMonitoringEnabled(db:Db){
 return Boolean((await one<{enabled:boolean}>(db,"SELECT admin_live_monitoring_enabled AS enabled FROM organizations WHERE id=?",org))?.enabled);
}
// Consent administration is independent of permission to receive employee media.
async function consentEntitled(db:Db,ctx:ScreenContext){
 return ctx.actor.role==="admin"||await entitled(db,ctx);
}
async function viewEntitled(db:Db,ctx:ScreenContext){
 return await entitled(db,ctx)&&(ctx.actor.role!=="admin"||await adminMonitoringEnabled(db));
}
async function mayConfigureAdminMonitoring(db:Db,ctx:ScreenContext){
 return ctx.actor.role==="super_admin"&&mfaViewer(ctx)&&!await activeIt(db,ctx.actor);
}
async function itIdentity(db:Db,employee:string){
 return Boolean(await one(db,"SELECT employee_id FROM staff_it_super_admin_members WHERE org_id=? AND employee_id=? AND role_key='IT_SUPER_ADMIN'",org,employee));
}
export async function screenContext(db:Db,request:Request):Promise<ScreenContext>{
 enabled();
 const actor=await currentActor(db,request);
 if(!actor||actor.org_id!==org||actor.role==="guest"||needsStaffMfa(actor))return fail(403,"An active staff session is required.");
 if(!staffFeatureAllowed(actor,"attendance","view"))return fail(403,"Work-tab sharing is outside your authorized workspace.");
 const auth=await one<AuthSession>(db,"SELECT id,expires_at,mfa_verified_at FROM sessions WHERE id=? AND employee_id=? AND ended_at IS NULL AND expires_at>?",await digest(cookieValue(request.headers.get("cookie"))),actor.id,now());
 if(!auth)return fail(401,"Your staff session ended.");
 return {actor,auth};
}
async function member(db:Db,ctx:ScreenContext){return activeIt(db,ctx.actor);}
async function person(db:Db,id:string){
 return one<Person>(db,"SELECT e.*,CASE WHEN EXISTS(SELECT 1 FROM staff_mfa m WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL) THEN 1 ELSE 0 END AS mfa_enabled FROM employees e WHERE e.org_id=? AND e.id=? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'",org,id);
}
async function scopeFor(db:Db,actor:Actor,target:Actor,ignoreScopedGrant=false){
 if(actor.id===target.id||actor.org_id!==org||target.org_id!==org)return false;
 if(await activeIt(db,actor))return target.role==="employee";
 if(actor.role==="super_admin")return true;
 if(actor.role!=="admin"&&actor.role!=="manager")return false;
 if(!ignoreScopedGrant){
  const explicit=await one<{active:boolean}>(db,"SELECT active FROM staff_screen_share_access_grants WHERE org_id=? AND viewer_id=? AND employee_id=?",org,actor.id,target.id);
  if(explicit?.active===false)return false;
 }
 const fallback=scope(actor,"e",false);
 if(!staffFeatureAllowed(actor,"attendance","view"))return false;
 const permissions=permissionScope(actor.permissions??[],"people.read","e",fallback);
 return Boolean(await one(db,"SELECT e.id FROM employees e WHERE e.org_id=? AND e.id=? AND "+permissions.sql,org,target.id,...permissions.args));
}
async function canManageConsent(db:Db,ctx:ScreenContext,targetId:string){
 if(!await consentEntitled(db,ctx))return false;
 const target=await person(db,targetId);
 return target?scopeFor(db,ctx.actor,target,ctx.actor.role==="admin"):false;
}
async function canView(db:Db,ctx:ScreenContext,targetId:string){
 if(!await viewEntitled(db,ctx))return false;
 const target=await person(db,targetId);
 return target?scopeFor(db,ctx.actor,target):false;
}
async function work(db:Db,employee:string):Promise<Work|null>{
 return one<Work>(db,"SELECT a.id,a.starts_at,s.ends_at AS shift_end FROM attendance a LEFT JOIN shifts s ON s.id=a.shift_id AND s.org_id=a.org_id WHERE a.org_id=? AND a.employee_id=? AND a.release_stage=? AND a.workflow_version=1 AND a.ends_at IS NULL AND (s.id IS NULL OR (s.state='Published' AND s.ends_at>?)) AND NOT EXISTS(SELECT 1 FROM breaks b WHERE b.attendance_id=a.id AND b.ends_at IS NULL AND b.voided_at IS NULL) ORDER BY a.starts_at DESC LIMIT 1",org,employee,stage(),now());
}
async function daily(db:Db,a:Actor,lock=false){
 return one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE org_id=? AND employee_id=? AND consent_date=?::date"+(lock?" FOR UPDATE":""),org,a.id,day(a));
}
function currentConsent(row:Daily|null,ctx:ScreenContext,active:Work|null){
 return Boolean(row&&row.consent_version===screenConsentVersion&&row.consent_auth_session_id===ctx.auth.id&&millis(row.expires_at)>Date.now()&&(!active||row.attendance_id===active.id));
}
function consentExpiry(ctx:ScreenContext,active:Work|null){
 return at(Math.min(Date.now()+12*3600000,millis(ctx.auth.expires_at),active?.shift_end?millis(active.shift_end):Infinity));
}
function dateKey(v:unknown){return v instanceof Date?v.toISOString().slice(0,10):String(v).slice(0,10);}
async function log(db:Db,a:Actor,subject:string,sid:string|null,event:string,detail:Record<string,unknown>={}){
 await run(db,"INSERT INTO staff_screen_share_audit(id,org_id,session_id,employee_id,actor_id,event,detail) VALUES(?,?,?,?,?,?,?::jsonb)",id(),org,sid,subject,a.id,event,JSON.stringify(detail));
 await audit(db,a,event,"screen-share",sid).run();
}
async function alert(db:Db,recipient:string,subject:string,sid:string,title:string,body:string){
 // Monitoring notices deliberately do not enter the email/push outbox.
 await run(db,"INSERT INTO staff_screen_share_alerts(id,org_id,session_id,employee_id,recipient_id,title,body) VALUES(?,?,?,?,?,?,?)",id(),org,sid,subject,recipient,title,body);
}
async function denial(db:Db,a:Actor,sid:string){
 const admins=await all<Person>(db,"SELECT e.*,CASE WHEN EXISTS(SELECT 1 FROM staff_mfa m WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL) THEN 1 ELSE 0 END AS mfa_enabled FROM employees e WHERE e.org_id=? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role IN('admin','super_admin') AND e.id<>?",org,a.id);
 for(const p of admins){const effective=await staffActorWithAccess(db,p);if(await scopeFor(db,effective,a,effective.role==="admin"))await alert(db,p.id,a.id,sid,"Screen sharing declined",a.name+" declined voluntary work-tab sharing.");}
}
function publicDaily(s:Daily|null){
 if(!s||s.consent_version!==screenConsentVersion)return null;
 const expired=millis(s.expires_at)<=Date.now();
 const live=s.status==="Sharing"&&!expired&&Boolean(s.heartbeat_at)&&Date.now()-millis(s.heartbeat_at)<25000;
 return {id:s.id,decision:s.decision,status:expired&&s.status!=="Denied"?"Expired":s.status==="Sharing"&&!live?"Disconnected":s.status,live,decisionAt:s.decision_at,expiresAt:s.expires_at};
}
async function snapshot(db:Db,ctx:ScreenContext,team=false){
 const a=ctx.actor,s=await daily(db,a),active=await work(db,a.id);
 const valid=currentConsent(s,ctx,active);
 const request=s&&valid?await one<{id:string;reason:string;requested_by:string}>(db,"SELECT id,reason,requested_by FROM staff_screen_share_requests WHERE org_id=? AND employee_id=? AND session_id=? AND request_version=? AND status='Pending'",org,a.id,s.id,s.request_version):null;
 const fromIt=request?await itIdentity(db,request.requested_by):false;
 const pending=request?{id:request.id,reason:fromIt?"Optional work-tab sharing request from Walshken IT.":request.reason,requesterLabel:fromIt?itViewerLabel:"Authorized administrator"}:null;
 const alerts=await all<{id:string;employee_id:string;title:string;body:string;created_at:string;read_at:string|null}>(db,"SELECT id,employee_id,title,body,created_at,read_at FROM staff_screen_share_alerts WHERE org_id=? AND recipient_id=? ORDER BY created_at DESC LIMIT 40",org,a.id);
 const visibleAlerts=[];for(const n of alerts)if(n.employee_id===a.id||await canManageConsent(db,ctx,n.employee_id))visibleAlerts.push(n);
 const people: {employeeId:string;name:string;employeeNo:string;session:ReturnType<typeof publicDaily>;signedIn:boolean;requestPending:boolean;canViewMonitoring:boolean}[]=[];
 const canManage=await consentEntitled(db,ctx);
 const adminLiveMonitoringEnabled=(a.role==="admin"||a.role==="super_admin")?await adminMonitoringEnabled(db):false;
 const canViewLive=await entitled(db,ctx)&&(a.role!=="admin"||adminLiveMonitoringEnabled);
 const canConfigureAdminMonitoring=team&&await mayConfigureAdminMonitoring(db,ctx);
 if(team&&canManage){
  const rows=await all<Person>(db,"SELECT * FROM employees WHERE org_id=? AND id<>? AND status='Active' AND employment_status<>'Ended' AND role='employee' ORDER BY name,id",org,a.id);
  for(const p of rows)if(await scopeFor(db,a,p,a.role==="admin")){
   const row=await daily(db,p),signedIn=!!await one(db,"SELECT id FROM sessions WHERE employee_id=? AND ended_at IS NULL AND expires_at>? LIMIT 1",p.id,now());
   const requestPending=Boolean(row&&await one(db,"SELECT id FROM staff_screen_share_requests WHERE session_id=? AND status='Pending' AND request_version=?",row.id,row.request_version));
   const canViewMonitoring=canViewLive&&await scopeFor(db,a,p);
   const details=publicDaily(row);
   const session=details&&a.role==="admin"&&!canViewMonitoring?{...details,status:details.status==="Expired"?"Expired":details.decision,live:false}:details;
   people.push({employeeId:p.id,name:p.name,employeeNo:p.employee_no,session,signedIn,requestPending,canViewMonitoring});
  }
 }
 const owner=isOwner(ctx),it=await member(db,ctx);
 let candidates:{id:string;name:string;employee_no:string;role:string;it_granted:boolean}[]=[];
 if(team&&owner)candidates=await all(db,"SELECT e.id,e.name,e.employee_no,e.role,EXISTS(SELECT 1 FROM staff_it_super_admin_members m WHERE m.employee_id=e.id AND m.org_id=e.org_id AND m.active) AS it_granted FROM employees e WHERE e.org_id=? AND e.id<>? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role IN('admin','super_admin','manager') ORDER BY e.name",org,a.id);
 return {own:valid?publicDaily(s):null,pending,workActive:Boolean(active),canManage,canViewLive,canConfigureAdminMonitoring,adminLiveMonitoringEnabled,owner,it,team:people,alerts:visibleAlerts,candidates};
}
async function currentShare(db:Db,s:Daily){
 if(s.consent_version!==screenConsentVersion||s.decision!=="Allowed"||!["Allowed","Sharing"].includes(s.status)||!s.provider_room||!s.publisher_identity||!s.publisher_auth_session_id||!s.attendance_id||millis(s.expires_at)<=Date.now())return false;
 const employee=await person(db,s.employee_id);
 if(!employee||dateKey(s.consent_date)!==day(employee))return false;
 const active=await work(db,s.employee_id);
 return active?.id===s.attendance_id&&Boolean(await one(db,"SELECT id FROM sessions WHERE id=? AND employee_id=? AND ended_at IS NULL AND expires_at>?",s.publisher_auth_session_id,s.employee_id,now()));
}
async function closeRoom(db:Db,actor:Actor,s:Daily,event:string){
 const closing=await db.transaction(async tx=>{
  const latest=await one<Daily>(tx,"SELECT * FROM staff_screen_share_sessions WHERE id=? AND org_id=? FOR UPDATE",s.id,org);
  // A delayed page-unload request must never close a newer publication of the same daily consent.
  if(!latest||latest.provider_room!==s.provider_room||latest.publisher_identity!==s.publisher_identity)return false;
  const changed=await run(tx,"UPDATE staff_screen_share_sessions SET status='Stopped',ended_at=now(),updated_at=now(),heartbeat_at=NULL WHERE id=? AND org_id=? AND status IN('Allowed','Sharing')",s.id,org);
  const viewers=await run(tx,"UPDATE staff_screen_share_viewers SET ended_at=now() WHERE session_id=? AND org_id=? AND ended_at IS NULL",s.id,org);
  if(changed.count||viewers.count)await log(tx,actor,s.employee_id,s.id,event);
  return Boolean(s.provider_room)||Boolean(changed.count);
 });
 if(!closing)return;
 if(s.provider_room){
  const room=s.provider_room;
  try{
   const settings=await liveKitSettings(db);
   try{await roomClient(settings).deleteRoom(room);}catch(e){if(!isMissing(e))throw e;}
   await run(db,"UPDATE staff_screen_share_sessions SET provider_room=NULL,publisher_identity=NULL,publisher_auth_session_id=NULL,heartbeat_at=NULL WHERE id=? AND org_id=? AND provider_room=? AND status IN('Stopped','Denied','Expired')",s.id,org,room);
  }catch(e){console.error("Walshken screen room cleanup pending");}
 }
}
async function providerParticipants(db:Db,s:Daily){
 if(!s.provider_room)return fail(409,"No active shared work tab.");
 const settings=await liveKitSettings(db),client=roomClient(settings),room=s.provider_room;
 const participants=await providerCall(()=>client.listParticipants(room));
 return {settings,client,room,participants,live:participants.some(p=>p.identity===s.publisher_identity&&p.tracks.some(t=>t.source===TrackSource.SCREEN_SHARE&&!t.muted))};
}
async function removeViewerParticipant(db:Db,room:string,identity:string){
 const settings=await liveKitSettings(db);
 // Cloud removal invalidates cached viewer tokens as well as disconnecting the client.
 const options=new URL(settings.url).hostname.endsWith(".livekit.cloud")?{revokeTokenTs:BigInt(Math.floor(Date.now()/1000)+2)}:undefined;
 try{await roomClient(settings).removeParticipant(room,identity,options);}catch(e){if(!isMissing(e))throw e;}
}
async function endViewer(db:Db,actor:Actor,lease:ViewLease,s:Daily,reason:string){
 await db.transaction(async tx=>{
  const changed=await run(tx,"UPDATE staff_screen_share_viewers SET ended_at=now() WHERE id=? AND ended_at IS NULL",lease.id);
  if(changed.count)await log(tx,actor,s.employee_id,s.id,reason,{viewerId:lease.id,viewerActorId:lease.actor_id});
 });
 if(s.provider_room){try{await removeViewerParticipant(db,s.provider_room,lease.provider_identity);}catch(e){console.error("Walshken screen viewer disconnect pending");return false;}}
 return true;
}
async function token(db:Db,room:string,identity:string,name:string,publish:boolean){
 const settings=await liveKitSettings(db);
 const access=new AccessToken(settings.apiKey,settings.apiSecret,{identity,name,ttl:45});
 access.addGrant({room,roomJoin:true,canPublish:publish,canPublishSources:publish?[TrackSource.SCREEN_SHARE]:[],canSubscribe:!publish,canPublishData:false,canUpdateOwnMetadata:false});
 return {token:await access.toJwt(),serverUrl:settings.url};
}
async function changeGrant(db:Db,ctx:ScreenContext,data:Record<string,unknown>){
 if(!isOwner(ctx))return fail(403,"Only the designated Owner can assign monitoring entitlements.");
 const a=ctx.actor,target=str(data.viewer,"administrator",80),kind=str(data.kind,"grant type",16),active=data.active;
 if(target===a.id||!["it","scoped"].includes(kind)||typeof active!=="boolean"||data.confirmed!==true)return fail(400,"Confirm the separate administrator and grant action.");
 const reason=str(data.reason,"authorization reason",240),password=str(data.password,"Owner password",160),code=str(data.code,"authenticator code",6);
 if(reason.length<12||!/^\d{6}$/.test(code))return fail(400,"Record the authorization reason and fresh authenticator code.");
 await throttle(db,"screen-grant:"+a.id,5,300000);
 return db.transaction(async tx=>{
  await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",org);
  const current=await one<{password_hash:string}>(tx,"SELECT c.password_hash FROM employees e JOIN credentials c ON c.employee_id=e.id WHERE e.id=? AND e.org_id=? AND e.employee_no=? AND e.role='super_admin' AND e.status='Active' FOR UPDATE OF e,c",a.id,org,ownerNumber);
  if(!current||!await passwordMatches(password,current.password_hash))return fail(401,"Owner reauthentication failed.");
  await verifyStaffMfa(tx,a.id,code,true);
  const recipient=await person(tx,target);
  if(!recipient||(kind!=="it"&&!recipient.mfa_enabled))return fail(409,"The receiving administrator must be active and eligible for this grant.");
  if(kind==="it"){
   if(recipient.role!=="super_admin")return fail(409,"Use a separately appointed Super Admin account for the IT entitlement.");
   await run(tx,"INSERT INTO staff_it_super_admin_members(employee_id,org_id,role_key,active,changed_by,changed_at) VALUES(?,?,'IT_SUPER_ADMIN',?,?,now()) ON CONFLICT(employee_id) DO UPDATE SET active=EXCLUDED.active,changed_by=EXCLUDED.changed_by,changed_at=now()",target,org,active,a.id);
   await log(tx,a,target,null,active?"IT_SUPER_ADMIN granted":"IT_SUPER_ADMIN revoked",{reason});
  }else{
   const employee=str(data.employee,"employee",80),subject=await person(tx,employee);
   if(!subject||employee===target||!["admin","manager"].includes(recipient.role)||recipient.role==="manager"&&subject.manager_id!==target)return fail(400,"Select an eligible administrator and assigned employee.");
   await run(tx,"INSERT INTO staff_screen_share_access_grants(org_id,viewer_id,employee_id,active,changed_by) VALUES(?,?,?,?,?) ON CONFLICT(org_id,viewer_id,employee_id) DO UPDATE SET active=EXCLUDED.active,changed_by=EXCLUDED.changed_by,changed_at=now()",org,target,employee,active,a.id);
   await log(tx,a,employee,null,active?"Scoped screen access granted":"Scoped screen access revoked",{viewer:target,reason});
  }
  return {ok:true};
 });
}
// The role-wide switch uses the existing organization policy row, audit trail,
 // scoped grants and viewer leases; it never creates or modifies employee consent.
async function changeAdminMonitoringPolicy(db:Db,ctx:ScreenContext,data:Record<string,unknown>){
 if(!await mayConfigureAdminMonitoring(db,ctx))return fail(403,"An MFA-verified Super Admin is required to configure Admin monitoring.");
 const a=ctx.actor,active=data.active;
 if(typeof active!=="boolean"||data.confirmed!==true)return fail(400,"Confirm the Admin monitoring policy change.");
 const reason=str(data.reason,"authorization reason",240),password=str(data.password,"current password",160),code=str(data.code,"authenticator code",6);
 if(reason.length<12||!/^\d{6}$/.test(code))return fail(400,"Record a reason and fresh authenticator code.");
 await throttle(db,"admin-monitoring-policy:"+a.id,5,300000);
 const leases=await db.transaction(async tx=>{
  await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",org);
  const current=await one<{password_hash:string}>(tx,"SELECT c.password_hash FROM employees e JOIN credentials c ON c.employee_id=e.id WHERE e.id=? AND e.org_id=? AND e.role='super_admin' AND e.status='Active' AND e.employment_status<>'Ended' FOR UPDATE OF e,c",a.id,org);
  if(!current||await activeIt(tx,a)||!await passwordMatches(password,current.password_hash))return fail(401,"Super Admin reauthentication failed.");
  await verifyStaffMfa(tx,a.id,code,true);
  await run(tx,"UPDATE organizations SET admin_live_monitoring_enabled=? WHERE id=?",active,org);
  await log(tx,a,a.id,null,active?"Admin live monitoring enabled":"Admin live monitoring disabled",{reason});
  return active?[]:all<ViewLease>(tx,"SELECT v.* FROM staff_screen_share_viewers v JOIN employees e ON e.id=v.actor_id AND e.org_id=v.org_id WHERE v.org_id=? AND e.role='admin' AND v.ended_at IS NULL",org);
 });
 let disconnectPending=0;
 for(const lease of leases){
  const row=await one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE org_id=? AND id=?",org,lease.session_id);
  if(row&&!await endViewer(db,a,lease,row,"Admin live monitoring permission disabled"))disconnectPending++;
 }
 return {ok:true,active,disconnectPending};
}
export async function screenSharingAction(db:Db,ctx:ScreenContext,action:string,data:Record<string,unknown>){
 enabled();const a=ctx.actor;
 if(action==="status"||action==="dashboard")return snapshot(db,ctx,action==="dashboard");
 if(action==="grant")return changeGrant(db,ctx,data);
 if(action==="set-admin-monitoring")return changeAdminMonitoringPolicy(db,ctx,data);
 if(action==="consent"){
  const decision=data.decision;if(decision!=="Allowed"&&decision!=="Denied")return fail(400,"Choose Yes or No.");
  if(data.consentVersion!==screenConsentVersion)return fail(409,"Read the current work-tab sharing notice first.");
  const previous=await daily(db,a),activeWork=await work(db,a.id);
  if(previous?.provider_room&&!currentConsent(previous,ctx,activeWork))await closeRoom(db,a,previous,"Previous sharing consent ended");
  return db.transaction(async tx=>{
   await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",org);
   const old=await daily(tx,a,true),active=await work(tx,a.id);
   if(currentConsent(old,ctx,active))return fail(409,"Your current decision is already saved.");
   if(old?.provider_room)return fail(409,"Stop the earlier share before reviewing this notice.");
   const sid=old?.id??id(),expiry=consentExpiry(ctx,active);
   if(old){
    await run(tx,"UPDATE staff_screen_share_requests SET status='Expired',responded_at=now() WHERE session_id=? AND status='Pending'",sid);
    await run(tx,"UPDATE staff_screen_share_sessions SET decision=?,status=?,decision_at=now(),consent_version=?,consent_auth_session_id=?,attendance_id=?,expires_at=?,started_at=NULL,ended_at=NULL,updated_at=now() WHERE id=?",decision,decision,screenConsentVersion,ctx.auth.id,active?.id??null,expiry,sid);
   }else await run(tx,"INSERT INTO staff_screen_share_sessions(id,org_id,employee_id,consent_date,decision,status,decision_at,expires_at,consent_version,consent_auth_session_id,attendance_id) VALUES(?,?,?,?::date,?,?,now(),?,?,?,?)",sid,org,a.id,day(a),decision,decision,expiry,screenConsentVersion,ctx.auth.id,active?.id??null);
   await log(tx,a,a.id,sid,"Employee chose "+decision,{notice:screenConsentVersion,attendanceId:active?.id??null});
   if(decision==="Denied")await denial(tx,a,sid);
   return {ok:true,sessionId:sid,decision};
  });
 }
 if(action==="revoke"){
  const row=await db.transaction(async tx=>{
   const row=await daily(tx,a,true);
   if(!row||row.consent_version!==screenConsentVersion)return fail(404,"Your sharing authorization is unavailable.");
   await run(tx,"UPDATE staff_screen_share_sessions SET decision='Denied',status='Denied',decision_at=now(),ended_at=now(),heartbeat_at=NULL,updated_at=now() WHERE id=? AND org_id=? AND employee_id=?",row.id,org,a.id);
   await run(tx,"UPDATE staff_screen_share_requests SET status='Cancelled',responded_at=now() WHERE session_id=? AND status='Pending'",row.id);
   await log(tx,a,a.id,row.id,"Employee revoked screen-sharing consent");
   await denial(tx,a,row.id);
   return row;
  });
  if(row.provider_room)await closeRoom(db,a,row,"Sharing ended after employee revoked consent");
  return {ok:true,decision:"Denied"};
 }
 if(action==="request-again"){
  const employee=str(data.employee,"employee",80),reason=str(data.reason,"support purpose",240);
  if(reason.length<12||!await canManageConsent(db,ctx,employee))return fail(403,"An authorized employee and support reason are required.");
  const target=await person(db,employee);if(!target)return fail(404,"Employee unavailable.");
  return db.transaction(async tx=>{
   const row=await daily(tx,target,true);
   if(!row||row.consent_version!==screenConsentVersion||row.provider_room||millis(row.expires_at)<=Date.now())return fail(409,"A new optional request requires a current employee decision and no active sharing session.");
   const pending=await one(tx,"SELECT id FROM staff_screen_share_requests WHERE session_id=? AND status='Pending'",row.id);
   if(pending)return fail(409,"A permission request is already pending.");
   if(Date.now()-millis(row.decision_at)<60000)return fail(429,"Wait one minute before requesting permission again.");
   const rid=id(),version=row.request_version+1,fromIt=await activeIt(tx,a);
   await run(tx,"UPDATE staff_screen_share_sessions SET request_version=?,updated_at=now() WHERE id=?",version,row.id);
   await run(tx,"INSERT INTO staff_screen_share_requests(id,org_id,session_id,employee_id,requested_by,request_version,status,reason) VALUES(?,?,?,?,?,?,'Pending',?)",rid,org,row.id,employee,a.id,version,reason);
   await alert(tx,employee,employee,row.id,"Optional work-tab sharing request",(fromIt?itViewerLabel:"An authorized administrator")+" requested support sharing. You may decline.");
   await log(tx,a,employee,row.id,"Optional sharing follow-up requested",{requestId:rid,requestVersion:version});
   return {ok:true};
  });
 }
 if(action==="respond"){
  const decision=data.decision,rid=str(data.requestId,"request",80);
  if((decision!=="Allowed"&&decision!=="Denied")||data.consentVersion!==screenConsentVersion)return fail(400,"Read the notice and choose Yes or No.");
  return db.transaction(async tx=>{
   const row=await daily(tx,a,true);
   if(!row||!currentConsent(row,ctx,await work(tx,a.id))||row.provider_room)return fail(409,"The request is no longer available.");
   const request=await one<{id:string}>(tx,"SELECT id FROM staff_screen_share_requests WHERE id=? AND org_id=? AND employee_id=? AND session_id=? AND request_version=? AND status='Pending' FOR UPDATE",rid,org,a.id,row.id,row.request_version);
   if(!request)return fail(404,"The request is no longer available.");
   await run(tx,"UPDATE staff_screen_share_requests SET status=?,responded_at=now() WHERE id=?",decision==="Allowed"?"Accepted":"Denied",rid);
   const active=await work(tx,a.id);
   await run(tx,"UPDATE staff_screen_share_sessions SET decision=?,status=?,decision_at=now(),consent_auth_session_id=?,attendance_id=?,expires_at=?,updated_at=now() WHERE id=?",decision,decision,ctx.auth.id,active?.id??null,consentExpiry(ctx,active),row.id);
   await log(tx,a,a.id,row.id,"Employee answered optional sharing request",{decision,requestId:rid});
   if(decision==="Denied")await denial(tx,a,row.id);
   return {ok:true,decision,sessionId:row.id};
  });
 }
 if(action==="start"){
  const sid=str(data.sessionId,"session",80);
  const previous=await daily(db,a);
  if(previous?.id===sid&&previous.provider_room&&previous.publisher_auth_session_id===ctx.auth.id&&
    (["Stopped","Denied","Expired"].includes(previous.status)||Date.now()-millis(previous.heartbeat_at??previous.updated_at)>45000)){
   await closeRoom(db,a,previous,"Stale screen-sharing publication closed");
  }
  return db.transaction(async tx=>{
   const row=await daily(tx,a,true),active=await work(tx,a.id);
   if(!row||row.id!==sid||!currentConsent(row,ctx,active)||row.decision!=="Allowed"||row.provider_room||!active)return fail(409,"An approved current shift and explicit browser sharing are required.");
   if(await one(tx,"SELECT id FROM staff_screen_share_requests WHERE session_id=? AND status='Pending'",sid))return fail(409,"Answer the pending permission request before sharing.");
   const until=Math.min(millis(row.expires_at),millis(ctx.auth.expires_at),millis(active.starts_at)+12*3600000,active.shift_end?millis(active.shift_end):Infinity);
   if(!Number.isFinite(until)||until<=Date.now())return fail(409,"The shift has ended.");
   const room="wk-screen-"+(process.env.VERCEL_ENV==="preview"?"preview-":"")+id(),identity="publisher-"+id();
   const settings=await liveKitSettings(tx);
   await providerCall(()=>roomClient(settings).createRoom({name:room,emptyTimeout:60,departureTimeout:15,maxParticipants:8}));
   await run(tx,"UPDATE staff_screen_share_sessions SET provider_room=?,publisher_identity=?,publisher_auth_session_id=?,attendance_id=?,expires_at=?,status='Allowed',started_at=NULL,ended_at=NULL,heartbeat_at=NULL,updated_at=now() WHERE id=?",room,identity,ctx.auth.id,active.id,at(until),row.id);
   await log(tx,a,a.id,row.id,"Work-tab publisher authorized");
   return {ok:true,...await token(tx,room,identity,a.name,true),sessionId:row.id,publisherKey:identity,expiresAt:at(until)};
  });
 }
 if(action==="publisher-heartbeat"){
  const sid=str(data.sessionId,"session",80);
  const row=await one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE id=? AND org_id=? AND employee_id=? AND publisher_auth_session_id=?",sid,org,a.id,ctx.auth.id);
  if(!row||(data.publisherKey!==undefined&&data.publisherKey!==row.publisher_identity))return fail(403,"Share unavailable.");
  if(!await currentShare(db,row)){if(row.status!=="Stopped")await closeRoom(db,a,row,"Share ended at shift or session boundary");return fail(409,"Sharing has ended.");}
  const remote=await providerParticipants(db,row);
  if(!remote.live){if(row.status==="Sharing"){await closeRoom(db,a,row,"Publisher track ended");return fail(409,"The shared work tab is no longer live.");}return {live:false,viewers:[]};}
  const leases=await all<ViewLease&{viewer_role:string}>(db,"SELECT v.*,e.role AS viewer_role FROM staff_screen_share_viewers v JOIN employees e ON e.id=v.actor_id AND e.org_id=v.org_id WHERE v.org_id=? AND v.session_id=? AND v.ended_at IS NULL",org,sid);
  const adminEnabled=leases.some(v=>v.viewer_role==="admin")?await adminMonitoringEnabled(db):false;
  const visible:string[]=[],authorized=new Set<string>();
  for(const v of leases){
   const p=remote.participants.find(x=>x.identity===v.provider_identity);
   if(millis(v.lease_expires_at)<=Date.now()||v.viewer_role==="admin"&&!adminEnabled){
    if(!await endViewer(db,a,v,row,"Viewer lease expired or permission revoked"))return fail(502,"A viewer could not be disconnected. Sharing must stop.");
    continue;
   }
   authorized.add(v.provider_identity);
   if(p)visible.push(await itIdentity(db,v.actor_id)?itViewerLabel:(p.name||"Authorized administrator"));
  }
  // Re-check already connected participants, including a revoked cached token
  // that reconnected after the lease was ended.
  for(const participant of remote.participants){
   if(participant.identity!==row.publisher_identity&&!authorized.has(participant.identity)){
    try{await removeViewerParticipant(db,remote.room,participant.identity);}catch{return fail(502,"An unauthorized participant could not be disconnected. Sharing must stop.");}
   }
  }
  const update=await run(db,"UPDATE staff_screen_share_sessions SET status='Sharing',started_at=COALESCE(started_at,now()),heartbeat_at=now(),updated_at=now() WHERE id=? AND status IN('Allowed','Sharing') AND publisher_auth_session_id=? AND publisher_identity=? AND provider_room=?",sid,ctx.auth.id,row.publisher_identity,row.provider_room);
  if(!update.count)return fail(409,"Sharing has ended.");
  return {live:true,viewers:visible};
 }
 if(action==="join"){
  const sid=str(data.sessionId,"session",80);
  const row=await one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE id=? AND org_id=? AND status='Sharing' AND heartbeat_at>now()-interval '25 seconds'",sid,org);
  if(!row||!await canView(db,ctx,row.employee_id)||!await currentShare(db,row))return fail(403,"No authorized active share is available.");
  const remote=await providerParticipants(db,row);if(!remote.live)return fail(409,"The employee is not currently sharing.");
  const viewerId=id(),identity="viewer-"+viewerId;
  return db.transaction(async tx=>{
   // Serialize viewer-token issuance with the role-wide policy switch.
   if(a.role==="admin")await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",org);
   const locked=await one<Daily>(tx,"SELECT * FROM staff_screen_share_sessions WHERE id=? AND org_id=? AND status='Sharing' FOR UPDATE",sid,org);
   if(!locked||locked.provider_room!==row.provider_room||!await canView(tx,ctx,row.employee_id)||!await currentShare(tx,locked))return fail(409,"Share or permission changed.");
   await run(tx,"INSERT INTO staff_screen_share_viewers(id,org_id,session_id,actor_id,auth_session_id,provider_identity,lease_expires_at) VALUES(?,?,?,?,?,?,?)",viewerId,org,sid,a.id,ctx.auth.id,identity,at(Date.now()+45000));
   await log(tx,a,row.employee_id,sid,"Authorized viewer token issued",{viewerId});
   return {ok:true,...await token(tx,remote.room,identity,await activeIt(tx,a)?itViewerLabel:a.name,false),viewerId,sessionId:sid};
  });
 }
 if(action==="viewer-heartbeat"||action==="leave-viewer"){
  const vid=str(data.viewerId,"viewer",80);
  const v=await one<ViewLease>(db,"SELECT * FROM staff_screen_share_viewers WHERE id=? AND org_id=? AND actor_id=? AND auth_session_id=? AND ended_at IS NULL",vid,org,a.id,ctx.auth.id);
  if(!v)return fail(403,"Viewer authorization ended.");
  const row=await one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE id=? AND org_id=?",v.session_id,org);
  if(!row)return fail(404,"Share unavailable.");
  if(action==="leave-viewer"){await endViewer(db,a,v,row,"Viewer disconnected");return {ok:true};}
  if(millis(v.lease_expires_at)<=Date.now()||row.status!=="Sharing"||!row.heartbeat_at||Date.now()-millis(row.heartbeat_at)>=25000||!await canView(db,ctx,row.employee_id)||!await currentShare(db,row)){await endViewer(db,a,v,row,"Viewer authorization ended");return fail(403,"Viewer authorization ended.");}
  const remote=await providerParticipants(db,row);
  if(!remote.live){await endViewer(db,a,v,row,"Shared tab ended");return fail(409,"The employee stopped sharing.");}
  const present=remote.participants.some(p=>p.identity===v.provider_identity);
  if(present)await run(db,"UPDATE staff_screen_share_viewers SET lease_expires_at=? WHERE id=? AND ended_at IS NULL",at(Date.now()+30000),vid);
  return {ok:true,connected:present};
 }
 if(action==="stop"){
  const sid=str(data.sessionId,"session",80);
  const row=await one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE id=? AND org_id=? AND employee_id=?",sid,org,a.id);
  if(!row)return fail(404,"Your sharing session is unavailable.");
  if(!row.provider_room)return {ok:true};
  if(row.publisher_auth_session_id!==ctx.auth.id||(data.publisherKey!==undefined&&data.publisherKey!==row.publisher_identity))return fail(403,"This browser publication is no longer current.");
  await closeRoom(db,a,row,"Employee stopped sharing");
  return {ok:true};
 }
 if(action==="end-share"){
  const sid=str(data.sessionId,"session",80);
  const row=await one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE id=? AND org_id=? AND provider_room IS NOT NULL AND status IN('Allowed','Sharing')",sid,org);
  if(!row||!await canView(db,ctx,row.employee_id))return fail(403,"No authorized sharing session is available to end.");
  await closeRoom(db,a,row,"Authorized administrator ended sharing session");
  return {ok:true};
 }
 if(action==="ack-alert"){
  await run(db,"UPDATE staff_screen_share_alerts SET read_at=now() WHERE id=? AND org_id=? AND recipient_id=?",str(data.id,"alert",80),org,a.id);return {ok:true};
 }
 if(action==="audit"){
  const employee=str(data.employee,"employee",80);
  if(!await canView(db,ctx,employee))return fail(403,"Audit scope unavailable.");
  const privileged=isOwner(ctx)||await activeIt(db,a);
  const offset=typeof data.offset==="number"&&Number.isSafeInteger(data.offset)&&data.offset>=0?Math.min(data.offset,100000):0;
  const rows=await all(db,`SELECT l.id,l.event,l.created_at,${privileged?"e.name AS actor_name,l.actor_id,l.employee_id,l.detail,":"CASE WHEN EXISTS(SELECT 1 FROM staff_it_super_admin_members m WHERE m.org_id=l.org_id AND m.employee_id=l.actor_id AND m.role_key='IT_SUPER_ADMIN') THEN 'Walshken IT' ELSE e.name END AS actor_name,"}l.session_id FROM staff_screen_share_audit l JOIN employees e ON e.id=l.actor_id AND e.org_id=l.org_id WHERE l.org_id=? AND l.employee_id=? ORDER BY l.created_at DESC,l.id DESC LIMIT 100 OFFSET ?`,org,employee,offset);
  return {rows,nextOffset:rows.length===100?offset+100:null};
 }
 if(action==="request-history"){
  const employee=str(data.employee,"employee",80);
  if(!await canManageConsent(db,ctx,employee))return fail(403,"Request history scope unavailable.");
  const privileged=isOwner(ctx)||await activeIt(db,a);
  const offset=typeof data.offset==="number"&&Number.isSafeInteger(data.offset)&&data.offset>=0?Math.min(data.offset,100000):0;
  const rows=await all(db,`SELECT r.id,r.session_id,r.status,r.created_at,r.responded_at,${privileged?"r.requested_by,r.employee_id,r.reason,e.name AS requester_name":"CASE WHEN EXISTS(SELECT 1 FROM staff_it_super_admin_members m WHERE m.org_id=r.org_id AND m.employee_id=r.requested_by AND m.role_key='IT_SUPER_ADMIN') THEN 'Walshken IT' ELSE e.name END AS requester_name"} FROM staff_screen_share_requests r JOIN employees e ON e.id=r.requested_by AND e.org_id=r.org_id WHERE r.org_id=? AND r.employee_id=? ORDER BY r.created_at DESC,r.id DESC LIMIT 100 OFFSET ?`,org,employee,offset);
  return {rows,nextOffset:rows.length===100?offset+100:null};
 }
 return fail(400,"Unknown work-tab sharing action.");
}
export async function endScreenShareForEmployee(db:Db,actor:Actor,reason:string,authSessionId?:string){
 if(!screenSharingEnabled())return;
 const rows=await all<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE org_id=? AND employee_id=? AND provider_room IS NOT NULL AND status IN('Allowed','Sharing')"+(authSessionId?" AND publisher_auth_session_id=?":""),org,actor.id,...(authSessionId?[authSessionId]:[]));
 for(const row of rows)await closeRoom(db,actor,row,reason);
 if(authSessionId){
  const viewers=await all<ViewLease>(db,"SELECT * FROM staff_screen_share_viewers WHERE org_id=? AND actor_id=? AND auth_session_id=? AND ended_at IS NULL",org,actor.id,authSessionId);
  for(const v of viewers){const row=await one<Daily>(db,"SELECT * FROM staff_screen_share_sessions WHERE org_id=? AND id=?",org,v.session_id);if(row)await endViewer(db,actor,v,row,reason);}
 }
}
