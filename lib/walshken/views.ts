import { staffSectionAllowed, staffFeatureAllowed } from "./workspace-features";
import { projectLifecycleEnabled, projectsView } from "./projects";
import {performanceEnabled} from "./staff-performance";
import {managementTeamsEnabled, organizationMembershipData} from "./staff-unit-memberships";
import {notificationEmailData} from "./notification-email";
import {enterpriseEnabled} from './payroll-statutory';
import {privacyData} from './staff-privacy';
import {actionScope,hasAction} from './staff-authority';
import {integrationStatuses} from "./integration-settings";
import {employmentTermsOn} from "./employment-engine";
import {calculatorIntegrationId} from "./payroll-calculator";
import {staffReadinessEnabled} from "./staff-permissions";
import {currentNotice,governanceData,peopleScope} from "./staff-governance";
import {auditExplorer,managementOverview} from "./staff-oversight";
import { staffCalendar, staffCalendarEnabled } from "./staff-calendar";
import {holidaysEnabled,assignmentOn,holidayRule} from './holiday-access';
import {holidayData} from './holiday-data';
import {hasPayrollAccess,payrollDataset,payrollEnabled} from './payroll-access';
import {payrollData} from './payroll-data';
import {workDataset,workforceEnabled} from './workforce';
import {workforceData} from './workforce-data';
import { collaborationRelease, releasedSections } from "./release";
import { documentsEnabled } from "./document-access";
import { documentList } from "./documents";
import { tasksEnabled,taskDashboard } from "./tasks";
import { meetingViews, meetings } from "./meetings";
import { meetingInvitesEnabled } from "./meeting-invitations";
import { adminNav, staffNav } from "./catalog";
import { messageViews, teamOptions } from "./collaboration";
import { staffIdentityEnabled } from "./staff-identity-policy";
import { caseFileEnabled, clientPortalEnabled } from "./client-feature";
import { stripeIntegrationSetup } from "./client-finance-payments";
import { reminderSchedulerContext } from "./reminder-scheduler";
import { all, canManage, canPayroll, canSuper, fail, integer, json, loadCatalog, needsStaffMfa, now, one, orgId, requireStaff, requireSuper, scope, staffMfaAvailable, staffMfaRequired, str, type Actor, type Db, type Row } from "./server";
import { localDate, timeRows } from "./work";
import { directoryCanMessage, staffDirectoryAvatar, staffDirectoryPeople } from "./staff-search-directory";

const known = new Set<string>([...staffNav.flatMap((group)=>group.items.map((item)=>item[0])),...adminNav.map((item)=>item[0])]);
export function canOpen(actor:Actor,section:string){
  if(!staffSectionAllowed(actor,section))return false;
  if(section==="screen-sharing")return process.env.WALSHKEN_SCREEN_SHARING_ENABLED==="1"&&staffIdentityEnabled()&&actor.role!=="guest"&&staffFeatureAllowed(actor,"attendance","view");
  if(section==="client-casework")return clientPortalEnabled()&&actor.role!=="guest";
  if(section==="privacy")return enterpriseEnabled()&&actor.role!=="guest";
  if(section==="governance") return staffReadinessEnabled() && canSuper(actor);
  if(section==="reports"&&performanceEnabled()&&actor.role!=="guest"&&hasAction(actor,"performance.read"))return true;
  if(collaborationRelease()&&!releasedSections.has(section)&&!(holidaysEnabled()&&["holidays","holiday-calendar"].includes(section))&&!(payrollEnabled()&&["payroll","salary"].includes(section))&&!(workforceEnabled()&&["attendance","shifts","scheduling","timesheets","approvals","leave","holidays","reports"].includes(section))&&!(tasksEnabled()&&section==="tasks")&&!(documentsEnabled()&&["documents","document-security"].includes(section)))return false;
  if(section==="holiday-calendar")return holidaysEnabled()&&actor.role!=="guest";
  if(holidaysEnabled()&&section==="holidays")return ["super_admin","admin","hr"].includes(actor.role);
  if(actor.role==="guest") return ["dashboard","profile","messages","calls","documents","notifications"].includes(section);
  if(section==="audit"&&staffReadinessEnabled())return hasAction(actor,"audit.read");
  if(["departments","roles","document-security","audit","website","countries","integrations"].includes(section)) return canSuper(actor);
  if(workforceEnabled()&&section==="holidays")return ["super_admin","admin","hr"].includes(actor.role);
  if(section==="payroll") return hasPayrollAccess(actor);
  if(section==="holidays") return canPayroll(actor);
  if(section==="employees") return (canManage(actor)&&actor.role!=="manager") || Boolean(actor.permissions?.some(rule=>rule.action==="people.read" && rule.effect==="allow"));
  if(["scheduling","approvals","reports"].includes(section)) return canManage(actor);
  return known.has(section);
}
async function staffChoices(db:Db,actor:Actor){
  const scoped=scope(actor);
  return all(db,`SELECT e.id,e.name,e.role FROM employees e WHERE e.org_id=? AND ${scoped.sql} AND e.status='Active' AND e.role<>'guest' ORDER BY e.name`,actor.org_id,...scoped.args);
}
async function projectRows(db:Db,actor:Actor){
  return all(db,`SELECT p.id,p.name,p.description,p.status,p.created_at,
    (SELECT count(*)::int FROM tasks t WHERE t.project_id=p.id) AS tasks
    FROM projects p WHERE p.org_id=? AND (?=1 OR p.owner_id=? OR (p.department_id IS NOT NULL AND p.department_id=?) OR
    EXISTS (SELECT 1 FROM tasks t WHERE t.project_id=p.id AND t.employee_id=?)) ORDER BY p.created_at DESC LIMIT 100`,
    actor.org_id,canSuper(actor)?1:0,actor.id,actor.department_id,actor.id);
}
async function taskRows(db:Db,actor:Actor,ownOnly=false){
  if(actor.role==="guest") return [];
  const scopeWhere=ownOnly?{sql:"e.id=?",args:[actor.id]}:scope(actor);
  return all(db,`SELECT t.id,t.title,t.description,t.employee_id,t.status,t.priority,t.due_date,t.start_date,t.actual_minutes,t.estimate_minutes,
    t.completed_at,e.name,p.name AS project FROM tasks t JOIN employees e ON e.id=t.employee_id LEFT JOIN projects p ON p.id=t.project_id
    WHERE t.org_id=? AND ${scopeWhere.sql} ORDER BY CASE WHEN t.status IN ('Completed','Cancelled') THEN 1 ELSE 0 END,
    t.due_date ASC NULLS LAST,t.created_at DESC LIMIT 150`,actor.org_id,...scopeWhere.args);
}
async function notifications(db:Db,actor:Actor){
  return all(db,"SELECT id,title,body,href,read_at,created_at FROM notifications WHERE employee_id=? ORDER BY created_at DESC LIMIT 70",actor.id);
}

export async function view(db:Db,actor:Actor,section:string,params:URLSearchParams){
  if(!canOpen(actor,section)) return fail(403,"You do not have access to this section.");
  if(section==="client-casework")return json({});
  if(section==="privacy")return privacyData(db,actor);
  if(section==="governance") return governanceData(db,actor);
  if(holidaysEnabled()&&["holidays","holiday-calendar"].includes(section))return holidayData(db,actor,params);
  if(payrollEnabled()&&["payroll","salary"].includes(section))return payrollData(db,actor,params);
  if(section==="profile"){
    const mfaRequired = staffMfaRequired(actor);
    const staffIdentity = staffIdentityEnabled();
    if(needsStaffMfa(actor)) return json({mfaRequired,enrollmentOnly:true});
    const [row,sessions,compensation]=await Promise.all([
      one(db,`SELECT e.employee_no,e.name,e.email,e.title,e.role,e.country,e.jurisdiction,e.time_zone,
        e.hire_date,e.contract_start,e.employment_end,e.employment_type,e.phone,e.expected_hours,e.break_policy,
        e.leave_days,e.holiday_days,e.work_schedule,e.holiday_calendar,e.employment_status,e.status,e.created_at,e.activated_at,e.first_login_at,e.last_login_at,
        (SELECT a.updated_at FROM staff_avatars a WHERE a.employee_id=e.id) AS photo_version,
        d.name AS department,v.name AS division,o.name AS office,m.name AS manager
        FROM employees e LEFT JOIN units d ON d.id=e.department_id LEFT JOIN units v ON v.id=e.division_id
        LEFT JOIN units o ON o.id=e.office_id LEFT JOIN employees m ON m.id=e.manager_id WHERE e.id=? AND e.org_id=?`,actor.id,actor.org_id),
      all(db,"SELECT created_at,expires_at,ended_at,agent FROM sessions WHERE employee_id=? ORDER BY created_at DESC LIMIT 30",actor.id),
      actor.role==="guest"?Promise.resolve(null):one(db,`SELECT kind,amount_cents,currency,effective_on FROM compensation
        WHERE employee_id=? AND effective_on<=? ${payrollEnabled()?"AND release_stage=? AND voided_at IS NULL":""} ORDER BY effective_on DESC LIMIT 1`,actor.id,localDate(now(),actor.time_zone),...(payrollEnabled()?[payrollDataset()]:[])),
    ]);
    const rosterTable=await one<{present:string|null}>(db,"SELECT to_regclass('staff_onboarding_roster')::text AS present");
    const rosterPasswordPolicy=rosterTable?.present
      ?await one<{allowed:boolean}>(db,"SELECT EXISTS(SELECT 1 FROM staff_onboarding_roster r JOIN employees e ON e.id=r.employee_id AND e.org_id=r.org_id WHERE r.employee_id=? AND r.org_id=? AND e.role IN ('employee','admin')) AS allowed",actor.id,actor.org_id)
      :null;
    const employment=await employmentTermsOn(db,actor,localDate(now(),actor.time_zone));
    let holidayCalendar=row?.holiday_calendar;if(holidaysEnabled()&&actor.role!=='guest'&&!employment){const a=await assignmentOn(db,actor,localDate(now(),actor.time_zone),false);if(a)holidayCalendar=(await holidayRule(db,actor,a.jurisdiction,localDate(now(),actor.time_zone),a.rule_id)).config.calendar.name+' · '+a.location;}
    return json({row:row&&{...row,...(employment?{country:employment.country,jurisdiction:employment.jurisdiction,time_zone:employment.time_zone,employment_type:employment.employment_type,expected_hours:employment.expected_hours,work_schedule:employment.schedule}:{}),holiday_calendar:holidayCalendar,mfa_enabled:actor.mfa_enabled,login_username:actor.login_username},sessions,compensation,shortPasswordAllowed:Boolean(rosterPasswordPolicy?.allowed),mfaRequired,mfaAvailable:staffMfaAvailable(actor),staffIdentity,privacyNotice:await currentNotice(db,actor)});
  }
  if(section==="dashboard"&&collaborationRelease()){
    const [conversations,events,alerts,unread,taskData,active]=await Promise.all([
      staffSectionAllowed(actor,"messages")?messageViews(db,actor).then(response=>response.json()):{rows:[]},
      staffSectionAllowed(actor,"calls")?meetings(db,actor):[],
      staffFeatureAllowed(actor,"notifications")?notifications(db,actor):[],
      staffFeatureAllowed(actor,"notifications")?one<{count:number}>(db,"SELECT count(*)::int AS count FROM notifications WHERE employee_id=? AND read_at IS NULL",actor.id):null,
      tasksEnabled()&&actor.role!=="guest"&&staffFeatureAllowed(actor,"tasks")?taskDashboard(db,actor).then(r=>r.json()):null,
      workforceEnabled()&&actor.role!=="guest"&&staffFeatureAllowed(actor,"attendance")?one(db,`SELECT a.id,a.starts_at,
        (SELECT b.starts_at FROM breaks b WHERE b.attendance_id=a.id AND b.ends_at IS NULL AND b.voided_at IS NULL LIMIT 1) AS break_started
        FROM attendance a WHERE a.org_id=? AND a.employee_id=? AND a.release_stage=? AND a.ends_at IS NULL LIMIT 1`,actor.org_id,actor.id,workDataset()):null,
    ]);
    const management = staffReadinessEnabled() && canSuper(actor) ? await managementOverview(db,actor) : null;
    return json({management,collaborationOverview:true,conversations:conversations.rows,meetings:events.filter(row=>!row.ended_at&&!row.cancelled_at&&String(row.ends_at)>now()),alerts,unreadUpdates:unread?.count??0,taskSummary:taskData?.stats,tasks:taskData?.rows,active,managedWorktime:workforceEnabled()});
  }
  if(section==="dashboard"){
    const [tasks,shiftRows,alerts,active,unsubmitted]=await Promise.all([
      staffFeatureAllowed(actor,"tasks")?taskRows(db,actor,true):[],
      actor.role==="guest"||!staffFeatureAllowed(actor,"shifts")?Promise.resolve([]):all(db,"SELECT id,title,starts_at,ends_at,location FROM shifts WHERE employee_id=? AND published=1 AND ends_at>? ORDER BY starts_at LIMIT 5",actor.id,now()),
      staffFeatureAllowed(actor,"notifications")?notifications(db,actor):[],
      staffFeatureAllowed(actor,"attendance")?one(db,`SELECT a.id,a.starts_at,(SELECT b.starts_at FROM breaks b WHERE b.attendance_id=a.id AND b.ends_at IS NULL) AS break_started
        FROM attendance a WHERE a.employee_id=? AND a.ends_at IS NULL`,actor.id):null,
      staffFeatureAllowed(actor,"attendance")?one<{count:number}>(db,"SELECT count(*)::int AS count FROM timesheets WHERE employee_id=? AND status IN ('Draft','Returned')",actor.id):null,
    ]);
    return json({tasks,shifts:shiftRows,alerts,active,drafts:unsubmitted?.count??0});
  }
  if(section==="reports"&&performanceEnabled()&&(!canManage(actor)||!workforceEnabled()))return json({performanceOnly:true});
  if(workforceEnabled()&&["attendance","shifts","scheduling","timesheets","approvals","leave","holidays","reports"].includes(section)){const query=new URLSearchParams(params);query.set("section",section);if(!query.has("team")&&["scheduling","approvals","reports","holidays"].includes(section))query.set("team","1");return workforceData(db,actor,query);}
  if(section==="tasks") return tasksEnabled()?taskDashboard(db,actor,params):json({rows:await taskRows(db,actor),staff:canManage(actor)?await staffChoices(db,actor):[],projects:await projectRows(db,actor)});
  if(section==="projects") return projectLifecycleEnabled()?projectsView(db,actor,params):json({rows:await projectRows(db,actor)});
  if(["attendance","shifts","scheduling","timesheets","approvals","leave"].includes(section)){
    const rows=await timeRows(db,actor,section);
    const scoped=scope(actor,"e",false);
    const corrections=section==="attendance"
      ? await all(db,"SELECT id,note,status,created_at FROM corrections WHERE employee_id=? ORDER BY created_at DESC LIMIT 40",actor.id)
      : section==="approvals"
        ? await all(db,`SELECT c.id,c.note,c.status,c.created_at,e.name FROM corrections c JOIN employees e ON e.id=c.employee_id
          WHERE e.org_id=? AND ${scoped.sql} ORDER BY c.created_at DESC LIMIT 60`,actor.org_id,...scoped.args) : [];
    return json({rows,corrections,staff:canManage(actor)?await staffChoices(db,actor):[]});
  }
  if(section==="calendar"&&staffCalendarEnabled()) return staffCalendar(db,actor,params);
  if(section==="calendar"){
    const [tasks,shifts,events,leave,holidays]=await Promise.all([
      taskRows(db,actor,true),timeRows(db,actor,"shifts"),meetings(db,actor),
      all(db,"SELECT id,category,starts_on,ends_on FROM leave_requests WHERE employee_id=? AND status='Approved'",actor.id),
      all(db,"SELECT id,name,on_date,type FROM holidays WHERE org_id=? AND (jurisdiction=? OR jurisdiction=?) ORDER BY on_date",actor.org_id,actor.jurisdiction,actor.country),
    ]);
    return json({tasks,shifts,meetings:events,leave,holidays});
  }
  if(section==="directory") {
    const photo = str(params.get("photo"), "employee", 80, false);
    if (photo) return staffDirectoryAvatar(db, actor, photo);
    const employee = str(params.get("employee"), "employee", 80, false);
    const query = str(params.get("q"), "directory search", 100, false);
    const page = integer(params.get("page") ?? 1, "directory page", 1, 100);
    const pageSize = 24;
    const found = await staffDirectoryPeople(db, actor, employee ? "" : query, employee ? 1 : pageSize + 1,
      employee, employee ? 0 : (page - 1) * pageSize);
    const canMessage = Boolean(employee && found.length && canOpen(actor, "messages") && await directoryCanMessage(db, actor, employee));
    return json({ rows: found.slice(0,pageSize), directoryTarget: Boolean(employee),
      directory: { query, page, hasMore: page < 100 && found.length > pageSize, canMessage } });
  }
  if(section==="notifications") {
    const page=integer(params.get("page")??"1","notification page",1,500);
    const filter=params.get("status")==="unread" ? "unread" : "all";
    const pageSize=30;
    const [found,unread,notificationEmail]=await Promise.all([
      all(db,`SELECT id,title,body,href,read_at,created_at FROM notifications WHERE employee_id=?
        AND (?='all' OR read_at IS NULL) ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,actor.id,filter,pageSize+1,(page-1)*pageSize),
      one<{count:number}>(db,"SELECT count(*)::int AS count FROM notifications WHERE employee_id=? AND read_at IS NULL",actor.id),
      notificationEmailData(db,actor),
    ]);
    return json({rows:found.slice(0,pageSize),notificationEmail,notificationPage:{page,filter,
      next:page<500&&found.length>pageSize,unread:unread?.count??0}});
  }
  if(section==="messages") return messageViews(db,actor);
  if(section==="calls") return meetingViews(db,actor);
  if(section==="documents"||section==="document-security"){
    if(documentsEnabled())return documentList(db,actor);
    const global=section==="document-security";
    return json({
      rows:await all(db,`SELECT d.id,d.name,d.mime,d.bytes,d.owner_id,d.revoked_at,d.created_at,e.name AS owner,
        CASE WHEN d.owner_id=? OR g.allow_download=1 THEN 1 ELSE 0 END AS downloadable
        FROM documents d JOIN employees e ON e.id=d.owner_id LEFT JOIN document_grants g ON g.document_id=d.id AND g.employee_id=?
        WHERE d.org_id=? AND (?=1 OR (d.revoked_at IS NULL AND (d.owner_id=? OR g.id IS NOT NULL))) ORDER BY d.created_at DESC LIMIT 150`,
        actor.id,actor.id,actor.org_id,global?1:0,actor.id),
      staff:await teamOptions(db,actor),
    });
  }
  if(section==="salary") return json({rows:await all(db,"SELECT id,starts_on,ends_on,currency,payable_seconds,gross_cents,status FROM payroll WHERE org_id=? AND employee_id=? AND status='Approved' ORDER BY ends_on DESC",actor.org_id,actor.id)});
  if(section==="payroll"){
    const scoped=scope(actor);
    return json({staff:await staffChoices(db,actor),
      rows:await all(db,`SELECT p.id,p.starts_on,p.ends_on,p.currency,p.payable_seconds,p.gross_cents,p.status,e.name FROM payroll p
        JOIN employees e ON e.id=p.employee_id WHERE p.org_id=? AND ${scoped.sql} ORDER BY p.created_at DESC LIMIT 100`,actor.org_id,...scoped.args),
      rates:await all(db,`SELECT c.id,c.kind,c.amount_cents,c.currency,c.effective_on,e.name FROM compensation c
        JOIN employees e ON e.id=c.employee_id WHERE e.org_id=? AND ${scoped.sql} ORDER BY c.effective_on DESC LIMIT 100`,actor.org_id,...scoped.args),
    });
  }
  if(section==="holidays") return json({rows:await all(db,"SELECT id,name,on_date,jurisdiction,type FROM holidays WHERE org_id=? ORDER BY on_date DESC LIMIT 150",actor.org_id)});
  if(section==="employees"||section==="roles"){
    const scoped=staffReadinessEnabled()?peopleScope(actor,"people.read","e",true):scope(actor);
    const query=(params.get("q")??"").trim().slice(0,100);
    const requestedPage=Number(params.get("page")??"1");
    const pageSize=30;
    const staffIdentity=staffIdentityEnabled();
    const showUsername=staffIdentity && canSuper(actor);
    const filter=`e.org_id=? AND ${scoped.sql}
      AND (?='' OR strpos(lower(e.name),lower(?))>0 OR strpos(lower(e.email),lower(?))>0 OR strpos(lower(e.employee_no),lower(?))>0${showUsername ? " OR strpos(e.login_username,lower(?))>0" : ""})`;
    const args=[actor.org_id,...scoped.args,query,query,query,query,...(showUsername ? [query] : [])];
    const total=(await one<{count:number}>(db,`SELECT count(*)::int AS count FROM employees e WHERE ${filter}`,...args))?.count??0;
    const pages=Math.max(1,Math.ceil(total/pageSize));
    const page=Number.isSafeInteger(requestedPage)?Math.min(pages,Math.max(1,requestedPage)):1;
    const [rows,units,staff]=await Promise.all([
      all(db,`SELECT e.id,e.name,e.employee_no,e.role,e.status,e.title,e.email,e.hire_date,e.activated_at,e.last_login_at${showUsername ? ",e.login_username" : ""},
        e.created_at,e.first_login_at,e.contract_start,e.employment_end,e.phone,e.employment_type,e.country,e.jurisdiction,
        e.time_zone,e.expected_hours,e.break_policy,e.leave_days,e.holiday_days,e.work_schedule,e.holiday_calendar,e.employment_status,e.manager_id,e.department_id,e.division_id,e.office_id,
        u.name AS department FROM employees e LEFT JOIN units u ON u.id=e.department_id
        WHERE ${filter} ORDER BY e.name,e.id LIMIT ? OFFSET ?`,...args,pageSize,(page-1)*pageSize),
      (canSuper(actor)||staffReadinessEnabled())?all(db,"SELECT id,kind,name FROM units WHERE org_id=? ORDER BY kind,name",actor.org_id):[],
      canSuper(actor)?all(db,"SELECT id,name FROM employees WHERE org_id=? AND status='Active' AND role IN ('super_admin','admin','hr','manager') ORDER BY name",actor.org_id):[],
    ]);
    if(staffReadinessEnabled()&&!canSuper(actor)){
      const sensitive=actionScope(actor,'people.sensitive'),permitted=await all<{id:string}>(db,`SELECT e.id FROM employees e WHERE e.org_id=? AND (${sensitive.sql})`,actor.org_id,...sensitive.args),ids=new Set(permitted.map(r=>r.id));
      for(const row of rows)if(!ids.has(String(row.id)))for(const key of ['phone','hire_date','contract_start','employment_end','expected_hours','break_policy','leave_days','holiday_days','work_schedule','holiday_calendar'])delete row[key];
    }
    return json({rows,units,staff,staffIdentity,personnelControls:staffReadinessEnabled() && !canSuper(actor),readiness:staffReadinessEnabled(),employeeAccessEmail:canSuper(actor)&&(staffReadinessEnabled()||clientPortalEnabled()),registry:{query,page,pages,total}});
  }
  if(section==="departments") return json({readiness:staffReadinessEnabled(),rows:await all(db,"SELECT id,kind,name,country,region,time_zone FROM units WHERE org_id=? ORDER BY kind,name",actor.org_id),
    ...(managementTeamsEnabled()?await organizationMembershipData(db,actor):{})});
  if(section==="audit"){
    if(staffReadinessEnabled()) return auditExplorer(db,actor,params);
    const query=(params.get("q")??"").trim().slice(0,100);
    const start=params.get("from")??"";
    const end=params.get("to")??"";
    return json({rows:await all(db,`SELECT a.id,a.action,a.entity,a.target_id,a.created_at,e.name FROM audit a LEFT JOIN employees e ON e.id=a.actor_id
      WHERE a.org_id=? AND (?='' OR strpos(lower(a.action),lower(?))>0 OR strpos(lower(a.entity),lower(?))>0 OR strpos(lower(COALESCE(e.name,'')),lower(?))>0)
      AND (?='' OR left(a.created_at,10)>=?) AND (?='' OR left(a.created_at,10)<=?) ORDER BY a.created_at DESC LIMIT 200`,
      actor.org_id,query,query,query,query,start,start,end,end)});
  }
  if(section==="website"||section==="countries"){
    requireSuper(actor);
    return json({catalog:await loadCatalog(),
      canLinkWebsiteEnquiries:section==="website"&&caseFileEnabled()&&actor.org_id===orgId,
      rows:await all(db,"SELECT id,name,description,icon,sort,archived FROM services ORDER BY sort,id"),
      availability:await all(db,"SELECT country,service_id,enabled,destination FROM availability ORDER BY country,service_id"),
      inquiries:section==="website"?await all(db,"SELECT id,kind,name,email,country,service,message,created_at,status,customer_update,CASE WHEN customer_id IS NOT NULL THEN 1 ELSE 0 END AS customer_request FROM inquiries ORDER BY created_at DESC LIMIT 120"):[],
    });
  }
  if(section==="integrations") {
    const clientBilling=clientPortalEnabled();
    const [rows,stripeSetup]=await Promise.all([
      integrationStatuses(db,actor.org_id),clientBilling?stripeIntegrationSetup(db,actor.org_id):undefined,
    ]);
    return json({clientBilling,stripeSetup,previewReminderScheduler:Boolean(reminderSchedulerContext()),readiness:staffReadinessEnabled(),meetingInviteEmail:meetingInvitesEnabled(),calculatorId:calculatorIntegrationId(),documentStorageEnabled:documentsEnabled(),documentBucket:documentsEnabled()?process.env.WALSHKEN_DOCUMENT_BUCKET:undefined,rows,secureStorage:Boolean(process.env.WALSHKEN_INTEGRATION_KEY||process.env.WALSHKEN_INTEGRATION_KEY_V2),encryptionMigrationReady:Boolean(process.env.WALSHKEN_ALLOW_LEGACY_MIGRATION==="1"&&process.env.WALSHKEN_INTEGRATION_KEY&&process.env.WALSHKEN_INTEGRATION_KEY_V2)});
  }
  if(section==="reports"){
    const scoped=scope(actor);
    const today=localDate(now(),actor.time_zone);
    return json({rows:await all(db,`SELECT e.id,e.name,e.status,
      (SELECT count(*)::int FROM attendance a WHERE a.employee_id=e.id AND a.ends_at IS NULL) AS clocked_in,
      (SELECT count(*)::int FROM tasks t WHERE t.employee_id=e.id AND t.status NOT IN ('Completed','Cancelled')) AS open_tasks,
      (SELECT count(*)::int FROM tasks t WHERE t.employee_id=e.id AND t.due_date<? AND t.status NOT IN ('Completed','Cancelled')) AS overdue_tasks,
      (SELECT count(*)::int FROM timesheets t WHERE t.employee_id=e.id AND t.status='Submitted') AS pending_timesheets
      FROM employees e WHERE e.org_id=? AND ${scoped.sql} ORDER BY e.name LIMIT 250`,today,actor.org_id,...scoped.args)});
  }
  return fail(404,"Section unavailable.");
}
