"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Icon } from "./brand";
import { api, dateText, Status } from "./ui";
import styles from "./communication-management.module.css";

export const communicationManagementDialogClass = styles.dialog;

type Access = {
  directory: boolean;
  metadata: boolean;
  reports: boolean;
  content: boolean;
  employeeVisibility: boolean;
  teamVisibility: boolean;
  policy: boolean;
};
type DirectoryEmployee = {
  id: string;
  name: string;
  title: string | null;
  status: string;
  department: string | null;
  departments: string | null;
  hidden: boolean;
  department_hidden: boolean;
  team_hidden?: boolean;
  last_activity: string | null;
  can_edit: boolean;
};
type Conversation = {
  id: string;
  title: string;
  kind: string;
  status: string;
  last_activity: string | null;
  participants: string | null;
  participant_count?: number;
  departments?: string|null;
  cross_department_managed?: boolean;
  can_read: boolean;
};
type Activity = {
  id: string;
  name: string;
  department: string | null;
  conversations: number;
  messages: number;
  last_activity: string | null;
};
type DirectoryScope = { id: string; name: string; hidden: boolean; can_edit: boolean };
type Department = DirectoryScope & { support: boolean };
type ResultPage = { total: number; page: number; pageSize: number };
type Oversight = ResultPage & {
  access: Access;
  directory?: DirectoryEmployee[];
  conversations?: Conversation[];
  activity?: Activity[];
  departments: Department[];
  teams: DirectoryScope[];
  globalCommunication?: boolean|null;
};
type Review = ResultPage & {
  title: string;
  rows: { id: string; name: string; body: string; created_at: string }[];
};
type Section = "directory" | "conversations" | "activity" | "visibility" | "content";
type Filters = { query: string; department: string; team: string };
type Request = { section: Section; page: number; filters: Filters; revision: number };
type ReviewTarget = Pick<Conversation, "id" | "title">;
type VisibilityKind = "employee" | "department" | "team";

const sections: { id: Section; label: string; icon: string; allowed: (access: Access) => boolean }[] = [
  { id: "directory", label: "Employees", icon: "users", allowed: access => access.directory || access.employeeVisibility },
  { id: "conversations", label: "Conversations", icon: "message", allowed: access => access.metadata },
  { id: "activity", label: "Activity", icon: "chart", allowed: access => access.reports },
  { id: "visibility", label: "Visibility settings", icon: "settings", allowed: access => access.teamVisibility || access.policy },
  { id: "content", label: "Review by link", icon: "lock", allowed: access => access.content },
];
const resultTitles = { directory: "Employee directory", conversations: "Conversation records", activity: "Employee activity" } as const;
const emptyFilters = { query: "", department: "", team: "" };
const defaultRequest: Request = { section: "directory", page: 1, filters: emptyFilters, revision: 0 };
const number = new Intl.NumberFormat("en");
const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

function PageControls({ data, busy, onPage }: { data: ResultPage; busy: boolean; onPage: (page: number) => void }) {
  const pages = data.pageSize > 0 ? Math.min(500, Math.max(1, Math.ceil(data.total / data.pageSize))) : 1;
  if (pages === 1 && data.page === 1) return null;
  return <nav className={styles.pages} aria-label="Results pages">
    <button className="btn btn-outline btn-small" type="button" disabled={busy || data.page <= 1} onClick={() => onPage(data.page - 1)}>
      <Icon name="previous" size={15} /> Previous
    </button>
    <span aria-live="polite">{data.page > pages ? `Page ${data.page}` : `Page ${data.page} of ${pages}`}</span>
    <button className="btn btn-outline btn-small" type="button" disabled={busy || data.page >= pages} onClick={() => onPage(data.page + 1)}>
      Next <Icon name="next" size={15} />
    </button>
  </nav>;
}

type Column<Row> = { label: string; render: (row: Row) => ReactNode };

function ManagementTable<Row extends { id: string }>({ label, rows, columns, empty }: {
  label: string;
  rows: Row[];
  columns: Column<Row>[];
  empty: string;
}) {
  if (!rows.length) return <p className={styles.empty}>{empty}</p>;
  return <div className={styles.tableWrap}>
    <table className={styles.table} aria-label={label} role="table">
      <thead role="rowgroup"><tr role="row">{columns.map(column => <th key={column.label} scope="col" role="columnheader">{column.label}</th>)}</tr></thead>
      <tbody role="rowgroup">{rows.map(row => <tr key={row.id} role="row">
        {columns.map((column, index) => index === 0
          ? <th key={column.label} scope="row" role="rowheader">{column.render(row)}</th>
          : <td key={column.label} role="cell"><span className={styles.cellLabel} aria-hidden="true">{column.label}</span><span>{column.render(row)}</span></td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function LastActivity({ raw, timeZone }: { raw: string | null; timeZone: string }) {
  return raw ? <time dateTime={raw}>{dateText(raw, true, timeZone)}</time> : <span className={styles.muted}>—</span>;
}

function DirectoryStatus({ employee }: { employee: DirectoryEmployee }) {
  const reasons = [
    employee.hidden && "Hidden directly",
    employee.department_hidden && "Hidden by department",
    employee.team_hidden && "Hidden by team",
  ].filter(Boolean);
  return reasons.length
    ? <div className={styles.tags}>{reasons.map(reason => <Status key={String(reason)}>{reason}</Status>)}</div>
    : <Status>Visible</Status>;
}

function VisibilityButton({ kind, scope, busy, onChange }: {
  kind: VisibilityKind;
  scope: Pick<DirectoryScope, "id" | "name" | "hidden">;
  busy: boolean;
  onChange: (kind: VisibilityKind, scope: Pick<DirectoryScope, "id" | "name" | "hidden">) => void;
}) {
  const action = scope.hidden ? "Restore" : "Hide";
  return <button
    className="btn btn-outline btn-small"
    type="button"
    aria-label={`${action} ${kind} ${scope.name}`}
    disabled={busy}
    onClick={() => onChange(kind, scope)}
  >{action} {kind}</button>;
}

function ReviewContent({ target, timeZone, onClose }: { target?: ReviewTarget; timeZone: string; onClose?: () => void }) {
  const [conversation, setConversation] = useState("");
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const auditNote = useId();

  useEffect(() => { heading.current?.focus(); }, [result?.title, result?.page]);

  function conversationId() {
    if (target) return target.id;
    const input = conversation.trim();
    try { return new URL(input, window.location.origin).searchParams.get("conversation") ?? input; }
    catch { return input; }
  }

  async function openContent(page: number) {
    if (busy) return;
    const id = conversationId();
    if (reason.trim().length < 8) {
      setError("Enter an access reason of at least eight characters.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await api("messages/oversight-content", { conversation: id, reason: reason.trim(), page }) as Review;
      setResult(response);
    } catch (failure) {
      setResult(null);
      setError(errorMessage(failure, "Unable to review message content."));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void openContent(1);
  }

  return <section className={styles.review} aria-label="Message content review" aria-busy={busy}>
    <div className={styles.reviewHeading}>
      <h3 ref={heading} tabIndex={-1}>{result?.title || target?.title || "Review messages"}</h3>
      {onClose
        ? <button type="button" className="btn btn-outline btn-small" onClick={onClose}>Back to conversations</button>
        : result && <button type="button" className="btn btn-outline btn-small" onClick={() => {
          setResult(null);
          setConversation("");
          setReason("");
        }} disabled={busy}>Start a new review</button>}
    </div>
    <p className={styles.notice} id={auditNote}><Icon name="shield" size={17} /> Message content access is recorded in the audit log with your reason.</p>
    {!result && <form className={styles.reviewForm} onSubmit={submit}>
      {!target && <label>Conversation ID or Messages link<input type="text" required value={conversation} maxLength={350} spellCheck={false} onChange={event => setConversation(event.target.value)} disabled={busy} /></label>}
      <label>Reason for access
        <textarea required minLength={8} maxLength={500} rows={3} value={reason} onChange={event => setReason(event.target.value)} aria-describedby={auditNote} disabled={busy} />
      </label>
      <button className="btn btn-blue btn-small" disabled={busy || !target && !conversation.trim()}>
        <Icon name="lock" size={16} /> {busy ? "Opening…" : "View message content"}
      </button>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {result && <>
      {result.rows.length ? <ol className={styles.messageList} aria-label="Message content" aria-busy={busy}>
        {result.rows.map(row => <li key={row.id}>
          <div><strong>{row.name}</strong> <time dateTime={row.created_at}>{dateText(row.created_at, true, timeZone)}</time></div>
          <p>{row.body || "No message text"}</p>
        </li>)}
      </ol> : <p className={styles.empty}>No message content to review.</p>}
      <PageControls data={result} busy={busy} onPage={page => void openContent(page)} />
    </>}
    {busy && <p className="sr-only" role="status">Loading message content…</p>}
  </section>;
}

type CrossMember={id:string;name:string;department_id:string|null;department:string|null;status:string;employment_status:string};
type CrossGroup={id:string;title:string;status:string;members:CrossMember[]};
type CrossGroups={groups:CrossGroup[];candidates:CrossMember[]};

function CrossDepartmentGroups({onChanged,disabled}:{onChanged:()=>void;disabled:boolean}){
  const [data,setData]=useState<CrossGroups|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [error,setError]=useState(""),[notice,setNotice]=useState(""),[editing,setEditing]=useState<string|null>(null);
  const [name,setName]=useState(""),[members,setMembers]=useState<string[]>([]),[query,setQuery]=useState(""),[department,setDepartment]=useState("");
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let current=true;setLoading(true);
    api("messages/communication-groups",{operation:"list"}).then((result:CrossGroups)=>{
      if(current){setData(result);setError("");}
    }).catch((failure:unknown)=>{if(current)setError(errorMessage(failure,"Unable to load groups."));})
      .finally(()=>{if(current)setLoading(false);});
    return()=>{current=false;};
  },[revision]);
  function edit(group?:CrossGroup){
    setEditing(group?.id??"");setName(group?.title??"");setMembers(group?.members.map(member=>member.id)??[]);
    setQuery("");setDepartment("");setError("");setNotice("");
  }
  async function change(payload:Record<string,unknown>,success:string){
    if(busy||loading||disabled)return;
    setBusy(true);setError("");setNotice("");
    try{
      await api("messages/communication-groups",payload);
      setEditing(null);setNotice(success);setRevision(v=>v+1);onChanged();
    }catch(failure){setError(errorMessage(failure,"Unable to save the group."));}
    finally{setBusy(false);}
  }
  const candidates=data?.candidates??[];
  const departments=[...new Map(candidates.filter(p=>p.department_id).map(p=>[p.department_id!,p.department??"Department"])).entries()].sort((a,b)=>a[1].localeCompare(b[1]));
  const selectedCandidates=candidates.filter(p=>members.includes(p.id));
  const selectedDepartments=new Set(selectedCandidates.map(p=>p.department_id).filter(Boolean));
  const unavailable=members.filter(id=>!candidates.some(p=>p.id===id));
  const visible=candidates.filter(p=>(!department||p.department_id===department)&&(!query||[p.name,p.department].join(" ").toLowerCase().includes(query.toLowerCase())));
  const blocked=busy||loading||disabled;
  return <div className={styles.settingsGroup}>
    <div className={styles.resultHeading}><h3>Cross-Department Communication Groups</h3><button type="button" className="btn btn-blue btn-small" disabled={blocked} onClick={()=>edit()}>Create group</button></div>
    <p className={styles.notice}>Only selected members can open these chats. Deactivating a group preserves its message history and revokes group access.</p>
    {error&&<p className="form-error" role="alert">{error} <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>setRevision(v=>v+1)}>Retry list</button></p>}
    {notice&&<p className="form-success" role="status">{notice}</p>}
    {loading&&!data&&<p>Loading communication groups…</p>}
    {data&&<ManagementTable label="Cross-department groups" rows={data.groups} empty="No managed communication groups yet." columns={[
      {label:"Group",render:row=>row.title},
      {label:"Members and departments",render:row=><div>{row.members.map(p=><div key={p.id}>{p.name} · {p.department??"Unassigned"}</div>)}</div>},
      {label:"Status",render:row=><Status>{row.status==="Active"?"Active":"Inactive"}</Status>},
      {label:"Actions",render:row=><div className={styles.filterActions}><button type="button" className="btn btn-outline btn-small" disabled={blocked} onClick={()=>edit(row)}>Edit</button>
        <button type="button" className="btn btn-outline btn-small" disabled={blocked} onClick={()=>{if(row.status!=="Active"||window.confirm("Deactivate this group? Member access ends; messages are retained."))void change({operation:row.status==="Active"?"deactivate":"activate",group:row.id},row.status==="Active"?"Group deactivated.":"Group activated.");}}>{row.status==="Active"?"Deactivate":"Activate"}</button></div>},
    ]}/>}
    {editing!==null&&<form className={styles.groupEditor} onSubmit={event=>{
      event.preventDefault();void change({operation:"save",group:editing,name:name.trim(),members},"Communication group saved.");
    }}>
      <h4>{editing?"Edit communication group":"New communication group"}</h4>
      <label className={styles.filterField}>Group name<input required maxLength={100} value={name} onChange={event=>setName(event.target.value)} disabled={blocked}/></label>
      <div className={styles.groupFilters}>
        <label className={styles.filterField}>Search employees<input type="search" value={query} onChange={event=>setQuery(event.target.value)}/></label>
        <label className={styles.filterField}>Department<select value={department} onChange={event=>setDepartment(event.target.value)}><option value="">All departments</option>{departments.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      </div>
      <p role="status">{members.length} selected · {selectedDepartments.size} departments. Select at least two employees from two departments.</p>
      {unavailable.length>0&&<p className="form-note">Some saved members are no longer eligible. <button type="button" className="btn btn-outline btn-small" onClick={()=>setMembers(current=>current.filter(id=>!unavailable.includes(id)))}>Remove unavailable members</button></p>}
      <div className={styles.memberPicker}>{visible.map(p=><label key={p.id}><input type="checkbox" checked={members.includes(p.id)} disabled={blocked} onChange={event=>setMembers(current=>event.target.checked?[...new Set([...current,p.id])]:current.filter(id=>id!==p.id))}/><span>{p.name}<small>{p.department??"Unassigned"}</small></span></label>)}{!visible.length&&<p>No eligible employees match the filter.</p>}</div>
      <div className={styles.filterActions}><button className="btn btn-blue btn-small" type="submit" disabled={blocked||members.length<2||members.length>100||selectedDepartments.size<2||unavailable.length>0||!name.trim()}>Save group</button><button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>setEditing(null)}>Cancel</button></div>
    </form>}
  </div>;
}

export function CommunicationManagement({ timeZone, onVisibilityChange }: { timeZone: string; onVisibilityChange?: () => void }) {
  const [request, setRequest] = useState<Request>(defaultRequest);
  const [draft, setDraft] = useState<Filters>(emptyFilters);
  const [response, setResponse] = useState<{ request: Request; data: Oversight } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const [review, setReview] = useState<ReviewTarget | null>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const focusResults = useRef(false);
  const reviewTriggerPrefix = useId();
  const filterPrefix = useId();
  const { section, filters } = request;
  const access = response?.data.access;
  const available = access ? sections.filter(item => item.allowed(access)) : [];
  const data = response?.request.section === section && response.request.filters === filters
    ? response.data : null;
  const waiting = section !== "content" && (loading || !loadError && response?.request !== request);
  const busy = saving || waiting;
  const filtersSet = Object.values(draft).some(Boolean) || Object.values(filters).some(Boolean);
  const resultTitle = section === "visibility" || section === "content" ? null : resultTitles[section];
  const resultCount = data && resultTitle ? `${number.format(data.total)} ${data.total === 1 ? "result" : "results"}` : "";

  useEffect(() => {
    if (request.section === "content") return;
    let active = true;
    setLoading(true);
    setLoadError("");
    const serverSection = request.section;
    api("messages/oversight", { section: serverSection, ...request.filters, page: request.page })
      .then((result: Oversight) => {
        if (!active) return;
        setResponse({ request, data: result });
        const allowed = sections.filter(item => item.allowed(result.access));
        if (allowed.length && !allowed.some(item => item.id === request.section)) {
          setDraft(emptyFilters);
          setRequest({ ...defaultRequest, section: allowed[0].id });
        }
      })
      .catch((failure: unknown) => { if (active) setLoadError(errorMessage(failure, "Unable to load communication management.")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [request]);
  useEffect(() => {
    if (!focusResults.current || waiting) return;
    focusResults.current = false;
    if (!loadError) resultsHeading.current?.focus();
  }, [waiting, loadError]);

  function navigate(next: Section) {
    setReview(null);
    if (section === next) return;
    setFeedback(null);
    setDraft(emptyFilters);
    setRequest({ ...defaultRequest, section: next });
  }

  function closeReview() {
    const trigger = review && `${reviewTriggerPrefix}-${review.id}`;
    setReview(null);
    if (trigger) requestAnimationFrame(() => document.getElementById(trigger)?.focus());
  }

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    setRequest(previous => ({ ...previous, filters: { ...draft, query: draft.query.trim() }, page: 1 }));
  }

  function clearFilters() {
    setDraft(emptyFilters);
    setFeedback(null);
    setRequest(previous => ({ ...previous, filters: emptyFilters, page: 1 }));
  }

  function showPage(page: number) {
    focusResults.current = true;
    setRequest(previous => ({ ...previous, page }));
  }

  function reload() {
    setRequest(previous => ({ ...previous, revision: previous.revision + 1 }));
  }

  async function save(path: string, payload: Record<string, unknown>, message: string, refreshDirectory: boolean) {
    if (busy) return;
    setSaving(true);
    setFeedback(null);
    try {
      await api(path, payload);
      setFeedback({ text: message, error: false });
      reload();
      if (refreshDirectory) onVisibilityChange?.();
    } catch (failure) {
      setFeedback({ text: errorMessage(failure, "Unable to save communication settings."), error: true });
    } finally {
      setSaving(false);
    }
  }

  function changeVisibility(kind: VisibilityKind, scope: Pick<DirectoryScope, "id" | "name" | "hidden">) {
    void save("messages/directory-visibility", { kind, target: scope.id, hidden: !scope.hidden },
      scope.hidden ? `Directory visibility setting restored for ${scope.name}.` : `${scope.name} was hidden from the directory.`, true);
  }

  const directoryColumns: Column<DirectoryEmployee>[] = [
    { label: "Employee", render: row => <>{row.name}{row.title && <small>{row.title}</small>}</> },
    { label: "Departments", render: row => row.departments || row.department || "Unassigned" },
    { label: "Status", render: row => <Status>{row.status}</Status> },
    { label: "Directory visibility", render: row => <DirectoryStatus employee={row} /> },
  ];
  if (access?.reports) directoryColumns.push({
    label: "Last activity", render: row => <LastActivity raw={row.last_activity} timeZone={timeZone} />,
  });
  if (access?.employeeVisibility) directoryColumns.push({
    label: "Actions", render: row => row.can_edit && <VisibilityButton kind="employee" scope={row} busy={busy} onChange={changeVisibility} />,
  });

  const conversationColumns: Column<Conversation>[] = [
    { label: "Conversation", render: row => <>{row.title}<small>{row.cross_department_managed ? "Cross-department group" : row.kind === "Direct" ? "Direct message" : row.kind}</small></> },
    { label: "Participants", render: row => row.participants || (row.participant_count == null ? "—" : number.format(row.participant_count)) },
    { label: "Departments", render: row => row.departments || "Unassigned" },
    { label: "Status", render: row => <Status>{row.status}</Status> },
    { label: "Last activity", render: row => <LastActivity raw={row.last_activity} timeZone={timeZone} /> },
  ];
  if (access?.content) conversationColumns.push({
    label: "Message content", render: row => row.can_read
      ? <button className="btn btn-outline btn-small" type="button" id={`${reviewTriggerPrefix}-${row.id}`} disabled={busy}
        aria-label={`Review messages in ${row.title}`} onClick={() => setReview(row)}><Icon name="lock" size={15} /> Review messages</button>
      : <span className={styles.muted}>Restricted</span>,
  });

  const activityColumns: Column<Activity>[] = [
    { label: "Employee", render: row => row.name },
    { label: "Departments", render: row => row.department || "Unassigned" },
    { label: "Active conversations", render: row => number.format(row.conversations) },
    { label: "Messages retained", render: row => number.format(row.messages) },
    { label: "Last activity", render: row => <LastActivity raw={row.last_activity} timeZone={timeZone} /> },
  ];
  const departmentColumns: Column<Department>[] = [
    { label: "Department", render: row => row.name },
    { label: "Directory visibility", render: row => <Status>{row.hidden ? "Hidden" : "Visible"}</Status> },
  ];
  if (access?.teamVisibility) departmentColumns.push({
    label: "Actions", render: row => row.can_edit && <VisibilityButton kind="department" scope={row} busy={busy} onChange={changeVisibility} />,
  });
  if (access?.policy) departmentColumns.push({
    label: "Organization-wide Support messaging",
    render: row => <div className={styles.supportControl}>
      <Status>{row.support ? "Enabled" : "Disabled"}</Status>
      <button className="btn btn-outline btn-small" type="button" disabled={busy}
        aria-label={`${row.support ? "Disable" : "Enable"} Support messaging for ${row.name}`}
        onClick={() => void save("messages/communication-support", { department: row.id, enabled: !row.support },
          `Support messaging ${row.support ? "disabled" : "enabled"} for ${row.name}.`, true)}
      >{row.support ? "Disable" : "Enable"}</button>
    </div>,
  });
  const teamColumns: Column<DirectoryScope>[] = [
    { label: "Team", render: row => row.name },
    { label: "Directory visibility", render: row => <Status>{row.hidden ? "Hidden" : "Visible"}</Status> },
    { label: "Actions", render: row => row.can_edit && <VisibilityButton kind="team" scope={row} busy={busy} onChange={changeVisibility} /> },
  ];

  return <section className={styles.management} aria-label="Communication oversight">
    {available.length > 0 && <nav className={styles.tabs} aria-label="Communication management sections">
      {available.map(item => <button key={item.id} type="button" aria-pressed={section === item.id} disabled={saving} onClick={() => navigate(item.id)}>
        <Icon name={item.icon} size={17} /> {item.label}
      </button>)}
    </nav>}
    {section === "content" && access?.content
      ? <ReviewContent timeZone={timeZone} />
      : review && access?.content
        ? <ReviewContent key={review.id} target={review} timeZone={timeZone} onClose={closeReview} />
        : <>
          {available.some(item => item.id === section) && section !== "visibility" && <form className={styles.filters} onSubmit={filter}>
            <div className={styles.filterField}>
              <label htmlFor={`${filterPrefix}-query`}>{section === "conversations" ? "Conversation or participant" : "Employee name"}</label>
              <input id={`${filterPrefix}-query`} type="search" value={draft.query} maxLength={100} onChange={event => setDraft(previous => ({ ...previous, query: event.target.value }))} />
            </div>
            <div className={styles.filterField}>
              <label htmlFor={`${filterPrefix}-department`}>Department</label>
              <select id={`${filterPrefix}-department`} value={draft.department} onChange={event => setDraft(previous => ({ ...previous, department: event.target.value }))}>
                <option value="">All departments</option>
                {response?.data.departments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}
              </select>
            </div>
            <div className={styles.filterField}>
              <label htmlFor={`${filterPrefix}-team`}>Team</label>
              <select id={`${filterPrefix}-team`} value={draft.team} onChange={event => setDraft(previous => ({ ...previous, team: event.target.value }))}>
                <option value="">All teams</option>
                {response?.data.teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
              </select>
            </div>
            <div className={styles.filterActions}>
              <button type="submit" className="btn btn-blue btn-small" disabled={saving}><Icon name="search" size={16} /> Search</button>
              <button type="button" className="btn btn-outline btn-small" onClick={clearFilters} disabled={saving || !filtersSet}>Clear filters</button>
            </div>
          </form>}
          {feedback && <p className={feedback.error ? "form-error" : "form-success"} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
          {loadError && <div className={styles.loadError}>
            <p className="form-error" role="alert">{loadError}</p>
            <button className="btn btn-outline btn-small" type="button" onClick={reload}>Retry</button>
          </div>}
          <p className="sr-only" role="status">{waiting ? "Loading communication records…" : !loadError && resultCount}</p>
          {waiting && !data && <p className={styles.empty}>Loading communication records…</p>}
          {!waiting && !loadError && access && !available.length && <p className={styles.empty}>You do not have access to communication management.</p>}
          {data && !loadError && available.some(item => item.id === section) && <div className={styles.results} aria-busy={busy}>
            {resultTitle && <div className={styles.resultHeading}><h3 tabIndex={-1} ref={resultsHeading}>{resultTitle}</h3><span>{resultCount}</span></div>}
            {section === "directory" && <ManagementTable label="Employee communication directory" rows={data.directory ?? []} columns={directoryColumns} empty="No employees match your search." />}
            {section === "conversations" && <ManagementTable label="Conversation metadata" rows={data.conversations ?? []} columns={conversationColumns} empty="No conversations match your search." />}
            {section === "activity" && <ManagementTable label="Communication activity" rows={data.activity ?? []} columns={activityColumns} empty="No employee activity matches your search." />}
            {section === "visibility" && <>
              <p className={styles.notice}><Icon name="users" size={17} /> Directory visibility controls who appears in new-message searches. Message content requires separate permission.</p>
              {access?.policy&&<div className={styles.settingsGroup}>
                <h3>Global employee communication</h3>
                <label className={styles.globalToggle}><input type="checkbox" checked={data.globalCommunication===true} disabled={busy} onChange={event=>void save("messages/communication-global",{enabled:event.target.checked},event.target.checked?"Organization-wide communication enabled.":"Organization-wide communication restricted.",true)}/><span>Allow All Employees to Communicate With Each Other</span><Status>{data.globalCommunication===null||data.globalCommunication===undefined?"Not configured":data.globalCommunication?"ON":"OFF"}</Status></label>
                {data.globalCommunication==null&&<p className="form-note">Existing communication rules are still in effect. Choose ON or <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>void save("messages/communication-global",{enabled:false},"Organization-wide communication restricted.",true)}>Apply OFF</button> to set the new policy.</p>}
                <p className={styles.notice}>OFF restricts new cross-department direct contacts to managed group members and explicitly enabled Support departments. Hidden contacts and individual deny rules remain protected. Existing chat history is retained.</p>
              </div>}
              <div className={styles.settingsGroup}>
                <h3>Departments</h3>
                <ManagementTable label="Department settings" rows={data.departments} columns={departmentColumns} empty="No departments are available in your scope." />
              </div>
              {access?.teamVisibility && <div className={styles.settingsGroup}>
                <h3>Teams</h3>
                <ManagementTable label="Team settings" rows={data.teams} columns={teamColumns} empty="No teams are available in your scope." />
              </div>}
              {access?.policy&&<CrossDepartmentGroups disabled={busy} onChanged={()=>{onVisibilityChange?.();}}/>}
            </>}
            {section !== "visibility" && <PageControls data={data} busy={busy} onPage={showPage} />}
          </div>}
        </>}
  </section>;
}
