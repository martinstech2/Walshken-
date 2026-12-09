import { requireWorkspaceApi } from "@/lib/walshken/workspace-authorization";
import { projectAction, projectLifecycleEnabled } from "@/lib/walshken/projects";
import {saveNotificationEmailPreference} from "@/lib/walshken/notification-email";
import {privacyAction,privacyDownload} from "@/lib/walshken/staff-privacy";
import {governanceAction} from "@/lib/walshken/staff-governance";
import {workforceEnabled} from '@/lib/walshken/workforce';
import {endScreenShareForEmployee} from "@/lib/walshken/screen-sharing";
import { collaborationRelease, releasedMutationAreas } from "@/lib/walshken/release";
import { documentsEnabled } from "@/lib/walshken/document-access";
import { tasksEnabled } from "@/lib/walshken/tasks";
import { attendanceReport, meetingDetail, meetingAction } from "@/lib/walshken/meetings";
import { staffMfaAction } from "@/lib/walshken/staff-mfa";
import { closeOtherSessions, removeAvatar, staffAvatar, updateAvatar, updateContactNumber } from "@/lib/walshken/staff-profile";
import { adminAction } from "@/lib/walshken/admin";
import { changePassword, login } from "@/lib/walshken/auth";
import { staffIdentityEnabled } from "@/lib/walshken/staff-identity-policy";
import { documentAction, downloadDocument, messageAction, messageDocumentChoices, messagesFor, sharedMessageContent, uploadDocument, uploadMessageDocument } from "@/lib/walshken/collaboration";
import { checkOrigin, currentActor, database, endSession, fail, handleError, json, needsStaffMfa, payload, pick, requireStaff } from "@/lib/walshken/server";
import { canOpen, view } from "@/lib/walshken/views";
import { staffNotificationPulse } from "@/lib/walshken/staff-notification-pulse";
import { payrollAction, taskDetails, timeAction, workAction } from "@/lib/walshken/work";

export const runtime = "nodejs";
export const maxDuration = 300;
type Context = { params: Promise<{ parts: string[] }> };

export async function GET(request: Request, context: Context) {
  try {
    const [area, action] = (await context.params).parts;
    if(tasksEnabled()&&area==="task-comments")return fail(404,"Use the secure task workflow.");
    if(documentsEnabled()&&area==="files")return fail(404,"Use the secure document viewer.");
    const db = database();
    const actor = await currentActor(db, request);
    if (!actor) return fail(401,"Sign in to your staff workspace.");
    if (needsStaffMfa(actor) && (area !== "view" || action !== "profile")) {
      return fail(403, "Set up your authenticator before using the staff workspace.");
    }
    requireWorkspaceApi(actor,area,action,true);
    if(collaborationRelease()&&["files","task-comments"].includes(area))return fail(404,"This feature is not released yet.");
    const params = new URL(request.url).searchParams;
    if (area === "notifications" && action === "pulse") {
      if (!canOpen(actor, "notifications")) return fail(403,"Notifications are unavailable for this account.");
      return json(await staffNotificationPulse(db, actor));
    }
    if (area === "privacy-download") return await privacyDownload(db,actor,action);
    if (area === "profile" && action === "photo") return await staffAvatar(db, actor);
    if (area === "meeting") return await meetingDetail(db,actor,action);
    if (area === "meeting-attendance") return await attendanceReport(db,actor,action);
    if (area === "view") return await view(db,actor,action,params);
    if (area === "files") return await downloadDocument(db,actor,action,params.get("mode")==="preview");
    if (area === "messages" && action === "attachments") return await messageDocumentChoices(db,actor,params.get("conversation")??"",params.get("q")??"");
    if (area === "messages" && action === "shared-content") return await sharedMessageContent(db,actor,params.get("conversation")??"",params.get("before")??"");
    if (area === "conversation") return await messagesFor(db,actor,action,params.get("q")??"",params.get("before")??"",params.get("pinned")==="1",params.get("thread")??"",params.get("focus")??"");
    if (area === "task-comments") { requireStaff(actor); return json({rows:await taskDetails(db,actor,action)}); }
    return fail(404,"This workspace endpoint is unavailable.");
  } catch (error) { return handleError(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    checkOrigin(request);
    const [area, action] = (await context.params).parts;
    if(workforceEnabled()&&["attendance","timesheets","shifts","leave","corrections","holidays"].includes(area))return fail(404,"Use the reviewed attendance and scheduling workflow.");
    if(tasksEnabled()&&area==="tasks")return fail(404,"Use the secure task workflow.");
    if(documentsEnabled()&&area==="documents")return fail(404,"Use the secure document management endpoint.");
    if(area==="session"&&["login","bootstrap","activate","recover"].includes(action)) return await login(request,pick(action,["login","bootstrap","activate","recover"],"access method"),await payload(request));
    if(area==="session"&&action==="first-password"&&staffIdentityEnabled()) return await login(request,action,await payload(request));
    const db=database();
    const actor=await currentActor(db,request);
    if(!actor) return fail(401,"Sign in to your staff workspace.");
    if(area==="session"&&action==="logout") { await endScreenShareForEmployee(db,actor,"Employee logged out"); return await endSession(request,db,actor); }
    if(needsStaffMfa(actor) && (area!=="mfa" || !["setup","confirm"].includes(action))) {
      return fail(403,"Set up your authenticator before using the staff workspace.");
    }
    requireWorkspaceApi(actor,area,action);
    if(area==="session"&&action==="close-others") return await closeOtherSessions(db,actor,request);
    if(area==="profile"&&action==="photo") return await updateAvatar(db,actor,request);
    if(area==="profile"&&action==="remove-photo") return await removeAvatar(db,actor);
    if(area==="documents"&&action==="upload") return await uploadDocument(db,actor,request);
    if(area==="messages"&&action==="document-upload") return await uploadMessageDocument(db,actor,request);
    if(collaborationRelease()&&area!=="governance"&&area!=="privacy"&&!releasedMutationAreas.has(area))return fail(404,"This feature is not released yet.");
    const data=await payload(request);
    if(area==="notifications"&&action==="preferences")return await saveNotificationEmailPreference(db,actor,data);
    if(area==="privacy")return await privacyAction(db,actor,action,data);
    if(area==="governance") return await governanceAction(db,actor,action,data);
    if(area==="profile"&&action==="contact") return await updateContactNumber(db,actor,data);
    if(area==="mfa") return await staffMfaAction(request,db,actor,action,data);
    if(area==="session"&&action==="password") return await changePassword(request,db,actor,data);
    if(area==="payroll"&&process.env.WALSHKEN_PAYROLL_ENABLED==="1")return fail(404,"Use the reviewed payroll workflow.");
    if(["employees","organization","website","integrations","holidays","communication-policy"].includes(area)) return await adminAction(db,actor,area,action,data);
    if(["attendance","timesheets","shifts","leave","corrections"].includes(area)) return await timeAction(db,actor,area,action,data);
    if(area==="projects"&&projectLifecycleEnabled())return await projectAction(db,actor,action,data);
    if(["tasks","projects","notifications"].includes(area)) return await workAction(db,actor,area,action,data);
    if(area==="messages") return await messageAction(db,actor,action,data);
    if(area==="documents") return await documentAction(db,actor,action,data);
    if(area==="calls") return await meetingAction(db,actor,action,data,request.headers.get("Origin")??undefined);
    if(area==="payroll") return await payrollAction(db,actor,action,data);
    return fail(404,"This workspace endpoint is unavailable.");
  } catch(error) { return handleError(error); }
}
