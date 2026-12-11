import assert from "node:assert/strict";

export async function verifyCommunicationGovernance(context) {
  const {db,request,admin,adminId,staff,staffId,guest,scopedAdmin,scopedAdminId,department,scopedDirect,employee,secret,enroll}=context;
  const comm=(action,user,body,status=200)=>request("messages/"+action,status,user,body);
  async function person(label,role,department) {
    const account={email:label.toLowerCase()+"@walshken.test",password:secret(),cookie:""};
    const invitation=await request("employees/add",201,admin,{
      ...employee,email:account.email,employeeNo:"QA-"+label,name:label,role,department,
    });
    await request("session/activate",200,account,{...account,code:invitation.code});
    await request("session/login",200,account,account);
    await enroll(account);
    return {account,id:(await db.prepare("SELECT id FROM employees WHERE email=?",[account.email]).first()).id};
  }
  async function grant(principal,capability,scopeType="organization",scopeId="",effect="allow") {
    await request("governance/permission-save",200,admin,{
      principalType:"employee",principal,capability,scopeType,scopeId,effect,
    });
  }
  async function unit(id,name,kind="Department") {
    await db.prepare("INSERT INTO units(id,org_id,name,kind) VALUES(?,'walshken',?,?)",[id,name,kind]).run();
  }
  await unit("qa-finance","Finance");
  await unit("qa-support","Support");
  await unit("qa-team","QA Support Team","Team");
  const finance=await person("FinanceColleague","employee","qa-finance");
  const support=await person("SupportColleague","employee","qa-support");
  const hr=await person("HrReviewer","hr",department);
  const manager=await person("DepartmentManager","manager",department);
  const unaffiliated=await person("NoDepartment","employee","");
  const people=async (user,query="")=>(await comm("people",user,{query})).rows;
  const check=(sender,recipient,status=200)=>comm("check-direct",sender,{employee:recipient},status);
  const create=(sender,recipient,status,crossDepartmentConfirmed)=>comm("create",sender,{
    kind:"Direct",members:recipient,crossDepartmentConfirmed,
  },status);
  const findMember=async (user,recipient)=>!!(await people(user)).some(row=>row.id===recipient);

  assert.deepEqual(await check(staff,scopedAdminId),{confirmationRequired:false});
  await create(staff,scopedAdminId,200);
  await check(staff,finance.id,404);
  await create(staff,finance.id,404,true);
  await check(staff,unaffiliated.id,404);
  await check(guest,finance.id,403);
  await grant(staffId,"communication.direct","employee",finance.id);
  await grant(staffId,"communication.direct","employee",unaffiliated.id);
  assert.deepEqual(await check(staff,unaffiliated.id),{confirmationRequired:true});
  assert.equal(await findMember(staff,finance.id),true);
  assert.deepEqual(await check(staff,finance.id),{confirmationRequired:true});
  assert.equal((await db.prepare(`SELECT count(*)::int AS n FROM conversation_members m JOIN conversation_members peer
    ON peer.conversation_id=m.conversation_id WHERE m.employee_id=? AND peer.employee_id=?`,[staffId,finance.id]).first()).n,0,
    "checking and then cancelling cannot open or create a conversation");
  await create(staff,finance.id,409,"true");
  const cross=(await create(staff,finance.id,201,true)).id;
  await comm("send",staff,{conversation:cross,body:"Recorded permission and confirmation"},201);
  await request("conversation/"+cross,200,finance.account);
  await check(finance.account,staffId,404);
  await comm("send",finance.account,{conversation:cross,body:"Reply under the opener’s direct grant"},201);
  await grant(finance.id,"communication.direct","employee",staffId,"deny");
  await check(staff,finance.id,404);
  await comm("send",finance.account,{conversation:cross,body:"Denied recipient cannot reply"},403);
  await comm("send",staff,{conversation:cross,body:"Deny also applies to the opener"},403);
  const recipientDeny=await db.prepare(`SELECT id FROM staff_action_permissions WHERE org_id='walshken'
    AND principal_type='employee' AND principal_id=? AND action='communication.direct' AND scope_type='employee'
    AND scope_id=?`,[finance.id,staffId]).first();
  await request("governance/permission-remove",200,admin,{id:recipientDeny.id});
  const openerGrant=await db.prepare(`SELECT id FROM staff_action_permissions WHERE org_id='walshken'
    AND principal_type='employee' AND principal_id=? AND action='communication.direct' AND scope_type='employee'
    AND scope_id=?`,[staffId,finance.id]).first();
  await request("governance/permission-remove",200,admin,{id:openerGrant.id});
  await comm("send",finance.account,{conversation:cross,body:"Revoked opener grant cannot authorize replies"},403);
  await request("conversation/"+cross,200,finance.account);
  await grant(staffId,"communication.direct","employee",finance.id);
  assert.deepEqual(await check(staff,finance.id),{confirmationRequired:false});
  assert.equal((await create(staff,finance.id,200)).id,cross);
  const crossNotification=(await db.prepare("SELECT count(*)::int AS n FROM notifications WHERE employee_id=? AND title='New cross-department conversation'",[finance.id]).first()).n;
  assert.equal(crossNotification,1);
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM audit WHERE org_id='walshken' AND target_id=? AND action='Cross-department conversation confirmed'",[cross]).first()).n,1);

  await grant(scopedAdminId,"communication.direct","employee",finance.id);
  await grant(scopedAdminId,"communication.direct.silent","employee",finance.id);
  assert.deepEqual(await check(scopedAdmin,finance.id),{confirmationRequired:false});
  await create(scopedAdmin,finance.id,201);
  await db.prepare("INSERT INTO staff_unit_memberships(org_id,employee_id,unit_id,created_by,created_at) VALUES('walshken',?,?,?,?)",
    [hr.id,"qa-finance",adminId,new Date().toISOString()]).run();
  assert.deepEqual(await check(hr.account,finance.id),{confirmationRequired:false});
  assert.ok((await people(support.account,"Finance")).every(row=>row.id!==hr.id));
  await create(hr.account,finance.id,201);

  await comm("communication-support",staff,{department:"qa-support",enabled:true},403);
  await comm("communication-support",admin,{department:"qa-support",enabled:true});
  assert.equal((await people(support.account,"FinanceColleague"))[0]?.id,finance.id);
  assert.equal((await people(support.account,"Finance"))[0]?.id,finance.id);
  assert.deepEqual(await check(staff,support.id),{confirmationRequired:false});
  const supportConversation=(await create(staff,support.id,201)).id;
  await comm("send",support.account,{conversation:supportConversation,body:"Support response"},201);
  await request("conversation/"+supportConversation,200,support.account);
  await request("conversation/"+supportConversation,404,hr.account);
  await create(support.account,manager.id,201);
  await db.prepare("UPDATE organizations SET group_creation='All staff',group_approval=0 WHERE id='walshken'",[]).run();
  const supportGroup=await comm("create",support.account,{kind:"Group",title:"Support triage",members:[finance.id,staffId]},201);
  await request("conversation/"+supportGroup.id,200,finance.account);

  await comm("oversight",staff,{section:"directory"},403);
  const adminDirectory=await comm("oversight",scopedAdmin,{section:"directory"});
  assert.equal(adminDirectory.access.directory,true);
  assert.equal(adminDirectory.access.content,false);
  assert.ok(adminDirectory.directory.some(row=>row.id===finance.id));
  await comm("oversight",hr.account,{section:"conversations"},403);
  await comm("directory-visibility",hr.account,{kind:"employee",target:finance.id,hidden:true},403);
  await comm("directory-visibility",admin,{kind:"employee",target:support.id,hidden:true});
  await comm("directory-visibility",admin,{kind:"employee",target:support.id,hidden:true});
  assert.equal(await findMember(staff,support.id),false);
  assert.equal((await request("view/messages",200,staff)).staff.some(row=>row.id===support.id),false);
  assert.ok((await request("view/messages",200,staff)).rows.some(row=>row.id===supportConversation));
  assert.ok((await request("conversation/"+supportConversation,200,staff)).rows.some(row=>row.body==="Support response"));
  assert.equal((await db.prepare("SELECT status FROM employees WHERE id=?",[support.id]).first()).status,"Active");
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM notifications WHERE employee_id=? AND title='Communication directory settings updated'",[support.id]).first()).n,1);
  assert.equal((await comm("oversight",admin,{section:"directory",query:"SupportColleague"})).directory[0].hidden,true);
  await comm("directory-visibility",admin,{kind:"employee",target:support.id,hidden:false});
  assert.equal(await findMember(staff,support.id),true);
  await db.prepare("INSERT INTO staff_unit_memberships(org_id,employee_id,unit_id,created_by,created_at) VALUES('walshken',?,?,?,?)",
    [support.id,"qa-team",adminId,new Date().toISOString()]).run();
  await comm("directory-visibility",admin,{kind:"team",target:"qa-team",hidden:true});
  assert.equal(await findMember(staff,support.id),false);
  assert.equal((await comm("oversight",admin,{section:"directory",team:"qa-team"})).directory[0].team_hidden,true);
  await comm("directory-visibility",admin,{kind:"team",target:"qa-team",hidden:false});
  assert.equal(await findMember(staff,support.id),true);
  await comm("directory-visibility",admin,{kind:"department",target:"qa-support",hidden:true});
  assert.equal(await findMember(staff,support.id),false);
  await comm("directory-visibility",admin,{kind:"department",target:"qa-support",hidden:false});

  await grant(hr.id,"communication.metadata","department",department);
  const metadata=await comm("oversight",hr.account,{section:"conversations"});
  assert.equal(metadata.access.content,false);
  assert.ok(metadata.conversations.some(row=>row.id===scopedDirect&&!row.can_read));
  assert.equal(metadata.conversations.some(row=>row.id===supportConversation),false);
  await comm("oversight-content",hr.account,{conversation:scopedDirect,reason:"QA privacy case"},403);
  await grant(hr.id,"communication.content","department",department);
  await comm("oversight-content",hr.account,{conversation:supportConversation,reason:"QA privacy case"},404);
  await comm("oversight-content",hr.account,{conversation:scopedDirect,reason:"   "},400);
  const content=await comm("oversight-content",hr.account,{conversation:scopedDirect,reason:"QA privacy case"});
  assert.ok(content.rows.some(row=>row.body==="Current department teammate"));
  assert.ok(await db.prepare("SELECT id FROM audit WHERE actor_id=? AND target_id=? AND action LIKE 'Private communication reviewed%'",[hr.id,scopedDirect]).first());
  await request("conversation/"+scopedDirect,404,hr.account);

  await db.prepare("INSERT INTO staff_unit_memberships(org_id,employee_id,unit_id,created_by,created_at) VALUES('walshken',?,?,?,?)",
    [finance.id,department,adminId,new Date().toISOString()]).run();
  const mixed=(await comm("create",staff,{kind:"Group",title:"Scoped history regression",members:[finance.id,scopedAdminId]},201)).id;
  await comm("send",staff,{conversation:mixed,body:"Retained in-scope message"},201);
  await comm("send",finance.account,{conversation:mixed,body:"Retained out-of-scope message"},201);
  await db.prepare("DELETE FROM staff_unit_memberships WHERE org_id='walshken' AND employee_id=? AND unit_id=?",[finance.id,department]).run();
  await comm("oversight-content",hr.account,{conversation:mixed,reason:"Scoped history regression"},404);
  await grant(manager.id,"communication.reports","department",department);
  const staffActivity=async ()=>(await comm("oversight",manager.account,{section:"activity",department})).activity.find(row=>row.id===staffId);
  const beforeRemoval=await staffActivity();
  await comm("member",staff,{conversation:mixed,employee:finance.id,operation:"remove"});
  const afterRemoval=await staffActivity();
  assert.equal(afterRemoval.conversations,beforeRemoval.conversations+1,"mixed-scope conversations do not contribute to scoped metrics");
  assert.equal(afterRemoval.messages,beforeRemoval.messages+1);
  const retained=await comm("oversight-content",hr.account,{conversation:mixed,reason:"Scoped history regression"});
  assert.deepEqual(retained.rows.map(row=>row.body),["Retained in-scope message"]);
  assert.equal(retained.total,1);
  const organizationHistory=await comm("oversight-content",admin,{conversation:mixed,reason:"Organization history regression"});
  assert.deepEqual(organizationHistory.rows.map(row=>row.body).sort(),["Retained in-scope message","Retained out-of-scope message"]);
  const mixedMetadata=(await comm("oversight",hr.account,{section:"conversations",query:"Scoped history regression"})).conversations[0];
  assert.equal(mixedMetadata?.last_activity,retained.rows[0].created_at);
  await db.prepare("UPDATE employees SET status='Suspended' WHERE id IN (?,?)",[staffId,scopedAdminId]).run();
  await comm("oversight-content",hr.account,{conversation:mixed,reason:"Scoped history regression"},404);
  assert.equal((await comm("oversight",hr.account,{section:"conversations",query:"Scoped history regression"})).conversations.length,0);
  assert.equal((await staffActivity()).messages,beforeRemoval.messages-1,"messages with no active scoped members are excluded");
  await db.prepare("UPDATE employees SET status='Active' WHERE id IN (?,?)",[staffId,scopedAdminId]).run();

  await grant(hr.id,"communication.content","department",department,"deny");
  await comm("oversight-content",hr.account,{conversation:scopedDirect,reason:"QA privacy case"},403);
  await grant(scopedAdminId,"communication.visibility.employee","employee",staffId);
  const visibility=await comm("oversight",scopedAdmin,{section:"directory"});
  assert.ok(visibility.directory.some(row=>row.id===staffId));
  assert.ok(visibility.directory.some(row=>row.id===finance.id&&row.can_edit));
  await comm("directory-visibility",scopedAdmin,{kind:"employee",target:finance.id,hidden:true});
  assert.equal((await comm("oversight",scopedAdmin,{section:"directory",query:"FinanceColleague"})).directory[0].hidden,true);
  await comm("directory-visibility",scopedAdmin,{kind:"employee",target:finance.id,hidden:false});
  await grant(manager.id,"communication.visibility.team","department",department);
  await comm("directory-visibility",manager.account,{kind:"team",target:"qa-team",hidden:true},404);
  const activity=await comm("oversight",manager.account,{section:"activity",department});
  assert.ok(activity.activity.some(row=>row.id===staffId&&row.messages>0));
  assert.equal(activity.activity.some(row=>row.id===finance.id),false);
  const filtered=await comm("oversight",manager.account,{section:"activity",team:"qa-team"});
  assert.equal(filtered.activity.length,0);

  await db.prepare("INSERT INTO organizations(id,name,time_zone) VALUES('qa-other-org','Other organization','UTC')",[]).run();
  await db.prepare(`INSERT INTO employees(id,org_id,employee_no,name,email,role) VALUES(
    'qa-other-employee','qa-other-org','OTHER','Other employee','other@walshken.test','employee')`,[]).run();
  await comm("directory-visibility",admin,{kind:"employee",target:"qa-other-employee",hidden:true},404);
  await check(admin,"qa-other-employee",404);
  assert.equal((await comm("oversight",admin,{section:"directory",query:"Other employee"})).directory.length,0);
  await comm("communication-support",admin,{department:"qa-support",enabled:false});
  assert.equal(await findMember(staff,support.id),false);
  await comm("send",staff,{conversation:supportConversation,body:"Support grant revoked"},403);
  assert.ok((await request("conversation/"+supportConversation,200,staff)).rows.length);
  console.log("PASS confirmation-only check, denied and confirmed starts, no department, additional departments, and explicit warning exemptions");
  console.log("PASS one-sided direct grants support replies, explicit deny blocks both sides, and removing the only grant revokes sending");
  console.log("PASS Support organization-wide search, both directions, group access, directory visibility, restoration, and no duplicate notices");
  console.log("PASS organization-wide Admin and scoped HR/manager oversight, audited content, separate metadata, department and team filters, denied access, and cross-organization isolation");
  console.log("PASS removed members’ history stays scoped, reporting excludes mixed-scope activity, and suspended-only conversations are excluded");

  // Exercise the real existing workspace API with all three administrative roles.
  // The dedicated IT membership is the same persisted role grant used in Production.
  const it=await person("ProtectedITOperator","admin","qa-finance");
  await db.prepare("UPDATE employees SET role='super_admin' WHERE id=?",[it.id]).run();
  await db.prepare(`CREATE TABLE staff_it_super_admin_members(
    employee_id text PRIMARY KEY REFERENCES employees(id),org_id text NOT NULL REFERENCES organizations(id),
    role_key text NOT NULL CHECK(role_key='IT_SUPER_ADMIN'),active boolean NOT NULL DEFAULT false,
    changed_by text NOT NULL REFERENCES employees(id),changed_at timestamptz NOT NULL DEFAULT now(),CHECK(employee_id<>changed_by))`,[]).run();
  await db.prepare("INSERT INTO staff_it_super_admin_members(employee_id,org_id,role_key,active,changed_by) VALUES(?,'walshken','IT_SUPER_ADMIN',true,?)",[it.id,adminId]).run();
  process.env.WALSHKEN_IT_SUPER_ADMIN_ENABLED="1";
  const {actorFor}=await import("../lib/walshken/server.ts");
  const itActor=await actorFor(db,it.account.cookie.split("=")[1]);
  assert.equal(itActor.it_super_admin,true);
  const groups=(user,operation,payload={},status=200)=>comm("communication-groups",user,{operation,...payload},status);
  const toggle=(user,enabled,status=200)=>comm("communication-global",user,{enabled},status);
  const beforeCount=(await db.prepare("SELECT count(*)::int n FROM messages",[]).first()).n;
  const departmentsBefore=await db.prepare("SELECT id,department_id FROM employees ORDER BY id",[]).all();
  await toggle(staff,true,403);
  await groups(staff,"list",{},403);
  await groups(staff,"save",{name:"Unauthorized",members:[staffId,finance.id]},403);
  for(const user of [admin,scopedAdmin,it.account]){
    const directory=await comm("oversight",user,{section:"directory",department:"qa-finance",query:"FinanceColleague"});
    assert.equal(directory.directory[0]?.id,finance.id);
    for(const key of ["directory","metadata","reports","employeeVisibility","teamVisibility","policy"])assert.equal(directory.access[key],true);
    assert.ok((await comm("oversight",user,{section:"conversations"})).conversations.length>0);
    assert.ok((await comm("oversight",user,{section:"activity",department:"qa-finance"})).activity.some(row=>row.id===finance.id));
    assert.ok((await comm("oversight",user,{section:"visibility"})).departments.some(row=>row.id==="qa-finance"));
    await comm("directory-visibility",user,{kind:"employee",target:finance.id,hidden:true});
    assert.equal((await comm("oversight",user,{section:"directory",query:"FinanceColleague"})).directory[0].hidden,true);
    await comm("directory-visibility",user,{kind:"employee",target:finance.id,hidden:false});
    await comm("directory-visibility",user,{kind:"department",target:"qa-finance",hidden:true});
    assert.equal((await comm("oversight",user,{section:"visibility"})).departments.find(row=>row.id==="qa-finance").hidden,true);
    await comm("directory-visibility",user,{kind:"department",target:"qa-finance",hidden:false});
    await comm("communication-support",user,{department:"qa-support",enabled:true});
    assert.equal((await comm("oversight",user,{section:"visibility"})).departments.find(row=>row.id==="qa-support").support,true);
    await comm("communication-support",user,{department:"qa-support",enabled:false});
    await toggle(user,true);
    assert.equal((await comm("oversight",user,{section:"visibility"})).globalCommunication,true);
    await toggle(user,false);
    assert.equal((await comm("oversight",user,{section:"visibility"})).globalCommunication,false);
    assert.ok((await groups(user,"list")).candidates.some(row=>row.id===finance.id));
  }
  await comm("oversight-content",scopedAdmin,{conversation:cross,reason:"Metadata access is not content review"},403);
  await request("conversation/"+cross,404,it.account);
  await toggle(scopedAdmin,true);
  assert.equal(await findMember(staff,finance.id),true);
  assert.equal(await findMember(staff,support.id),true);
  assert.equal(await findMember(staff,it.id),false);
  await check(staff,it.id,404);
  await create(staff,it.id,404,true);
  const across=(await create(finance.account,support.id,201,true)).id;
  await comm("send",finance.account,{conversation:across,body:"Global policy cross-department message"},201);
  await request("conversation/"+across,404,staff);
  await toggle(it.account,false);
  assert.equal(await findMember(staff,finance.id),false,"Old individual grants do not override explicit OFF");
  assert.equal(await findMember(finance.account,support.id),false);
  await check(staff,finance.id,404);
  await create(staff,finance.id,404,true);
  await comm("send",finance.account,{conversation:across,body:"Must not send after OFF"},403);
  await request("conversation/"+across,200,finance.account);
  await comm("send",staff,{conversation:scopedDirect,body:"Department chat still works"},201);
  await groups(scopedAdmin,"save",{name:"Same department only",members:[staffId,scopedAdminId]},400);
  await groups(admin,"save",{name:"Protected account",members:[staffId,it.id]},400);
  await groups(admin,"save",{name:"Cross tenant",members:[staffId,"qa-other-employee"]},400);
  const pair=(await groups(scopedAdmin,"save",{name:"Finance and staff",members:[staffId,finance.id]},201)).id;
  let pairList=await groups(admin,"list");
  assert.deepEqual(pairList.groups.find(g=>g.id===pair).members.map(m=>m.id).sort(),[staffId,finance.id].sort());
  assert.equal(pairList.candidates.some(m=>m.id===it.id),false);
  const visiblePair=async user=>(await request("view/messages",200,user)).rows.some(row=>row.id===pair&&row.cross_department_managed===1);
  assert.equal(await visiblePair(staff),true);
  assert.equal(await visiblePair(finance.account),true);
  assert.equal(await visiblePair(support.account),false);
  assert.equal(await visiblePair(scopedAdmin),false,"Management does not silently add the administrator to a private group");
  await request("conversation/"+pair,404,support.account);
  await comm("send",support.account,{conversation:pair,body:"Unauthorized message"},404);
  await comm("member",staff,{conversation:pair,employee:support.id,operation:"add"},403);
  await comm("remove-group",scopedAdmin,{conversation:pair},403);
  await comm("send",staff,{conversation:pair,body:"Two department collaboration"},201);
  assert.equal(await findMember(finance.account,staffId),true);
  assert.equal((await create(finance.account,staffId,200)).id,cross);
  await groups(it.account,"save",{group:pair,name:"Three department coordination",members:[staffId,finance.id,support.id]});
  assert.equal(await visiblePair(support.account),true);
  await comm("send",support.account,{conversation:pair,body:"Third department collaboration"},201);
  const oversight=await comm("oversight",scopedAdmin,{section:"conversations",query:"Three department coordination"});
  assert.equal(oversight.conversations[0]?.id,pair);
  assert.equal(oversight.conversations[0]?.participant_count,3);
  assert.ok(oversight.conversations[0]?.departments.includes("Finance"));
  assert.ok(oversight.conversations[0]?.departments.includes("Support"));
  assert.equal(oversight.conversations[0]?.can_read,false);
  assert.ok((await comm("oversight",it.account,{section:"activity",query:"SupportColleague"})).activity[0]?.messages>0);
  await groups(admin,"save",{group:pair,name:"Three department coordination",members:[staffId,finance.id]});
  assert.equal(await visiblePair(support.account),false);
  await request("conversation/"+pair,404,support.account);
  await comm("send",support.account,{conversation:pair,body:"Removed member"},404);
  assert.equal(await findMember(staff,support.id),false);
  assert.equal((await db.prepare("SELECT count(*)::int n FROM messages WHERE conversation_id=?",[pair]).first()).n,2);
  await groups(it.account,"deactivate",{group:pair});
  await request("conversation/"+pair,404,staff);
  assert.equal(await findMember(staff,finance.id),false);
  await groups(scopedAdmin,"activate",{group:pair});
  assert.equal((await request("conversation/"+pair,200,staff)).rows.length,2);
  await toggle(admin,true);
  await request("conversation/"+pair,404,support.account);
  await toggle(admin,false);
  const departmentsAfter=await db.prepare("SELECT id,department_id FROM employees ORDER BY id",[]).all();
  assert.deepEqual(departmentsAfter.results,departmentsBefore.results);
  assert.ok((await db.prepare("SELECT count(*)::int n FROM messages",[]).first()).n>=beforeCount+4);

  // Reproduce the actual Production constraint: a runtime role may read
  // departments but may not UPDATE them. Visibility operations must not lock
  // the units table with a write-requiring row lock.
  const {communicationVisibility,communicationSupport}=await import("../lib/walshken/communication-management.ts");
  const adminActor=await actorFor(db,scopedAdmin.cookie.split("=")[1]);
  await db.prepare("CREATE ROLE comm_runtime_fixture NOLOGIN NOSUPERUSER NOBYPASSRLS",[]).run();
  await db.prepare("GRANT USAGE ON SCHEMA public TO comm_runtime_fixture",[]).run();
  await db.prepare("GRANT SELECT ON organizations,employees,units,staff_unit_memberships,staff_communication_hidden_employees,staff_communication_hidden_units,staff_communication_support_departments TO comm_runtime_fixture",[]).run();
  await db.prepare("GRANT INSERT,DELETE ON staff_communication_hidden_employees,staff_communication_hidden_units,staff_communication_support_departments TO comm_runtime_fixture",[]).run();
  await db.prepare("GRANT INSERT ON audit,notifications TO comm_runtime_fixture",[]).run();
  for(const name of ["staff_communication_hidden_employees","staff_communication_hidden_units","staff_communication_support_departments"]){
    await db.prepare("CREATE POLICY comm_runtime_fixture_scope ON "+name+" FOR ALL TO comm_runtime_fixture USING(org_id='walshken') WITH CHECK(org_id='walshken')",[]).run();
  }
  // Match the existing Production SELECT/INSERT RLS policies (in Production
  // the runtime inherits the part-B role). Table grants alone do not make
  // rows visible when RLS is enabled. Keep units read-only and tenant-scoped.
  for(const name of ["employees","units","staff_unit_memberships"]){
    await db.prepare("CREATE POLICY comm_runtime_fixture_read ON "+name+" FOR SELECT TO comm_runtime_fixture USING(org_id='walshken')",[]).run();
  }
  await db.prepare("CREATE POLICY comm_runtime_fixture_read ON organizations FOR SELECT TO comm_runtime_fixture USING(id='walshken')",[]).run();
  await db.prepare("CREATE POLICY comm_runtime_fixture_audit ON audit FOR INSERT TO comm_runtime_fixture WITH CHECK(org_id='walshken')",[]).run();
  await db.prepare(`CREATE POLICY comm_runtime_fixture_notice ON notifications FOR INSERT TO comm_runtime_fixture
    WITH CHECK ((href='/staff/messages' OR href LIKE '/staff/messages?conversation=%') AND EXISTS(
      SELECT 1 FROM employees e WHERE e.id=notifications.employee_id AND e.org_id='walshken'))`,[]).run();
  await db.transaction(async tx=>{
    await tx.prepare("SET LOCAL ROLE comm_runtime_fixture",[]).run();
    assert.equal((await tx.prepare("SELECT has_table_privilege(current_user,'units','UPDATE') allowed",[]).first()).allowed,false);
    assert.equal((await tx.prepare("SELECT count(*)::int n FROM units WHERE id='qa-finance' AND org_id='walshken'",[]).first()).n,1);
    assert.equal((await tx.prepare("SELECT count(*)::int n FROM employees WHERE org_id='qa-other-org'",[]).first()).n,0);
    assert.equal((await communicationVisibility(tx,adminActor,{kind:"department",target:"qa-finance",hidden:true})).status,200);
    assert.equal((await communicationVisibility(tx,adminActor,{kind:"department",target:"qa-finance",hidden:false})).status,200);
    assert.equal((await communicationVisibility(tx,adminActor,{kind:"employee",target:finance.id,hidden:true})).status,200);
    assert.equal((await communicationVisibility(tx,adminActor,{kind:"employee",target:finance.id,hidden:false})).status,200);
    assert.equal((await communicationSupport(tx,adminActor,{department:"qa-support",enabled:true})).status,200);
    assert.equal((await communicationSupport(tx,adminActor,{department:"qa-support",enabled:false})).status,200);
  });
  console.log("PASS Admin, Super Admin and persisted IT Super Admin access to all four sections; read-only units runtime visibility and Support actions; global ON/OFF, scoped direct messaging, private cross-department groups, membership revocation, history preservation, activity and metadata, and cross-tenant denial.");
}
