import { staffChannelFeature, staffFeatureAllowed } from "./workspace-features";
import { communicationGovernanceEnabled, managedCommunicationGroup, unitMember, visibleInCommunicationDirectory } from "./communication-access";
import { staffConversationPredicate } from "./collaboration";
import { projectChannelSyncEnabled, syncProjectConversationMembers } from "./project-authority";
import { activeStaffTeam, lockActiveChatTeam, staffTeamChatAction, staffTeamLifecycleEnabled } from "./staff-team-lifecycle";
import { staffChatRealtimeEnabled } from "./staff-chat-events";
import { staffNamedMentionChoices } from "./staff-chat-tags";
import { staffChatProductivityEnabled } from "./staff-chat-productivity-events";
import { all, audit, canSuper, fail, id, integer, json, now, one, pick, requireStaff, run, str, type Actor, type Db, type Row } from "./server";

type ChatScope = {id:string;kind:string;created_by:string;title?:string;project_id?:string|null;cross_department_managed?:boolean};
export type ChatSendContext = ChatScope;
type Policy = Parameters<typeof staffConversationPredicate>[1];
type Authorize = (target:string) => Promise<ChatScope>;
const appearances=["initials","group","work","notice","project","shield"] as const;
const visibility=["Private","Discoverable","Restricted"] as const;
const reportTypes=["Harassment","Confidential information","Spam","Other"] as const;
const internalGroup=(kind:string)=>kind!=="Direct"&&kind!=="External";
const publicKinds=["Company","Department","Project","Group"] as const;
const enabled=()=>process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED==="1";

export function chatChannelAccessFilter(actor:Actor,alias="c") {
  if(!enabled())return {sql:"1=1",args:[]};
  if(staffTeamLifecycleEnabled()){
    const membershipRequired=!canSuper(actor);
    const memberMayView=membershipRequired&&staffFeatureAllowed(actor,"teams");
    return {sql:`NOT EXISTS(SELECT 1 FROM staff_chat_conversation_metadata meta
      WHERE meta.org_id=${alias}.org_id AND meta.conversation_id=${alias}.id AND meta.team_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM units u WHERE u.id=meta.team_id AND u.org_id=meta.org_id AND u.kind='Team'
        AND ${activeStaffTeam()}${memberMayView ? ` AND EXISTS(SELECT 1 FROM employees viewer
          WHERE viewer.id=? AND viewer.org_id=u.org_id AND ${unitMember("viewer","u")})` : membershipRequired ? " AND false" : ""}))`,
      args:memberMayView ? [actor.id] : []};
  }
  if(canSuper(actor))return {sql:"1=1",args:[]};
  return {sql:`(${alias}.created_by=? OR NOT EXISTS(SELECT 1 FROM staff_chat_conversation_metadata meta
    WHERE meta.org_id=${alias}.org_id AND meta.conversation_id=${alias}.id AND meta.team_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM units u JOIN employees e ON e.org_id=u.org_id
        WHERE u.id=meta.team_id AND u.org_id=meta.org_id AND u.kind='Team' AND e.id=? AND ${unitMember("e","u")})))`,args:[actor.id,actor.id]};
}

function currentCutoff(days:number) {
  return days ? new Date(Date.now()-days*86_400_000).toISOString() : "";
}

function activeEmployee(alias:string) {
  return `${alias}.status='Active' AND ${alias}.employment_status<>'Ended' AND ${alias}.role<>'guest'`;
}

async function isModerator(db:Db,actor:Actor,conversation:string) {
  return Boolean(await one(db,`SELECT m.employee_id FROM staff_chat_moderators m
    JOIN conversation_members c ON c.conversation_id=m.conversation_id AND c.employee_id=m.employee_id
    WHERE m.org_id=? AND m.conversation_id=? AND m.employee_id=?`,actor.org_id,conversation,actor.id));
}

export async function staffChatCanModerate(db:Db,actor:Actor,conversation:ChatScope) {
  return enabled()&&!conversation.cross_department_managed&&internalGroup(conversation.kind)&&actor.role!=="guest"&&
    (canSuper(actor)||conversation.created_by===actor.id||await isModerator(db,actor,conversation.id));
}

export async function chatListExtras(db:Db,actor:Actor,ids:string[]) {
  if(!enabled()||actor.role==="guest")return {chatExtrasEnabled:false};
  const [flags,metadata,teams,pending,avatars]=await Promise.all([
    ids.length ? all(db,`SELECT conversation_id,favorite,muted FROM staff_chat_member_preferences
      WHERE org_id=? AND employee_id=? AND conversation_id=ANY(?::text[])`,actor.org_id,actor.id,ids) : [],
    ids.length ? all(db,`SELECT info.conversation_id,info.description,info.avatar,info.visibility,info.team_id,u.name AS team,
        EXISTS(SELECT 1 FROM staff_chat_moderators m WHERE m.conversation_id=info.conversation_id AND m.org_id=info.org_id AND m.employee_id=?) AS moderator
      FROM staff_chat_conversation_metadata info LEFT JOIN units u ON u.org_id=info.org_id AND u.id=info.team_id
      WHERE info.org_id=? AND info.conversation_id=ANY(?::text[])`,actor.id,actor.org_id,ids) : [],
    staffFeatureAllowed(actor,"teams") ? all(db,`SELECT u.id,u.name FROM units u WHERE u.org_id=? AND u.kind='Team' AND ${activeStaffTeam()} AND (?::boolean OR
      EXISTS(SELECT 1 FROM employees e WHERE e.id=? AND e.org_id=u.org_id AND ${unitMember("e","u")})) ORDER BY name,id LIMIT 100`,actor.org_id,canSuper(actor),actor.id)
      : [],
    canSuper(actor) ? one<{count:number}>(db,"SELECT count(*)::int AS count FROM staff_chat_reports WHERE org_id=? AND status='Pending'",actor.org_id) : null,
    ids.length&&staffFeatureAllowed(actor,"directory") ? all(db,`SELECT c.id AS conversation_id,e.id AS employee_id
      FROM conversations c JOIN conversation_members member ON member.conversation_id=c.id
      JOIN employees e ON e.id=member.employee_id AND e.org_id=c.org_id JOIN staff_avatars photo ON photo.employee_id=e.id
      WHERE c.org_id=? AND c.kind='Direct' AND c.id=ANY(?::text[]) AND e.id<>? AND ${activeEmployee("e")}
      AND ${visibleInCommunicationDirectory("e")}`,actor.org_id,ids,actor.id) : [],
  ]);
  return {chatExtrasEnabled:true,chatPreferences:flags,chatMetadata:metadata,chatTeams:teams,chatPendingReports:pending?.count??0,chatAvatars:avatars,
    staffTeamLifecycleEnabled:staffTeamLifecycleEnabled()&&staffFeatureAllowed(actor,"teams"),
    staffTeamMembershipAllowed:staffFeatureAllowed(actor,"teams","assign")};
}

export async function chatThreadExtras<T extends {id:string}>(db:Db,actor:Actor,conversation:string,rows:T[],cutoff="") {
  if(!enabled()||!rows.length)return rows;
  const results=await all(db,`SELECT base.id,meta.thread_root_id,meta.format,meta.announcement,meta.priority,
      (SELECT count(*)::int FROM staff_chat_message_metadata thread JOIN messages item ON item.id=thread.message_id
        WHERE thread.org_id=? AND thread.conversation_id=? AND thread.thread_root_id=base.id
          AND item.conversation_id=base.conversation_id AND item.deleted_at IS NULL AND item.created_at>=?) AS thread_count
    FROM messages base LEFT JOIN staff_chat_message_metadata meta ON meta.message_id=base.id AND meta.org_id=?
    WHERE base.conversation_id=? AND base.id=ANY(?::text[]) AND base.deleted_at IS NULL`,actor.org_id,conversation,cutoff,actor.org_id,conversation,rows.map(row=>row.id));
  const details=new Map(results.map(row=>[String(row.id),row]));
  return rows.map(row=>({...row,...details.get(row.id)}));
}

export async function chatThreadControl(db:Db,actor:Actor,conversation:string,root:string,cutoff="") {
  if(!root)return null;
  if(!enabled())return fail(404,"Threads are unavailable.");
  const original=await one(db,`SELECT m.id FROM messages m JOIN conversations c ON c.id=m.conversation_id AND c.org_id=?
    WHERE m.id=? AND m.conversation_id=? AND m.deleted_at IS NULL AND m.created_at>=?`,actor.org_id,root,conversation,cutoff);
  if(!original)return fail(404,"This thread is unavailable.");
  return root;
}

export async function chatRestrictionsBlock(db:Db,actor:Actor,scope:ChatScope) {
  if(!enabled()||scope.kind!=="Direct")return;
  const blocked=await one(db,`SELECT r.employee_id FROM staff_chat_peer_restrictions r
    JOIN conversation_members m ON m.conversation_id=? AND m.employee_id=(CASE WHEN r.employee_id=? THEN r.peer_id ELSE r.employee_id END)
    WHERE r.org_id=? AND ((r.employee_id=?) OR (r.peer_id=?))`,scope.id,actor.id,actor.org_id,actor.id,actor.id);
  if(blocked)return fail(403,"Messaging is restricted for this conversation.");
}

export async function chatThreadSettings(db:Db,actor:Actor,scope:ChatScope) {
  if(!enabled()||actor.role==="guest")return {};
  const [moderator,restricted,moderators,avatars]=await Promise.all([
    staffChatCanModerate(db,actor,scope),
    scope.kind==="Direct" ? one(db,`SELECT r.peer_id FROM staff_chat_peer_restrictions r
      JOIN conversation_members m ON m.conversation_id=? AND m.employee_id=r.peer_id
      WHERE r.org_id=? AND r.employee_id=?`,scope.id,actor.org_id,actor.id) : null,
    internalGroup(scope.kind)?all<{employee_id:string}>(db, "SELECT employee_id FROM staff_chat_moderators WHERE org_id=? AND conversation_id=? ORDER BY employee_id",actor.org_id,scope.id):[],
    staffFeatureAllowed(actor,"directory") ? all<{employee_id:string}>(db,`SELECT e.id AS employee_id FROM conversation_members m
      JOIN employees e ON e.id=m.employee_id JOIN staff_avatars photo ON photo.employee_id=e.id
      WHERE e.org_id=? AND m.conversation_id=? AND ${activeEmployee("e")} AND ${visibleInCommunicationDirectory("e")}`,actor.org_id,scope.id):[],
  ]);
  return {chatModerator:moderator,chatPeerRestricted:Boolean(restricted),chatModerators:moderators.map(row=>row.employee_id),chatAvatars:avatars.map(row=>row.employee_id)};
}

export async function staffChatAvatar(db:Db,actor:Actor,conversation:string,person:string) {
  if(!enabled()||!staffFeatureAllowed(actor,"directory"))return fail(404,"This profile photo is unavailable.");
  const photo=await one<{content:Uint8Array;mime:string}>(db,`SELECT photo.content,photo.mime FROM staff_avatars photo
    JOIN employees e ON e.id=photo.employee_id JOIN conversation_members members ON members.employee_id=e.id AND members.conversation_id=?
    WHERE e.org_id=? AND e.id=? AND ${activeEmployee("e")} AND ${visibleInCommunicationDirectory("e")}`,conversation,actor.org_id,person);
  if(!photo)return fail(404,"This profile photo is unavailable.");
  return new Response(Uint8Array.from(photo.content),{headers:{"Content-Type":photo.mime,"Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Cross-Origin-Resource-Policy":"same-origin"}});
}

export async function saveChatSendExtras(db:Db,actor:Actor,scope:ChatScope,message:string,data:Record<string,unknown>,cutoff="") {
  const root=str(data.thread,"thread",80,false);
  const requested=data.announcement===true||data.priority===true||data.format==="formatted"||!!root;
  if(!requested)return;
  if(!enabled())return fail(403,"This message feature is disabled.");
  const announcement=data.announcement===true,priority=data.priority===true,format=data.format==="formatted"?"formatted":"plain";
  if(priority&&!announcement&&!staffChatProductivityEnabled())return fail(400,"Priority is available only for announcements.");
  if(announcement){
    if(root)return fail(400,"Announcements must start a new thread.");
    if(!staffFeatureAllowed(actor,"announcements","create"))return fail(403,"Announcements are disabled for your role.");
    if(!await staffChatCanModerate(db,actor,scope))return fail(403,"You cannot publish this announcement.");
  }
  if(root)await chatThreadControl(db,actor,scope.id,root,cutoff);
  await run(db,`INSERT INTO staff_chat_message_metadata(org_id,conversation_id,message_id,thread_root_id,format,announcement,priority)
    VALUES(?,?,?,?,?,?,?)`,actor.org_id,scope.id,message,root||null,format,announcement,priority);
  if(announcement)await audit(db,actor,priority?"Priority announcement published":"Channel announcement published","message",message).run();
}

async function discoverable(db:Db,actor:Actor,policy:Policy,query:string,target="") {
  const scope=staffConversationPredicate(actor,policy);
  const kinds=publicKinds.filter(kind=>staffFeatureAllowed(actor,staffChannelFeature(kind)));
  if(!kinds.length)return [];
  return all(db,`SELECT c.id,c.title,c.kind,meta.description,meta.avatar,u.name AS team
    FROM staff_chat_conversation_metadata meta JOIN conversations c ON c.id=meta.conversation_id AND c.org_id=meta.org_id
    LEFT JOIN units u ON u.org_id=meta.org_id AND u.id=meta.team_id AND u.kind='Team'
    WHERE meta.org_id=? AND meta.visibility='Discoverable' AND c.kind=ANY(?::text[]) AND (${scope.sql})
      AND NOT (${communicationGovernanceEnabled()?managedCommunicationGroup("c"):"false"})
      AND (?='' OR c.id=?)
      AND strpos(lower(concat_ws(' ',c.title,meta.description,u.name)),lower(?))>0
      AND NOT EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id=c.id AND m.employee_id=?)
    ORDER BY c.title,c.id LIMIT 50`,actor.org_id,kinds,...scope.args,target,target,query,actor.id);
}

export async function staffChatExtraAction(db:Db,actor:Actor,action:string,data:Record<string,unknown>,policy:Policy,authorize:Authorize):Promise<Response|null> {
  if(!action.startsWith("chat-"))return null;
  if (["chat-team-discover","chat-team-join","chat-team-leave"].includes(action)) return staffTeamChatAction(db,actor,action,data);
  if(!enabled())return fail(404,"This messaging feature is unavailable.");
  requireStaff(actor);
  if((action==="chat-discover"||action==="chat-join")&&!staffFeatureAllowed(actor,"channels",action==="chat-join"?"assign":"view"))
    return fail(403,"Channel discovery is unavailable for your role.");
  if(action==="chat-discover")return json({channels:await discoverable(db,actor,policy,str(data.query,"channel search",100,false))});
  if(action==="chat-join"){
    const target=str(data.conversation,"conversation",80);
    if(!(await discoverable(db,actor,policy,"",target)).length)return fail(404,"This channel is unavailable to join.");
    const locked=await one<{id:string;team_id:string|null}>(db,`SELECT c.id,meta.team_id FROM conversations c JOIN staff_chat_conversation_metadata meta ON meta.conversation_id=c.id
      WHERE c.id=? AND c.org_id=? AND c.status='Active' AND meta.visibility='Discoverable'
      AND (c.closes_at IS NULL OR c.closes_at>?) FOR SHARE OF c,meta`,target,actor.org_id,now());
    if(!locked||!(await discoverable(db,actor,policy,"",target)).length)return fail(404,"This channel is unavailable to join.");
    await lockActiveChatTeam(db,actor,locked.team_id);
    const joined=await run(db,`INSERT INTO conversation_members(id,conversation_id,employee_id) VALUES(?,?,?) ON CONFLICT DO NOTHING`,id(),target,actor.id);
    if(joined.count)await audit(db,actor,"Joined discoverable channel","conversation membership",target+"/"+actor.id).run();
    return json({ok:true,id:target},201);
  }
  if(action==="chat-report-review")return reportReview(db,actor,data);

  const scope=await authorize(str(data.conversation,"conversation",80));
  if(scope.cross_department_managed&&["chat-leave","chat-metadata","chat-moderator"].includes(action))
    return fail(403,"Manage this group in Communication Management.");
  if(scope.kind==="Meeting"&&["chat-leave","chat-metadata","chat-moderator"].includes(action))
    return fail(403,"Meeting chat participants and settings are managed in Calls.");
  if(!staffFeatureAllowed(actor,staffChannelFeature(scope.kind),action==="chat-moderator"?"assign":action==="chat-metadata"?"manage":"view"))
    return fail(403,"This conversation action is disabled for your role.");
  if(action==="chat-announcement-stats")return announcementStats(db,actor,scope,policy,data);
  if(action==="chat-mention-targets")return json({targets:await staffNamedMentionChoices(db,actor,scope,policy,str(data.query,"recipient search",100,false))});
  if(action==="chat-preference"){
    if(data.setting!=="favorite"&&data.setting!=="muted"||typeof data.enabled!=="boolean")return fail(400,"Choose a valid conversation preference.");
    const setting=data.setting==="favorite"?"favorite":"muted";
    await run(db,`INSERT INTO staff_chat_member_preferences(org_id,conversation_id,employee_id,${setting},updated_at)
      VALUES(?,?,?,?,?) ON CONFLICT(conversation_id,employee_id) DO UPDATE SET ${setting}=excluded.${setting},updated_at=excluded.updated_at`,
    actor.org_id,scope.id,actor.id,data.enabled,now());
    return json({ok:true});
  }
  if(action==="chat-restrict"){
    if(scope.kind!=="Direct"||typeof data.enabled!=="boolean")return fail(400,"Choose a valid direct messaging restriction.");
    const peer=await one<{id:string}>(db,`SELECT e.id FROM conversation_members m JOIN employees e ON e.id=m.employee_id
      WHERE m.conversation_id=? AND e.org_id=? AND e.id<>? AND ${activeEmployee("e")}`,scope.id,actor.org_id,actor.id);
    if(!peer)return fail(404,"This colleague is unavailable.");
    const changed=data.enabled
      ? await run(db,`INSERT INTO staff_chat_peer_restrictions(org_id,employee_id,peer_id,created_at)
        VALUES(?,?,?,?) ON CONFLICT DO NOTHING`,actor.org_id,actor.id,peer.id,now())
      : await run(db,`DELETE FROM staff_chat_peer_restrictions WHERE org_id=? AND employee_id=? AND peer_id=?`,actor.org_id,actor.id,peer.id);
    if(changed.count)await audit(db,actor,data.enabled?"Direct conversation restricted":"Direct conversation restriction removed","conversation",scope.id).run();
    return json({ok:true});
  }
  if(action==="chat-leave"){
    if(!internalGroup(scope.kind)||scope.created_by===actor.id)return fail(409,"The conversation owner must remain a participant.");
    await run(db,"DELETE FROM conversation_members WHERE conversation_id=? AND employee_id=?",scope.id,actor.id);
    await audit(db,actor,"Left conversation","conversation membership",scope.id+"/"+actor.id).run();
    return json({ok:true});
  }
  if(action==="chat-report"){
    const message=str(data.message,"message",80);
    const entry=await one(db,`SELECT m.id FROM messages m WHERE m.conversation_id=? AND m.id=? AND m.sender_id<>?
      AND m.deleted_at IS NULL AND m.created_at>=?`,scope.id,message,actor.id,currentCutoff(policy.message_retention_days));
    if(!entry)return fail(404,"This message cannot be reported.");
    const reason=pick(data.category,reportTypes,"report category"),detail=str(data.detail,"report details",1200,false);
    const target=id();
    const created=await run(db,`INSERT INTO staff_chat_reports(id,org_id,conversation_id,message_id,reporter_id,category,detail,created_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(org_id,message_id,reporter_id) DO NOTHING`,target,actor.org_id,scope.id,message,actor.id,reason,detail,now());
    if(!created.count)return json({ok:true,message:"This message was already reported."});
    await audit(db,actor,"Confidential message report submitted","message report",target).run();
    await run(db,`INSERT INTO notifications(id,employee_id,title,body,href)
      SELECT ?||id,id,'New confidential message report','Open the administration queue in Messages to review it.',?
      FROM employees WHERE org_id=? AND role='super_admin' AND status='Active' AND employment_status<>'Ended'`,target,"/staff/messages?reports=1",actor.org_id);
    return json({ok:true,message:"Your report is with the moderation team."},201);
  }
  if(action==="chat-metadata")return updateMetadata(db,actor,scope,data);
  if(action==="chat-moderator"){
    if(!internalGroup(scope.kind)||(!canSuper(actor)&&scope.created_by!==actor.id))return fail(403,"Only the group owner or a Super Admin can appoint moderators.");
    const employee=str(data.employee,"moderator",80),operation=pick(data.operation,["add","remove"] as const,"moderator action");
    if(employee===scope.created_by)return fail(409,"The group owner already has moderation rights.");
    const member=await one(db,`SELECT m.employee_id FROM conversation_members m JOIN employees e ON e.id=m.employee_id
      WHERE m.conversation_id=? AND e.org_id=? AND m.employee_id=? AND ${activeEmployee("e")} FOR KEY SHARE OF m`,scope.id,actor.org_id,employee);
    if(!member)return fail(404,"Only an active conversation member can be a moderator.");
    const changed=operation==="add"
      ? await run(db,`INSERT INTO staff_chat_moderators(org_id,conversation_id,employee_id,granted_by,created_at)
        VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`,actor.org_id,scope.id,employee,actor.id,now())
      : await run(db,`DELETE FROM staff_chat_moderators WHERE org_id=? AND conversation_id=? AND employee_id=?`,actor.org_id,scope.id,employee);
    if(changed.count)await audit(db,actor,operation==="add"?"Chat moderator granted":"Chat moderator removed","conversation membership",scope.id+"/"+employee).run();
    return json({ok:true});
  }
  return fail(404,"This messaging action is unavailable.");
}

async function announcementStats(db:Db,actor:Actor,scope:ChatScope,policy:Policy,data:Record<string,unknown>) {
  if(!staffChatRealtimeEnabled()||!staffFeatureAllowed(actor,"announcements"))return fail(404,"Announcement readership is unavailable.");
  const message=str(data.message,"announcement",80);
  const announcement=await one<{sender_id:string}>(db, `SELECT m.sender_id FROM messages m JOIN staff_chat_message_metadata meta
    ON meta.message_id=m.id AND meta.conversation_id=m.conversation_id AND meta.org_id=?
    WHERE m.id=? AND m.conversation_id=? AND meta.announcement AND m.deleted_at IS NULL AND m.created_at>=?`,
    actor.org_id,message,scope.id,currentCutoff(policy.message_retention_days));
  if(!announcement)return fail(404,"This announcement is unavailable.");
  if(announcement.sender_id!==actor.id&&!await staffChatCanModerate(db,actor,scope))return fail(403,"Only the author or a conversation moderator can view readership.");
  const counts=await one<{delivered:number;read:number}>(db, `SELECT count(*)::int AS delivered,
    count(*) FILTER(WHERE receipt.read_at IS NOT NULL)::int AS read FROM staff_chat_message_receipts receipt
    JOIN conversation_members m ON m.conversation_id=receipt.conversation_id AND m.employee_id=receipt.employee_id
    JOIN employees e ON e.org_id=receipt.org_id AND e.id=receipt.employee_id AND ${activeEmployee("e")}
    WHERE receipt.org_id=? AND receipt.conversation_id=? AND receipt.message_id=? AND receipt.employee_id<>?`,
    actor.org_id,scope.id,message,announcement.sender_id);
  return json({delivered:counts?.delivered??0,read:counts?.read??0});
}

async function updateMetadata(db:Db,actor:Actor,scope:ChatScope,data:Record<string,unknown>) {
  if(!await staffChatCanModerate(db,actor,scope))return fail(403,"You cannot manage this conversation.");
  const title=str(data.title,"name",100),description=str(data.description,"description",500,false);
  const avatar=pick(data.avatar,appearances,"conversation avatar"),access=pick(data.visibility,visibility,"channel visibility");
  const team=str(data.team,"team",80,false);
  const current=await one<{visibility:string;team_id:string|null}>(db,`SELECT visibility,team_id FROM staff_chat_conversation_metadata
    WHERE org_id=? AND conversation_id=? FOR UPDATE`,actor.org_id,scope.id);
  const changesAccess=(current?.visibility??(scope.kind==="Project"?"Discoverable":"Private"))!==access || (current?.team_id??"")!==team;
  if(changesAccess&&!canSuper(actor)&&scope.created_by!==actor.id)return fail(403,"Only the owner or a Super Admin can change channel access.");
  if(access==="Discoverable"&&!publicKinds.some(kind=>kind===scope.kind))return fail(400,"Choose a discoverable channel type.");
  const changesTeam=(current?.team_id??"")!==team;
  if(changesTeam&&!staffFeatureAllowed(actor,"teams","manage"))return fail(403,"You cannot change this channel’s team.");
  if(team&&changesTeam){
    await lockActiveChatTeam(db,actor,team);
    const unit=await one(db,`SELECT u.id FROM units u WHERE u.org_id=? AND u.kind='Team' AND u.id=? AND ${activeStaffTeam()}
      AND (?::boolean OR EXISTS(SELECT 1 FROM employees e WHERE e.org_id=u.org_id AND e.id=? AND ${unitMember("e","u")}))`,actor.org_id,team,canSuper(actor),actor.id);
    if(!unit)return fail(404,"This team is unavailable.");
  }
  await run(db,"UPDATE conversations SET title=? WHERE id=? AND org_id=?",title,scope.id,actor.org_id);
  await run(db,`INSERT INTO staff_chat_conversation_metadata(org_id,conversation_id,description,avatar,visibility,team_id,updated_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET description=excluded.description,avatar=excluded.avatar,
      visibility=excluded.visibility,team_id=excluded.team_id,updated_at=excluded.updated_at`,actor.org_id,scope.id,description,avatar,access,team||null,now());
  if(scope.project_id&&projectChannelSyncEnabled()&&changesAccess)await syncProjectConversationMembers(db,actor.org_id,scope.project_id,scope.id);
  await audit(db,actor,"Chat settings updated","conversation",scope.id).run();
  return json({ok:true});
}

async function reportReview(db:Db,actor:Actor,data:Record<string,unknown>) {
  if(!canSuper(actor))return fail(403,"Confidential moderation is restricted to Super Admin.");
  if(data.operation==="list"){
    const page=data.page==null?1:integer(data.page,"page",1,100);
    const entries=await all(db,`SELECT r.id,r.category,r.status,r.created_at,r.reviewed_at,c.title AS conversation
      FROM staff_chat_reports r LEFT JOIN conversations c ON c.id=r.conversation_id AND c.org_id=r.org_id
      WHERE r.org_id=? ORDER BY CASE WHEN r.status='Pending' THEN 0 ELSE 1 END,r.created_at DESC,r.id LIMIT 51 OFFSET ?`,actor.org_id,(page-1)*50);
    return json({rows:entries.slice(0,50),page,more:entries.length>50});
  }
  const target=str(data.id,"report",80);
  const item=await one<Row>(db,`SELECT r.id,r.detail,r.category,r.status,r.decision,r.created_at,reporter.name AS reporter,
    CASE WHEN m.deleted_at IS NULL THEN m.body END AS message,m.created_at AS message_sent_at
    FROM staff_chat_reports r JOIN employees reporter ON reporter.id=r.reporter_id AND reporter.org_id=r.org_id
    LEFT JOIN messages m ON m.id=r.message_id AND m.conversation_id=r.conversation_id
    WHERE r.id=? AND r.org_id=? FOR UPDATE OF r`,target,actor.org_id);
  if(!item)return fail(404,"This report is unavailable.");
  if(data.operation==="open"){
    const reason=str(data.reason,"review reason",400);
    if(reason.length<8)return fail(400,"Enter a specific reason for opening this confidential report.");
    await audit(db,actor,"Confidential message report opened · "+reason,"message report",target).run();
    return json({item});
  }
  if(data.operation==="decide"){
    if(item.status!=="Pending")return fail(409,"This report has already been reviewed.");
    const result=pick(data.status,["Reviewed","Dismissed"] as const,"report decision");
    const decision=str(data.decision,"resolution",800);
    await run(db,`UPDATE staff_chat_reports SET status=?,decision=?,reviewed_by=?,reviewed_at=? WHERE id=? AND org_id=?`,result,decision,actor.id,now(),target,actor.org_id);
    await audit(db,actor,"Message report "+result.toLowerCase(),"message report",target).run();
    return json({ok:true});
  }
  return fail(404,"This moderation action is unavailable.");
}
