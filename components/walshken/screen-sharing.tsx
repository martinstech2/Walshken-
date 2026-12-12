"use client";
import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {useRouter} from "next/navigation";
import Link from "next/link";
import {Room,RoomEvent,Track,type RemoteTrack} from "livekit-client";
import {Icon} from "./brand";
import {findSharingPanelPlacement,type SharingRect} from "./screen-sharing-placement";
type Snapshot={own:any;pending:{id:string;reason:string;requesterLabel:string}|null;workActive:boolean;canManage:boolean;canViewLive:boolean;canConfigureAdminMonitoring:boolean;adminLiveMonitoringEnabled:boolean;owner:boolean;it:boolean;team:any[];alerts:any[];candidates:any[]};
async function api(body?:Record<string,unknown>,team=false,keepalive=false){const r=await fetch("/api/workspace/screen-sharing"+(team?"?team=1":""),{method:body?"POST":"GET",cache:"no-store",keepalive,headers:body?{"Content-Type":"application/json"}:undefined,body:body?JSON.stringify(body):undefined});const j=await r.json();if(!r.ok)throw new Error(j.error??"Screen-sharing request failed.");return j;}
function ConsentDialog({onAnswer,busy,pending}:{onAnswer:(decision:"Allowed"|"Denied",requestId?:string)=>void;busy:boolean;pending:string|null}){
 return <div className="screen-consent-backdrop" role="dialog" aria-modal="true" aria-labelledby="screen-consent-title" aria-describedby="screen-consent-purpose"><section className="screen-consent-card">
  <h2 id="screen-consent-title">Did you authorize to Walshken?</h2>
  <p id="screen-consent-purpose">Screen sharing and monitoring during your work shift.</p>
  <div className="row-actions"><button className="btn btn-blue" disabled={busy} aria-describedby="screen-consent-purpose" onClick={()=>onAnswer("Allowed",pending??undefined)}>YES</button><button className="btn btn-outline" disabled={busy} aria-describedby="screen-consent-purpose" onClick={()=>onAnswer("Denied",pending??undefined)}>NO</button></div>
  {/* <details><summary>Screen-sharing policy</summary><p>YES authorizes voluntary sharing during your shift and opens the browser sharing chooser when you are clocked in. Nothing is transmitted unless you explicitly choose a screen or work tab. Authorized administrators and Walshken IT may view it while sharing is active, including when you navigate within Walshken. Active viewers are disclosed. You may decline, stop or revoke at any time. Access is audited.</p></details> */}
 </section></div>;
}
// This publisher is mounted once in app/staff/layout.tsx, NOT in individual pages.
type Publisher = {sessionId:string;publisherKey:string;stream:MediaStream;room:Room;started:number;seenLive:boolean;checking:boolean};
type CaptureResult = {stream:MediaStream;error?:never}|{stream?:never;error:string};
const stopTracks=(stream:MediaStream|null|undefined)=>stream?.getTracks().forEach(t=>t.stop());
const stopPayload=(sessionId:string,publisherKey:string)=>({action:"stop",sessionId,publisherKey});
function explain(e:unknown,fallback:string){return e instanceof Error?e.message:fallback;}
async function chooseDisplay():Promise<CaptureResult>{
 try{
  if(!navigator.mediaDevices?.getDisplayMedia)throw new Error("Use a supported desktop browser over HTTPS to share a work tab.");
  // A visible employee click must call the browser chooser immediately. These are
  // preferences, not permission grants. No captured media is published yet.
  const options:DisplayMediaStreamOptions & {preferCurrentTab:boolean}={video:{frameRate:15},audio:false,preferCurrentTab:true};
  const stream=await navigator.mediaDevices.getDisplayMedia(options);
  return {stream};
 }catch(e){return {error:explain(e,"Browser sharing permission was not granted.")};}
}
export function ScreenShareConsentPrompt({children}:{children:ReactNode}){
 const shellRef=useRef<HTMLDivElement>(null),contentRef=useRef<HTMLDivElement>(null);
 const dockRef=useRef<HTMLDivElement>(null),bubbleRef=useRef<HTMLButtonElement>(null),panelRef=useRef<HTMLElement>(null);
 const closeTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const panelId=useId();
 const [expansion,setExpansion]=useState<"closed"|"hover"|"pinned">("closed");
 const expanded=expansion!=="closed";
 const cancelClose=useCallback(()=>{if(closeTimer.current!==null){clearTimeout(closeTimer.current);closeTimer.current=null;}},[]);
 const collapse=useCallback(()=>{cancelClose();setExpansion("closed");},[cancelClose]);
 useEffect(()=>()=>cancelClose(),[cancelClose]);
 // Keep the footer and the actual application viewport disjoint, including
 // when the mobile keyboard changes the visual viewport. Do not move the
 // persistent publisher or intercept clicks intended for underlying controls.
 useEffect(()=>{
  const shell=shellRef.current,content=contentRef.current;
  if(!shell||!content)return;
  const viewport=window.visualViewport;
  const resizeViewport=()=>{
   if(viewport&&viewport.scale===1)shell.style.setProperty("--screen-share-viewport-height",viewport.height+"px");
   else shell.style.removeProperty("--screen-share-viewport-height");
  };
  const resizeContent=()=>shell.style.setProperty("--screen-share-content-height",content.clientHeight+"px");
  const observer=new ResizeObserver(resizeContent);
  observer.observe(content);resizeViewport();resizeContent();
  viewport?.addEventListener("resize",resizeViewport);
  window.addEventListener("resize",resizeViewport);
  return()=>{observer.disconnect();viewport?.removeEventListener("resize",resizeViewport);window.removeEventListener("resize",resizeViewport);};
 },[]);
 useLayoutEffect(()=>{
  const panel=panelRef.current,content=contentRef.current,bubble=bubbleRef.current;
  if(!expanded||!panel||!content||!bubble)return;
  let frame=0;
  const visibleRect=(node:Element):SharingRect|null=>{
   const rect=node.getBoundingClientRect();
   if(!rect.width||!rect.height||getComputedStyle(node).visibility==="hidden")return null;
   return {left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom};
  };
  // Position only the fixed panel. Never alter the application row height or
  // add padding to the composer. Use the real control rectangles, including
  // dynamic composer height, mobile keyboard and scroll position.
  const place=()=>{
   const viewport=window.visualViewport,c=content.getBoundingClientRect(),b=bubble.getBoundingClientRect();
   const viewLeft=viewport?.offsetLeft??0,viewTop=viewport?.offsetTop??0;
   const viewRight=viewLeft+(viewport?.width??window.innerWidth);
   const viewBottom=viewTop+(viewport?.height??window.innerHeight);
   const bounds={left:Math.max(c.left,viewLeft)+8,top:Math.max(c.top,viewTop)+8,
    right:Math.min(c.right,viewRight)-8,bottom:Math.min(c.bottom,b.top,viewBottom)-8};
   const critical=[...content.querySelectorAll(".staff-sidebar,.workspace-bar,.chat-header,.chat-toolbar,.chat-compose,nav,input,textarea,select,[contenteditable=true]")].map(visibleRect).filter((v):v is SharingRect=>v!==null);
   const controls=[...content.querySelectorAll("button,a[href],summary,[role=button],[role=link]")].map(visibleRect).filter((v):v is SharingRect=>v!==null);
   const height=Math.min(220,Math.max(100,panel.scrollHeight+2));
   // Prefer completely clear positions, and only if necessary use a smaller
   // scrollable panel in the non-critical area. Never cover navigation or inputs.
   const safe=findSharingPanelPlacement(bounds,height,[...critical,...controls]);
   const fallback=safe&&safe.height>=92?safe:findSharingPanelPlacement(bounds,height,critical);
   const chosen=fallback??safe;
   if(!chosen||chosen.height<42){panel.removeAttribute("data-positioned");return;}
   panel.style.left=chosen.left+"px";panel.style.top=chosen.top+"px";
   panel.style.width=chosen.width+"px";panel.style.maxHeight=chosen.height+"px";
   panel.setAttribute("data-positioned","true");
  };
  const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(place);};
  const observer=new ResizeObserver(schedule);
  for(const node of [content,bubble,panel,...content.querySelectorAll(".chat-compose,.chat-header,.chat-toolbar,.workspace-bar,.staff-sidebar")])observer.observe(node);
  const changes=new MutationObserver(schedule);
  changes.observe(content,{childList:true,subtree:true,attributes:true,attributeFilter:["class","hidden"]});
  place();
  window.addEventListener("resize",schedule);window.addEventListener("scroll",schedule,true);
  window.visualViewport?.addEventListener("resize",schedule);window.visualViewport?.addEventListener("scroll",schedule);
  return()=>{cancelAnimationFrame(frame);observer.disconnect();changes.disconnect();window.removeEventListener("resize",schedule);window.removeEventListener("scroll",schedule,true);window.visualViewport?.removeEventListener("resize",schedule);window.visualViewport?.removeEventListener("scroll",schedule);};
 },[expanded]);
 useEffect(()=>{
  if(!expanded)return;
  const outside=(event:Event)=>{
   if(event.target instanceof Node&&!dockRef.current?.contains(event.target))collapse();
  };
  const key=(event:KeyboardEvent)=>{
   if(event.key!=="Escape")return;
   const focused=dockRef.current?.contains(document.activeElement);
   collapse();
   if(focused){event.preventDefault();bubbleRef.current?.focus({preventScroll:true});}
  };
  document.addEventListener("pointerdown",outside,true);
  document.addEventListener("focusin",outside);
  document.addEventListener("keydown",key);
  return()=>{document.removeEventListener("pointerdown",outside,true);document.removeEventListener("focusin",outside);document.removeEventListener("keydown",key);};
 },[expanded,collapse]);
 const router=useRouter();
 const [data,setData]=useState<Snapshot|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[sharing,setSharing]=useState(false),[viewers,setViewers]=useState<string[]>([]);
 const mounted=useRef(false),busyRef=useRef(false),sequence=useRef(0),captureRef=useRef<MediaStream|null>(null),publisher=useRef<Publisher|null>(null),timer=useRef<ReturnType<typeof setInterval>|null>(null);
 const load=useCallback(async()=>{try{const next=await api();if(mounted.current)setData(next);}catch(e){if(mounted.current)setError(explain(e,"Unable to load sharing status."));}},[]);
 const releaseLocal=useCallback(()=>{
  // Stop capture immediately; never wait for a network call to stop local media.
  sequence.current++;
  const previous=publisher.current;publisher.current=null;
  if(timer.current)clearInterval(timer.current);timer.current=null;
  stopTracks(captureRef.current);captureRef.current=null;
  if(previous)void previous.room.disconnect().catch(()=>{});
  if(mounted.current){setSharing(false);setViewers([]);}
  return previous;
 },[]);
 const stop=useCallback(async(quiet=false)=>{
  const previous=releaseLocal();
  if(previous)try{await api(stopPayload(previous.sessionId,previous.publisherKey));}catch(e){if(mounted.current&&!quiet)setError(explain(e,"Stop request failed. The local screen is no longer being captured."));}
  if(mounted.current)await load();
 },[releaseLocal,load]);
 useEffect(()=>{
  mounted.current=true;void load();const t=setInterval(()=>void load(),15000);
  const leaving=()=>{const previous=releaseLocal();if(previous)void api(stopPayload(previous.sessionId,previous.publisherKey),false,true).catch(()=>{});};
  window.addEventListener("pagehide",leaving);
  return()=>{mounted.current=false;clearInterval(t);window.removeEventListener("pagehide",leaving);leaving();};
 },[load,releaseLocal]);
 useEffect(()=>{
  // Existing staff links in messages, task details, notifications, etc. must
  // not replace the document while the employee is sharing. Do not intercept
  // external links, downloads, activation, new windows, or modified clicks.
  const navigate=(href:string)=>{
   if(!publisher.current&&!captureRef.current&&!busyRef.current)return false;
   const target=new URL(href,window.location.href);
   const pathname=target.pathname.endsWith("/")?target.pathname.slice(0,-1):target.pathname;
   const section=pathname.startsWith("/staff/")?pathname.slice("/staff/".length):"";
   const internalStaffPage=pathname==="/staff"||(/^[a-z0-9-]+$/.test(section)&&section!=="activate");
   if(target.origin!==window.location.origin||!internalStaffPage)return false;
   if(target.pathname===window.location.pathname&&target.search===window.location.search)return false;
   router.push(target.pathname+target.search+target.hash);return true;
  };
  const click=(event:MouseEvent)=>{
   if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
   const element=event.target instanceof Element?event.target.closest("a[href]"):null;
   if(!(element instanceof HTMLAnchorElement)||element.hasAttribute("download")||(element.target&&element.target!=="_self"))return;
   if(navigate(element.href))event.preventDefault();
  };
  const search=(event:Event)=>{const href=(event as CustomEvent<string>).detail;if(typeof href==="string"&&navigate(href))event.preventDefault();};
  document.addEventListener("click",click);window.addEventListener("walshken:staff-navigation",search);
  return()=>{document.removeEventListener("click",click);window.removeEventListener("walshken:staff-navigation",search);};
 },[router]);
 async function publish(stream:MediaStream,sessionId:string,attempt:number){
  if(!mounted.current||sequence.current!==attempt){stopTracks(stream);return;}
  const track=stream.getVideoTracks()[0];
  if(!track||track.readyState==="ended"){stopTracks(stream);throw new Error("Choose an active screen or Walshken tab in the browser.");}
  captureRef.current=stream;
  track.addEventListener("ended",()=>{if(captureRef.current===stream)void stop();},{once:true});
  let grant:{sessionId:string;publisherKey:string;serverUrl:string;token:string}|undefined;
  let client:Room|undefined;
  try{
   grant=await api({action:"start",sessionId});
   if(!grant||!grant.publisherKey)throw new Error("Screen-sharing authorization is unavailable. Refresh and try again.");
   if(!mounted.current||sequence.current!==attempt){stopTracks(stream);void api(stopPayload(grant.sessionId,grant.publisherKey),false,true).catch(()=>{});return;}
   client=new Room({adaptiveStream:true,dynacast:true});
   const current:Publisher={sessionId:grant.sessionId,publisherKey:grant.publisherKey,stream,room:client,started:Date.now(),seenLive:false,checking:false};
   publisher.current=current;
   client.on(RoomEvent.Disconnected,()=>{if(publisher.current===current)void stop();});
   await client.connect(grant.serverUrl,grant.token);
   if(publisher.current!==current||sequence.current!==attempt)return;
   await client.localParticipant.publishTrack(track,{source:Track.Source.ScreenShare});
   if(publisher.current!==current||sequence.current!==attempt)return;
   if(mounted.current){setSharing(true);setNotice("");}
   const heartbeat=async()=>{
    if(publisher.current!==current||current.checking)return;
    current.checking=true;
    try{
     const response=await api({action:"publisher-heartbeat",sessionId:current.sessionId,publisherKey:current.publisherKey});
     if(publisher.current!==current)return;
     if(response.live){current.seenLive=true;if(mounted.current)setViewers(Array.isArray(response.viewers)?response.viewers:[]);}
     else if(current.seenLive||Date.now()-current.started>30000){await stop();if(mounted.current)setError("The shared track is no longer live. Select Start sharing to choose it again.");}
    }catch(e){if(publisher.current===current){await stop(true);if(mounted.current)setError(explain(e,"Sharing authorization ended."));}}
    finally{current.checking=false;}
   };
   if(timer.current)clearInterval(timer.current);
   timer.current=setInterval(()=>void heartbeat(),10000);
   void heartbeat();void load();
  }catch(e){
   if(captureRef.current===stream){releaseLocal();}
   else{stopTracks(stream);if(client)void client.disconnect().catch(()=>{});}
   if(grant?.publisherKey)void api(stopPayload(grant.sessionId,grant.publisherKey)).catch(()=>{});
   throw e;
  }
 }
 function begin(){
  if(busyRef.current||publisher.current)return null;
  busyRef.current=true;setBusy(true);setError("");setNotice("");
  return ++sequence.current;
 }
 function done(){busyRef.current=false;if(mounted.current)setBusy(false);}
 async function answer(decision:"Allowed"|"Denied",requestId?:string){
  const attempt=begin();if(attempt===null)return;
  // YES is the gesture that opens the browser chooser when a shift is active.
  // Consent is saved first on the server; a local capture never gets a token
  // unless the saved decision and active shift pass server authorization.
  const chosen=decision==="Allowed"&&data?.workActive?chooseDisplay():null;
  try{
   const result=await api(requestId?{action:"respond",requestId,decision,consentVersion:"work-tab-sharing-v2"}:{action:"consent",decision,consentVersion:"work-tab-sharing-v2"});
   if(chosen){
    const capture=await chosen;
    if(capture.stream)await publish(capture.stream,result.sessionId,attempt);
    else if(mounted.current)setNotice("Consent saved. Browser sharing was not granted. Select Start sharing whenever you are ready.");
   }else if(decision==="Allowed"&&mounted.current)setNotice("Consent saved. Clock in or finish your break before starting browser sharing.");
  }catch(e){
   if(chosen)void chosen.then(result=>stopTracks(result.stream));
   if(mounted.current)setError(explain(e,"Permission could not be saved or sharing could not start."));
  }finally{done();if(mounted.current)await load();}
 }
 async function start(){
  if(!data?.own?.id||data.own.decision!=="Allowed"||!data.workActive||data.pending)return;
  const attempt=begin();if(attempt===null)return;
  try{
   const capture=await chooseDisplay();
   if(capture.stream)await publish(capture.stream,data.own.id,attempt);
   else if(mounted.current)setError(capture.error);
  }catch(e){if(mounted.current)setError(explain(e,"Screen sharing could not start."));}
  finally{done();if(mounted.current)await load();}
 }
 async function revoke(){
  if(busyRef.current)return;busyRef.current=true;setBusy(true);setError("");setNotice("");
  const previous=releaseLocal();
  try{await api({action:"revoke"});}
  catch(e){if(previous)void api(stopPayload(previous.sessionId,previous.publisherKey)).catch(()=>{});if(mounted.current)setError(explain(e,"Permission could not be revoked. Local capture has stopped."));}
  finally{done();if(mounted.current)await load();}
 }
 const own=data?.own,pending=data?.pending;
 const consentRequired=Boolean(data&&(!own||pending)&&!sharing);
 const showDock=Boolean(own||sharing||notice||error);
 const allowed=own?.decision==="Allowed";
 const status=sharing?"Screen sharing is active":allowed?"Consent authorized":own?"Consent not granted":error?"Sharing status unavailable":"Screen sharing";
 const detail=sharing
  ? (viewers.length?"Viewing: "+viewers.join(", "):"Authorized viewers can join.")+" Sharing stays active as you navigate Walshken."
  : allowed?(data?.workActive?"Screen sharing is authorized for this shift.":"Consent saved. Clock in or finish your break to share.")+(pending?" An optional request is pending.":"")
  : own?"Screen sharing is not authorized. Your screen is not being shared.":"";
 return <div ref={shellRef} className="screen-share-shell">
  <div ref={contentRef} className="screen-share-content">{children}</div>
  <div className="persistent-screen-sharing">
   {consentRequired&&<ConsentDialog onAnswer={(d,r)=>void answer(d,r)} busy={busy} pending={pending?.id??null}/>}
   {showDock&&<div className="screen-share-dock">
    <div ref={dockRef} className="screen-share-control" data-sharing={sharing?"live":allowed?"authorized":"inactive"}
     onPointerEnter={event=>{cancelClose();if(event.pointerType==="mouse"&&window.matchMedia("(hover: hover) and (pointer: fine)").matches)setExpansion(value=>value==="closed"?"hover":value);}}
     onPointerLeave={event=>{
      if(event.pointerType!=="mouse")return;
      cancelClose();
      // The popup can sit above the composer, leaving a gap to the bubble.
      // A brief grace period permits moving across it without an invisible
      // pointer-blocking bridge over the Send button.
      closeTimer.current=setTimeout(()=>{setExpansion(value=>value==="hover"?"closed":value);closeTimer.current=null;},450);
     }}>
     <button ref={bubbleRef} type="button" className="screen-share-bubble" aria-label={status+(error?". Attention required.":"")+". "+(expanded?"Collapse":"Open")+" sharing controls"} aria-expanded={expanded} aria-controls={panelId}
      onClick={()=>{cancelClose();setExpansion(value=>value==="closed"?"pinned":"closed");}}>
      <Icon name="technology" size={21}/>{sharing&&<span className="screen-share-live-label">Live</span>}<span className="screen-share-dot" data-attention={Boolean(error||notice)} aria-hidden="true"/>
     </button>
     <section ref={panelRef} className="screen-share-panel" id={panelId} aria-label="Screen sharing controls" aria-hidden={!expanded} inert={!expanded||undefined} data-open={expanded}>
      <div className="screen-share-heading"><strong>{status}</strong><button className="screen-share-close" type="button" aria-label="Collapse sharing controls" onClick={()=>{collapse();bubbleRef.current?.focus({preventScroll:true});}}><Icon name="close" size={17}/></button></div>
      {detail&&<p>{detail}</p>}
      {(sharing||allowed)&&<div className="screen-share-buttons">
       {sharing?<button className="btn btn-danger btn-small" onClick={()=>void stop()}>Stop sharing</button>:<button className="btn btn-blue btn-small" disabled={busy||!data?.workActive||Boolean(pending)} onClick={()=>void start()}>Start sharing</button>}
       <button className="btn btn-outline btn-small" disabled={busy} onClick={()=>void revoke()}>Revoke permission</button>
      </div>}
      {(notice||error)&&<div className="screen-share-feedback" role={error?"alert":"status"}><span>{error||notice}</span><button type="button" className="btn btn-outline btn-small" aria-label="Dismiss sharing message" onClick={()=>{setNotice("");setError("");}}>Dismiss</button></div>}
     </section>
     <span className="sr-only" role="status">{status}{sharing&&viewers.length?". Viewing: "+viewers.join(", "):""}{error?". "+error:""}{notice?". "+notice:""}</span>
    </div>
   </div>}
  </div>
 </div>;
}

export function ScreenSharingWorkspace({actor}:{actor:{id:string;name:string;role:string}}){
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[reason,setReason]=useState(""),[selected,setSelected]=useState(""),[room,setRoom]=useState<Room|null>(null),[viewerId,setViewerId]=useState<string|null>(null);
 const [history,setHistory]=useState<{kind:string;rows:any[]}|null>(null);
 const [policyNotice,setPolicyNotice]=useState("");
 const roomRef=useRef<Room|null>(null),videoRef=useRef<HTMLVideoElement>(null),viewerTimer=useRef<ReturnType<typeof setInterval>|null>(null);
 const viewerLease=useRef<string|null>(null),viewerBusy=useRef(false);
 const load=useCallback(async()=>{try{setData(await api(undefined,true));}catch(e){setError(e instanceof Error?e.message:"Unable to load monitoring dashboard.");}},[]);
 useEffect(()=>{void load();const t=setInterval(()=>void load(),12000);return()=>{clearInterval(t);if(viewerTimer.current)clearInterval(viewerTimer.current);const lease=viewerLease.current;viewerLease.current=null;if(lease)void api({action:"leave-viewer",viewerId:lease},false,true).catch(()=>{});void roomRef.current?.disconnect();};},[load]);
 useEffect(()=>{
  if(!room||!videoRef.current)return;
  const node=videoRef.current;
  const attach=(track:RemoteTrack)=>{if(track.kind===Track.Kind.Video&&track.source===Track.Source.ScreenShare)track.attach(node);};
  const detach=(track:RemoteTrack)=>track.detach(node);
  room.on(RoomEvent.TrackSubscribed,attach);room.on(RoomEvent.TrackUnsubscribed,detach);
  // A track can already be subscribed before React mounts the video element.
  for(const participant of room.remoteParticipants.values())for(const publication of participant.videoTrackPublications.values())if(publication.track)attach(publication.track);
  return()=>{room.off(RoomEvent.TrackSubscribed,attach);room.off(RoomEvent.TrackUnsubscribed,detach);for(const participant of room.remoteParticipants.values())for(const publication of participant.videoTrackPublications.values())if(publication.track)detach(publication.track);};
 },[room]);
 async function act(body:Record<string,unknown>){setBusy(true);setError("");try{const result=await api(body);await load();return result;}catch(e){setError(e instanceof Error?e.message:"Request failed.");}finally{setBusy(false);}}
 async function leave(){
  if(viewerTimer.current)clearInterval(viewerTimer.current);viewerTimer.current=null;
  const lease=viewerLease.current;viewerLease.current=null;const previous=roomRef.current;roomRef.current=null;setRoom(null);setViewerId(null);
  if(previous)await previous.disconnect().catch(()=>{});
  if(lease)await api({action:"leave-viewer",viewerId:lease}).catch(()=>{});
  await load();
 }
 async function view(sessionId:string){
  if(viewerBusy.current)return;viewerBusy.current=true;
  let client:Room|undefined;
  try{
   if(roomRef.current)await leave();
   const grant=await act({action:"join",sessionId});if(!grant)return;
   viewerLease.current=grant.viewerId;
   client=new Room({adaptiveStream:true,dynacast:true});roomRef.current=client;
   const connected=client;
   connected.on(RoomEvent.Disconnected,()=>{if(roomRef.current===connected)void leave();});
   await connected.connect(grant.serverUrl,grant.token);
   if(roomRef.current!==connected)return;
   setRoom(connected);setViewerId(grant.viewerId);
   if(viewerTimer.current)clearInterval(viewerTimer.current);
   viewerTimer.current=setInterval(()=>{if(viewerLease.current===grant.viewerId)void api({action:"viewer-heartbeat",viewerId:grant.viewerId}).catch(()=>{if(roomRef.current===connected)void leave();});},10000);
  }catch(e){await leave();setError(explain(e,"Unable to connect to LiveKit."));}
  finally{viewerBusy.current=false;}
 }
 async function endShare(sessionId:string){if(!window.confirm("End this active employee-approved sharing session? The employee can explicitly start a new share if consent remains valid."))return;const result=await act({action:"end-share",sessionId});if(result?.ok&&roomRef.current)await leave();}
 async function showHistory(kind:"audit"|"request-history"){if(!selected)return;const result=await act({action:kind,employee:selected});if(result)setHistory({kind,rows:result.rows??[]});}
 async function requestAgain(e:FormEvent){e.preventDefault();if(!selected)return;await act({action:"request-again",employee:selected,reason});setReason("");}
 async function ownerGrant(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=e.currentTarget,v=new FormData(form);await act({action:"grant",viewer:String(v.get("viewer")),kind:String(v.get("kind")),active:v.get("active")==="on",reason:String(v.get("reason")),password:String(v.get("password")),code:String(v.get("code")),confirmed:true});form.reset();}
 async function saveAdminPolicy(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const form=e.currentTarget,v=new FormData(form);
  const result=await act({action:"set-admin-monitoring",active:v.get("active")==="on",reason:String(v.get("reason")),password:String(v.get("password")),code:String(v.get("code")),confirmed:true});
  if(result?.ok){form.reset();setPolicyNotice(result.disconnectPending?"Policy saved. Viewer cleanup is pending; new view requests are blocked.":"Admin monitoring permission saved.");}
 }
 useEffect(()=>{if(room&&data&&!data.canViewLive)void leave();if(data&&!data.canViewLive)setHistory(previous=>previous?.kind==="audit"?null:previous);},[data?.canViewLive,room]);
 const manager=data?.canManage;
 return <main className="workspace-main" style={{maxWidth:1120,margin:"0 auto"}}><header className="workspace-title"><div><h1>Employee screen sharing</h1><p>Only employee-approved, active browser sharing sessions can be viewed.</p></div><div className="row-actions"><Link href="/staff" prefetch={false} className="btn btn-outline">Overview</Link><Link href="/staff/attendance" prefetch={false} className="btn btn-outline">Attendance</Link></div></header>
 {error&&<p role="alert" className="form-error">{error}</p>}
 {data&&!manager&&actor.role==="employee"&&<p className="form-note">Use the persistent screen-sharing controls to choose, stop or revoke your current work-tab share.</p>}
 {data?.canConfigureAdminMonitoring&&<section className="staff-panel"><h2>Admin live monitoring permission</h2><p>Current setting: <strong>{data.adminLiveMonitoringEnabled?"ON":"OFF"}</strong>. Consent status and repeat requests remain available to Admin. Live viewing still requires an MFA-verified session, existing employee scope, and an actively shared, employee-approved screen.</p>{policyNotice&&<p className="form-note" role="status">{policyNotice}</p>}<form className="action-form" onSubmit={saveAdminPolicy}><label>Admin live monitoring<select name="active" key={String(data.adminLiveMonitoringEnabled)} defaultValue={data.adminLiveMonitoringEnabled?"on":"off"}><option value="off">OFF — consent management only</option><option value="on">ON — allow scoped live monitoring</option></select></label><label>Authorization reason<input name="reason" minLength={12} maxLength={240} required/></label><label>Current Super Admin password<input type="password" name="password" autoComplete="current-password" required/></label><label>Fresh authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required/></label><label><input type="checkbox" name="confirm" required/> I authorize this change</label><button className="btn btn-blue" disabled={busy}>Save Admin monitoring permission</button></form></section>}
 {actor.role==="admin"&&data&&<p className="form-note">{!data.adminLiveMonitoringEnabled?"Admin live monitoring is OFF. You can still review employee consent and send optional requests.":!data.canViewLive?"Admin live monitoring is ON. Complete authenticator enrollment and sign in with MFA to view approved live shares.":"Admin live monitoring is ON. Only authorized, actively shared employee screens can be viewed."}</p>}
 {manager&&<section className="staff-panel"><h2>Team permission status</h2><form className="action-form" onSubmit={requestAgain}><label>Employee<select value={selected} onChange={e=>{setSelected(e.target.value);setHistory(null);}}><option value="">Choose employee</option>{data?.team?.map(p=><option key={p.employeeId} value={p.employeeId}>{p.name} · {p.session?.status??"No decision"} · {p.signedIn?"Online":"Offline"}</option>)}</select></label><label>Reason<input value={reason} onChange={e=>setReason(e.target.value)} minLength={12} maxLength={240} required/></label><button className="btn btn-blue" disabled={busy||!selected}>Request Permission Again</button><button type="button" className="btn btn-outline" disabled={busy||!selected} onClick={()=>void showHistory("request-history")}>Request history</button>{data?.canViewLive&&<button type="button" className="btn btn-outline" disabled={busy||!selected} onClick={()=>void showHistory("audit")}>Audit history</button>}</form>
 <div className="table-scroll"><table className="staff-table"><thead><tr><th>Employee</th><th>Daily decision</th><th>Session</th><th>Action</th></tr></thead><tbody>{data?.team?.map(p=><tr key={p.employeeId}><td>{p.name} · {p.employeeNo}</td><td>{p.session?.decision??"Not answered"}</td><td>{p.session?.status??"—"}</td><td>{p.canViewMonitoring&&(actor.role==="admin"||p.session?.live)?<div className="row-actions"><button className="btn btn-outline btn-small" disabled={busy||!p.session?.live} onClick={()=>void view(p.session.id)}>View Monitoring</button>{p.session?.live&&<button className="btn btn-outline btn-small" disabled={busy} onClick={()=>void endShare(p.session.id)}>End sharing</button>}{p.requestPending&&<span>Request pending</span>}</div>:p.requestPending?"Request pending":"—"}</td></tr>)}</tbody></table></div></section>}
 {history&&<section className="staff-panel"><h2>{history.kind==="audit"?"Monitoring audit history":"Permission request history"}</h2>{history.rows.length?<div className="table-scroll"><table className="staff-table"><thead><tr><th>Time</th><th>Action</th><th>Administrator</th><th>Session</th></tr></thead><tbody>{history.rows.map(row=><tr key={row.id}><td>{new Date(row.created_at).toLocaleString()}</td><td>{row.event??row.status}</td><td>{row.actor_name??row.requester_name??"—"}</td><td>{row.session_id??"—"}</td></tr>)}</tbody></table></div>:<p>No records yet.</p>}</section>}
 {(data?.alerts?.length??0)>0&&data&&<section className="staff-panel"><h2>Screen-sharing alerts</h2>{data.alerts.map(n=><p key={n.id}>{n.title}: {n.body} <button className="btn btn-outline btn-small" onClick={()=>void act({action:"ack-alert",id:n.id})}>Mark read</button></p>)}</section>}
 {room&&data?.canViewLive&&<section className="staff-panel"><h2>Live shared work tab</h2><video ref={videoRef} autoPlay playsInline style={{width:"100%",maxHeight:650,background:"#111"}}/><button className="btn btn-outline" onClick={()=>void leave()}>Close viewer</button></section>}
 {data?.owner&&<section className="staff-panel"><h2>Owner-only monitoring access</h2><p>Grant monitoring authority only to a separately appointed Super Admin. Your Owner password and fresh MFA code are required.</p><form className="action-form" onSubmit={ownerGrant}><label>Administrator<select name="viewer" required><option value="">Choose administrator</option>{data.candidates.map(p=><option key={p.id} value={p.id}>{p.name} · {p.employee_no} · {p.role}</option>)}</select></label><input type="hidden" name="kind" value="it"/><label><input type="checkbox" name="active"/> Active IT Super Admin grant</label><label>Reason<input name="reason" minLength={12} required/></label><label>Owner password<input type="password" name="password" autoComplete="current-password" required/></label><label>Fresh MFA code<input name="code" inputMode="numeric" pattern="[0-9]{6}" required/></label><label><input type="checkbox" name="confirm" required/> I authorize this change</label><button className="btn btn-blue" disabled={busy}>Save IT access</button></form></section>}
 <p className="form-note">Viewing is recorded under the administrator's own identity. Screen capture is not recorded by Walshken.</p>
 </main>;
}
