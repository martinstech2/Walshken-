"use client";
import {useEffect,useState,type FormEvent} from "react";
import "./staff-portal.css";
type Person={id:string;name:string;employee_no:string;role:string;status:string;it_granted:boolean};
type Directory={access:{owner:boolean;member:boolean};people:Person[];diagnostics:{active_accounts:number;active_sessions:number;audit_events:number}};
type Inspection={operator:{name:string};subject:{name:string;employeeNo:string;role:string;status:string;requiresEnrollment:boolean};navigation:{group:string;key:string;label:string;available:boolean}[];featureGates:{feature:string;actions:string[]}[];scopedActions:{action:string;available:boolean}[]};
async function request(data?:Record<string,unknown>){
 const response=await fetch("/api/workspace/it-support",data?{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}:{cache:"no-store"});
 const result=await response.json();if(!response.ok)throw new Error(result.error??"IT request failed.");return result;
}
export function ItSupportConsole({operator}:{operator:string}){
 const [directory,setDirectory]=useState<Directory|null>(null),[inspection,setInspection]=useState<Inspection|null>(null);
 const [error,setError]=useState(""),[status,setStatus]=useState(""),[busy,setBusy]=useState(false),[search,setSearch]=useState("");
 async function load(){try{setDirectory(await request());}catch(e){setError(e instanceof Error?e.message:"Unable to load.");}}
 useEffect(()=>{void load();},[]);
 async function submit(event:FormEvent<HTMLFormElement>,inspect:boolean){
  event.preventDefault();if(busy)return;const form=event.currentTarget,values=new FormData(form);setBusy(true);setError("");setStatus("");
  try{const result=await request(inspect?{action:"inspect",employee:values.get("employee"),reason:values.get("reason")}:{action:values.get("action"),employee:values.get("employee"),reason:values.get("reason"),password:values.get("password"),code:values.get("code"),confirmed:values.get("confirm")==="on"});
  if(inspect)setInspection(result);else{setStatus(result.message);await load();}}
  catch(e){setError(e instanceof Error?e.message:"Operation failed.");}finally{form.reset();setBusy(false);}
 }
 const people=directory?.people.filter(p=>[p.name,p.employee_no,p.role].some(x=>x.toLowerCase().includes(search.toLowerCase())))??[];
 return <main className="workspace-main" style={{maxWidth:1180,margin:"0 auto"}}>
 <div className="workspace-title"><div><h1>IT Super Admin</h1><p>Signed in as {operator}. Support inspections do not create employee sessions or notifications. Security audit history is retained.</p></div><a href="/staff" className="btn btn-outline">My workspace</a></div>
 {error&&<p role="alert" className="form-error">{error}</p>}{status&&<p role="status" className="form-success">{status}</p>}
 {directory&&<>
 <section className="staff-panel"><h2>System diagnostics</h2><dl><dt>Active accounts</dt><dd>{directory.diagnostics.active_accounts}</dd><dt>Active sessions</dt><dd>{directory.diagnostics.active_sessions}</dd><dt>Audit events, last 24 hours</dt><dd>{directory.diagnostics.audit_events}</dd></dl><button className="btn btn-outline btn-small" onClick={()=>void load()} disabled={busy}>Refresh</button></section>
 {directory.access.owner&&<section className="staff-panel"><h2>Owner-only role assignments</h2><p>Select a separate, MFA-enrolled Super Admin. Existing base roles are preserved.</p><form className="action-form" onSubmit={e=>void submit(e,false)}>
 <label>Administrator<select name="employee" required><option value="">Choose administrator</option>{directory.people.filter(p=>p.employee_no!=="WK-ADMIN-8D13CD95FE"&&(p.role==="super_admin"||p.it_granted)).map(p=><option key={p.id} value={p.id}>{p.name} · {p.employee_no} · {p.it_granted?"IT grant active":"No IT grant"}</option>)}</select></label>
 <label>Action<select name="action"><option value="grant">Grant IT Super Admin</option><option value="revoke">Revoke IT Super Admin</option></select></label>
 <label>Authorization reason<input name="reason" required minLength={12} maxLength={240}/></label><label>Owner password<input type="password" name="password" required autoComplete="current-password" maxLength={160}/></label>
 <label>Fresh MFA code<input name="code" required inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code"/></label><label><input type="checkbox" name="confirm" required/> I authorize this role change.</label>
 <button className="btn btn-blue" disabled={busy}>Authorize</button></form></section>}
 {directory.access.member&&<section className="staff-panel"><h2>User access preview</h2><p>Read-only access diagnostic. Use your own administrative account for authorized edits.</p><label>Search staff<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label><form className="action-form" onSubmit={e=>void submit(e,true)}>
 <label>Employee<select name="employee" required><option value="">Select employee</option>{people.map(p=><option key={p.id} value={p.id}>{p.name} · {p.employee_no} · {p.role}</option>)}</select></label>
 <label>Support purpose<input name="reason" required minLength={12} maxLength={240}/></label><button className="btn btn-blue" disabled={busy}>Inspect access</button></form></section>}
 {inspection&&<section className="staff-panel"><h2>Access preview: {inspection.subject.name}</h2><p>{inspection.subject.employeeNo} · {inspection.subject.role} · {inspection.subject.status}. Actual operator: {inspection.operator.name}.</p>{inspection.subject.requiresEnrollment&&<p>Authenticator enrollment required.</p>}
 <button className="btn btn-outline btn-small" onClick={()=>setInspection(null)}>Return to IT dashboard</button>
 <h3>Navigation</h3><div className="table-scroll"><table className="staff-table"><thead><tr><th>Page</th><th>Access</th></tr></thead><tbody>{inspection.navigation.map((n,i)=><tr key={n.key+i}><td>{n.label}</td><td>{n.available?"Available":"Restricted"}</td></tr>)}</tbody></table></div>
 <details><summary>Staff actions</summary><ul>{inspection.scopedActions.map(a=><li key={a.action}>{a.action}: {a.available?"Available within scope":"Restricted"}</li>)}</ul></details>
 <details><summary>Feature policy gates</summary><p>These checks do not override record-specific authorization, retention or independent approval.</p>{inspection.featureGates.map(f=><p key={f.feature}><strong>{f.feature}:</strong> {f.actions.join(", ")||"Restricted"}</p>)}</details></section>}
 </>}
 </main>;
}
