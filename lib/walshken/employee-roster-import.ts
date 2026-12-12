import { createHash, randomBytes, randomUUID } from "node:crypto";
import { passwordHash } from "./passwords";
import type { Db } from "./database";
import { all, one, orgId, run } from "./server";

type SourceRow = {
  row: number; display_name: string; email: string; title: string | null; department: string | null; identityNote: boolean;
};
type ReviewedEmployee = { id: string; employee_no: string; name: string; rationale: string };
type ReviewedRecord = { id: string; name: string; rationale: string };
type Row = SourceRow & { hold: string | null };
type Employee = {
  id: string; employee_no: string; name: string; email: string | null; login_username: string | null; role: string;
  title: string; department_id: string | null; status: string; employment_status: string; activated_at: string | null;
  has_credentials: boolean; has_live_invitation: boolean;
  roster_id: string | null; roster_hold: string | null; roster_email_approved: boolean | null;
};
type Unit = { id: string; name: string; kind: string };
type Reference = { relation: string; attribute: string; selectable: boolean };
type Enrollment = {
  row: number | null; name: string; email: string | null; username: string;
  department: string | null; designation: string | null; role: string; activationStatus: string;
  initialPassword?: string; hold: string | null;
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
const companyDomains = new Set(["walshken.com", "walshkenimmi.com", "walshkenitsolutions.com", "walshkon.onmicrosoft.com"]);
const authRelations = new Set(["credentials", "invitations", "sessions", "staff_mfa", "staff_recovery_codes", "audit", "staff_onboarding_roster"]);
const text = (value: unknown, field: string, size: number, optional = false) => {
  if (value == null && optional) return "";
  if (typeof value !== "string" || (!optional && !value.trim()) || value.trim().length > size || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`Invalid ${field} in roster input.`);
  }
  return value.trim();
};

function department(value: unknown) {
  const label = text(value, "department", 100, true);
  if (/^(?:NA|N\/A)$/i.test(label)) return null;
  if (normalize(label) === "customer service represenetative") return "Customer Service Representative";
  return label || null;
}

function readRoster(source: unknown) {
  if (!source || typeof source !== "object") throw new Error("Provide a roster object.");
  const { rows, approved_email_rows, archive_employees, pause_custom_roles, review_units } = source as Record<string, unknown>;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 1000) throw new Error("Provide an employee roster of 1–1000 rows.");
  const seenRows = new Set<number>();
  const seenEmails = new Set<string>();
  const parsed = rows.map((raw): SourceRow => {
    if (!raw || typeof raw !== "object" || !Number.isSafeInteger(raw.row) || raw.row < 1 || seenRows.has(raw.row)) {
      throw new Error("Each roster row needs a unique positive row number.");
    }
    const mailbox = text(raw.email, "email", 254).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._+%-]*@[a-z0-9]+(?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9]+(?:[-a-z0-9]*[a-z0-9])?)+$/.test(mailbox) || seenEmails.has(mailbox)) {
      throw new Error(`Invalid or duplicate work email in row ${raw.row}.`);
    }
    seenRows.add(raw.row);
    seenEmails.add(mailbox);
    return {
      row: raw.row, display_name: text(raw.display_name, "display name", 100), email: mailbox,
      title: text(raw.title, "designation", 100, true) || null, department: department(raw.department),
      identityNote: Array.isArray(raw.notes) && raw.notes.some((note: unknown) =>
        typeof note === "string" && /similar (?:display|to row)|local part differs|name-part fields differ/i.test(note)),
    };
  }).sort((a,b) => a.row - b.row);
  if (approved_email_rows !== undefined && (!Array.isArray(approved_email_rows) || approved_email_rows.some(row => !seenRows.has(row)))) {
    throw new Error("Email review approvals must name rows in this roster.");
  }
  const nameCounts = new Map<string, number>(), mailboxCounts = new Map<string, number>();
  for (const row of parsed) {
    const name = normalize(row.display_name), mailbox = row.email.split("@")[0];
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    mailboxCounts.set(mailbox, (mailboxCounts.get(mailbox) ?? 0) + 1);
  }
  const reviewed = new Set((approved_email_rows ?? []) as number[]);
  const list: Row[] = parsed.map(row => {
    const [local, domain] = row.email.split("@");
    const ambiguous = [];
    if (!companyDomains.has(domain)) ambiguous.push("Confirm external mailbox ownership");
    if (/^(admin|administrator|coordinator|it\s*team|support|accounts?|hr)$/i.test(row.display_name) || /^(itteam|admin|coordinator|hr|support)$/.test(local)) {
      ambiguous.push("Confirm shared or generic mailbox owner");
    }
    if ((nameCounts.get(normalize(row.display_name)) ?? 0) > 1 || (mailboxCounts.get(local) ?? 0) > 1) ambiguous.push("Review matching display name or mailbox");
    if (row.identityNote) ambiguous.push("Confirm the name and mailbox noted in the source");
    const hold = reviewed.has(row.row) ? null : ambiguous.join(". ") || null;
    return { ...row, hold };
  });
  if (archive_employees !== undefined && !Array.isArray(archive_employees)) throw new Error("List each reviewed demo employee separately.");
  const reviewedIds = new Set<string>();
  const archive = ((archive_employees ?? []) as unknown[]).map((item): ReviewedEmployee => {
    if (!item || typeof item !== "object") throw new Error("Invalid reviewed demo record.");
    const entry = item as Record<string, unknown>;
    const id = text(entry.id, "employee id", 80);
    if (reviewedIds.has(id)) throw new Error("Duplicate reviewed demo record.");
    reviewedIds.add(id);
    return {
      id, employee_no: text(entry.employee_no, "employee number", 40),
      name: text(entry.name, "existing employee name", 100), rationale: text(entry.rationale, "demo evidence", 400),
    };
  }).sort((a,b) => a.id.localeCompare(b.id));
  function reviewRecords(value: unknown, field: string) {
    if (value !== undefined && !Array.isArray(value)) throw new Error(`List each reviewed ${field} separately.`);
    const ids = new Set<string>();
    return ((value ?? []) as unknown[]).map((item): ReviewedRecord => {
      if (!item || typeof item!=="object") throw new Error(`Invalid reviewed ${field}.`);
      const entry = item as Record<string, unknown>;
      const id = text(entry.id,"record ID",80);
      if (ids.has(id)) throw new Error(`Duplicate reviewed ${field}.`);
      ids.add(id);
      return {id,name:text(entry.name,"existing record name",100),rationale:text(entry.rationale,"demo evidence",400)};
    }).sort((a,b)=>a.id.localeCompare(b.id));
  }
  return { list, archive, rolesToPause:reviewRecords(pause_custom_roles,"custom role"), unitsToReview:reviewRecords(review_units,"unit") };
}

async function references(db: Db, relation: "employees" | "units") {
  return all<Reference>(db, `SELECT DISTINCT child.relname AS relation, child_column.attname AS attribute,
    has_column_privilege(child.oid,child_column.attnum,'SELECT') AS selectable
    FROM pg_catalog.pg_constraint fk
    JOIN pg_catalog.pg_class parent ON parent.oid=fk.confrelid
    JOIN pg_catalog.pg_namespace parent_ns ON parent_ns.oid=parent.relnamespace
    JOIN pg_catalog.pg_class child ON child.oid=fk.conrelid
    JOIN pg_catalog.pg_namespace child_ns ON child_ns.oid=child.relnamespace
    CROSS JOIN LATERAL unnest(fk.conkey,fk.confkey) AS keys(child_key,parent_key)
    JOIN pg_catalog.pg_attribute parent_column ON parent_column.attrelid=parent.oid AND parent_column.attnum=keys.parent_key
    JOIN pg_catalog.pg_attribute child_column ON child_column.attrelid=child.oid AND child_column.attnum=keys.child_key
    WHERE fk.contype='f' AND parent_ns.nspname=current_schema() AND child_ns.nspname=current_schema()
      AND parent.relname=? AND parent_column.attname='id' ORDER BY relation,attribute`, relation);
}

const identifier = (value: string) => '"' + value.replaceAll('"', '""') + '"';

async function businessLinks(db: Db, links: Reference[], id: string) {
  const found = new Set<string>();
  for (const link of links) {
    if (authRelations.has(link.relation)) continue;
    if (!link.selectable) {
      found.add(`Unverified access to ${link.relation}`);
      continue;
    }
    if (await one(db,`SELECT 1 FROM ${identifier(link.relation)} WHERE ${identifier(link.attribute)}=? LIMIT 1`, id)) found.add(link.relation);
  }
  return [...found].sort();
}

function chooseUsername(mailbox: string, taken: Set<string>) {
  const local = mailbox.split("@")[0].replace(/[^a-z0-9._-]/g,"-").slice(0,50);
  const bare = local && local !== "super-admin" ? local : "staff";
  const tagged = bare + "-" + digest(mailbox).slice(0,8);
  const username = !taken.has(bare) ? bare : tagged;
  if (taken.has(username)) throw new Error("A staff username is already assigned. Review the existing record before importing.");
  taken.add(username);
  return username;
}

type Options = { dedicatedAdmin?: boolean; existingPreviewRoster?: boolean; at?: Date };

export async function planEmployeeRoster(db: Db, source: unknown, options: Options = {}) {
  const { list, archive, rolesToPause, unitsToReview } = readRoster(source);
  if (!await one(db,"SELECT id FROM organizations WHERE id=?",orgId)) throw new Error("The Walshken organization is unavailable.");
  const at = (options.at ?? new Date()).toISOString();
  const [existing, units, roles] = await Promise.all([
    all<Employee>(db,`SELECT e.id,e.employee_no,e.name,e.email,e.login_username,e.role,e.title,e.department_id,e.status,e.employment_status,e.activated_at,
      EXISTS (SELECT 1 FROM credentials c WHERE c.employee_id=e.id) AS has_credentials,
      EXISTS (SELECT 1 FROM invitations i WHERE i.employee_id=e.id AND i.expires_at>? AND i.consumed_at IS NULL) AS has_live_invitation
      ,r.employee_id AS roster_id,r.hold_reason AS roster_hold,r.email_approved AS roster_email_approved
      FROM employees e LEFT JOIN staff_onboarding_roster r ON r.employee_id=e.id AND r.org_id=e.org_id
      WHERE e.org_id=? ORDER BY e.id`,at,orgId),
    all<Unit>(db,"SELECT id,name,kind FROM units WHERE org_id=? ORDER BY id",orgId),
    all<{id:string;name:string;active:boolean;revision:number}>(db,"SELECT id,name,active,revision FROM staff_custom_roles WHERE org_id=? ORDER BY id",orgId),
  ]);
  const fromEmail = new Map<string,Employee>();
  const usernames = new Set(["super-admin", ...existing.map(item=>item.login_username?.toLowerCase()).filter((value): value is string => Boolean(value))]);
  for (const item of existing) {
    if (!item.email) continue;
    const key = item.email.trim().toLowerCase();
    if (fromEmail.has(key) && list.some(row=>row.email===key)) throw new Error("Multiple records use an imported work email. Review the matching identities first.");
    fromEmail.set(key,item);
  }
  const departments = [...new Set(list.flatMap(row=>row.department ? [row.department] : []))].sort().map(name=>{
    const match = units.filter(unit=>unit.kind==="Department" && normalize(department(unit.name) ?? "")===normalize(name));
    if (match.length > 1) throw new Error("Multiple departments match a supplied name. Resolve the department mapping first.");
    return {name, existingId:match[0]?.id ?? null};
  });
  const departmentById = new Map(units.filter(unit=>unit.kind==="Department").map(unit=>[unit.id,unit.name]));
  if (options.existingPreviewRoster) {
    if (!options.dedicatedAdmin || list.length !== 42 || archive.length || rolesToPause.length || unitsToReview.length)
      throw new Error("Existing Preview provisioning requires exactly 42 source rows, the dedicated administrator, and no cleanup edits.");
    const imported = existing.filter(item=>item.roster_id);
    if (imported.length !== 42 || imported.filter(item=>item.roster_hold).length !== 10 ||
      imported.some(item=>item.roster_hold ? item.roster_email_approved !== false : item.roster_email_approved !== true))
      throw new Error("The existing Preview roster or mailbox review counts differ from the approved 42/10 snapshot.");
    if (existing.some(item=>!item.roster_id && item.login_username !== "super-admin"))
      throw new Error("Finish reviewed Preview test-account cleanup before provisioning.");
    for (const source of list) {
      const current = fromEmail.get(source.email);
      if (!current || !current.roster_id || !current.login_username || current.role!=="employee" || current.status!=="Active" || current.employment_status==="Ended" ||
          current.name!==source.display_name || current.title!==(source.title ?? "") ||
          (current.department_id ? departmentById.get(current.department_id) : null)!==source.department)
        throw new Error("A source identity or organization assignment does not match the existing Preview roster.");
    }
  }
  const selected = list.map(row=>{
    const current = fromEmail.get(row.email) ?? null;
    const username = current?.login_username ?? (current?.email ?? chooseUsername(row.email,usernames));
    const hold = options.existingPreviewRoster ? current!.roster_hold : row.hold ?? (current && current.role!=="employee" && !current.has_credentials && !current.activated_at
      ? "Existing privileged sign-in requires individual owner review" : null);
    const blocked = current && (current.role !== "employee" || current.status !== "Active" || current.employment_status === "Ended");
    const mayIssue = (!hold || options.existingPreviewRoster === true) && !blocked && !current?.has_credentials && !current?.activated_at && !current?.has_live_invitation;
    return {
      ...row, hold, current, username, mayIssue: Boolean(mayIssue),
      department: row.department ?? (current?.department_id ? departmentById.get(current.department_id) ?? null : null),
      importedDepartment: row.department, designation: row.title ?? (current?.title || null), role: current?.role ?? "employee",
      activationStatus: current?.status === "Suspended" || current?.employment_status === "Ended" ? "Existing account inactive"
        : current?.activated_at || current?.has_credentials ? "Existing credentials retained"
          : current?.has_live_invitation ? "Existing activation invitation retained"
            : blocked ? "Protected account retained" : mayIssue ? (hold ? "Password to be issued; mailbox review remains" : "Permanent password to be issued") : "Mailbox review required",
    };
  });
  const selectedIds = new Set(selected.map(row=>row.current?.id).filter(Boolean));
  const links = archive.length ? await references(db,"employees") : [];
  const cleanup: (ReviewedEmployee & { dependencies: string[]; eligible: boolean })[] = [];
  for (const reviewed of archive) {
    const employee = existing.find(candidate=>candidate.id===reviewed.id);
    if (!employee || employee.employee_no !== reviewed.employee_no || employee.name !== reviewed.name || selectedIds.has(reviewed.id) || employee.role === "super_admin") {
      throw new Error("A reviewed cleanup identity changed or is protected. Refresh the inventory.");
    }
    const dependencies = employee.status === "Suspended" ? [] : await businessLinks(db,links,reviewed.id);
    if (employee.status !== "Suspended") {
      if (await one(db,"SELECT 1 FROM employees WHERE org_id=? AND manager_id=? AND status='Active' AND employment_status<>'Ended' LIMIT 1",orgId,employee.id)) {
        dependencies.push("Active reporting relationship");
      }
      if (await one(db,"SELECT 1 FROM staff_feature_permissions WHERE org_id=? AND principal_type='employee' AND principal_id=? LIMIT 1",orgId,employee.id)) {
        dependencies.push("Employee-specific permission");
      }
    }
    cleanup.push({ ...reviewed, dependencies, eligible: employee.status !== "Suspended" && !dependencies.length });
  }
  const cleanupRoles: (ReviewedRecord & { revision: number; active: boolean; assigned: boolean; eligible: boolean })[] = [];
  for (const reviewed of rolesToPause) {
    const role = roles.find(row=>row.id===reviewed.id && row.name===reviewed.name);
    if (!role) throw new Error("A reviewed custom role changed. Refresh the inventory.");
    const assigned = Boolean(await one(db,"SELECT 1 FROM staff_custom_role_members WHERE role_id=? AND org_id=? LIMIT 1",role.id,orgId));
    cleanupRoles.push({...reviewed,revision:role.revision,active:role.active,assigned,eligible:role.active&&!assigned});
  }
  const complianceEvidence: (ReviewedRecord & { kind: string; dependencies: string[]; classification: string })[] = [];
  const unitLinks = unitsToReview.length ? await references(db,"units") : [];
  for (const reviewed of unitsToReview) {
    const unit = units.find(row=>row.id===reviewed.id && row.name===reviewed.name);
    if (!unit) throw new Error("A reviewed organization unit changed. Refresh the inventory.");
    const dependencies = await businessLinks(db,unitLinks,unit.id);
    if (await one(db,"SELECT 1 FROM employees WHERE org_id=? AND (department_id=? OR division_id=? OR office_id=?) LIMIT 1",orgId,unit.id,unit.id,unit.id)) {
      dependencies.push("Employee organization assignment");
    }
    if (await one(db,"SELECT 1 FROM staff_feature_permissions WHERE org_id=? AND principal_type IN ('department','division') AND principal_id=? LIMIT 1",orgId,unit.id)) {
      dependencies.push("staff_feature_permissions");
    }
    complianceEvidence.push({...reviewed,kind:unit.kind,dependencies,classification:departments.some(row=>row.existingId===unit.id)?"Used by roster":
      dependencies.length?"Referenced or unverified; retained":"Retained for separate unit review"});
  }
  const admin = options.dedicatedAdmin ? existing.find(row=>row.login_username?.toLowerCase()==="super-admin") : null;
  if (admin && (admin.role!=="super_admin" || admin.status!=="Active" || admin.employment_status==="Ended")) {
    throw new Error("The dedicated Super Admin username is already occupied by a different or inactive account.");
  }
  const approvalMaterial = {
    orgId, rows: selected, departments, cleanup, cleanupRoles, complianceEvidence, existingPreviewRoster: options.existingPreviewRoster === true, dedicatedAdmin: options.dedicatedAdmin ? admin?.id ?? "create" : "omitted",
  };
  return {
    fingerprint: digest(JSON.stringify(approvalMaterial)), selected, departments, cleanup, cleanupRoles, unitReview:complianceEvidence,
    admin: options.dedicatedAdmin ? admin ?? "create" as const : null,
    inventory: {
      unmatchedEmployees: existing.filter(row=>!selectedIds.has(row.id)).map(({id,employee_no,name,role,status})=>({
        id,employee_no,name,role,status,classification:role==="super_admin"?"Protected":cleanup.some(row=>row.id===id)?"Explicitly reviewed":"Unclassified; no work email match",
      })),
      unmatchedUnits: units.filter(unit=>!departments.some(row=>row.existingId===unit.id)).map(unit=>({
        ...unit,classification:complianceEvidence.find(row=>row.id===unit.id)?.classification ?? "Unclassified; not listed as a roster department",
      })),
      customRoles: roles.map(role=>({...role,classification:cleanupRoles.some(row=>row.id===role.id)?"Explicitly reviewed":"Unclassified; spreadsheet job titles do not authorize system roles"})),
    },
    totals: { employees: selected.length, departments: departments.length, designations: new Set(selected.flatMap(row=>row.designation?[row.designation]:[])).size,
      systemRoles: new Set([...selected.map(row=>row.role), ...(options.dedicatedAdmin?["super_admin"]:[])]).size },
  };
}

export async function applyEmployeeRoster(db: Db, source: unknown, fingerprint: string, options: Options,
  writeCredentialReport: (report: { totals: Awaited<ReturnType<typeof planEmployeeRoster>>["totals"]; accounts: Enrollment[] }) => Promise<void>) {
  return db.transaction(async tx=>{
    const at = (options.at ?? new Date()).toISOString();
    await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",orgId);
    const reviewed = readRoster(source);
    await all(tx,`SELECT id FROM employees WHERE org_id=? AND (
      lower(email) IN (SELECT jsonb_array_elements_text(?::jsonb))
      OR id IN (SELECT jsonb_array_elements_text(?::jsonb))
      OR login_username='super-admin') ORDER BY id FOR UPDATE`,orgId,
      JSON.stringify(reviewed.list.map(row=>row.email)),JSON.stringify(reviewed.archive.map(row=>row.id)));
    await all(tx,`SELECT id FROM staff_custom_roles WHERE org_id=?
      AND id IN (SELECT jsonb_array_elements_text(?::jsonb)) ORDER BY id FOR UPDATE`,orgId,JSON.stringify(reviewed.rolesToPause.map(row=>row.id)));
    const plan = await planEmployeeRoster(tx,source,{...options,at:new Date(at)});
    if (!/^[a-f0-9]{64}$/.test(fingerprint) || plan.fingerprint!==fingerprint) throw new Error("The reviewed roster snapshot changed. Generate a new dry-run plan.");
    const accounts: Enrollment[] = [];
    const audit = async (action: string, entity: string, target: string) => {
      await run(tx,"INSERT INTO audit(id,org_id,actor_id,action,entity,target_id) VALUES(?,?,NULL,?,?,?)",randomUUID(),orgId,action,entity,target);
    };
    const departmentIds = new Map<string,string>();
    for (const department of plan.departments) {
      const id = department.existingId ?? randomUUID();
      if (!department.existingId) {
        await run(tx,"INSERT INTO units(id,org_id,kind,name) VALUES(?,?,'Department',?)",id,orgId,department.name);
        await audit("Roster department created","unit",id);
      }
      departmentIds.set(department.name,id);
    }
    const issuePermanentPassword = async (employeeId: string) => {
      const initialPassword = "Wk-" + randomBytes(24).toString("base64url");
      const hash = await passwordHash(initialPassword);
      const inserted = await run(tx,"INSERT INTO credentials(employee_id,password_hash,updated_at) VALUES(?,?,?) ON CONFLICT(employee_id) DO NOTHING",employeeId,hash,at);
      if (inserted.count !== 1) throw new Error("A credential appeared during roster provisioning. Refresh the import plan.");
      await audit("Permanent employee password provisioned","employee",employeeId);
      return {initialPassword,activationStatus:"Active — permanent password provisioned"};
    };
    for (const row of plan.selected) {
      const target = row.current?.id ?? randomUUID();
      const dept = row.importedDepartment ? departmentIds.get(row.importedDepartment) ?? null : row.current?.department_id ?? null;
      if (!row.current) {
        await run(tx,`INSERT INTO employees(id,org_id,employee_no,name,email,login_username,role,title,department_id,country,jurisdiction,time_zone,expected_hours)
          VALUES(?,?,?,?,?,?,'employee',?,?,'ZZ','','UTC',0)`,target,orgId,"WK-I-"+digest(row.email).slice(0,14),row.display_name,row.email,row.username,row.title ?? "",dept);
        await audit("Employee created from reviewed roster","employee",target);
      } else if (row.current.role !== "super_admin" && row.current.role !== "guest"
        && (row.current.name!==row.display_name || row.current.title!==(row.designation ?? "") || row.current.department_id!==dept)) {
        await run(tx,"UPDATE employees SET name=?, title=?, department_id=? WHERE id=? AND org_id=?",row.display_name,row.designation ?? "",dept,target,orgId);
        await audit("Existing employee roster profile synchronized","employee",target);
      }
      if (!options.existingPreviewRoster && row.current?.role !== "super_admin" && row.current?.role !== "guest") {
        await run(tx,`INSERT INTO staff_onboarding_roster(employee_id,org_id,email_approved,approved_email,hold_reason) VALUES(?,?,?,?,?)
          ON CONFLICT(employee_id) DO UPDATE SET email_approved=EXCLUDED.email_approved,approved_email=EXCLUDED.approved_email,hold_reason=EXCLUDED.hold_reason
          WHERE staff_onboarding_roster.org_id=EXCLUDED.org_id`,target,orgId,!row.hold,row.hold?null:row.email,row.hold);
      }
      accounts.push({row:row.row,name:row.display_name,email:row.current?.email ?? row.email,username:row.username,
        department:row.department,designation:row.designation,role:row.role,hold:row.hold,activationStatus:row.activationStatus,
        ...(row.mayIssue ? await issuePermanentPassword(target) : {}),
        ...(row.mayIssue && row.hold ? {activationStatus:"Permanent password provisioned; mailbox review required"} : {})});
    }
    for (const candidate of plan.cleanup) {
      if (!candidate.eligible) continue;
      await run(tx,"UPDATE employees SET status='Suspended' WHERE org_id=? AND id=?",orgId,candidate.id);
      await run(tx,"UPDATE sessions SET ended_at=? WHERE employee_id=? AND ended_at IS NULL",at,candidate.id);
      await run(tx,"UPDATE invitations SET consumed_at=? WHERE employee_id=? AND consumed_at IS NULL",at,candidate.id);
      await run(tx,"UPDATE credentials SET temporary_password_expires_at=? WHERE employee_id=? AND temporary_password_expires_at>?",at,candidate.id,at);
      await audit("Reviewed demo employee archived with records retained","employee",candidate.id);
    }
    for (const candidate of plan.cleanupRoles) {
      if (!candidate.eligible) continue;
      const changed = await run(tx,`UPDATE staff_custom_roles r SET active=false,revision=revision+1
        WHERE r.id=? AND r.org_id=? AND r.revision=? AND r.active
          AND NOT EXISTS (SELECT 1 FROM staff_custom_role_members m WHERE m.org_id=r.org_id AND m.role_id=r.id)`,
        candidate.id,orgId,candidate.revision);
      if (changed.count!==1) throw new Error("Custom role assignments changed. Refresh the reviewed cleanup plan.");
      await audit("Reviewed unused demo role paused with history retained","custom role",candidate.id);
    }
    if (plan.admin === "create") {
      const target = randomUUID();
      await run(tx,`INSERT INTO employees(id,org_id,employee_no,name,login_username,role,title,country,jurisdiction,time_zone,expected_hours)
        VALUES(?,?,?,'Walshken Super Admin','super-admin','super_admin','Workspace administrator','ZZ','','UTC',0)`,target,orgId,"WK-ONBOARDING-ADMIN");
      await audit("Dedicated Super Admin created with optional login MFA","employee",target);
      accounts.push({row:null,name:"Walshken Super Admin",email:null,username:"super-admin",department:null,designation:"Workspace administrator",
        role:"super_admin",hold:null,...await issuePermanentPassword(target)});
    } else if (plan.admin) {
      accounts.push({row:null,name:plan.admin.name,email:plan.admin.email,username:"super-admin",department:null,designation:plan.admin.title || null,
        role:"super_admin",hold:null,activationStatus:plan.admin.has_credentials ? "Existing credentials retained" : "Existing Super Admin account requires secure credential review"});
    }
    await writeCredentialReport({totals:plan.totals,accounts});
    return { ...plan.totals, createdEmployees:plan.selected.filter(row=>!row.current).length,
      reusedEmployees:plan.selected.filter(row=>row.current).length,
      archivedEmployees:plan.cleanup.filter(row=>row.eligible).length, pausedCustomRoles:plan.cleanupRoles.filter(row=>row.eligible).length };
  });
}
