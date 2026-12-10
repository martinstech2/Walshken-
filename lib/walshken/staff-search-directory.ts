import { communicationGovernanceEnabled, communicationScope, directPeer, directPeers, unitMember, visibleInCommunicationDirectory } from "./communication-access";
import { projectLifecycleEnabled, projectScope } from "./project-authority";
import { all, AppError, canSuper, fail, one, type Actor, type Db } from "./server";
import { activeStaffTeam } from "./staff-team-lifecycle";
import { taskDataset } from "./tasks";
import { staffFeatureAllowed } from "./workspace-features";

type Person = { id: string; name: string; title: string; employee_no: string | null; department: string | null; has_photo: boolean };

export async function staffDirectoryPeople(db: Db, actor: Actor, query: string, limit: number, target = "", offset = 0) {
  if (actor.role === "guest" || !staffFeatureAllowed(actor, "directory")) return [];
  const governed = communicationGovernanceEnabled();
  const peers = governed ? directPeers(actor) : {
    sql: "(?=1 OR e.id=? OR (e.department_id IS NOT NULL AND e.department_id=?) OR e.manager_id=? OR e.id=?)",
    args: [canSuper(actor) ? 1 : 0, actor.id, actor.department_id, actor.id, actor.manager_id],
  };
  const departments = governed ? unitMember("e", "d") : "e.department_id=d.id";
  const identifiers = governed ? communicationScope(actor, "communication.directory") : { sql: "1=0", args: [] };
  const showIdentifier = `(e.id=? OR (${identifiers.sql}))`;
  const teamSearch = governed && Boolean(query) && staffFeatureAllowed(actor, "teams");
  const projectSearch = projectLifecycleEnabled() && Boolean(query) && staffFeatureAllowed(actor, "projects");
  const projects = projectSearch ? projectScope(actor, "read", taskDataset()) : null;
  return all<Person>(db, `SELECT e.id,e.name,e.title,
      CASE WHEN ${showIdentifier} THEN e.employee_no ELSE NULL END AS employee_no,
      department.names AS department,EXISTS(SELECT 1 FROM staff_avatars photo WHERE photo.employee_id=e.id) AS has_photo
    FROM employees e CROSS JOIN LATERAL (
      SELECT string_agg(d.name, ', ' ORDER BY d.name) AS names FROM units d
      WHERE d.org_id=e.org_id AND d.kind='Department' AND (${departments})
    ) department
    WHERE e.org_id=? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'
      AND (${peers.sql}) ${governed ? `AND (${visibleInCommunicationDirectory()})` : ""}
      ${process.env.WALSHKEN_IT_SUPER_ADMIN_ENABLED==="1"&&!canSuper(actor)?"AND NOT EXISTS (SELECT 1 FROM staff_it_super_admin_members it WHERE it.org_id=e.org_id AND it.employee_id=e.id AND it.role_key='IT_SUPER_ADMIN' AND it.active)":""}
      AND (?='' OR e.id=?)
      AND (?='' OR strpos(lower(concat_ws(' ',e.name,e.title,department.names,
        CASE WHEN ${showIdentifier} THEN e.employee_no ELSE NULL END)),lower(?))>0
        ${teamSearch ? `OR EXISTS (
          SELECT 1 FROM units u JOIN employees viewer ON viewer.id=? AND viewer.org_id=u.org_id
          WHERE u.org_id=e.org_id AND u.kind='Team' AND (${activeStaffTeam()})
            AND (?::boolean OR ${unitMember("viewer", "u")}) AND ${unitMember("e", "u")}
            AND NOT EXISTS (SELECT 1 FROM staff_communication_hidden_units hidden WHERE hidden.org_id=u.org_id AND hidden.unit_id=u.id)
            AND strpos(lower(u.name),lower(?))>0)` : ""}
        ${projects ? `OR EXISTS (
          SELECT 1 FROM projects p JOIN employees owner ON owner.id=p.owner_id AND owner.org_id=p.org_id
          WHERE p.org_id=e.org_id AND p.status<>'Archived' AND (${projects.sql})
            AND (p.owner_id=e.id OR p.manager_id=e.id OR EXISTS (SELECT 1 FROM project_assignments assigned
              WHERE assigned.org_id=p.org_id AND assigned.project_id=p.id AND assigned.employee_id=e.id AND assigned.unassigned_at IS NULL))
            AND strpos(lower(p.name),lower(?))>0)` : ""})
    ORDER BY lower(e.name),e.id LIMIT ? OFFSET ?`,
    actor.id, ...identifiers.args, actor.org_id, ...peers.args, target, target, query, actor.id, ...identifiers.args, query,
    ...(teamSearch ? [actor.id, canSuper(actor), query] : []), ...(projects ? [...projects.args, query] : []), limit, offset);
}

export async function directoryCanMessage(db: Db, actor: Actor, employee: string) {
  if (!communicationGovernanceEnabled() || employee === actor.id || !staffFeatureAllowed(actor, "direct", "create")) return false;
  try {
    await directPeer(db, actor, employee);
    return true;
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return false;
    throw error;
  }
}

export async function staffDirectoryAvatar(db: Db, actor: Actor, employee: string) {
  const [person] = await staffDirectoryPeople(db, actor, "", 1, employee);
  if (!person?.has_photo) return fail(404, "This profile photo is unavailable.");
  const photo = await one<{ content: Uint8Array; mime: string }>(db,
    "SELECT content,mime FROM staff_avatars WHERE employee_id=?", person.id);
  if (!photo || !["image/png", "image/jpeg", "image/webp"].includes(photo.mime)) return fail(404, "This profile photo is unavailable.");
  return new Response(Uint8Array.from(photo.content), { headers: {
    "Content-Type": photo.mime, "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
  } });
}
