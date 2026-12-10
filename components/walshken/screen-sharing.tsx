"use client";
import {useCallback,useEffect,useRef,useState,type FormEvent} from "react";
import {Room,RoomEvent,Track} from "livekit-client";
type Snapshot={own:any;pending:{id:string;reason:string;requesterLabel:string}|null;workActive:boolean;canManage:boolean;owner:boolean;it:boolean;team:any[];alerts:any[];candidates:any[]};
async function api(body?:Record<string,unknown>,team=false){const r=await fetch("/api/workspace/screen-sharing"+(team?"?team=1":""),{method:body?"POST":"GET",cache:"no-store",headers:body?{"Content-Type":"application/json"}:undefined,body:body?JSON.stringify(body):undefined});const j=await r.json();if(!r.ok)throw new Error(j.error??"Screen-sharing request failed.");return j;}
function ConsentDialog({onAnswer,busy,pending}:{onAnswer:(decision:"Allowed"|"Denied",requestId?:string)=>void;busy:boolean;pending:string|null}){
 return <div className="screen-consent-backdrop" role="dialog" aria-modal="true" aria-labelledby="screen-consent-title"><section className="screen-consent-card">
  <h2 id="screen-consent-title">Did you authorize to Walshken?</h2>
  <p id="screen-consent-purpose">Screen sharing and monitoring during your work shift.</p>
  <div className="row-actions"><button className="btn btn-blue" disabled={busy} aria-describedby="screen-consent-purpose" onClick={()=>onAnswer("Allowed",pending??undefined)}>YES</button><button className="btn btn-outline" disabled={busy} aria-describedby="screen-consent-purpose" onClick={()=>onAnswer("Denied",pending??undefined)}>NO</button></div>
  <details><summary>Screen-sharing policy</summary><p>YES permits optional sharing requests from authorized administrators and Walshken IT. Nothing is captured unless you explicitly choose a screen or tab in your browser. Active viewers are disclosed in the sharing status. You may decline, stop or revoke at any time. Access is audited.</p></details>
 </section></div>;
}
export function ScreenShareConsentPrompt(){
 const [data,setData]=useState<Snapshot|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[sharing,setSharing]=useState(false);
 const [room,setRoom]=useState<Room|null>(null),[video,setVideo]=useState<HTMLVideoElement|null>(null);
 const [viewers,setViewers]=useState<string[]>([]);
 const roomRef=useRef<Room|null>(null),trackRef=useRef<MediaStreamTrack|null>(null),sessionRef=useRef<string|null>(null),timer=useRef<ReturnType<typeof setInterval>|null>(null);
 const load=useCallback(async()=>{try{setData(await api());}catch(e){setError(e instanceof Error?e.message:"Unable to load sharing status.");}},[]);
 useEffect(()=>{void load();const t=setInterval(()=>void load(),15000);return()=>{clearInterval(t);if(timer.current)clearInterval(timer.current);trackRef.current?.stop();void roomRef.current?.disconnect();};},[load]);
 async function answer(decision:"Allowed"|"Denied",requestId?:string){
  setBusy(true);setError("");try{
   const result=await api(requestId?{action:"respond",requestId,decision,consentVersion:"work-tab-sharing-v2"}:{action:"consent",decision,consentVersion:"work-tab-sharing-v2"});
   await load();if(result.ok&&decision==="Allowed")setError("Permission saved. Select Start sharing when you are ready to share a screen or Walshken tab.");
  }catch(e){setError(e instanceof Error?e.message:"Permission could not be saved.");}finally{setBusy(false);}
 }
 async function start(){
  if(!data?.own?.id||data.own.decision!=="Allowed")return;
  setBusy(true);setError("");let capture:MediaStream|null=null;let client:Room|null=null;
  try{
   capture=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:15},audio:false});
   const track=capture.getVideoTracks()[0];if(!track)throw new Error("Choose a screen or Walshken tab in the browser.");
   const grant=await api({action:"start",sessionId:data.own.id});
   client=new Room({adaptiveStream:true,dynacast:true});client.on(RoomEvent.Disconnected,()=>setSharing(false));
   await client.connect(grant.serverUrl,grant.token);await client.localParticipant.publishTrack(track,{source:Track.Source.ScreenShare});
   roomRef.current=client;trackRef.current=track;sessionRef.current=data.own.id;setRoom(client);setSharing(true);
   track.addEventListener("ended",()=>void stop(),{once:true});
   if(timer.current)clearInterval(timer.current);
   timer.current=setInterval(()=>{const sid=sessionRef.current;if(sid)void api({action:"publisher-heartbeat",sessionId:sid}).then(x=>{if(!x.live)void stop();else setViewers(Array.isArray(x.viewers)?x.viewers:[]);}).catch(()=>void stop());},10000);
   await load();
  }catch(e){capture?.getTracks().forEach(t=>t.stop());await client?.disconnect();setError(e instanceof Error?e.message:"Screen sharing could not start.");}
  finally{setBusy(false);}
 }
 async function stop(){
  const sid=sessionRef.current;if(timer.current)clearInterval(timer.current);timer.current=null;
  if(trackRef.current){trackRef.current.onended=null;trackRef.current.stop();trackRef.current=null;}
  await roomRef.current?.disconnect();roomRef.current=null;setRoom(null);setSharing(false);setViewers([]);
  if(sid)try{await api({action:"stop",sessionId:sid});}catch(e){setError(e instanceof Error?e.message:"Stop request failed.");}
  sessionRef.current=null;await load();
 }
 async function revoke(){setBusy(true);try{if(sharing)await stop();await api({action:"revoke"});await load();}catch(e){setError(e instanceof Error?e.message:"Permission could not be revoked.");}finally{setBusy(false);}}
 const own=data?.own,pending=data?.pending;
 if(!data)return null;
 return <>
  {pending&&!sharing&&<p role="status">Optional sharing request from {pending.requesterLabel}. You may decline.</p>}
  {(!own||pending)&&!sharing&&<ConsentDialog onAnswer={(d,r)=>void answer(d,r)} busy={busy} pending={pending?.id??null}/>}
  {own?.decision==="Allowed"&&!sharing&&<aside className="screen-share-status" role="status"><span>Screen sharing is authorized for this shift.</span><button className="btn btn-blue btn-small" disabled={busy||!data.workActive||Boolean(pending)} onClick={()=>void start()}>Start sharing</button><button className="btn btn-outline btn-small" disabled={busy} onClick={()=>void revoke()}>Revoke permission</button></aside>}
  {sharing&&<aside className="screen-share-status" role="status"><span>Screen sharing is active. Your browser's sharing indicator is visible. {viewers.length?"Viewing: "+viewers.join(", "):"Checking connected viewers."}</span><button className="btn btn-danger btn-small" onClick={()=>void stop()}>Stop sharing</button><button className="btn btn-outline btn-small" disabled={busy} onClick={()=>void revoke()}>Revoke permission</button></aside>}
  {error&&<p role="alert" className="form-error">{error}</p>}
 </>;
}
export function ScreenSharingWorkspace({actor}:{actor:{id:string;name:string;role:string}}){
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[reason,setReason]=useState(""),[selected,setSelected]=useState(""),[room,setRoom]=useState<Room|null>(null),[viewerId,setViewerId]=useState<string|null>(null),[viewerVideo,setViewerVideo]=useState<HTMLVideoElement|null>(null);
 const roomRef=useRef<Room|null>(null),videoRef=useRef<HTMLVideoElement>(null),viewerTimer=useRef<ReturnType<typeof setInterval>|null>(null);
 const load=useCallback(async()=>{try{setData(await api(undefined,true));}catch(e){setError(e instanceof Error?e.message:"Unable to load monitoring dashboard.");}},[]);
 useEffect(()=>{void load();const t=setInterval(()=>void load(),12000);return()=>{clearInterval(t);if(viewerTimer.current)clearInterval(viewerTimer.current);void roomRef.current?.disconnect();};},[load]);
 async function act(body:Record<string,unknown>){setBusy(true);setError("");try{const result=await api(body);await load();return result;}catch(e){setError(e instanceof Error?e.message:"Request failed.");}finally{setBusy(false);}}
 async function view(sessionId:string){
  const grant=await act({action:"join",sessionId});if(!grant)return;
  const client=new Room({adaptiveStream:true,dynacast:true});client.on(RoomEvent.TrackSubscribed,track=>{if(track.kind===Track.Kind.Video&&videoRef.current)track.attach(videoRef.current);});client.on(RoomEvent.TrackUnsubscribed,track=>track.detach());client.on(RoomEvent.Disconnected,()=>setRoom(null));
  try{await client.connect(grant.serverUrl,grant.token);roomRef.current=client;setRoom(client);setViewerId(grant.viewerId);
   if(viewerTimer.current)clearInterval(viewerTimer.current);
   viewerTimer.current=setInterval(()=>{if(grant.viewerId)void api({action:"viewer-heartbeat",viewerId:grant.viewerId}).catch(()=>{void client.disconnect();setRoom(null);});},15000);
  }catch(e){await client.disconnect();setError(e instanceof Error?e.message:"Unable to connect to LiveKit.");}
 }
 async function leave(){if(viewerTimer.current)clearInterval(viewerTimer.current);viewerTimer.current=null;if(viewerId)await act({action:"leave-viewer",viewerId});await roomRef.current?.disconnect();roomRef.current=null;setRoom(null);setViewerId(null);}
 async function requestAgain(e:FormEvent){e.preventDefault();if(!selected)return;await act({action:"request-again",employee:selected,reason});setReason("");}
 async function ownerGrant(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=e.currentTarget,v=new FormData(form);await act({action:"grant",viewer:String(v.get("viewer")),kind:String(v.get("kind")),active:v.get("active")==="on",reason:String(v.get("reason")),password:String(v.get("password")),code:String(v.get("code")),confirmed:true});form.reset();}
 const manager=data?.canManage;
 return <main className="workspace-main" style={{maxWidth:1120,margin:"0 auto"}}><header className="workspace-title"><div><h1>Employee screen sharing</h1><p>Only employee-approved, active browser sharing sessions can be viewed.</p></div><a href="/staff/attendance" className="btn btn-outline">Attendance</a></header>
 {error&&<p role="alert" className="form-error">{error}</p>}
 {data&&!manager&&actor.role==="employee"&&<ScreenShareConsentPrompt/>}
 {manager&&<section className="staff-panel"><h2>Team permission status</h2><form className="action-form" onSubmit={requestAgain}><label>Employee<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Choose employee</option>{data?.team?.map(p=><option key={p.employeeId} value={p.employeeId}>{p.name} · {p.session?.status??"No decision"} · {p.signedIn?"Online":"Offline"}</option>)}</select></label><label>Reason<input value={reason} onChange={e=>setReason(e.target.value)} minLength={12} maxLength={240} required/></label><button className="btn btn-blue" disabled={busy||!selected}>Request Permission Again</button></form>
 <div className="table-scroll"><table className="staff-table"><thead><tr><th>Employee</th><th>Daily decision</th><th>Session</th><th>Action</th></tr></thead><tbody>{data?.team?.map(p=><tr key={p.employeeId}><td>{p.name} · {p.employeeNo}</td><td>{p.session?.decision??"Not answered"}</td><td>{p.session?.status??"—"}</td><td>{p.session?.live?<button className="btn btn-outline btn-small" onClick={()=>void view(p.session.id)}>View live screen</button>:p.requestPending?"Request pending":"—"}</td></tr>)}</tbody></table></div></section>}
 {(data?.alerts?.length??0)>0&&data&&<section className="staff-panel"><h2>Screen-sharing alerts</h2>{data.alerts.map(n=><p key={n.id}>{n.title}: {n.body} <button className="btn btn-outline btn-small" onClick={()=>void act({action:"ack-alert",id:n.id})}>Mark read</button></p>)}</section>}
 {room&&<section className="staff-panel"><h2>Live shared work tab</h2><video ref={videoRef} autoPlay playsInline style={{width:"100%",maxHeight:650,background:"#111"}}/><button className="btn btn-outline" onClick={()=>void leave()}>Close viewer</button></section>}
 {data?.owner&&<section className="staff-panel"><h2>Owner-only monitoring access</h2><p>Grant monitoring authority only to a separately appointed Super Admin. Your Owner password and fresh MFA code are required.</p><form className="action-form" onSubmit={ownerGrant}><label>Administrator<select name="viewer" required><option value="">Choose administrator</option>{data.candidates.map(p=><option key={p.id} value={p.id}>{p.name} · {p.employee_no} · {p.role}</option>)}</select></label><input type="hidden" name="kind" value="it"/><label><input type="checkbox" name="active"/> Active IT Super Admin grant</label><label>Reason<input name="reason" minLength={12} required/></label><label>Owner password<input type="password" name="password" autoComplete="current-password" required/></label><label>Fresh MFA code<input name="code" inputMode="numeric" pattern="[0-9]{6}" required/></label><label><input type="checkbox" name="confirm" required/> I authorize this change</label><button className="btn btn-blue" disabled={busy}>Save IT access</button></form></section>}
 <p className="form-note">Viewing is recorded under the administrator's own identity. Screen capture is not recorded by Walshken.</p>
 </main>;
}
