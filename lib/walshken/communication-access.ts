import { all, AppError, canManage, canSuper, fail, json, one, requireStaff, str, type Actor, type Db } from "./server";
import { permissionScope, staffReadinessEnabled, type StaffAction, type StaffPermission } from "./staff-permissions";
import { requireStaffFeature } from "./workspace-authorization";

export const communicationGovernanceEnabled = () => process.env.WALSHKEN_MANAGEMENT_COMMS_ENABLED === "1";
export const communicationOversightActions = {
  directory: "communication.directory",
  metadata: "communication.metadata",
  reports: "communication.reports",
  content: "communication.content",
  employeeVisibility: "communication.visibility.employee",
  teamVisibility: "communication.visibility.team",
} as const;

// Management authority is not permission to read private message content.
export const communicationAdministrator = (actor: Pick<Actor,"role"|"it_super_admin">) =>
  actor.role==="admin" || actor.role==="super_admin" || actor.it_super_admin===true;
export const communicationManagementAction = (action:string) =>
  ["oversight","oversight-content","directory-visibility","communication-support","communication-global","communication-groups"].includes(action);

export function communicationAccess(actor: Actor) {
  const management = canManage(actor) && communicationGovernanceEnabled();
  const actions = Object.fromEntries(Object.entries(communicationOversightActions).map(([key, action]) => {
    const rules = actor.permissions?.filter(rule => rule.action === action) ?? [];
    const superAccess = canSuper(actor) && (key!=="content" || process.env.WALSHKEN_WORKSPACE_ROLES_ENABLED!=="1" || actor.privateContentPolicy===true);
    const allowed = (key!=="content" && communicationAdministrator(actor)) || superAccess || rules.some(rule => rule.effect === "allow") &&
      !rules.some(rule => rule.effect === "deny" && rule.scope_type === "organization");
    return [key, management && allowed];
  })) as Record<keyof typeof communicationOversightActions, boolean>;
  return { ...actions, policy: management && communicationAdministrator(actor) };
}

export function communicationScope(actor: Actor, action: StaffAction, alias = "e") {
  if (canSuper(actor) || (communicationAdministrator(actor) && action!=="communication.content" &&
    Object.values(communicationOversightActions).some(value=>value===action))) return { sql: "1=1", args: [] };
  return permissionScope(actor.permissions ?? [], action, alias, {sql:"1=0",args:[]}, true);
}

export function unitMember(employee: string, unit: string) {
  return `((${unit}.kind='Department' AND ${employee}.department_id=${unit}.id) OR EXISTS(
    SELECT 1 FROM staff_unit_memberships membership WHERE membership.org_id=${employee}.org_id
      AND membership.employee_id=${employee}.id AND membership.unit_id=${unit}.id
  ))`;
}

const supportMember = (employee: string) => `EXISTS(
  SELECT 1 FROM staff_communication_support_departments s JOIN units u
    ON u.id=s.unit_id AND u.org_id=s.org_id AND u.kind='Department'
  WHERE s.org_id=${employee}.org_id AND ${unitMember(employee,"u")}
)`;

const individuallyHidden = (alias: string) => `EXISTS(
  SELECT 1 FROM staff_communication_hidden_employees h WHERE h.org_id=${alias}.org_id AND h.employee_id=${alias}.id
)`;
const unitHidden = (alias: string, kind: "Department" | "Team") => `EXISTS(
  SELECT 1 FROM staff_communication_hidden_units h JOIN units u ON u.id=h.unit_id AND u.org_id=h.org_id
  WHERE h.org_id=${alias}.org_id AND u.kind='${kind}' AND ${unitMember(alias,"u")}
)`;
export const directoryVisibilityColumns = (alias = "e") => `
  ${individuallyHidden(alias)} AS hidden,
  ${unitHidden(alias,"Department")} AS department_hidden,
  ${unitHidden(alias,"Team")} AS team_hidden`;

export const visibleInCommunicationDirectory = (alias = "e") =>
  `NOT (${individuallyHidden(alias)} OR ${unitHidden(alias,"Department")} OR ${unitHidden(alias,"Team")})`;

function departmentOverlap(employee: string) {
  return `EXISTS(
    SELECT 1 FROM units u WHERE u.org_id=${employee}.org_id AND u.kind='Department'
    AND ${unitMember(employee,"u")}
    AND (u.id=? OR EXISTS(SELECT 1 FROM staff_unit_memberships source
      WHERE source.org_id=u.org_id AND source.unit_id=u.id AND source.employee_id=?))
  )`;
}

// Nullable only for compatibility with existing deployments before the first
// explicit ON/OFF selection. The JSON lookup also works in older test schemas.
const globalPolicySql=(alias:string)=>`(SELECT (to_jsonb(o)->>'communication_all_employees')::boolean
  FROM organizations o WHERE o.id=${alias}.org_id)`;
export const managedCommunicationGroup=(alias="c")=>`COALESCE((to_jsonb(${alias})->>'cross_department_managed')::boolean,false)`;
export async function globalCommunicationSetting(db:Db,actor:Actor){
  const row=await one<{enabled:boolean|null}>(db,"SELECT (to_jsonb(o)->>'communication_all_employees')::boolean AS enabled FROM organizations o WHERE o.id=?",actor.org_id);
  return row?.enabled??null;
}
export const ordinaryMessagingPeer=(actor:Actor,alias="e")=>
  process.env.WALSHKEN_IT_SUPER_ADMIN_ENABLED==="1"&&!communicationAdministrator(actor)
    ? `NOT EXISTS(SELECT 1 FROM staff_it_super_admin_members it WHERE it.org_id=${alias}.org_id AND it.employee_id=${alias}.id AND it.role_key='IT_SUPER_ADMIN' AND it.active)`
    : "1=1";
const managedGroupPeers=(alias:string)=>`EXISTS(SELECT 1 FROM conversations cg
  JOIN conversation_members own ON own.conversation_id=cg.id AND own.employee_id=?
  JOIN conversation_members peer ON peer.conversation_id=cg.id AND peer.employee_id=${alias}.id
  WHERE cg.org_id=${alias}.org_id AND cg.kind='Group' AND cg.status='Active' AND ${managedCommunicationGroup("cg")})`;

export function directPeers(actor: Actor, alias = "e", useDirectGrants = true) {
  const legacyFallback = {
    sql: `${departmentOverlap(alias)} ${useDirectGrants ? `OR ${alias}.role='super_admin'` : ""}
      OR ${alias}.manager_id=? OR ${alias}.id=? OR ${supportMember(alias)}
      OR EXISTS(SELECT 1 FROM employees sender WHERE sender.org_id=${alias}.org_id
        AND sender.id=? AND ${supportMember("sender")})`,
    args: [actor.department_id, actor.id, actor.id, actor.manager_id, actor.id],
  };
  const legacy=canSuper(actor)?{sql:"1=1",args:[]}:useDirectGrants
    ? permissionScope(actor.permissions ?? [],"communication.direct",alias,legacyFallback,true) : legacyFallback;
  // OFF: department, explicit Support policy and membership of an active
  // administrator-managed group. Old individual grants are retained in the DB
  // but cannot override the chosen restricted mode. ON expands discovery,
  // never message-content access. Explicit deny rules still take precedence.
  const policy=globalPolicySql(alias);
  const configuredFallback={
    sql:`${policy} IS TRUE OR ${departmentOverlap(alias)} OR ${supportMember(alias)}
      OR EXISTS(SELECT 1 FROM employees sender WHERE sender.org_id=${alias}.org_id AND sender.id=? AND ${supportMember("sender")})
      ${useDirectGrants?`OR ${managedGroupPeers(alias)}`:""}`,
    args:[actor.department_id,actor.id,actor.id,...(useDirectGrants?[actor.id]:[])],
  };
  // Cross-department ad hoc group creation while OFF must go through the
  // administrative group editor, not aggregate unrelated individual grants.
  const configured=canSuper(actor)?configuredFallback:permissionScope(
    (actor.permissions??[]).filter(rule=>rule.effect==="deny"),"communication.direct",alias,configuredFallback,true);
  return {sql:`(${ordinaryMessagingPeer(actor,alias)}) AND ((${policy} IS NULL AND (${legacy.sql})) OR
    (${policy} IS NOT NULL AND (${configured.sql})))`,args:[...legacy.args,...configured.args]};
}

type DirectPeer = Actor & { shared_department: boolean; support_access: boolean; quiet: boolean };
async function peerDirectPermissions(db: Db, actor: Actor, peer: Pick<Actor, "id" | "role">) {
  if (!staffReadinessEnabled() || peer.role === "super_admin") return [];
  return all<StaffPermission>(db, `SELECT id,action,scope_type,scope_id,effect
    FROM staff_action_permissions WHERE org_id=? AND action='communication.direct'
      AND ((principal_type='employee' AND principal_id=?) OR (principal_type='role' AND principal_id=?))`,
  actor.org_id, peer.id, peer.role);
}

async function allowsDirectSender(db: Db, actor: Actor, rules: StaffPermission[], otherwiseAllowed: boolean) {
  if (!rules.length) return otherwiseAllowed;
  const scope = permissionScope(rules, "communication.direct", "e", {sql:otherwiseAllowed ? "1=1" : "1=0",args:[]}, true);
  return Boolean(await one(db,`SELECT e.id FROM employees e WHERE e.org_id=? AND e.id=? AND (${scope.sql})`,
    actor.org_id, actor.id, ...scope.args));
}

export async function directPeer(db: Db, actor: Actor, target: string) {
  requireStaff(actor);
  const permitted = directPeers(actor);
  const quiet = communicationScope(actor, "communication.direct.silent");
  const peer = await one<DirectPeer>(db, `SELECT e.*, ${departmentOverlap("e")} AS shared_department,
    (${supportMember("e")} OR EXISTS(SELECT 1 FROM employees sender WHERE sender.org_id=e.org_id
      AND sender.id=? AND ${supportMember("sender")})) AS support_access,
    (${quiet.sql}) AS quiet
    FROM employees e WHERE e.org_id=? AND e.id=? AND e.id<>? AND e.role<>'guest'
    AND e.status='Active' AND e.employment_status<>'Ended' AND (${permitted.sql})
    AND ${visibleInCommunicationDirectory()}`,
  actor.department_id, actor.id, actor.id, ...quiet.args, actor.org_id, target, actor.id, ...permitted.args);
  if (!peer || !await allowsDirectSender(db,actor,
    (await peerDirectPermissions(db,actor,peer)).filter(rule => rule.effect === "deny"),true,
  )) return fail(404, "This teammate is outside your current messaging scope.");
  return peer;
}

export async function existingDirect(db: Db, actor: Actor, employee: string) {
  return one<{id:string}>(db, `SELECT c.id FROM conversations c
    JOIN conversation_members own ON own.conversation_id=c.id AND own.employee_id=?
    JOIN conversation_members peer ON peer.conversation_id=c.id AND peer.employee_id=?
    WHERE c.org_id=? AND c.kind='Direct' AND c.status='Active'`, actor.id, employee, actor.org_id);
}

export async function authorizedDirectReply(db: Db, actor: Actor, conversation: string) {
  requireStaff(actor);
  const outgoing = directPeers(actor);
  const noOutgoingDeny = canSuper(actor) ? {sql:"1=1",args:[]} : permissionScope(
    (actor.permissions ?? []).filter(rule => rule.effect === "deny"), "communication.direct", "e", {sql:"1=1",args:[]}, true,
  );
  const peer = await one<Pick<Actor, "id" | "role"> & {outgoing:boolean}>(db, `SELECT e.id,e.role,(${outgoing.sql}) AS outgoing
    FROM conversation_members member JOIN employees e ON e.id=member.employee_id
    JOIN conversations c ON c.id=member.conversation_id AND c.org_id=e.org_id
    JOIN conversation_members self ON self.conversation_id=c.id AND self.employee_id=?
    WHERE c.id=? AND c.org_id=? AND c.kind='Direct' AND c.status='Active' AND e.id<>? AND e.role<>'guest'
      AND e.status='Active' AND e.employment_status<>'Ended' AND (${noOutgoingDeny.sql})`,
  ...outgoing.args, actor.id, conversation, actor.org_id, actor.id, ...noOutgoingDeny.args);
  if (!peer) return false;
  const peerRules=await peerDirectPermissions(db,actor,peer);
  const configured=await globalCommunicationSetting(db,actor);
  return allowsDirectSender(db,actor,configured===null?peerRules:peerRules.filter(rule=>rule.effect==="deny"),peer.outgoing);
}

export function mustConfirmCrossDepartment(peer: DirectPeer) {
  return !peer.shared_department && !peer.support_access && !peer.quiet;
}

export async function checkDirect(db: Db, actor: Actor, data: Record<string, unknown>) {
  const employee = str(data.employee, "recipient", 80);
  const peer = await directPeer(db, actor, employee);
  const existing = await existingDirect(db, actor, employee);
  return json({ confirmationRequired: !existing && mustConfirmCrossDepartment(peer) });
}

export async function communicationPeople(db: Db, actor: Actor, data: Record<string, unknown>) {
  requireStaff(actor);
  requireStaffFeature(actor,"direct","create");
  const query = str(data.query, "employee search", 100, false);
  const target = str(data.employee, "recipient", 80, false);
  const peers = directPeers(actor);
  const rows = await all(db, `SELECT e.id,e.name,e.title,departments.names AS department, ${supportMember("e")} AS support
    FROM employees e CROSS JOIN LATERAL (
      SELECT string_agg(u.name, ', ' ORDER BY u.name) AS names FROM units u
      WHERE u.org_id=e.org_id AND u.kind='Department' AND ${unitMember("e","u")}
    ) departments
    WHERE e.org_id=? AND e.id<>? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'
    AND (${peers.sql}) AND ${visibleInCommunicationDirectory()}
    AND (?='' OR e.id=?)
    AND (?='' OR strpos(lower(e.name),lower(?))>0 OR strpos(lower(COALESCE(departments.names,'')),lower(?))>0)
    ORDER BY e.name,e.id LIMIT 40`,
  actor.org_id, actor.id, ...peers.args, target, target, query, query, query);
  // A recipient-side explicit deny must also remove the contact from search.
  const visible=[];
  for(const row of rows){
    try{await directPeer(db,actor,String(row.id));visible.push(row);}
    catch(error){if(!(error instanceof AppError && error.status===404))throw error;}
  }
  return json({ rows:visible });
}

export async function communicationGroupPeople(db: Db, actor: Actor) {
  if (actor.role === "guest") return [];
  const peers = directPeers(actor, "e", false);
  return all<import("./server").Row>(db, `SELECT e.id,e.name,e.title,e.employee_no,u.name AS department
    FROM employees e LEFT JOIN units u ON u.id=e.department_id AND u.org_id=e.org_id AND u.kind='Department'
    WHERE e.org_id=? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'
    AND (e.id=? OR (${peers.sql})) AND ${visibleInCommunicationDirectory()}
    ORDER BY e.name,e.id LIMIT 200`, actor.org_id, actor.id, ...peers.args);
}

export async function eligibleGroupPeer(db: Db, actor: Actor, target: string) {
  const peers = directPeers(actor, "e", false);
  const peer = await one<Actor>(db, `SELECT e.* FROM employees e WHERE e.org_id=? AND e.id=?
    AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest' AND (${peers.sql})
    AND ${visibleInCommunicationDirectory()}`,
  actor.org_id, target, ...peers.args);
  if (!peer) return fail(404,"That teammate is outside your communication scope.");
  return peer;
}

export async function inCommunicationDepartment(db: Db, actor: Actor, department: string) {
  return Boolean(await one(db, `SELECT u.id FROM units u JOIN employees e ON e.org_id=u.org_id
    WHERE u.org_id=? AND u.id=? AND u.kind='Department' AND e.id=? AND ${unitMember("e","u")}`,
  actor.org_id, department, actor.id));
}
