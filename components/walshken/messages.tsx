"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { countries, messageReactions } from "@/lib/walshken/catalog";
import { staffPresenceLabels, type StaffPresenceStatus } from "@/lib/walshken/staff-presence";
import { chatAttachmentLimit, chatVoiceMime } from "@/lib/walshken/chat-file-settings";
import { Icon } from "./brand";
import { ActionForm, api, dateText, Empty, initials, options, Quick, Status, Table, value, type Field, type RecordRow } from "./ui";
import type { ViewData } from "./workspace-views";
import type { Viewer } from "./workspace";
import { CommunicationManagement, communicationManagementDialogClass } from "./communication-management";
import { AnnouncementReadership, ChatAttachmentPreview, ChatDialog, ChatAvatar, ChatMetadataForm, ChatProfilePhoto, ChatReportQueue, ChatRichBody, ChatTools, DiscoverChannels, NamedMentionPicker, ReportMessageForm, type ChatDecoration } from "./staff-chat-tools";
import { useStaffMessageStream, type StaffChatPresence } from "./staff-message-stream";
import { shiftChatMentions, useStaffChatDraft } from "./use-staff-chat-drafts";
import { ChatDocumentPicker, ChatLinkPreview, ChatSharedContent, ChatVoicePlayback, ChatVoiceRecorder, useChatFiles, type ChatDocument } from "./chat-files";
import { staffFeatureAllowed } from "@/lib/walshken/workspace-features";
import styles from "./messages-governance.module.css";
import tools from "./staff-chat-tools.module.css";
import layout from "./staff-chat-layout.module.css";
import { ChatCallButtons } from "./chat-call-buttons";
import { StaffTeamDiscovery } from "./staff-team-discovery";
import { MessageLanguageTools, messageLanguageToolsAvailable } from "./message-language-tools";
import { clearStaffChatUnread, scheduleStaffMessage, StaffChatMessageActions, StaffChatQuickViews, StaffChatScheduleButton } from "./staff-chat-productivity";

type ChatData = ViewData & {communicationGovernanceEnabled?:boolean;communicationOversight?:boolean;chatExtrasEnabled?:boolean;
  chatPreferences?:RecordRow[];chatMetadata?:RecordRow[];chatTeams?:RecordRow[];chatAvatars?:RecordRow[];chatPendingReports?:number;
  realtimeEnabled?:boolean;projectChannelSync?:boolean;directEnabled?:boolean;draftsEnabled?:boolean;staffTeamLifecycleEnabled?:boolean;staffTeamMembershipAllowed?:boolean;productivityEnabled?:boolean};
function presenceLabel(activity: StaffChatPresence | undefined, zone: string) {
  if (!activity) return "";
  if (activity.status) return staffPresenceLabels[activity.status];
  if (activity.online) return "Online";
  if (activity.lastSeen) return "Last seen " + dateText(activity.lastSeen, true, zone);
  return activity.online === false ? "Offline" : "";
}
type Thread = {rows:RecordRow[];members:RecordRow[];next:string|null;chatModerator?:boolean;chatModerators?:string[];chatPeerRestricted?:boolean;
  chatAvatars?:string[];receipts?:Record<string,{delivered:number;read:number;deliveredBy:string[];readBy:string[]}>;
  attachments?:Record<string,ChatDocument[]>};
const emptyThread:Thread={rows:[],members:[],next:null};
const mobileLayout = "(max-width: 720px)";

type ScrollPosition = { top: number; anchor?: string; offset?: number };
function scrollPosition(panel: HTMLDivElement): ScrollPosition {
  const top = panel.getBoundingClientRect().top;
  const anchor = Array.from(panel.querySelectorAll<HTMLElement>("[data-chat-message]")).find(row => row.getBoundingClientRect().bottom > top);
  return { top: panel.scrollTop, anchor: anchor?.dataset.chatMessage, offset: anchor ? anchor.getBoundingClientRect().top - top : undefined };
}

function restoreScroll(panel: HTMLDivElement, position: ScrollPosition | "latest") {
  if (position === "latest") {
    panel.scrollTop = panel.scrollHeight;
    return;
  }
  const anchor = position.anchor && panel.querySelector<HTMLElement>(`[data-chat-message="${CSS.escape(position.anchor)}"]`);
  panel.scrollTop = anchor && position.offset !== undefined
    ? panel.scrollTop + anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top - position.offset
    : position.top;
}
const administrator=(actor:Viewer)=>actor.role==="super_admin"||actor.role==="admin";
const groupName=(kind:unknown)=>kind==="Direct"?"Direct message":kind==="Private"?"Management":kind==="External"?"Guest conversation":kind==="Meeting"?"Meeting chat":String(kind??"Group");
const field=(name:string,label:string,type="text"):Field=>({name,label,type,required:true});

type Contact = {id:string;name:string;title:string;department:string|null;support:boolean};

function DirectPicker({onOpen,onOpening,recipient}:{onOpen:(id:string)=>void;onOpening:(opening:boolean)=>void;recipient?:string}) {
  const [query,setQuery]=useState(""),[contacts,setContacts]=useState<Contact[]>([]);
  const [loading,setLoading]=useState(true),[stage,setStage]=useState<"checking"|"opening"|null>(null);
  const [searchError,setSearchError]=useState(""),[openError,setOpenError]=useState("");
  const [confirm,setConfirm]=useState<Contact|null>(null);
  const sequence=useRef(0), openAttempt=useRef(0);
  const searchInput=useRef<HTMLInputElement>(null),cancelButton=useRef<HTMLButtonElement>(null);
  const contactButtons=useRef(new Map<string, HTMLButtonElement>());
  const restoreContact=useRef<string|null>(null);
  const confirmationHeading=useId(), confirmationBody=useId();
  const search=useCallback(async (value:string)=>{
    const active=++sequence.current;
    setLoading(true);setSearchError("");setOpenError("");
    try {
      const result=await api("messages/people",{query:value.trim()}) as {rows:Contact[]};
      if(sequence.current===active)setContacts(result.rows);
    } catch (failure) {
      if(sequence.current===active){
        setContacts([]);
        setSearchError(failure instanceof Error ? failure.message : "Unable to search for employees.");
      }
    } finally {
      if(sequence.current===active)setLoading(false);
    }
  },[]);
  useEffect(()=>{
    if(!recipient)void search("");
    else {
      const active=++sequence.current;
      setLoading(true);
      api("messages/people",{employee:recipient}).then((result:{rows:Contact[]})=>{
        if(sequence.current!==active)return;
        setContacts(result.rows);
        if(!result.rows.length)setSearchError("This teammate is unavailable for direct messaging.");
      },()=>{
        if(sequence.current===active){setContacts([]);setSearchError("This teammate is unavailable for direct messaging.");}
      }).finally(()=>{if(sequence.current===active)setLoading(false);});
    }
    return()=>{sequence.current++;openAttempt.current++;};
  },[recipient,search]);
  useEffect(()=>{
    if(confirm){cancelButton.current?.focus();return;}
    if(restoreContact.current){
      (contactButtons.current.get(restoreContact.current)??searchInput.current)?.focus();
      restoreContact.current=null;
    }
  },[confirm]);

  async function open(contact:Contact,confirmed=false) {
    const attempt=++openAttempt.current;
    setStage(confirmed?"opening":"checking");setOpenError("");
    let writing=false;
    try {
      if(!confirmed){
        const check=await api("messages/check-direct",{employee:contact.id});
        if(attempt!==openAttempt.current)return;
        if(check.confirmationRequired){setConfirm(contact);return;}
      }
      writing=true;
      setStage("opening");onOpening(true);
      const result=await api("messages/create",{kind:"Direct",members:contact.id,crossDepartmentConfirmed:confirmed});
      if(attempt===openAttempt.current)onOpen(result.id);
    } catch (failure) {
      if(attempt===openAttempt.current)setOpenError(failure instanceof Error ? failure.message : "Unable to start this conversation.");
    } finally {
      if(attempt===openAttempt.current){
        setStage(null);
        if(writing)onOpening(false);
      }
    }
  }

  return <div className={styles.picker}>
    {confirm ? <div className={styles.confirmation} role="group" aria-labelledby={confirmationHeading} aria-describedby={confirmationBody}>
      <div className={styles.confirmationCopy}>
        <span className={styles.warningIcon} aria-hidden="true"><Icon name="alert" size={21}/></span>
        <div><h3 id={confirmationHeading}>Starting a cross-department conversation</h3>
          <p id={confirmationBody}>You and <strong>{confirm.name}</strong> do not share a department. Do you want to continue?</p>
        </div>
      </div>
      {openError&&<p role="alert" className="form-error">{openError}</p>}
      <div className={styles.actions}>
        <button ref={cancelButton} type="button" className="btn btn-outline btn-small" disabled={stage!==null} onClick={()=>{
          restoreContact.current=confirm.id;setConfirm(null);setOpenError("");
        }}>Cancel</button>
        <button type="button" className="btn btn-blue btn-small" disabled={stage!==null} onClick={()=>void open(confirm,true)}>{stage?"Opening…":"Continue conversation"}</button>
      </div>
    </div> : <>
      <form className={styles.search} onSubmit={event=>{event.preventDefault();if(!stage)void search(query);}}>
        <label className="chat-dialog-field">Find an employee<input ref={searchInput} data-dialog-initial-focus type="search" value={query} maxLength={100} onChange={event=>setQuery(event.target.value)} /></label>
        <button type="submit" className="btn btn-outline btn-small" disabled={stage!==null||loading}><Icon name="search" size={16}/> Search</button>
      </form>
      {searchError&&<div className={styles.searchError}><p role="alert" className="form-error">{searchError}</p>
        <button type="button" className="btn btn-outline btn-small" onClick={()=>void search(query)}>Retry search</button></div>}
      {openError&&<p role="alert" className="form-error">{openError}</p>}
      <p className={loading||stage||!contacts.length&&!searchError?styles.contactStatus:"sr-only"} role="status">{
        loading?"Loading employees…":stage==="checking"?"Checking messaging access…":stage==="opening"?"Opening conversation…":searchError?"":
          contacts.length?`${contacts.length} ${contacts.length===1?"contact":"contacts"} shown`:"No available employees match this search."
      }</p>
      {!loading&&!searchError&&contacts.length>0&&<ul className={styles.results} aria-label="Available contacts">
        {contacts.map(contact=><li key={contact.id}><button type="button" aria-disabled={stage!==null} ref={node=>{
          if(node)contactButtons.current.set(contact.id,node);else contactButtons.current.delete(contact.id);
        }} onClick={()=>{if(!stage)void open(contact);}}>
          <span className={`chat-avatar person ${styles.avatar}`} aria-hidden="true">{initials(contact.name)}</span>
          <span className={styles.contact}><strong>{contact.name}</strong>{contact.title&&<small>{contact.title}</small>}<small>{contact.department ?? "No department"}</small></span>
          {contact.support&&<span className={styles.supportBadge}>Support</span>}
          <Icon name="right" size={16}/>
        </button></li>)}
      </ul>}
    </>}
  </div>;
}

const conversationContextMinWidth=1080;

export function Messages({data,actor,refresh}:{data:ChatData;actor:Viewer;refresh:()=>void}) {
  const [target,setTarget]=useState(""),[timeline,setTimeline]=useState({ key: "", data: emptyThread });
  const [conversationContext,setConversationContext]=useState<{id:string;rows:RecordRow[]}>({id:"",rows:[]});
  const parentRequest=useRef({id:"",at:0,sequence:0});
  const [recipient,setRecipient]=useState(""),[discoverTeam,setDiscoverTeam]=useState("");
  const [quickRevision,setQuickRevision]=useState(0);
  const [history,setHistory]=useState<string[]>([]),[query,setQuery]=useState(""),[search,setSearch]=useState("");
  const [archived,setArchived]=useState(false),[pinned,setPinned]=useState(false);
  const [searchTerm,setSearchTerm]=useState("");
  const [editing,setEditing]=useState<RecordRow|null>(null),[editBody,setEditBody]=useState(""),[editFormat,setEditFormat]=useState(false);
  const [forward,setForward]=useState<RecordRow|null>(null),[dialog,setDialog]=useState(""),[kind,setKind]=useState("Direct");
  const [directOpening,setDirectOpening]=useState(false);
  const [error,setError]=useState(""),[sending,setSending]=useState(false),[requestLoading,setLoading]=useState(false);
  const [unavailableKey,setUnavailableKey]=useState("");
  const [mobileThread,setMobileThread]=useState(false),[caret,setCaret]=useState(0),[mentionIndex,setMentionIndex]=useState(0);
  const [dismissMention,setDismissMention]=useState(false),[unseen,setUnseen]=useState(false);
  const [channelTab,setChannelTab]=useState("all"),[teamFilter,setTeamFilter]=useState(""),[advanced,setAdvanced]=useState(false),[emoji,setEmoji]=useState(false);
  const [compactToolsOpen,setCompactToolsOpen]=useState(false);
  const [threadRoot,setThreadRoot]=useState(""),[focusedMessage,setFocusedMessage]=useState(""),[feedback,setFeedback]=useState("");
  const [report,setReport]=useState<RecordRow|null>(null),[attachmentPreview,setAttachmentPreview]=useState<ChatDocument|null>(null);
  const editor=useRef<HTMLTextAreaElement>(null),scroller=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null);
  const compactTools=useRef<HTMLDivElement>(null),compactToolsToggle=useRef<HTMLButtonElement>(null);
  const workspace=useRef<HTMLElement>(null),conversationSearch=useRef<HTMLInputElement>(null),lastSelection=useRef<HTMLButtonElement|null>(null);
  const positions=useRef(new Map<string,ScrollPosition>()),plannedScroll=useRef<{ key:string; position:ScrollPosition|"latest" }|null>(null);
  const sequence=useRef(0),busy=useRef(""),latest=useRef(""),lastRead=useRef(""),sendRequests=useRef(new Map<string,{signature:string;id:string}>());
  const before=history.at(-1)??"";
  const key=JSON.stringify([target,searchTerm,before,pinned,threadRoot,focusedMessage]);
  const activeKey=useRef(key);
  const composerKeyScope=JSON.stringify([target,threadRoot]);
  const activeComposer=useRef(composerKeyScope);
  activeKey.current=key;
  activeComposer.current=composerKeyScope;
  const thread=timeline.key===key?timeline.data:emptyThread;
  const loading=requestLoading||Boolean(target&&timeline.key!==key&&unavailableKey!==key);
  const {draft:composition,status:draftStatus,update:updateDraft,flush:flushDraft,discardRevoked,retry:retryDraft}=useStaffChatDraft(target,threadRoot,Boolean(data.draftsEnabled));
  const {attachments,reply,announcement,priority}=composition;
  const body=editing?editBody:composition.body;
  const format=editing?editFormat:composition.formatted;
  const setBody=(text:string)=>{if(editing)setEditBody(text);else updateDraft(current=>({body:text,mentions:shiftChatMentions(current,text)}));};
  const setFormat=(formatted:boolean)=>{if(editing)setEditFormat(formatted);else updateDraft({formatted});};
  const current=data.rows?.find(row=>row.id===target);
  const isAdmin=administrator(actor);
  const policy=data.communicationPolicy;
  const members=thread.members;
  const extras=Boolean(data.chatExtrasEnabled),preferences=new Map((data.chatPreferences??[]).map(row=>[row.conversation_id,row])),metadata=new Map((data.chatMetadata??[]).map(row=>[row.conversation_id,row]));
  const photos=new Map((data.chatAvatars??[]).map(row=>[row.conversation_id,String(row.employee_id)])),memberPhotos=new Set(thread.chatAvatars??[]);
  const currentPref=preferences.get(target),currentMeta=metadata.get(target);
  const managedGroup=Boolean(current?.cross_department_managed);
  const canManageMetadata=!managedGroup&&extras&&!!thread.chatModerator&&current?.kind!=="Direct"&&current?.kind!=="External"&&current?.kind!=="Meeting";
  const canAssignModerator=canManageMetadata&&(actor.role==="super_admin"||current?.created_by===actor.id);
  const canAnnounce=canManageMetadata&&staffFeatureAllowed(actor,"announcements","create")&&!threadRoot&&!focusedMessage;
  const canMembers=!managedGroup&&current?.kind!=="Meeting"&&(isAdmin||Boolean(thread.chatModerator)||(actor.role!=="guest"&&current?.kind!=="External"&&
    (data.memberManagement==="Members"||(current?.created_by===actor.id&&data.memberManagement!=="Super Admin"))));
  const canPin=isAdmin||current?.created_by===actor.id||Boolean(thread.chatModerator);
  const canRemoveGroup=!managedGroup&&current&&current.kind!=="Direct"&&current.kind!=="Meeting"&&actor.role!=="guest"
    &&(actor.role==="super_admin"||current.created_by===actor.id&&(current.kind!=="External"||isAdmin));
  const escapedQuery=body.slice(0,caret).match(/(?:^|\s)@([^@\n]{0,60})$/);
  const suggestions=!editing&&!dismissMention&&escapedQuery
    ?members.filter(member=>member.id!==actor.id&&value(member,"name").toLowerCase().includes(escapedQuery[1].toLowerCase())).slice(0,6):[];
  const inHistory=!!before||!!searchTerm||pinned||!!focusedMessage;
  const people=(data.staff??[]).filter(row=>row.id!==actor.id&&(kind==="External"||row.role!=="Guest"));
  const teams=data.chatTeams??[];
  const channels=(data.rows??[]).filter(row=>Boolean(row.archived)===archived&&value(row,"title").toLowerCase().includes(query.toLowerCase())
    &&(channelTab!=="favorites"||Boolean(preferences.get(row.id)?.favorite))
    &&(channelTab!=="meetings"||row.kind==="Meeting")
    &&(channelTab!=="chats"||row.kind==="Direct"||row.kind==="Group"||row.kind==="External")
    &&(channelTab!=="channels"||!["Direct","Group","External","Meeting"].includes(String(row.kind))||Boolean(metadata.get(row.id)?.team_id))
    &&(!teamFilter||metadata.get(row.id)?.team_id===teamFilter))
    .sort((first,second)=>Number(Boolean(preferences.get(second.id)?.favorite))-Number(Boolean(preferences.get(first.id)?.favorite)));
  const destinations=(data.rows??[]).filter(row=>row.id!==target&&row.kind!=="External"&&row.kind!=="Meeting");
  const addFiles=useCallback((documents:ChatDocument[])=>{
    updateDraft(current=>({attachments:[...new Map([...current.attachments,...documents].map(file=>[file.id,file])).values()].slice(0,chatAttachmentLimit)}));
  },[updateDraft]);
  const {uploadFiles,uploading,error:fileError}=useChatFiles(target,chatAttachmentLimit-attachments.length,addFiles,composerKeyScope);
  const canAttach=Boolean(current&&data.messageDocumentsEnabled&&current.kind!=="External"&&!editing&&!sending&&!thread.chatPeerRestricted);
  const actionMessage=dialog.startsWith("actions:")?thread.rows.find(row=>row.id===dialog.slice(8)):undefined;
  const pending=data.pendingGroups??[];
  const removedGroups=data.removedGroups??[];
  const creationKinds=[...(data.directEnabled===false?[]:["Direct"]),...(data.groups??[])];
  const canStart=actor.role!=="guest"&&creationKinds.length>0;

  useEffect(()=>{
    const params=new URLSearchParams(window.location.search),requested=params.get("conversation");
    if(requested){setTarget(requested);setMobileThread(true);}
    if(requested&&params.get("thread"))setThreadRoot(params.get("thread")??"");
    if(params.get("message"))setFocusedMessage(params.get("message")??"");
    const employee=params.get("recipient");
    if(employee&&data.directEnabled!==false&&actor.role!=="guest"){setRecipient(employee);setKind("Direct");setDialog("new");}
    if(params.get("reports")==="1"&&actor.role==="super_admin")setDialog("reports");
    const requestedTeam=params.get("team"), discover=params.get("discoverTeam");
    if(requestedTeam){setChannelTab("channels");setTeamFilter(requestedTeam);}
    if(discover&&data.staffTeamLifecycleEnabled){setDiscoverTeam(discover);setDialog("discover-teams");}
  },[]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchTerm(search.trim()), 230);
    return () => window.clearTimeout(timer);
  }, [search]);

  const activeTimeline=useRef("");
  const load=useCallback(async(showLoading=false)=>{
    if(!target||busy.current===key&&!showLoading)return;
    const request=++sequence.current;
    const requestKey=key;
    busy.current=key;
    if(showLoading)setLoading(true);
    try {
      const params=new URLSearchParams({q:searchTerm,before,pinned:pinned?"1":"0"});
      if(threadRoot)params.set("thread",threadRoot);
      if(focusedMessage)params.set("focus",focusedMessage);
      const response=await fetch(`/api/workspace/conversation/${encodeURIComponent(target)}?${params}`,{cache:"no-store",credentials:"same-origin"});
      const payload=await response.json().catch(()=>null);
      if(!response.ok)throw Object.assign(new Error(payload?.error||"Unable to load this conversation."),{status:response.status});
      const result=payload as Thread;
      if(activeKey.current!==requestKey||sequence.current!==request)return;
      const panel=scroller.current;
      const contextChanged=activeTimeline.current!==requestKey;
      const nearBottom=!!panel&&panel.scrollHeight-panel.scrollTop-panel.clientHeight<96;
      const last=value(result.rows.at(-1),"id");
      const newMessage=latest.current!==last;
      const latestPage=!before&&!searchTerm&&!pinned&&!focusedMessage;
      if(contextChanged){
        plannedScroll.current={key:requestKey,position:positions.current.get(requestKey)??(latestPage?"latest":{top:0})};
      }else if(panel){
        plannedScroll.current={key:requestKey,position:latestPage&&nearBottom?"latest":scrollPosition(panel)};
        if(latestPage&&newMessage&&!nearBottom)setUnseen(true);
      }
      activeTimeline.current=requestKey;
      latest.current=last;
      if(!threadRoot&&latestPage)setConversationContext({id:target,rows:result.rows});
      setTimeline({key:requestKey,data:result});setError("");setUnavailableKey("");setLoading(false);
      const readAt=value(result.members.find(member=>member.id===actor.id),"last_read_at");
      const through=result.rows.at(-1);
      if(!data.realtimeEnabled&&!threadRoot&&!focusedMessage&&!searchTerm&&!pinned&&through&&value(through,"created_at")>readAt&&lastRead.current!==last&&document.visibilityState==="visible"){
        lastRead.current=last;
        api("messages/read",{conversation:target,through:last}).then(refresh,()=>{if(lastRead.current===last)lastRead.current="";});
      }
    }catch(reason){
      if(activeKey.current!==requestKey||sequence.current!==request)return;
      if(reason&&typeof reason==="object"&&"status" in reason&&[401,403,404].includes(Number(reason.status))){
        setTimeline({key:requestKey,data:emptyThread});
        if(!focusedMessage&&!threadRoot)setConversationContext({id:target,rows:[]});
        discardRevoked();
      }
      setUnavailableKey(requestKey);setError(reason instanceof Error?reason.message:"Unable to load this conversation.");setLoading(false);
    }finally{if(sequence.current===request)busy.current="";}
  },[actor.id,before,data.realtimeEnabled,discardRevoked,focusedMessage,key,pinned,refresh,searchTerm,target,threadRoot]);

  useLayoutEffect(()=>{
    const next=plannedScroll.current;
    if(next?.key===timeline.key&&scroller.current){
      restoreScroll(scroller.current,next.position);
      plannedScroll.current=null;
    }
  },[timeline]);

  const loadConversationContext=useCallback(async(force=false)=>{
    if(!target||!threadRoot||(workspace.current?.getBoundingClientRect().width??0)<conversationContextMinWidth)return;
    if(!force&&parentRequest.current.id===target&&Date.now()-parentRequest.current.at<3500)return;
    const request={id:target,at:Date.now(),sequence:parentRequest.current.sequence+1};
    parentRequest.current=request;
    try{
      const response=await fetch(`/api/workspace/conversation/${encodeURIComponent(target)}`,{cache:"no-store",credentials:"same-origin"});
      if(parentRequest.current!==request)return;
      if(!response.ok){
        if([401,403,404].includes(response.status))setConversationContext({id:target,rows:[]});
        return;
      }
      const result=await response.json() as Thread;
      if(parentRequest.current===request)setConversationContext({id:target,rows:result.rows});
    }catch{/* Keep the current authorized view during a transient network failure. */}
  },[target,threadRoot]);

  useEffect(()=>{
    if(!threadRoot||!workspace.current)return;
    let visible=false;
    const observer=new ResizeObserver(entries=>{
      const wide=(entries[0]?.target.getBoundingClientRect().width??0)>=conversationContextMinWidth;
      if(wide&&!visible)void loadConversationContext(true);
      visible=wide;
    });
    observer.observe(workspace.current);
    return()=>observer.disconnect();
  },[loadConversationContext,threadRoot]);
  const {connected,presence,typing,reportTyping,acknowledge,preferences:presencePrefs,setPresencePreferences}=useStaffMessageStream({
    enabled:Boolean(data.realtimeEnabled),conversation:target,onThread:()=>{void load();void loadConversationContext();},onList:refresh,
  });
  const directPeer=current?.kind==="Direct"?members.find(member=>member.id!==actor.id):undefined;
  const peerActivity=directPeer?presence[String(directPeer.id)]:undefined;
  const peerAvailability=presenceLabel(peerActivity,actor.timeZone);
  useEffect(()=>{
    const timer=setInterval(()=>{if(!connected&&document.visibilityState==="visible")refresh();},10000);
    const focus=()=>refresh();
    window.addEventListener("focus",focus);
    return()=>{clearInterval(timer);window.removeEventListener("focus",focus);};
  },[connected,refresh]);

  const acknowledgementKey=thread.rows.filter(row=>row.sender_id!==actor.id&&!row.deleted_at).map(row=>String(row.id)).join(",");
  useEffect(()=>{
    const viewport=scroller.current;
    if(!viewport||!data.realtimeEnabled||!acknowledgementKey)return;
    const eligible=new Set(acknowledgementKey.split(","));
    acknowledge([...eligible]);
    const seen=new Set<string>();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const observer=new IntersectionObserver(entries=>{
      if(document.hidden||!document.hasFocus())return;
      for(const entry of entries){
        const message=(entry.target as HTMLElement).dataset.chatMessage;
        if(entry.isIntersecting&&message&&eligible.has(message))seen.add(message);
      }
      if(seen.size){clearTimeout(timer);timer=setTimeout(()=>{acknowledge([],Array.from(seen));seen.clear();},350);}
    },{root:viewport,threshold:0.24});
    const observe=()=>{for(const node of viewport.querySelectorAll("[data-chat-message]")){observer.unobserve(node);observer.observe(node);}};
    observe();
    window.addEventListener("focus",observe);document.addEventListener("visibilitychange",observe);
    return()=>{observer.disconnect();clearTimeout(timer);window.removeEventListener("focus",observe);document.removeEventListener("visibilitychange",observe);};
  },[acknowledgementKey,acknowledge,data.realtimeEnabled]);

  const loadLatest=useRef(load);
  loadLatest.current=load;
  useEffect(()=>{
    setError("");setUnseen(false);setUnavailableKey("");latest.current="";
    if(target)void loadLatest.current(true);
    else setLoading(false);
  },[key,target]);
  useEffect(()=>{
    if(!target)return;
    const timer=setInterval(()=>{if(!connected&&document.visibilityState==="visible")void loadLatest.current();},5000);
    const focus=()=>void loadLatest.current();
    window.addEventListener("focus",focus);
    return()=>{clearInterval(timer);window.removeEventListener("focus",focus);};
  },[connected,target]);

  useEffect(()=>{
    const node=workspace.current;
    const viewport=window.visualViewport;
    if(!node||!viewport)return;
    const resize=()=>node.style.setProperty("--chat-visible-height",`${viewport.height}px`);
    resize();
    viewport.addEventListener("resize",resize);
    return()=>viewport.removeEventListener("resize",resize);
  },[]);

  useEffect(()=>{
    if(compactToolsOpen&&window.matchMedia(mobileLayout).matches) {
      compactTools.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({preventScroll:true});
    }
  },[compactToolsOpen]);

  function rememberPosition(){
    if(scroller.current&&timeline.key===key)positions.current.set(key,scrollPosition(scroller.current));
  }
  function updateChatUrl(id:string,message="",root=""){
    const url=new URL(window.location.href);
    for(const [name,value] of Object.entries({conversation:id,message,thread:root})){
      if(value)url.searchParams.set(name,value);else url.searchParams.delete(name);
    }
    url.searchParams.delete("recipient");
    url.searchParams.delete("discoverTeam");
    window.history.replaceState(null,"",url);
  }
  function select(id:string,message="",root=""){
    rememberPosition();
    reportTyping(false);
    if(id!==target)parentRequest.current={id:"",at:0,sequence:parentRequest.current.sequence+1};
    setTarget(id);setHistory([]);setSearch("");setSearchTerm("");setPinned(false);setEditing(null);setForward(null);
    setDismissMention(false);setMobileThread(Boolean(id));setDialog("");setRecipient("");setError("");
    setCaret(0);setAdvanced(false);setEmoji(false);setCompactToolsOpen(false);setThreadRoot(root);setFocusedMessage(message);setFeedback("");setAttachmentPreview(null);setReport(null);
    updateChatUrl(id,message,root);
    if(id&&data.productivityEnabled&&Number(data.rows?.find(row=>row.id===id)?.unread)>0){
      void clearStaffChatUnread(id).then(refresh,()=>{});
    }
    if(id&&window.matchMedia(mobileLayout).matches)requestAnimationFrame(()=>heading.current?.focus({preventScroll:true}));
  }
  function backToConversations(){
    setMobileThread(false);
    requestAnimationFrame(()=>{
      const button=(target&&workspace.current?.querySelector<HTMLButtonElement>(`[data-chat-conversation="${CSS.escape(target)}"]`))||lastSelection.current;
      if(button?.isConnected)button.focus({preventScroll:true});
      else conversationSearch.current?.focus({preventScroll:true});
    });
  }
  function startConversation(){
    if(!creationKinds.length)return;
    setRecipient("");setKind(creationKinds[0]);setDirectOpening(false);setDialog("new");
  }
  function insertMention(member:RecordRow){
    if(!escapedQuery)return;
    const start=caret-escapedQuery[1].length-1;
    const name=`@${member.name} `;
    const content=body.slice(0,start)+name+body.slice(caret);
    if(content.length>4000)return;
    const position=start+name.length;
    updateDraft(current=>({
      body:content,
      mentions:[...shiftChatMentions(current,content),{employee:String(member.id),text:name.trimEnd(),start}].slice(-20),
    }));
    setCaret(position);setDismissMention(true);
    requestAnimationFrame(()=>{editor.current?.focus();editor.current?.setSelectionRange(position,position);});
  }
  function insertAtCaret(prefix:string,suffix="",example="",formatted=false){
    const node=editor.current;
    if(!node)return;
    const from=node.selectionStart,to=node.selectionEnd,selection=body.slice(from,to)||example;
    const separator=(prefix==="1. "||prefix==="- ")&&from>0&&body[from-1]!=="\n"?"\n":"";
    const next=body.slice(0,from)+separator+prefix+selection+suffix+body.slice(to);
    if(next.length>4000)return;
    const cursor=from+separator.length+prefix.length;
    setBody(next);setCaret(cursor+selection.length);setDismissMention(true);
    if(formatted)setFormat(true);
    reportTyping(Boolean(next.trim()));
    requestAnimationFrame(()=>{node.focus();node.setSelectionRange(example&&suffix?cursor:cursor+selection.length, cursor+selection.length);});
  }
  function decorate(item:ChatDecoration){insertAtCaret(item.before,item.after,item.sample,true);}
  function showThread(id:string){
    rememberPosition();reportTyping(false);setThreadRoot(id);setFocusedMessage("");setHistory([]);setPinned(false);setSearch("");setSearchTerm("");
    setEditing(null);setDialog("");setCaret(0);setDismissMention(false);setAdvanced(false);setEmoji(false);
    updateChatUrl(target,"",id);
  }
  function latestMessages(){showThread("");}
  function openMessage(id:string){select(target,id);}
  function editMessage(row:RecordRow){
    setDialog("");setEditing(row);setEditBody(value(row,"body"));setEditFormat(row.format==="formatted");setDismissMention(true);
    requestAnimationFrame(()=>editor.current?.focus());
  }
  async function copyMessage(row:RecordRow){
    if(!navigator.clipboard){setFeedback("Copy is unavailable in this browser.");return;}
    try{await navigator.clipboard.writeText(value(row,"body"));setFeedback("Message copied.");}
    catch{setFeedback("The browser blocked clipboard access. Select and copy the message text.");}
  }
  function composerKey(event:KeyboardEvent<HTMLTextAreaElement>){
    if(event.nativeEvent.isComposing)return;
    if(suggestions.length){
      if(event.key==="ArrowDown"||event.key==="ArrowUp"){
        event.preventDefault();
        setMentionIndex(index=>(index+(event.key==="ArrowDown"?1:suggestions.length-1))%suggestions.length);return;
      }
      if(event.key==="Enter"){event.preventDefault();insertMention(suggestions[mentionIndex%suggestions.length]);return;}
      if(event.key==="Escape"){event.preventDefault();setDismissMention(true);return;}
    }
    if(event.key==="Enter"&&!event.shiftKey&&!window.matchMedia("(pointer: coarse)").matches){event.preventDefault();editor.current?.form?.requestSubmit();}
  }
  function messagePayload(){
    const mentions=[...new Set(composition.mentions.map(mention=>mention.employee))];
    return {conversation:target,body,reply:reply?.id??(threadRoot||undefined),id:editing?.id,mentions:editing?[]:mentions,
      documents:editing?undefined:attachments.map(document=>document.id),
      format:format?"formatted":"plain",thread:threadRoot||undefined,announcement:!editing&&announcement,priority:!editing&&priority,
      groupMention:canManageMetadata&&!editing&&/(?:^|\s)@channel(?:$|[^\p{L}\p{N}_])/u.test(body)};
  }
  async function clearComposition(){
    updateDraft({body:"",mentions:[],formatted:false,announcement:false,priority:false,reply:null,attachments:[]});
    await flushDraft();
  }
  async function schedule(dueAt:string){
    if(!current||editing||attachments.length||!body.trim()||sending||loading||unavailableKey===key||thread.chatPeerRestricted){
      throw new Error("Write a text message before scheduling.");
    }
    const requestScope=composerKeyScope;
    setSending(true);
    try{
      await scheduleStaffMessage(target,dueAt,messagePayload());
      await clearComposition();
      setQuickRevision(revision=>revision+1);
      if(activeComposer.current===requestScope){setCaret(0);setFeedback("Message scheduled.");reportTyping(false);}
    }finally{setSending(false);}
  }
  async function send(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(sending||uploading||(!body.trim()&&(editing||!attachments.length))||!current||unavailableKey===key||thread.chatPeerRestricted)return;
    const requestScope=composerKeyScope;
    setSending(true);setError("");
    try{
      const patch=messagePayload();
      const signature=JSON.stringify(patch);
      let request=sendRequests.current.get(requestScope);
      if(request?.signature!==signature){
        request={signature,id:crypto.randomUUID()};
        sendRequests.current.set(requestScope,request);
      }
      await api(editing?"messages/edit":"messages/send",{...patch,requestId:request.id});
      sendRequests.current.delete(requestScope);
      if(!editing)await clearComposition();
      if(activeComposer.current!==requestScope){refresh();return;}
      setCaret(0);setEditing(null);setDismissMention(false);setAdvanced(false);setEmoji(false);reportTyping(false);
      if(inHistory){setHistory([]);setSearch("");setSearchTerm("");setPinned(false);}else await load();
      refresh();
      requestAnimationFrame(()=>editor.current?.focus());
    }catch(reason){
      if(activeComposer.current===requestScope)setError(reason instanceof Error?reason.message:"Unable to send your message.");
    }
    finally{setSending(false);}
  }
  const canDiscoverChannels=extras&&staffFeatureAllowed(actor,"channels");
  const canDiscoverTeams=extras&&data.staffTeamLifecycleEnabled&&staffFeatureAllowed(actor,"teams");
  const canReviewReports=extras&&actor.role==="super_admin";
  const pendingWork=pending.length+Number(data.chatPendingReports??0);
  const hasTools=Boolean(canDiscoverChannels||canDiscoverTeams||extras&&data.chatCalling||removedGroups.length||
    data.communicationOversight||policy||isAdmin||canReviewReports||data.realtimeEnabled&&presencePrefs);
  const scope:Field[]=kind==="Department"?[{name:"department",label:"Department",options:options(data.departments??[]),required:true}]
    :kind==="Project"?[{name:"project",label:"Project",options:options(data.projects??[]),required:true}]
    :kind==="Country"?[{name:"country",label:"Country",options:countries.map(country=>[country.code,country.name]),required:true}]
    :kind==="Temporary"?[field("closesAt","Close conversation at","datetime-local")]:[];

  return <section ref={workspace} className={`chat-workspace ${layout.workspace} ${threadRoot&&current?layout.threadWorkspace:""} ${mobileThread?"show-thread":""}`} aria-label="Messaging">
    <aside className="chat-sidebar">
      <div className="chat-rail-controls">
        <div className="chat-sidebar-title">
          <h2>Messages</h2>
          {canStart&&<button className="chat-new btn btn-small" type="button" onClick={startConversation}><Icon name="plus" size={17}/> New message</button>}
        </div>
        <label className="chat-find"><Icon name="search" size={17}/><span className="sr-only">Find a conversation</span>
          <input ref={conversationSearch} type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Find a conversation" maxLength={100}/></label>
        {extras&&<div className="chat-category-tabs" aria-label="Conversation categories">
          {[['all','All'],['chats','Chats'],['channels','Channels'],['favorites','Favorites'],...(channelTab==="meetings"?[['meetings','Meetings']]:[])].map(([value,label])=>
            <button key={value} type="button" aria-pressed={channelTab===value}
              onClick={()=>{setChannelTab(value);setTeamFilter("");}}>{label}</button>)}
        </div>}
        <div className="chat-rail-actions" aria-label="Messaging tools">
          {data.productivityEnabled&&<StaffChatQuickViews openConversation={select} revision={quickRevision}/>}
          <button className="chat-rail-button" type="button" aria-pressed={archived} title={archived?"Show inbox":"Show archived conversations"}
            onClick={()=>setArchived(!archived)}><Icon name="history" size={15}/>{archived?"Inbox":"Archived"}</button>
          {hasTools&&<button className="chat-rail-button chat-rail-more" type="button" title="More messaging tools" aria-label="More messaging tools" aria-haspopup="dialog"
            onClick={()=>setDialog("messaging-tools")}><Icon name="more" size={18}/>
            {isAdmin&&pendingWork>0&&<span className="chat-tool-indicator" aria-label={`${pendingWork} pending items`}/>}</button>}
        </div>
        {teams.length>0&&channelTab==="channels"&&staffFeatureAllowed(actor,"teams")&&<label className="chat-rail-team"><span>Team</span><select value={teamFilter}
          onChange={event=>setTeamFilter(event.target.value)}><option value="">All teams</option>{teams.map(team=><option key={String(team.id)} value={String(team.id)}>{team.name}</option>)}</select></label>}
      </div>
      <div className="chat-list-heading"><span>{archived?"Archived":"Conversations"}</span><span>{channels.length}</span></div>
      <nav className="chat-conversations" aria-label="Conversations">
        {channels.map(row=><button type="button" className={`chat-channel ${target===row.id?"selected":""}`} key={value(row,"id")} aria-current={target===row.id?"true":undefined} data-chat-conversation={row.id} onClick={event=>{lastSelection.current=event.currentTarget;select(value(row,"id"));}}>
          <span className={`chat-avatar ${row.kind==="Direct"?"person":"group"}`}>{row.kind==="Direct"?<ChatProfilePhoto conversation={String(row.id)} employee={photos.get(row.id)??""}>{initials(value(row,"title"))}</ChatProfilePhoto>:<ChatAvatar
            title={value(row,"title")} appearance={String(metadata.get(row.id)?.avatar??"")} fallback={row.kind==="Private"?"lock":row.kind==="External"?"globe":"hash"}/>}</span>
          <span className="chat-channel-copy"><strong>{row.title}</strong><small>{row.preview||metadata.get(row.id)?.team||groupName(row.kind)}</small>
            {(preferences.get(row.id)?.favorite||preferences.get(row.id)?.muted)&&<span className={tools.channelMarker}>{preferences.get(row.id)?.favorite?"Favorite":""}
              {preferences.get(row.id)?.favorite&&preferences.get(row.id)?.muted?" · ":""}{preferences.get(row.id)?.muted?"Muted":""}</span>}</span>
          <span className="chat-channel-meta">{row.last_message_at&&<time>{new Intl.DateTimeFormat("en",{hour:"numeric",minute:"2-digit",timeZone:actor.timeZone}).format(new Date(String(row.last_message_at)))}</time>}
            {Number(row.unread)>0&&<b aria-label={`${row.unread} unread messages`}>{Number(row.unread)>99?"99+":row.unread}</b>}</span>
        </button>)}
        {!channels.length&&<div className="chat-list-empty"><Icon name={archived?"history":"message"} size={28}/><strong>{query?"No conversations found":archived?"No archived conversations":channelTab==="favorites"?"No favorites yet":channelTab==="channels"?"No channels match":"Your conversations start here"}</strong>
          <p>{query?"Try another name.":archived?"Archived chats will appear here.":channelTab==="favorites"?"Open a conversation to add it to favorites.":channelTab==="channels"?"Choose a different team or discover a channel.":"Choose a teammate to start a conversation."}</p>
          {!query&&!archived&&canStart&&channelTab==="all"&&<button type="button" className="btn btn-outline btn-small" onClick={startConversation}>New message</button>}
        </div>}
      </nav>
    </aside>
    {threadRoot&&current&&<aside className={layout.conversationContext} aria-label="Conversation alongside the thread">
      <div className={layout.contextHeading}><div><h3>{current.title}</h3><p>Conversation</p></div><button type="button" className="icon-button" aria-label="Close thread" onClick={latestMessages}><Icon name="close" size={17}/></button></div>
      <div className={layout.contextTimeline} tabIndex={0} aria-label="Recent messages">
        {conversationContext.id===target&&conversationContext.rows.length>0?
          conversationContext.rows.slice(-50).reverse().map(row=><article key={String(row.id)} className={String(row.id)===threadRoot?layout.contextSelected:undefined}>
            <strong>{row.name}</strong><time>{dateText(row.created_at,true,actor.timeZone)}</time>
            {row.deleted_at?<p>This message was removed.</p>:row.body?<ChatRichBody text={String(row.body)} format={row.format}/>:<p>Shared a file</p>}
            {!row.deleted_at&&String(row.id)!==threadRoot&&<button type="button" className="text-link" onClick={()=>showThread(String(row.thread_root_id||row.id))}>Open thread</button>}
          </article>):<p role="status">Conversation context appears here when available.</p>}
      </div>
    </aside>}
    <div className="chat-main">
      {!current?<div className="chat-welcome"><span className="chat-welcome-icon" aria-hidden="true"><Icon name="message" size={28}/></span>
        <h2>Select a conversation</h2><p>Choose a chat from the list to read messages and reply.</p>
        {canStart&&<button className="btn btn-blue" type="button" onClick={startConversation}><Icon name="plus" size={17}/>New message</button>}
        <button className="chat-mobile-back" type="button" onClick={backToConversations}>View conversations</button>
      </div>:<>
        <header className="chat-header">
          <button className="icon-button chat-mobile-back" type="button" aria-label="Back to conversations" onClick={backToConversations}><Icon name="left"/></button>
          <span className="chat-avatar group">{current.kind==="Direct"?<ChatProfilePhoto conversation={target} employee={photos.get(current.id)??""}>
            {initials(value(current,"title"))}</ChatProfilePhoto>:<Icon name={current.kind==="Private"?"lock":"hash"} size={20}/>}</span>
          <div className="chat-heading-copy">
            <h2 ref={heading} tabIndex={-1} title={String(current.title)}>{current.title}</h2>
            <div className="chat-heading-meta">
              <button type="button" aria-label={members.length?`View ${members.length} participants`:"View participants"} onClick={()=>setDialog("members")}>
                {current.kind==="Direct"?groupName(current.kind):members.length?`${members.length} participants`:groupName(current.kind)}
              </button>
              {peerAvailability&&<span className="chat-presence-indicator" data-online={peerActivity?.online===true}>{peerAvailability}</span>}
              {!!peerActivity?.statusText&&<span className={layout.statusMessage} title={peerActivity.statusText}>{peerActivity.statusText}</span>}
            </div>
          </div>
          <div className="chat-header-actions">
            {current.kind==="Meeting"&&current.meeting_id&&<a className="btn btn-outline btn-small" href={`/staff/calls?meeting=${encodeURIComponent(value(current,"meeting_id"))}`}><Icon name="video" size={16}/>Open meeting</a>}
            {data.chatCalling&&actor.role!=="guest"&&current.kind!=="Meeting"&&current.kind!=="External"&&<ChatCallButtons conversation={target} {...data.chatCalling}/>}
            {data.messageDocumentsEnabled&&current.kind!=="External"&&<button className="btn btn-outline btn-small" type="button" onClick={()=>setDialog("shared")}><Icon name="file" size={16}/>Shared</button>}
            {extras&&<button className="icon-button" type="button" onClick={()=>setDialog("chat-settings")} aria-label="Conversation settings"><Icon name="settings"/></button>}
            {!extras&&<Quick path="messages/archive" data={{conversation:target,archived:current.archived?"0":"1"}} refresh={refresh}>{current.archived?"Restore":"Archive"}</Quick>}
          </div>
        </header>
        {currentMeta?.description&&<p className="chat-conversation-description" title={String(currentMeta.description)}>{currentMeta.description}</p>}
        {(threadRoot||focusedMessage)&&<div className={tools.toolbar}><button type="button" className={tools.smallButton} onClick={latestMessages}>Back to conversation</button>
          <span className={tools.helper}>{threadRoot?"Thread replies":"Selected message"}</span></div>}
        <div className="chat-toolbar">
          <label className="chat-find"><Icon name="search" size={16}/><span className="sr-only">Search messages</span>
            <input type="search" value={search} onChange={event=>{rememberPosition();setSearch(event.target.value);setHistory([]);}} maxLength={100} placeholder="Search messages"/></label>
          <button type="button" aria-pressed={pinned} className={`chat-pin-filter ${pinned?"active":""}`} onClick={()=>{rememberPosition();setPinned(!pinned);setHistory([]);}}><Icon name="messagePin" size={16}/>Pinned</button>
          {(thread.next||before)&&<div className="chat-page-nav" aria-label="Message history">
            <button className="text-link" type="button" disabled={!thread.next||loading} onClick={()=>{rememberPosition();if(thread.next)setHistory(previous=>[...previous,thread.next!]);}}><Icon name="previous" size={14}/>Earlier</button>
            <button className="text-link" type="button" disabled={!before||loading} onClick={()=>{rememberPosition();setHistory(previous=>previous.slice(0,-1));}}>Newer<Icon name="next" size={14}/></button>
            {before&&<button className="text-link" type="button" onClick={()=>{positions.current.delete(JSON.stringify([target,searchTerm,"",pinned,threadRoot,focusedMessage]));setHistory([]);}}>Latest</button>}
          </div>}
        </div>
        <div className="chat-timeline" ref={scroller} role="log" tabIndex={0} aria-label="Messages" aria-live="polite" aria-busy={loading} onScroll={()=>{const node=scroller.current;if(node&&node.scrollHeight-node.scrollTop-node.clientHeight<80)setUnseen(false);}}>
          {loading&&!thread.rows.length&&<div className="chat-timeline-loading" role="status">Loading messages…</div>}
          {!loading&&!thread.rows.length&&<Empty icon="message" title={error?"Conversation unavailable":search?"No messages match your search":pinned?"No pinned messages":"Say hello to your team"} body={error?"Refresh the conversation to check your access.":search?"Try a different word.":pinned?"Pin a message to keep it easy to find.":"Send the first message below."}/>}
          {thread.rows.map((row,index)=>{
            const own=row.sender_id===actor.id,removed=!!row.deleted_at;
            const readers=thread.receipts?.[String(row.id)]?.readBy??(data.realtimeEnabled?[]:members.filter(member=>member.id!==actor.id&&value(member,"last_read_at")>=value(row,"created_at")).map(member=>String(member.name)));
            const delivered=thread.receipts?.[String(row.id)]?.deliveredBy??[];
            const sharedFiles=thread.attachments?.[String(row.id)]??(row.attachment_id?[{id:String(row.attachment_id),name:String(row.attachment_name??"Document")}]:[]);
            const day=value(row,"created_at").slice(0,10);
            const separator=index===0||day!==value(thread.rows[index-1],"created_at").slice(0,10);
            return <div key={value(row,"id")}>
              {separator&&<div className="chat-day"><span>{dateText(row.created_at,false,actor.timeZone)}</span></div>}
              <article className={`chat-post ${own?"own":""} ${focusedMessage===row.id?tools.selectedPost:""}`} data-chat-message={row.id} aria-label={`Message from ${row.name}`}>
                {!own&&<span className="chat-avatar person"><ChatProfilePhoto conversation={target} employee={String(row.sender_id??"")} onlyInitials={!memberPhotos.has(String(row.sender_id))}>
                  {initials(value(row,"name"))}</ChatProfilePhoto></span>}
                <div className="chat-post-content"><div className="chat-post-heading"><strong>{own?"You":row.name}</strong><time title={dateText(row.created_at,true,actor.timeZone)}>{new Intl.DateTimeFormat("en",{hour:"numeric",minute:"2-digit",timeZone:actor.timeZone}).format(new Date(String(row.created_at)))}</time>
                  {!!row.edited_at&&<small>edited</small>}{!!row.forwarded&&<small>forwarded</small>}{!!row.pinned&&<span className="chat-pinned-tag"><Icon name="messagePin" size={12}/>Pinned</span>}
                  {(!!row.announcement||!!row.priority)&&<span className={`${tools.announcement} ${row.priority?tools.important:""}`}>{row.announcement?(row.priority?"Important announcement":"Announcement"):"Important"}</span>}
                </div>
                <div className="chat-message-row"><div className={`chat-bubble ${removed?"removed":""}`}>
                  {row.reply_name&&!removed&&<blockquote>{row.visible_reply_id
                    ?<button type="button" className="chat-reply-jump" onClick={()=>openMessage(String(row.visible_reply_id))} aria-label={`View original message from ${row.reply_name}`}><strong>{row.reply_name}</strong><span>{String(row.reply_body).slice(0,160)}</span></button>
                    :<><strong>{row.reply_name}</strong><p>{String(row.reply_body).slice(0,160)}</p></>}</blockquote>}
                  {removed?<p>This message was removed.</p>:row.body&&<><ChatRichBody text={String(row.body)} format={row.format}/><ChatLinkPreview body={String(row.body)}/></>}
                  {!removed&&sharedFiles.map(document=>document.mime===chatVoiceMime?<ChatVoicePlayback key={document.id} document={document}/>:
                    <button key={document.id} type="button" className="chat-file-card" onClick={()=>setAttachmentPreview(document)}>
                      <Icon name="file" size={20}/><span><strong>{document.name}</strong><small>Secure preview</small></span>
                    </button>)}
                  {!removed&&!!row.attachment_unavailable&&<span className="chat-file-unavailable">Document unavailable</span>}
                </div>
                {!removed&&<button className="chat-action-trigger" type="button" aria-label="Message actions" aria-haspopup="dialog" onClick={()=>setDialog(`actions:${row.id}`)}><Icon name="more" size={18}/></button>}
                </div>
                {!removed&&(own||Boolean(String(row.reactions??"").trim())||extras&&!threadRoot&&Number(row.thread_count)>0)&&<div className="chat-post-footer">
                  {String(row.reactions??"").trim()&&<div className="chat-reaction-counts">{messageReactions.filter(emoji=>String(row.reactions).includes(emoji)).map(emoji=><Quick key={emoji} path="messages/reaction" data={{conversation:target,id:row.id,emoji}} refresh={()=>void load()}>{emoji} {String(row.reactions).split(" ").filter(item=>item===emoji).length}</Quick>)}</div>}
                  {extras&&!threadRoot&&Number(row.thread_count)>0&&<button className={tools.threadFlag} type="button" onClick={()=>showThread(String(row.id))}>{row.thread_count} {Number(row.thread_count)===1?"reply":"replies"}</button>}
                  {own&&(readers.length||delivered.length?<button type="button" className="chat-read-status" title={readers.length?readers.join(", "):delivered.join(", ")}
                    aria-label={readers.length?`Read by ${readers.length}. View receipt details`:`Delivered to ${delivered.length}. View receipt details`} onClick={()=>setDialog(`receipt:${row.id}`)}>
                    <Icon name="tick" size={13}/>{readers.length?`Read by ${readers.length}`:members.length>2?`Delivered to ${delivered.length}`:"Delivered"}
                  </button>:<span className="chat-read-status"><Icon name="tick" size={13}/>Sent</span>)}
                </div>}
                </div>
              </article>
            </div>;
          })}
        </div>
        {unseen&&!inHistory&&<button type="button" className="chat-new-messages" onClick={()=>{const node=scroller.current;if(node)node.scrollTop=node.scrollHeight;setUnseen(false);}}>New messages<Icon name="down" size={15}/></button>}
        {error&&<div className="chat-error" role="alert"><Icon name="alert" size={17}/>{error}<button type="button" onClick={()=>void load(true)}>Retry</button></div>}
        {!!feedback&&<p className={tools.feedback} role="status">{feedback}</p>}
        {!!fileError&&<p className="chat-error" role="alert">{fileError}</p>}
        {typing.some(id=>id!==actor.id)&&<p className={tools.typing} role="status">{typing.filter(id=>id!==actor.id).map(id=>members.find(member=>member.id===id)?.name??"A member").join(", ")} {typing.filter(id=>id!==actor.id).length===1?"is":"are"} typing…</p>}
        {thread.chatPeerRestricted&&<p className={tools.feedback}>You have restricted this direct conversation. Change the restriction in Conversation settings to send messages.</p>}
        <form className="chat-compose" method="post" onSubmit={send} onKeyDown={event=>{
          if(event.key==="Escape"&&compactToolsOpen){setCompactToolsOpen(false);compactToolsToggle.current?.focus();}
        }} onDragOver={event=>{
          if(canAttach&&event.dataTransfer.types.includes("Files")){event.preventDefault();event.dataTransfer.dropEffect="copy";}
        }} onDrop={event=>{
          if(canAttach&&event.dataTransfer.files.length){event.preventDefault();void uploadFiles(Array.from(event.dataTransfer.files));}
        }}>
          {(reply||editing)&&<div className="chat-compose-context"><Icon name={editing?"file":"message"} size={17}/><div><strong>{editing?"Edit your message":`Replying to ${reply?.name}`}</strong>{!editing&&reply&&<span>{String(reply.body).slice(0,110)}</span>}</div>
            <button type="button" className="icon-button" aria-label={editing?"Cancel editing":"Cancel reply"} onClick={()=>{if(editing)setEditing(null);else updateDraft({reply:null});}}><Icon name="close" size={17}/></button></div>}
          {!editing&&attachments.length>0&&<div className="chat-compose-attachments" aria-label="Attached files">
            {attachments.map(document=><div key={document.id} className="chat-compose-context">
              <Icon name="file" size={18}/><div><strong>{document.name}</strong></div>
              <button type="button" className="icon-button" aria-label={`Remove ${document.name}`} onClick={()=>updateDraft(current=>({attachments:current.attachments.filter(file=>file.id!==document.id)}))}><Icon name="close" size={17}/></button>
            </div>)}
          </div>}
          <div className="chat-compose-box">
            {extras&&<div ref={compactTools} id="chat-composer-format" className={`chat-composer-format${compactToolsOpen?" compact-tools-open":""}`}><ChatTools advanced={advanced} emoji={emoji} changeAdvanced={()=>setAdvanced(!advanced)} changeEmoji={()=>setEmoji(!emoji)}
              format={decorate} insert={text=>insertAtCaret("","",text)} canAnnounce={canAnnounce&&!editing&&!reply} canPrioritize={Boolean(data.productivityEnabled)&&!editing}
              announcement={!editing&&announcement} setAnnouncement={enabled=>updateDraft({announcement:enabled,priority:(enabled||data.productivityEnabled)&&priority})}
              priority={!editing&&priority} setPriority={enabled=>updateDraft({priority:enabled})} disabled={sending||thread.chatPeerRestricted===true}/>
            {data.staffTeamLifecycleEnabled&&data.productivityEnabled&&canManageMetadata&&!editing&&<NamedMentionPicker key={composerKeyScope}
              conversation={target} insert={token=>insertAtCaret(token+" ")}/>}
            {canManageMetadata&&!editing&&<button type="button" className={tools.smallButton} disabled={sending} onClick={()=>insertAtCaret("","","@channel ")}>@channel</button>}
            </div>}
            {suggestions.length>0&&<div className="chat-mention-menu" role="listbox" id="mention-options" aria-label="Mention a participant">{suggestions.map((member,index)=><button type="button" role="option" id={`mention-option-${index}`} key={value(member,"id")} aria-selected={index===mentionIndex%suggestions.length} onMouseDown={event=>event.preventDefault()} onClick={()=>insertMention(member)}><span className="chat-avatar person">{initials(value(member,"name"))}</span><span>{member.name}</span></button>)}</div>}
            <label className="sr-only" htmlFor="message-composer">Message</label>
            <textarea id="message-composer" ref={editor} rows={2} value={body} maxLength={4000} placeholder={`Message ${current.title}…`}
              aria-autocomplete="list" aria-controls={suggestions.length?"mention-options":undefined} aria-activedescendant={suggestions.length?`mention-option-${mentionIndex%suggestions.length}`:undefined}
              onChange={event=>{setBody(event.target.value);setCaret(event.target.selectionStart);setDismissMention(false);setMentionIndex(0);reportTyping(Boolean(event.target.value.trim()));}}
              onPaste={event=>{if(canAttach&&event.clipboardData.files.length){event.preventDefault();void uploadFiles(Array.from(event.clipboardData.files));}}}
              onSelect={event=>setCaret(event.currentTarget.selectionStart)} onFocus={()=>setCompactToolsOpen(false)} onKeyDown={composerKey} onBlur={()=>reportTyping(false)} disabled={sending||thread.chatPeerRestricted===true}/>
            <div className="chat-compose-bottom"><div className="chat-compose-tools">
              {extras&&<button type="button" ref={compactToolsToggle} className="chat-attach chat-compact-format-toggle" title="Formatting and message options" aria-label="Formatting and message options"
                aria-controls="chat-composer-format" aria-expanded={compactToolsOpen} onClick={()=>setCompactToolsOpen(open=>!open)}><Icon name="filter" size={16}/></button>}
              {data.messageDocumentsEnabled&&current.kind!=="External"&&!editing&&<button type="button" className="chat-attach" aria-label={uploading?"Uploading files":"Attach files"} title="Attach files" onClick={()=>setDialog("attach")} disabled={!canAttach||uploading||attachments.length>=chatAttachmentLimit}>
                <Icon name="attachment" size={16}/> <span className="chat-adaptive-tool-label">{uploading?"Uploading…":"Attach files"}</span>
              </button>}
              {data.messageDocumentsEnabled&&current.kind!=="External"&&!editing&&<ChatVoiceRecorder key={composerKeyScope}
                disabled={!canAttach||uploading||attachments.length>=chatAttachmentLimit} onRecord={file=>void uploadFiles([file])}/>}
              {draftStatus==="error"||draftStatus==="conflict"?<button className="text-link" type="button" onClick={retryDraft}>{draftStatus==="conflict"?"Keep this draft":"Retry draft sync"}</button>
                :!editing&&body.trim()&&draftStatus==="saved"?<span role="status">Draft saved</span>:<span className="chat-keyboard-hint"><kbd>@</kbd> Mention · <kbd>Shift ↵</kbd> New line</span>}
              </div><div className="chat-compose-actions">
              {data.productivityEnabled&&!editing&&current.kind!=="External"&&<StaffChatScheduleButton disabled={sending||uploading||!body.trim()||attachments.length>0||loading||unavailableKey===key||thread.chatPeerRestricted===true} onSchedule={schedule}/>}
              <button className="btn btn-blue" type="submit" disabled={sending||uploading||(!body.trim()&&(!!editing||!attachments.length))||loading||unavailableKey===key||thread.chatPeerRestricted===true}><span>{sending?"Sending…":editing?"Save":announcement?"Publish":"Send"}</span><Icon name="send" size={17}/></button></div></div>
          </div>
        </form>
      </>}
    </div>

    {dialog==="messaging-tools"&&hasTools&&<ChatDialog title="Messaging tools" onClose={()=>setDialog("")}>
      <div className="chat-tools-menu">
        {(canDiscoverChannels||canDiscoverTeams||extras&&data.chatCalling||removedGroups.length>0||data.realtimeEnabled&&presencePrefs)&&<section>
          <h3>Workspace</h3>
          {canDiscoverChannels&&<button type="button" onClick={()=>setDialog("discover")}><Icon name="hash" size={17}/>Discover channels</button>}
          {canDiscoverTeams&&<button type="button" onClick={()=>{setDiscoverTeam("");setDialog("discover-teams");}}><Icon name="users" size={17}/>Discover teams</button>}
          {extras&&data.chatCalling&&<button type="button" onClick={()=>{setChannelTab("meetings");setTeamFilter("");setArchived(false);setDialog("");}}><Icon name="video" size={17}/>Meeting chats</button>}
          {removedGroups.length>0&&<button type="button" onClick={()=>setDialog("removed-groups")}><Icon name="history" size={17}/>Removed groups</button>}
          {data.realtimeEnabled&&presencePrefs&&<button type="button" onClick={()=>setDialog("presence")}><Icon name="user" size={17}/>{presencePrefs.statusEnabled?"Status and privacy":"Presence privacy"}</button>}
        </section>}
        {(isAdmin||data.communicationOversight||policy)&&<section>
          <h3>Administration</h3>
          {data.communicationOversight&&<button type="button" onClick={()=>setDialog("oversight")}><Icon name="users" size={17}/>Communication management</button>}
          {policy&&<button type="button" onClick={()=>setDialog("policy")}><Icon name="settings" size={17}/>Messaging policy</button>}
          {isAdmin&&<button type="button" onClick={()=>setDialog("requests")}><Icon name="users" size={17}/>Group requests{pending.length>0&&<b>{pending.length}</b>}</button>}
          {canReviewReports&&<button type="button" onClick={()=>setDialog("reports")}><Icon name="shield" size={17}/>Message reports{Boolean(data.chatPendingReports)&&<b>{data.chatPendingReports}</b>}</button>}
        </section>}
      </div>
    </ChatDialog>}
    {dialog==="attach"&&canAttach&&<ChatDialog title="Attach files" onClose={()=>setDialog("")}>
      <ChatDocumentPicker conversation={target} remaining={chatAttachmentLimit-attachments.length} onAdd={addFiles} onClose={()=>setDialog("")}/>
    </ChatDialog>}
    {dialog==="discover-teams"&&data.staffTeamLifecycleEnabled&&<ChatDialog title="Discover teams" onClose={()=>setDialog("")}>
      <StaffTeamDiscovery refresh={refresh} initialTeamId={discoverTeam||undefined} canJoin={data.staffTeamMembershipAllowed} superAdmin={actor.role==="super_admin"} onTeam={team=>{select("");setArchived(false);setChannelTab("channels");setTeamFilter(team);}}/>
    </ChatDialog>}
    {dialog==="shared"&&current&&<ChatDialog title="Shared files and links" onClose={()=>setDialog("")}>
      <ChatSharedContent conversation={target} onMessage={openMessage} onAttachment={document=>{setDialog("");setAttachmentPreview(document);}}/>
    </ChatDialog>}
    {attachmentPreview&&current&&<ChatDialog title={attachmentPreview.name} onClose={()=>setAttachmentPreview(null)}>
      <ChatAttachmentPreview target={attachmentPreview.id} title={attachmentPreview.name}/>
    </ChatDialog>}
    {actionMessage&&<ChatDialog title="Message actions" onClose={()=>setDialog("")}>
      <div className="chat-action-list">
        <button type="button" onClick={()=>{setDialog("");setEditing(null);updateDraft({reply:actionMessage});requestAnimationFrame(()=>editor.current?.focus());}}>Reply</button>
        {extras&&<button type="button" onClick={()=>showThread(String(actionMessage.thread_root_id||actionMessage.id))}>Open thread</button>}
        {!!actionMessage.body&&<button type="button" onClick={()=>{setDialog("");void copyMessage(actionMessage);}}>Copy message</button>}
        {!!actionMessage.body&&messageLanguageToolsAvailable()&&<button type="button" onClick={()=>setDialog(`language:${actionMessage.id}`)}>Translate or read aloud</button>}
        {!!actionMessage.announcement&&data.realtimeEnabled&&(actionMessage.sender_id===actor.id||thread.chatModerator)&&<button type="button" onClick={()=>setDialog(`readership:${actionMessage.id}`)}>View readership</button>}
        {data.productivityEnabled&&<StaffChatMessageActions conversation={target} row={actionMessage} thread={threadRoot} onChanged={()=>{setQuickRevision(revision=>revision+1);void load();refresh();}} onNotice={setFeedback}/>}
        {extras&&actionMessage.sender_id!==actor.id&&<button type="button" onClick={()=>{setDialog("");setReport(actionMessage);}}>Report message</button>}
        {data.canForwardMessages&&current?.kind!=="External"&&current?.kind!=="Meeting"&&destinations.length>0&&<button type="button" onClick={()=>{setDialog("");setForward(actionMessage);}}>Forward</button>}
        {canPin&&<Quick path="messages/pin" data={{conversation:target,id:actionMessage.id,pinned:actionMessage.pinned?"0":"1"}} refresh={()=>void load()} onDone={()=>setDialog("")}>{actionMessage.pinned?"Unpin":"Pin"}</Quick>}
        {actionMessage.sender_id===actor.id&&data.messageChanges!=="Locked"&&<button type="button" onClick={()=>editMessage(actionMessage)}>Edit</button>}
        {(actionMessage.sender_id===actor.id||actor.role==="super_admin"&&data.messageChanges==="Sender or Super Admin")&&data.messageChanges!=="Locked"&&<button type="button" className="chat-remove" onClick={()=>setDialog(`remove:${actionMessage.id}`)}>Remove</button>}
      </div>
      {feedback&&<p role="status" className={tools.feedback}>{feedback}</p>}
      <div className="chat-reaction-picker" aria-label="React to message">{messageReactions.map(emoji=><Quick key={emoji} path="messages/reaction" data={{conversation:target,id:actionMessage.id,emoji}} refresh={()=>void load()} onDone={()=>setDialog("")}>{emoji}</Quick>)}</div>
    </ChatDialog>}
    {dialog.startsWith("language:")&&thread.rows.some(row=>row.id===dialog.slice(9)&&!!row.body&&!row.deleted_at)&&<MessageLanguageTools
      body={value(thread.rows.find(row=>row.id===dialog.slice(9)),"body")} onClose={()=>setDialog("")}/>}
    {dialog.startsWith("readership:")&&<ChatDialog title="Announcement readership" onClose={()=>setDialog("")}>
      <AnnouncementReadership conversation={target} message={dialog.slice(11)}/>
    </ChatDialog>}
    {dialog.startsWith("receipt:")&&<ChatDialog title="Message receipts" onClose={()=>setDialog("")}>
      {(["readBy","deliveredBy"] as const).map(field=>{
        const message=thread.rows.find(row=>row.id===dialog.slice(8));
        const previousReaders=field==="readBy"&&!data.realtimeEnabled&&message?members.filter(member=>member.id!==actor.id&&value(member,"last_read_at")>=value(message,"created_at")).map(member=>String(member.name)):[];
        const names=thread.receipts?.[dialog.slice(8)]?.[field]??previousReaders;
        return names.length>0&&<section className="chat-receipt-list" key={field}><h3>{field==="readBy"?"Read by":"Delivered to"} · {names.length}</h3><ul>{names.map((name,index)=><li key={name+index}>{name}</li>)}</ul></section>;
      })}
    </ChatDialog>}
    {dialog==="chat-settings"&&current&&extras&&<ChatDialog title="Conversation settings" onClose={()=>setDialog("")}>
      <div className={tools.toolbar}>
        <Quick path="messages/archive" data={{conversation:target,archived:current.archived?"0":"1"}} refresh={refresh} onDone={()=>setDialog("")}>{current.archived?"Restore conversation":"Archive conversation"}</Quick>
        <Quick path="messages/chat-preference" data={{conversation:target,setting:"favorite",enabled:!currentPref?.favorite}} refresh={refresh}>{currentPref?.favorite?"Remove from favorites":"Add to favorites"}</Quick>
        <Quick path="messages/chat-preference" data={{conversation:target,setting:"muted",enabled:!currentPref?.muted}} refresh={refresh}>{currentPref?.muted?"Unmute alerts":"Mute alerts"}</Quick>
      </div>
      {current.kind==="Direct"&&<div className={tools.settingsPart}><h3>Messaging access</h3><p>Restricting keeps your conversation history and prevents new direct messages in both directions.</p>
        <Quick path="messages/chat-restrict" data={{conversation:target,enabled:!thread.chatPeerRestricted}} refresh={()=>{void load();refresh();}}>{thread.chatPeerRestricted?"Remove restriction":"Restrict direct messaging"}</Quick>
      </div>}
      {canManageMetadata&&<ChatMetadataForm channel={current} members={members} metadata={currentMeta} moderators={thread.chatModerators??[]} teams={teams}
        canAssign={canAssignModerator} canChangeTeam={staffFeatureAllowed(actor,"teams","manage")} refresh={()=>{void load();refresh();}}/>}
      {!managedGroup&&current.kind!=="Direct"&&current.kind!=="External"&&current.kind!=="Meeting"&&current.created_by!==actor.id&&<div className={tools.settingsPart}>
        <h3>Membership</h3><p>Leaving ends your access to this conversation.</p>
        <Quick path="messages/chat-leave" data={{conversation:target}} refresh={refresh} onDone={()=>select("")}>Leave conversation</Quick>
      </div>}
    </ChatDialog>}
    {dialog==="presence"&&presencePrefs&&<ChatDialog title={presencePrefs.statusEnabled?"Status and privacy":"Presence privacy"} onClose={()=>setDialog("")}>
      <form method="post" className={tools.settingsPart} onSubmit={event=>{
        event.preventDefault();const initial=new FormData(event.currentTarget);
        setPresencePreferences({showOnline:initial.has("online"),showLastSeen:initial.has("seen"),
          ...(presencePrefs.statusEnabled?{status:initial.get("status") as StaffPresenceStatus,statusText:String(initial.get("statusText")??"")}:{})
        }).then(()=>{setDialog("");setFeedback("Presence settings saved.");},reason=>setError((reason as Error).message));
      }}><p>Choose what permitted conversation participants can see.</p>
        {presencePrefs.statusEnabled&&<div className="staff-fields">
          <label>Availability<select name="status" defaultValue={presencePrefs.status??"auto"}>{Object.entries(staffPresenceLabels).map(([status,label])=><option key={status} value={status}>{label}</option>)}</select></label>
          <label>Status message<input name="statusText" maxLength={120} defaultValue={presencePrefs.statusText??""}/><small>Displayed to permitted participants while your online status is visible.</small></label>
        </div>}
        <label><input type="checkbox" name="online" defaultChecked={presencePrefs.showOnline}/> Show when I’m online</label><br/>
        <label><input type="checkbox" name="seen" defaultChecked={presencePrefs.showLastSeen}/> Show my last-seen time</label><br/>
        {error&&<p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-blue btn-small">Save presence settings</button>
      </form>
    </ChatDialog>}
    {extras&&dialog==="discover"&&<ChatDialog title="Discover channels" onClose={()=>setDialog("")}><DiscoverChannels open={select} refresh={refresh}/></ChatDialog>}
    {extras&&dialog==="reports"&&actor.role==="super_admin"&&<ChatDialog title="Confidential message reports" onClose={()=>setDialog("")}>
      <ChatReportQueue timeZone={actor.timeZone} onChanged={refresh}/>
    </ChatDialog>}
    {extras&&report&&current&&<ChatDialog title="Report this message" onClose={()=>setReport(null)}><ReportMessageForm conversation={target} message={report}
      close={()=>{setReport(null);setFeedback("Your report was sent to the moderation team.");}} refresh={refresh}/></ChatDialog>}
    {dialog==="oversight"&&data.communicationOversight&&<ChatDialog title="Communication management" onClose={()=>setDialog("")} className={communicationManagementDialogClass}>
      <CommunicationManagement timeZone={actor.timeZone} onVisibilityChange={refresh}/>
    </ChatDialog>}
    {dialog==="new"&&<ChatDialog title="New conversation" onClose={()=>setDialog("")} className={styles.newDialog} dismissible={!directOpening}>
      <label className="chat-dialog-field">Conversation type<select value={kind} disabled={directOpening} onChange={event=>setKind(event.target.value)}>{creationKinds.map(type=><option key={type}>{type}</option>)}</select></label>
      {kind==="Direct"&&data.communicationGovernanceEnabled?<DirectPicker recipient={recipient} onOpening={setDirectOpening} onOpen={conversation=>{setArchived(false);select(conversation);refresh();}}/>
      :people.length===0&&!(kind==="Project"&&data.projectChannelSync)?<p>No eligible recipients. Ask your administrator to check department and reporting-manager assignments.</p>:<ActionForm key={kind} path="messages/create" fields={[...(kind==="Direct"?[]:[field("title","Name"),...scope]),
        {name:"members",label:kind==="Direct"?"Teammate":kind==="Project"&&data.projectChannelSync?"Additional participants (project assignees are included automatically)":"Participants",options:options(people),multiple:kind!=="Direct",required:kind!=="Project"||!data.projectChannelSync},
      ]} extra={{kind}} submit={kind==="Direct"?"Open conversation":"Create group"} refresh={refresh} onDone={result=>{if(result.id){setArchived(false);select(result.id);}else setDialog("requests");}}/>}
    </ChatDialog>}
    {dialog==="members"&&current&&<ChatDialog title="Conversation participants" onClose={()=>setDialog("")}>
      {managedGroup&&<p className="form-note">This cross-department group is managed by Communication Management.</p>}
      <div className="chat-member-list">{members.map(member=><div key={value(member,"id")}><span className="chat-avatar person"><ChatProfilePhoto conversation={target}
        employee={String(member.id)} onlyInitials={!memberPhotos.has(String(member.id))}>{initials(value(member,"name"))}</ChatProfilePhoto></span><span><strong>{member.name}</strong><small>{member.id===current.created_by?"Conversation owner":thread.chatModerators?.includes(String(member.id))?"Moderator":member.role==="guest"?"Guest":"Participant"}{member.department?` · ${member.department}`:""}</small>
        {(presence[String(member.id)]?.status||presence[String(member.id)]?.statusText)&&<small className={layout.participantPresence}>
          {presenceLabel(presence[String(member.id)],actor.timeZone)}{presence[String(member.id)].statusText?` · ${presence[String(member.id)].statusText}`:""}
        </small>}</span>
        {canMembers&&current.kind!=="Direct"&&member.id!==current.created_by&&<Quick path="messages/member" data={{conversation:target,operation:"remove",employee:member.id}} refresh={()=>{void load();refresh();}}>Remove</Quick>}</div>)}</div>
      {canMembers&&current.kind!=="Direct"&&<ActionForm path="messages/member" fields={[{name:"employee",label:"Invite participant",options:options((data.staff??[]).filter(row=>!members.some(member=>member.id===row.id)&&(current.kind==="External"||row.role!=="Guest"))),required:true}]}
        extra={{conversation:target,operation:"add"}} submit="Add participant" refresh={()=>{void load();refresh();}}/>}
      {canRemoveGroup&&<button type="button" className="btn btn-outline btn-small" onClick={()=>setDialog("remove-group")}>Remove group</button>}
    </ChatDialog>}
    {dialog==="remove-group"&&canRemoveGroup&&<ChatDialog title="Remove group?" onClose={()=>setDialog("")}>
      <p>This takes the group out of everyone’s Messages and ends access granted through group membership. The owner or a Super Admin can restore it.</p>
      <Quick path="messages/remove-group" data={{conversation:target}} refresh={refresh} onDone={()=>select("")}>Remove group for everyone</Quick>
    </ChatDialog>}
    {dialog==="removed-groups"&&<ChatDialog title="Removed groups" onClose={()=>setDialog("")}>
      <Table rows={removedGroups} columns={[{key:"title",title:"Group"},{key:"kind",title:"Type"}]} empty="No removed groups"
        actions={row=><Quick path="messages/restore-group" data={{conversation:row.id}} refresh={refresh} onDone={()=>setDialog("")}>Restore group</Quick>}/>
    </ChatDialog>}
    {dialog==="requests"&&<ChatDialog title="Group requests" onClose={()=>setDialog("")}><Table rows={pending} columns={[{key:"title",title:"Group"},{key:"kind",title:"Type"},{key:"name",title:"Requested by"}]} empty="No group requests awaiting review" actions={row=><><Quick path="messages/review" data={{conversation:row.id,status:"Active"}} refresh={refresh}>Approve</Quick><Quick path="messages/review" data={{conversation:row.id,status:"Rejected"}} refresh={refresh}>Decline</Quick></>}/></ChatDialog>}
    {dialog==="policy"&&policy&&<ChatDialog title="Messaging policy" onClose={()=>setDialog("")}>
      <ActionForm path="communication-policy/save" fields={[
        {name:"creation",label:"Who may create groups",options:[["Super Admin","Administrators only"],["Managers","Administrators and coordinators"],["All staff","All employees"]],value:policy.group_creation,required:true},
        {name:"approval",label:"Group requests",options:[["0","Create immediately"],["1","Administrator approval required"]],value:policy.group_approval,required:true},
        {name:"members",label:"Who may manage participants",options:[["Super Admin","Administrators only"],["Owners","Administrators and group owners"],["Members","All group members"]],value:policy.member_management,required:true},
        {name:"forwarding",label:"Internal forwarding",options:[["Disabled","Disabled"],["Managers","Administrators and coordinators"],["All staff","All employees"]],value:policy.message_forwarding,required:true},
        {name:"external",label:"Guest conversations",options:[["0","Disabled"],["1","Administrator invitations only"]],value:policy.external_messaging,required:true},
        {name:"messageChanges",label:"Editing and removal",options:[["Sender","Sender only"],["Sender or Super Admin","Sender, with Super Admin moderation"],["Locked","Disabled"]],value:policy.message_changes,required:true},
        {name:"retentionDays",label:"Message history in days (0 keeps all)",type:"number",min:0,max:3650,value:policy.message_retention_days,required:true},
      ]} submit="Save messaging policy" refresh={refresh} reset={false}/>
      {Number(policy.message_retention_days)>0&&<details className="chat-retention"><summary>Remove expired content</summary><p>Expired content is hidden automatically. This permanently clears its text and reactions from storage.</p><ActionForm path="communication-policy/apply-retention" fields={[field("confirmation","Type ERASE to confirm")]} submit="Clear expired content" refresh={refresh}/></details>}
    </ChatDialog>}
    {forward&&<ChatDialog title="Forward message" onClose={()=>setForward(null)}><div className="chat-forward-preview">{forward.body||forward.attachment_name||"Shared document"}</div><ActionForm path="messages/forward" fields={[{name:"destination",label:"Conversation",options:options(destinations,"title"),required:true}]} extra={{conversation:target,id:forward.id}} submit="Forward" refresh={refresh} onDone={()=>setForward(null)}/></ChatDialog>}
    {dialog.startsWith("remove:")&&<ChatDialog title="Remove this message?" onClose={()=>setDialog("")}><p>The message text will be removed for everyone in this conversation.</p><Quick path="messages/delete" data={{conversation:target,id:dialog.slice(7)}} refresh={()=>{void load();setDialog("");}}>Remove message</Quick></ChatDialog>}
  </section>;
}
