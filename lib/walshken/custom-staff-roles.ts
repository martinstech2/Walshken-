import { roleNames, roles } from "./catalog";
import { staffReadinessEnabled, type StaffPermission } from "./staff-permissions";
import { staffFeatureAllowed, workspaceActions, workspaceFeatures, type FeatureRule, type WorkspaceFeature } from "./workspace-features";
import { all, audit, fail, id, integer, json, now, one, pick, requireSuper, run, str, type Actor, type Db } from "./server";

export const workspaceRolesEnabled = () => process.env.WALSHKEN_WORKSPACE_ROLES_ENABLED === "1";
type AssignedRole = {id:string;name:string;active:boolean};
type Role = AssignedRole & {description:string;revision:number};
type FeatureSource = FeatureRule & {principal_type:"role"|"employee"|"department"|"division";principal_id:string};
const baseRoles = roles.filter(role => role !== "super_admin");

async function workspaceFeatureSources(db:Db,actor:Actor,customId="") {
  return all<FeatureSource>(db,`SELECT f.feature,f.action,f.effect,f.principal_type,f.principal_id FROM staff_feature_permissions f
    WHERE f.org_id=? AND (
      (f.principal_type='role' AND f.principal_id IN (?,?))
      OR (f.principal_type='employee' AND f.principal_id=?)
      OR (f.principal_type='division' AND f.principal_id=?)
      OR (f.principal_type='department' AND (f.principal_id=? OR f.principal_id IN (
          SELECT unit_id FROM staff_unit_memberships WHERE org_id=? AND employee_id=?
      )))
    ) ORDER BY f.principal_type,f.principal_id,f.feature,f.action`,actor.org_id,actor.role,customId,actor.id,actor.division_id,actor.department_id,actor.org_id,actor.id);
}

export async function addWorkspaceRoleContext(db:Db, actor:Actor):Promise<Actor> {
  if (!workspaceRolesEnabled()) return actor;
  if(actor.role==="super_admin"){
    const content=await one<{effect:string}>(db,`SELECT effect FROM staff_action_permissions WHERE org_id=?
      AND principal_type='role' AND principal_id='super_admin' AND action='communication.content' AND scope_type='organization' AND scope_id=?`,actor.org_id,actor.org_id);
    return {...actor,privateContentPolicy:content?.effect==="allow"};
  }
  const custom = actor.role === "employee" ? await one<AssignedRole>(db,`
    SELECT r.id,r.name,r.active FROM staff_custom_role_members m
      JOIN staff_custom_roles r ON r.id=m.role_id AND r.org_id=m.org_id
    WHERE m.org_id=? AND m.employee_id=?`,actor.org_id,actor.id) : null;
  const [workspaceRules, grants] = await Promise.all([
    workspaceFeatureSources(db,actor,custom?.id),
    custom?.active && staffReadinessEnabled() ? all<StaffPermission>(db,`
      SELECT id,action,scope_type,scope_id,effect FROM staff_action_permissions
      WHERE org_id=? AND principal_type='role' AND principal_id=?`,actor.org_id,custom.id) : Promise.resolve([]),
  ]);
  return {...actor, workspaceRules, customRoleId:custom?.id, customRoleName:custom?.name,
    customRoleInactive:custom?.active===false, permissions:[...(actor.permissions??[]),...grants]};
}

async function explainWorkspaceFeature(db:Db, actor:Actor, data:Record<string,unknown>) {
  const employee=str(data.employee,"employee",80);
  const feature=pick(data.feature,Object.keys(workspaceFeatures) as WorkspaceFeature[],"feature");
  const subject=await one<Actor>(db,`SELECT id,org_id,role,name,status,employment_status,department_id,division_id FROM employees
    WHERE org_id=? AND id=?`,actor.org_id,employee);
  if(!subject)return fail(404,"Employee unavailable.");
  const resolved=await addWorkspaceRoleContext(db,subject);
  const sources=((resolved.workspaceRules??[]) as FeatureSource[]).filter(rule=>rule.feature===feature);
  const unitIds=sources.filter(rule=>rule.principal_type==="department"||rule.principal_type==="division").map(rule=>rule.principal_id);
  const units=unitIds.length?await all<{id:string;name:string}>(db,"SELECT id,name FROM units WHERE org_id=? AND id=ANY(?::text[])",actor.org_id,unitIds):[];
  const names=new Map(units.map(unit=>[unit.id,unit.name]));
  const sourceName=(rule:FeatureSource)=>rule.principal_type==="employee"?subject.name:
    rule.principal_id===resolved.customRoleId?resolved.customRoleName:
      roleNames[rule.principal_id as keyof typeof roleNames]??names.get(rule.principal_id)??rule.principal_id;
  const suspended=subject.status!=="Active"||subject.employment_status==="Ended";
  const actions=workspaceActions.map(action=>{
    const rules=sources.filter(rule=>rule.action===action||(rule.action==="view"&&rule.effect==="deny"));
    const status=suspended?"Account unavailable":resolved.customRoleInactive?"Role paused":
      !staffFeatureAllowed(resolved,feature,action)?"Denied by policy":subject.role==="super_admin"?"Protected Super Admin":
      rules.some(rule=>rule.effect==="allow")?"Allowed within existing scope":"Inherited";
    return {action,status,sources:rules.map(rule=>({type:rule.principal_type,source:sourceName(rule),
      action:rule.action,effect:rule.effect}))};
  });
  return json({name:subject.name,role:roleNames[subject.role],customRole:resolved.customRoleName??null,feature,actions});
}

export async function isCustomStaffRole(db:Db, org:string, value:string) {
  return workspaceRolesEnabled() && Boolean(await one(db,"SELECT id FROM staff_custom_roles WHERE id=? AND org_id=?",value,org));
}

async function roleForUpdate(db:Db, org:string, role:string) {
  const record = await one<Role>(db,"SELECT id,name,description,active,revision FROM staff_custom_roles WHERE id=? AND org_id=? FOR UPDATE",role,org);
  if (!record) return fail(404,"Custom role unavailable.");
  return record;
}

async function assignableEmployee(db:Db, org:string, employee:string) {
  const record = await one(db,"SELECT id FROM employees WHERE org_id=? AND id=? AND role='employee' AND status='Active' AND employment_status<>'Ended' FOR UPDATE",org,employee);
  if (!record) return fail(403,"Only active employees on the Employee base role can receive a custom role.");
}

async function featurePrincipal(db:Db, actor:Actor, type:string, principal:string) {
  if (type === "role") {
    if (!baseRoles.includes(principal as (typeof baseRoles)[number]) && !await isCustomStaffRole(db,actor.org_id,principal))
      return fail(404,"Role unavailable.");
    return;
  }
  if (type === "employee") {
    if (!await one(db,"SELECT id FROM employees WHERE id=? AND org_id=? AND role<>'super_admin'",principal,actor.org_id))
      return fail(404,"Employee unavailable.");
    return;
  }
  if (!await one(db,"SELECT id FROM units WHERE org_id=? AND id=? AND lower(kind)=?",actor.org_id,principal,type))
    return fail(404,"Organization unit unavailable.");
}

export async function workspaceRoleAction(db:Db, actor:Actor, action:string, data:Record<string,unknown>) {
  if (!workspaceRolesEnabled()) return fail(404,"Workspace permissions are unavailable.");
  requireSuper(actor);
  if(action==="role-explain")return explainWorkspaceFeature(db,actor,data);
  return db.transaction(async tx => {
    await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",actor.org_id);
    if (action === "role-create" || action === "role-edit" || action === "role-duplicate") {
      const name = str(data.name,"role name",80);
      if (name.length < 2 || ["it super admin","it_super_admin"].includes(name.toLowerCase()) || Object.values(roleNames).some(label => label.toLowerCase() === name.toLowerCase()))
        return fail(400,"Choose a distinct role name of at least two characters.");
      const description = str(data.description,"role description",450,false);
      const existing = action === "role-create" ? null : await roleForUpdate(tx,actor.org_id,str(data.id,"role",80));
      const role = action === "role-edit" ? existing!.id : id();
      if (await one(tx,"SELECT id FROM staff_custom_roles WHERE org_id=? AND lower(name)=lower(?) AND id<>?",actor.org_id,name,role))
        return fail(409,"A role with that name already exists.");
      if (action === "role-edit") {
        if (existing!.revision !== integer(data.revision,"role revision",1,1_000_000)) return fail(409,"Refresh this role before saving changes.");
        await run(tx,"UPDATE staff_custom_roles SET name=?,description=?,revision=revision+1 WHERE id=? AND org_id=?",name,description,role,actor.org_id);
      } else {
        await run(tx,"INSERT INTO staff_custom_roles(id,org_id,name,description,created_by) VALUES(?,?,?,?,?)",role,actor.org_id,name,description,actor.id);
      }
      if (action === "role-duplicate") {
        await run(tx,`INSERT INTO staff_action_permissions(id,org_id,principal_type,principal_id,scope_type,scope_id,action,effect,created_by,created_at)
          SELECT gen_random_uuid()::text,org_id,'role',?,scope_type,scope_id,action,effect,?,? FROM staff_action_permissions
          WHERE org_id=? AND principal_type='role' AND principal_id=?`,role,actor.id,now(),actor.org_id,existing!.id);
        await run(tx,`INSERT INTO staff_feature_permissions(id,org_id,principal_type,principal_id,feature,action,effect,created_by)
          SELECT gen_random_uuid()::text,org_id,'role',?,feature,action,effect,? FROM staff_feature_permissions
          WHERE org_id=? AND principal_type='role' AND principal_id=?`,role,actor.id,actor.org_id,existing!.id);
      }
      await audit(tx,actor,action==="role-edit"?"Custom role edited":action==="role-duplicate"?"Custom role duplicated":"Custom role created","custom role",role).run();
      return json({ok:true,id:role,message:"Custom role saved."});
    }
    if (action === "role-state") {
      const role = await roleForUpdate(tx,actor.org_id,str(data.id,"role",80));
      const active = pick(data.state,["active","paused"] as const,"role status") === "active";
      await run(tx,"UPDATE staff_custom_roles SET active=?,revision=revision+1 WHERE id=? AND org_id=?",active,role.id,actor.org_id);
      await run(tx,`UPDATE sessions SET ended_at=? WHERE ended_at IS NULL AND employee_id IN
        (SELECT employee_id FROM staff_custom_role_members WHERE org_id=? AND role_id=?)`,now(),actor.org_id,role.id);
      await audit(tx,actor,active?"Custom role activated":"Custom role paused","custom role",role.id).run();
      return json({ok:true,message:active?"Role activated. Members can sign in again.":"Role paused and member sessions ended."});
    }
    if (action === "role-assign") {
      const employee = str(data.employee,"employee",80);
      await assignableEmployee(tx,actor.org_id,employee);
      const roleId = str(data.role,"custom role",80,false);
      if (roleId) {
        const role = await roleForUpdate(tx,actor.org_id,roleId);
        if (!role.active) return fail(409,"Activate this role before assigning it.");
        await run(tx,`INSERT INTO staff_custom_role_members(employee_id,org_id,role_id,assigned_by)
          VALUES(?,?,?,?) ON CONFLICT(employee_id) DO UPDATE SET role_id=excluded.role_id,assigned_by=excluded.assigned_by,assigned_at=now()
          WHERE staff_custom_role_members.org_id=excluded.org_id`,employee,actor.org_id,role.id,actor.id);
      } else {
        await run(tx,"DELETE FROM staff_custom_role_members WHERE employee_id=? AND org_id=?",employee,actor.org_id);
      }
      await run(tx,"UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL",now(),employee);
      await audit(tx,actor,roleId?"Custom role assigned":"Custom role assignment removed","employee",employee).run();
      return json({ok:true,message:"Assignment saved. The employee must sign in again."});
    }
    if (action === "feature-policy") {
      const type = pick(data.principalType,["role","employee","department","division"] as const,"principal type");
      const principal = str(data.principal,"principal",80);
      await featurePrincipal(tx,actor,type,principal);
      const feature = pick(data.feature,Object.keys(workspaceFeatures) as WorkspaceFeature[],"feature");
      const operation = pick(data.operation,workspaceActions,"action");
      const effect = pick(data.effect,["allow","deny","inherit"] as const,"permission");
      if (effect === "inherit") {
        await run(tx,"DELETE FROM staff_feature_permissions WHERE org_id=? AND principal_type=? AND principal_id=? AND feature=? AND action=?",actor.org_id,type,principal,feature,operation);
      } else {
        await run(tx,`INSERT INTO staff_feature_permissions(id,org_id,principal_type,principal_id,feature,action,effect,created_by)
          VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(org_id,principal_type,principal_id,feature,action)
          DO UPDATE SET effect=excluded.effect,created_by=excluded.created_by,updated_at=now()`,
          id(),actor.org_id,type,principal,feature,operation,effect,actor.id);
      }
      await audit(tx,actor,`Workspace permission ${effect} · ${feature}/${operation}`,"workspace permission",principal).run();
      return json({ok:true,message:"Workspace permission saved."});
    }
    return fail(404,"Workspace policy action unavailable.");
  });
}

export async function workspaceRoleData(db:Db, actor:Actor) {
  requireSuper(actor);
  if (!workspaceRolesEnabled()) return null;
  const [custom, roster, features, history, subjects] = await Promise.all([
    all(db,`SELECT id,name,description,active,revision FROM staff_custom_roles WHERE org_id=? ORDER BY lower(name)`,actor.org_id),
    all(db,`SELECT m.employee_id AS id,m.role_id,e.name,r.name AS role FROM staff_custom_role_members m
      JOIN employees e ON e.id=m.employee_id
      JOIN staff_custom_roles r ON r.id=m.role_id AND r.org_id=m.org_id WHERE m.org_id=? AND e.role='employee'
      ORDER BY lower(e.name)`,actor.org_id),
    all(db,`SELECT f.*,COALESCE(r.name,e.name,u.name,f.principal_id) AS principal FROM staff_feature_permissions f
      LEFT JOIN staff_custom_roles r ON f.principal_type='role' AND f.principal_id=r.id AND f.org_id=r.org_id
      LEFT JOIN employees e ON f.principal_type='employee' AND f.principal_id=e.id AND f.org_id=e.org_id
      LEFT JOIN units u ON f.principal_type IN ('department','division') AND f.principal_id=u.id AND f.org_id=u.org_id
      WHERE f.org_id=? ORDER BY f.updated_at DESC LIMIT 1000`,actor.org_id),
    all(db,`SELECT a.id,a.action,a.entity,a.target_id,a.created_at,e.name FROM audit a
      LEFT JOIN employees e ON e.id=a.actor_id WHERE a.org_id=? AND (a.entity IN ('custom role','workspace permission','staff permission')
      OR a.action IN ('Custom role assigned','Custom role assignment removed')) ORDER BY a.created_at DESC,a.id DESC LIMIT 40`,actor.org_id),
    all(db,`SELECT id,name,role,status FROM employees WHERE org_id=? ORDER BY lower(name),id LIMIT 1000`,actor.org_id),
  ]);
  return {custom,roster,features,history,subjects};
}
