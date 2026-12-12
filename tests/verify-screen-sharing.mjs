import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {findSharingPanelPlacement} from "../components/walshken/screen-sharing-placement.ts";
import {createHmac,randomBytes} from "node:crypto";
import {withPinnedTime} from "./helpers/pinned-time.mjs";
import {passwordHash} from "../lib/walshken/passwords.ts";
import {encryptSettings} from "../lib/walshken/server.ts";
import {TokenVerifier} from "livekit-server-sdk";
import {localRosterDatabase} from "../ops/import-employee-roster.mjs";
import {screenSharingAction,screenConsentVersion} from "../lib/walshken/screen-sharing.ts";
delete process.env.DATABASE_URL;
Object.assign(process.env,{NODE_ENV:"test",VERCEL_ENV:"preview",WALSHKEN_STAFF_IDENTITY_ENABLED:"1",WALSHKEN_SCREEN_SHARING_ENABLED:"1",WALSHKEN_IT_SUPER_ADMIN_ENABLED:"1",WALSHKEN_WORK_DATASET:"preview",WALSHKEN_OPTIONAL_ADMIN_MFA_ENABLED:"1",WALSHKEN_INTEGRATION_KEY_V2:randomBytes(32).toString("base64")});
const {db,close}=await localRosterDatabase(["ops/screen-sharing/install.sql","ops/screen-sharing/002-consent-lifecycle.sql","ops/screen-sharing/003-admin-live-view.sql"]);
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
 const employeeContext=ctx(people[3]);
 const ownerContext=ctx(people[0]),adminContext=ctx(people[1]);
 const passwordOnlyAdmin={actor:{...adminContext.actor,mfa_enabled:0},auth:{...adminContext.auth,mfa_verified_at:null}};
 const ownerPassword="Owner-"+randomBytes(20).toString("base64url"),ownerSecret=randomBytes(20);
 await q("INSERT INTO credentials(employee_id,password_hash) VALUES('owner',?)",await passwordHash(ownerPassword)).run();
 await q("INSERT INTO staff_mfa(employee_id,secret,setup_expires_at,confirmed_at,last_step) VALUES(?,?,?,?,?)","owner",await encryptSettings("staff-mfa:owner",{secret:ownerSecret.toString("base64")}),new Date(Date.now()+600000).toISOString(),new Date().toISOString(),0).run();
 const setPolicy=async(active)=>{
  const {last_step}=await q("SELECT last_step FROM staff_mfa WHERE employee_id='owner'").first();
  const timestamp=Date.now(),step=Math.max(Math.floor(timestamp/30000)-1,Number(last_step)+1);
  const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(step));
  const h=createHmac("sha1",ownerSecret).update(b).digest();
  const code=String((h.readUInt32BE(h.at(-1)&15)&0x7fffffff)%1000000).padStart(6,"0");
  return withPinnedTime(timestamp,()=>screenSharingAction(db,ownerContext,"set-admin-monitoring",{active,reason:"Reviewed Admin live monitoring policy.",password:ownerPassword,code,confirmed:true}));
 };
 assert.equal((await screenSharingAction(db,ownerContext,"dashboard",{})).canConfigureAdminMonitoring,true);
 await assert.rejects(()=>screenSharingAction(db,adminContext,"set-admin-monitoring",{active:true}),{status:403});
 await assert.rejects(()=>screenSharingAction(db,itContext,"set-admin-monitoring",{active:true}),{status:403});
 const allowed=await screenSharingAction(db,employeeContext,"consent",{decision:"Allowed",consentVersion:screenConsentVersion});
 assert.equal(allowed.decision,"Allowed");
 const status=await screenSharingAction(db,ctx(people[3]),"status",{});
 assert.equal(status.own.decision,"Allowed");
 const adminStatus=await screenSharingAction(db,ctx(people[1]),"dashboard",{});
 assert.equal(adminStatus.team.length,1);
 assert.equal(adminStatus.team[0].employeeId,"employee");
 assert.equal(adminStatus.canManage,true);assert.equal(adminStatus.canViewLive,false);assert.equal(adminStatus.adminLiveMonitoringEnabled,false);
 assert.equal(adminStatus.team[0].canViewMonitoring,false);
 assert.equal((await screenSharingAction(db,passwordOnlyAdmin,"dashboard",{})).team[0].session.decision,"Allowed");
 await assert.rejects(()=>screenSharingAction(db,adminContext,"audit",{employee:"employee"}),{status:403});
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
 const req=await screenSharingAction(db,passwordOnlyAdmin,"request-again",{employee:"employee2",reason:"Please share your work screen for technical support."});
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
 // Exercise the real server start/join/stop paths with an isolated provider-contract fixture.
 const signInExpiry=employeeContext.auth.expires_at;
 await q("INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'isolated screen sharing test')",employeeContext.auth.id,"employee",signInExpiry).run();
 await q("INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'isolated viewer test')",itContext.auth.id,"it-admin",itContext.auth.expires_at).run();
 await assert.rejects(()=>screenSharingAction(db,employeeContext,"start",{sessionId:allowed.sessionId}),{status:409});
 await q("INSERT INTO attendance(id,org_id,employee_id,starts_at,time_zone,release_stage,workflow_version) VALUES('active-screen-shift','walshken','employee',?,'UTC','preview',1)",new Date(Date.now()-60000).toISOString()).run();
 assert.equal((await screenSharingAction(db,employeeContext,"status",{})).own,null,"A new shift needs its own consent");
 const onShift=await screenSharingAction(db,employeeContext,"consent",{decision:"Allowed",consentVersion:screenConsentVersion});
 const settings={url:"wss://walshken-screen-test.livekit.cloud",apiKey:"isolated-screen-test",apiSecret:randomBytes(32).toString("hex")};
 process.env.WALSHKEN_SERVER_INTEGRATIONS=JSON.stringify({livekit:settings});
 const rooms=new Map(),participants=new Map(),originalFetch=globalThis.fetch,verifier=new TokenVerifier(settings.apiKey,settings.apiSecret);
 globalThis.fetch=async(url,opts)=>{
  assert.equal(new URL(url).origin,"https://walshken-screen-test.livekit.cloud");
  const action=new URL(url).pathname.split("/").at(-1),body=JSON.parse(opts.body);
  await verifier.verify(opts.headers.Authorization.replace(/^Bearer /,""));
  if(action==="CreateRoom"){const room={name:body.name,sid:"RM_"+body.name};rooms.set(body.name,room);return Response.json(room);}
  if(action==="ListParticipants")return Response.json({participants:participants.get(body.room)??[]});
  if(action==="DeleteRoom"){rooms.delete(body.room);participants.delete(body.room);return Response.json({});}
  if(action==="RemoveParticipant"){participants.set(body.room,(participants.get(body.room)??[]).filter(p=>p.identity!==body.identity));return Response.json({});}
  throw new Error("Unexpected screen-sharing provider call "+action);
 };
 try{
  const grant=await screenSharingAction(db,employeeContext,"start",{sessionId:onShift.sessionId});
  const publisherClaims=await verifier.verify(grant.token);
  assert.ok(grant.publisherKey);assert.equal(publisherClaims.video.canSubscribe,false);assert.deepEqual(publisherClaims.video.canPublishSources,["screen_share"]);
  const roomName=publisherClaims.video.room;
  assert.equal((await screenSharingAction(db,employeeContext,"publisher-heartbeat",{sessionId:onShift.sessionId,publisherKey:grant.publisherKey})).live,false);
  participants.set(roomName,[{identity:publisherClaims.sub,name:"Employee",sid:"PA_publisher",tracks:[{sid:"TR_screen",type:"VIDEO",source:"SCREEN_SHARE",muted:false}]}]);
  assert.equal((await screenSharingAction(db,employeeContext,"publisher-heartbeat",{sessionId:onShift.sessionId,publisherKey:grant.publisherKey})).live,true);
  const dashboard=await screenSharingAction(db,itContext,"dashboard",{});
  assert.equal(dashboard.team.find(x=>x.employeeId==="employee").session.live,true);
  await assert.rejects(()=>screenSharingAction(db,ctx(people[4]),"join",{sessionId:onShift.sessionId}),{status:403});
  await assert.rejects(()=>screenSharingAction(db,adminContext,"join",{sessionId:onShift.sessionId}),{status:403});
  await assert.rejects(()=>screenSharingAction(db,adminContext,"end-share",{sessionId:onShift.sessionId}),{status:403});
  assert.equal((await screenSharingAction(db,adminContext,"dashboard",{})).team.find(x=>x.employeeId==="employee").session.live,false);
  assert.equal((await setPolicy(true)).ok,true);
  const enabled=await screenSharingAction(db,{...adminContext,auth:{...adminContext.auth,id:"new-admin-session"}},"dashboard",{});
  assert.equal(enabled.adminLiveMonitoringEnabled,true);assert.equal(enabled.canViewLive,true);
  assert.equal(enabled.team.find(x=>x.employeeId==="employee").canViewMonitoring,true);
  assert.equal(enabled.team.find(x=>x.employeeId==="employee").session.live,true);
  assert.equal(enabled.team.find(x=>x.employeeId==="employee2").session.decision,"Denied");
  assert.equal((await screenSharingAction(db,passwordOnlyAdmin,"dashboard",{})).canManage,true);
  await assert.rejects(()=>screenSharingAction(db,passwordOnlyAdmin,"join",{sessionId:onShift.sessionId}),{status:403});
  await assert.rejects(()=>screenSharingAction(db,adminContext,"request-again",{employee:"other",reason:"An out of scope request must fail."}),{status:403});
  await q("UPDATE staff_screen_share_sessions SET decision_at=now()-interval '2 minutes' WHERE employee_id='employee2'").run();
  assert.equal((await screenSharingAction(db,adminContext,"request-again",{employee:"employee2",reason:"Optional work screen sharing request."})).ok,true);
  const repeat=await screenSharingAction(db,ctx(employee2),"status",{});
  await screenSharingAction(db,ctx(employee2),"respond",{requestId:repeat.pending.id,decision:"Denied",consentVersion:screenConsentVersion});
  const adminJoined=await screenSharingAction(db,adminContext,"join",{sessionId:onShift.sessionId});
  const adminClaims=await verifier.verify(adminJoined.token);
  assert.equal(adminClaims.name,"Admin");assert.equal(adminClaims.video.canPublish,false);assert.equal(adminClaims.video.canSubscribe,true);
  participants.get(roomName).push({identity:adminClaims.sub,name:adminClaims.name,sid:"PA_admin_viewer",tracks:[]});
  assert.deepEqual((await screenSharingAction(db,employeeContext,"publisher-heartbeat",{sessionId:onShift.sessionId,publisherKey:grant.publisherKey})).viewers,["Admin"]);
  assert.equal((await screenSharingAction(db,adminContext,"viewer-heartbeat",{viewerId:adminJoined.viewerId})).connected,true);
  assert.equal((await setPolicy(false)).disconnectPending,0);
  assert.equal(participants.get(roomName).some(p=>p.identity===adminClaims.sub),false);
  assert.equal(rooms.has(roomName),true,"Disabling Admin access must not stop employee sharing");
  await assert.rejects(()=>screenSharingAction(db,adminContext,"viewer-heartbeat",{viewerId:adminJoined.viewerId}),{status:403});
  await assert.rejects(()=>screenSharingAction(db,adminContext,"join",{sessionId:onShift.sessionId}),{status:403});
  await assert.rejects(()=>screenSharingAction(db,adminContext,"end-share",{sessionId:onShift.sessionId}),{status:403});
  const disabled=await screenSharingAction(db,{...adminContext,auth:{...adminContext.auth,id:"another-admin-session"}},"dashboard",{});
  assert.equal(disabled.canManage,true);assert.equal(disabled.canViewLive,false);assert.equal(disabled.adminLiveMonitoringEnabled,false);
  assert.equal(disabled.team.find(x=>x.employeeId==="employee").canViewMonitoring,false);
  assert.equal(disabled.team.find(x=>x.employeeId==="employee").session.decision,"Allowed");
  assert.equal(disabled.team.find(x=>x.employeeId==="employee2").session.decision,"Denied");
  await q("UPDATE staff_screen_share_sessions SET decision_at=now()-interval '2 minutes' WHERE employee_id='employee2'").run();
  assert.equal((await screenSharingAction(db,passwordOnlyAdmin,"request-again",{employee:"employee2",reason:"Optional sharing follow-up after policy change."})).ok,true);
  assert.ok((await screenSharingAction(db,passwordOnlyAdmin,"request-history",{employee:"employee2"})).rows.length>=2);
  // A stale client that presents an ended viewer identity cannot remain connected.
  participants.get(roomName).push({identity:adminClaims.sub,name:"Admin",sid:"PA_reconnect",tracks:[]});
  assert.deepEqual((await screenSharingAction(db,employeeContext,"publisher-heartbeat",{sessionId:onShift.sessionId,publisherKey:grant.publisherKey})).viewers,[]);
  assert.equal(participants.get(roomName).some(p=>p.identity===adminClaims.sub),false);
  const joined=await screenSharingAction(db,itContext,"join",{sessionId:onShift.sessionId});
  const viewerClaims=await verifier.verify(joined.token);assert.equal(viewerClaims.name,"Walshken IT");assert.equal(viewerClaims.video.canPublish,false);assert.equal(viewerClaims.video.canSubscribe,true);
  participants.get(roomName).push({identity:viewerClaims.sub,name:viewerClaims.name,sid:"PA_viewer",tracks:[]});
  assert.deepEqual((await screenSharingAction(db,employeeContext,"publisher-heartbeat",{sessionId:onShift.sessionId,publisherKey:grant.publisherKey})).viewers,["Walshken IT"]);
  assert.equal((await screenSharingAction(db,itContext,"viewer-heartbeat",{viewerId:joined.viewerId})).connected,true);
  await assert.rejects(()=>screenSharingAction(db,ctx(people[4]),"end-share",{sessionId:onShift.sessionId}),{status:403});
  await screenSharingAction(db,itContext,"end-share",{sessionId:onShift.sessionId});
  assert.equal(rooms.has(roomName),false);
  await assert.rejects(()=>screenSharingAction(db,itContext,"viewer-heartbeat",{viewerId:joined.viewerId}),{status:403});
  const restarted=await screenSharingAction(db,employeeContext,"start",{sessionId:onShift.sessionId});
  assert.notEqual(restarted.publisherKey,grant.publisherKey);
  await assert.rejects(()=>screenSharingAction(db,employeeContext,"stop",{sessionId:onShift.sessionId,publisherKey:grant.publisherKey}),{status:403});
  await assert.rejects(()=>screenSharingAction(db,employeeContext,"publisher-heartbeat",{sessionId:onShift.sessionId,publisherKey:grant.publisherKey}),{status:403});
  const restartedClaims=await verifier.verify(restarted.token);
  assert.equal(rooms.has(restartedClaims.video.room),true,"An old page must not end a new publication");
  await screenSharingAction(db,employeeContext,"revoke",{});
  assert.equal(rooms.has(restartedClaims.video.room),false);
  await assert.rejects(()=>screenSharingAction(db,itContext,"join",{sessionId:onShift.sessionId}),{status:403});
  const entries=await screenSharingAction(db,itContext,"audit",{employee:"employee"});
  assert.ok(entries.rows.some(x=>x.actor_id==="it-admin"&&x.event==="Authorized administrator ended sharing session"));
 }finally{globalThis.fetch=originalFetch;delete process.env.WALSHKEN_SERVER_INTEGRATIONS;}
 const layout=readFileSync(new URL("../app/staff/layout.tsx",import.meta.url),"utf8");
 const workspace=readFileSync(new URL("../components/walshken/workspace.tsx",import.meta.url),"utf8");
 const publisherSource=readFileSync(new URL("../components/walshken/screen-sharing.tsx",import.meta.url),"utf8");
 assert.match(layout,/<ScreenShareConsentPrompt key=\{employeeId\}/);
 assert.doesNotMatch(workspace,/<ScreenShareConsentPrompt/);
 assert.match(workspace,/<Link key=\{key\} href=\{href\(key\)\}/);
 assert.match(publisherSource,/const chosen=decision==="Allowed"&&data\?\.workActive\?chooseDisplay\(\):null/);
 assert.match(publisherSource,/p\.canViewMonitoring&&\(actor\.role==="admin"\|\|p\.session\?\.live\)/);
 assert.match(publisherSource,/>View Monitoring<\/button>/);
 assert.match(publisherSource,/data\?\.canConfigureAdminMonitoring&&/);
 // Test the actual placement algorithm against protected control rectangles.
 const rect=(left,top,right,bottom)=>({left,top,right,bottom});
 const layouts=[
  {name:"desktop",bounds:rect(8,8,1432,838),controls:[rect(0,0,230,900),rect(230,0,1440,60),rect(550,72,1440,134),rect(550,700,1440,846)]},
  {name:"mobile portrait",bounds:rect(8,8,382,780),controls:[rect(0,0,390,60),rect(0,66,390,132),rect(0,640,390,790)]},
  {name:"mobile keyboard",bounds:rect(8,8,382,366),controls:[rect(0,0,390,52),rect(0,54,390,104),rect(0,267,390,375)]},
  {name:"narrow workspace",bounds:rect(8,8,312,464),controls:[rect(0,0,320,55),rect(0,56,320,112),rect(0,310,320,472)]}
 ];
 for(const {name,bounds,controls} of layouts){
  const p=findSharingPanelPlacement(bounds,180,controls);
  assert.ok(p,name+" has a clear overlay position");
  assert.ok(p.left>=bounds.left&&p.top>=bounds.top&&p.left+p.width<=bounds.right&&p.top+p.height<=bounds.bottom,name+" stays within viewport");
  assert.ok(controls.every(r=>p.left+p.width<=r.left||p.left>=r.right||p.top+p.height<=r.top||p.top>=r.bottom),name+" does not obstruct protected controls");
 }
 assert.equal(findSharingPanelPlacement(rect(8,8,382,366),180,[rect(0,0,390,375)]),null);
 const widgetCss=readFileSync(new URL("../components/walshken/screen-sharing.css",import.meta.url),"utf8");
 assert.match(widgetCss,/grid-template-rows:minmax\(0,1fr\) var\(--screen-share-dock-height\)/);
 assert.match(widgetCss,/\.screen-share-panel\{position:fixed;/);
 assert.match(widgetCss,/\.screen-share-panel\[data-open=true\]\[data-positioned=true\]/);
 assert.match(publisherSource,/onPointerEnter=/);
 assert.match(publisherSource,/onPointerLeave=/);
 assert.match(publisherSource,/document\.addEventListener\("pointerdown",outside,true\)/);
 assert.match(publisherSource,/aria-expanded=\{expanded\}/);
 console.log("PASS responsive consent overlay geometry, independent fixed panel layout and pointer interaction contracts");
 console.log("PASS isolated screen-sharing consent, denial, repeat requests, default-off Admin monitoring policy, MFA-authorized enable/disable, scoped joins, active-viewer revocation, cached participant removal, consent management in both states, protected audits, shift-bound provider contract and navigation.");
}finally{await close();}
