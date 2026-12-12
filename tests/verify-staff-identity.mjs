import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

export async function verifyStaffIdentity({request,admin,adminMfa,enroll,db,secret}) {
  const account = (email) => ({email,password:secret(),cookie:""});
  const login = (user,status,mfaCode) => request("session/login",status,user,{identifier:user.email,password:user.password,mfaCode});
  const firstPassword = (user,status,temporary,changes={}) => request("session/first-password",status,user,{
    identifier:user.email,password:temporary,newPassword:user.password,confirmPassword:user.password,...changes,
  });
  const resetLimits = () => db.prepare("DELETE FROM rate_limits",[]).run();

  const protectedReplay = {...admin,cookie:""};
  assert.equal((await login(protectedReplay,428)).authenticatorRequired,true);
  assert.equal(protectedReplay.cookie,"");
  await request("view/profile",401,protectedReplay);

  const employee = account("emp-017");
  const created = await request("employees/add",201,admin,{name:"Username workflow",employeeNo:"EMP-017",role:"employee",hireDate:"2022-05-19"});
  assert.equal(created.username,"emp-017");
  assert.match(created.temporaryPassword,/^[A-Za-z0-9_-]{32}$/);
  const registry = await request("view/employees?q=emp-017",200,admin);
  const employeeRow=registry.rows[0];
  assert.equal(employeeRow.email,null);
  assert.equal(employeeRow.hire_date,"2022-05-19");
  assert.equal(employeeRow.first_login_at,null);
  assert.equal(employeeRow.activated_at,null);
  await assert.rejects(()=>db.prepare("UPDATE employees SET login_username=NULL WHERE id=?",[employeeRow.id]).run(),/constraint/i);
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM invitations WHERE employee_id=?",[employeeRow.id]).first()).n,0);
  const persisted=await db.prepare("SELECT password_hash FROM credentials WHERE employee_id=?",[employeeRow.id]).first();
  assert.match(persisted.password_hash,/^[0-9a-f]+:[0-9a-f]+$/);
  assert.ok(!persisted.password_hash.includes(created.temporaryPassword));
  await request("employees/add",409,admin,{name:"Duplicate",username:"EMP-017",employeeNo:"DUPE-01",role:"employee"});
  const initialAttempt = await request("session/login",428,employee,{identifier:"EMP-017",password:created.temporaryPassword});
  assert.equal(initialAttempt.passwordChangeRequired,true);
  assert.equal(employee.cookie,"");
  await request("view/profile",401,employee);
  await firstPassword(employee,400,created.temporaryPassword,{confirmPassword:"different-password"});
  await firstPassword(employee,200,created.temporaryPassword);
  assert.equal(employee.cookie,"");
  const activated = (await request("view/employees?q=emp-017",200,admin)).rows[0];
  assert.ok(activated.activated_at);
  assert.equal(activated.first_login_at,null);
  await firstPassword(employee,401,created.temporaryPassword);
  await login(employee,200);
  const employeeProfile = await request("view/profile",200,employee);
  assert.equal(employeeProfile.mfaRequired,false);
  assert.equal(employeeProfile.row.login_username,"emp-017");
  assert.ok(employeeProfile.row.first_login_at);
  await request("mfa/setup",403,employee,{password:employee.password});
  await request("employees/temporary-password",403,employee,{id:employeeRow.id});
  await request("employees/revoke-sessions",403,employee,{id:employeeRow.id});

  for (const role of ["hr","manager","guest","admin"]) {
    const user=account(`${role}-no-email`);
    const {temporaryPassword,username}=await request("employees/add",201,admin,{name:`Role ${role}`,username:user.email,role,employmentStatus:"On leave"});
    assert.equal(username,user.email);
    await firstPassword(user,200,temporaryPassword);
    await login(user,200);
    const profile=await request("view/profile",200,user);
    assert.equal(profile.mfaRequired,role==="admin");
    if (role==="admin") {
      assert.equal(profile.enrollmentOnly,true);
      await request("view/dashboard",403,user);
      const factor = await enroll(user);
      assert.ok((await request("view/profile",200,user)).row.mfa_enabled);
      await request("session/login",428,null,{identifier:user.email,password:user.password});
      await request("mfa/disable",409,user,{password:user.password});
      const administratorRecovery=await request("governance/recover-mfa",200,admin,{
        employee:(await request(`view/employees?q=${username}`,200,admin)).rows[0].id,
        password:admin.password,code:adminMfa.recoveryCodes[0],reason:"QA identity checked in person",
      });
      await request("view/profile",401,user);
      await request("session/activate",200,user,{identifier:user.email,password:user.password,code:administratorRecovery.code});
      await resetLimits();
      await login(user,200);
      assert.equal((await request("view/profile",200,user)).enrollmentOnly,true);
      assert.ok(factor.recoveryCodes.length);
    } else {
      assert.equal(profile.row.employment_status,"On leave");
      await request("mfa/setup",403,user,{password:user.password});
    }
  }

  const mailbox=account("legacy-employee@walshken.test");
  const invite=await request("employees/add",201,admin,{name:"Email workflow",email:mailbox.email,employeeNo:"LEGACY-01",role:"employee"});
  assert.ok(invite.code);
  assert.equal(invite.temporaryPassword,undefined);
  const mailboxId=(await request("view/employees?q=legacy-01",200,admin)).rows[0].id;
  const siblingCode=secret();
  await db.prepare("INSERT INTO invitations(id,employee_id,code_hash,expires_at) VALUES(?,?,?,?)",[
    randomUUID(),mailboxId,createHash("sha256").update(siblingCode).digest("hex"),new Date(Date.now()+60_000).toISOString(),
  ]).run();
  await request("session/activate",200,mailbox,{email:mailbox.email,password:mailbox.password,code:invite.code});
  await request("session/activate",403,mailbox,{email:mailbox.email,password:secret(),code:siblingCode});
  await request("session/login",200,mailbox,{email:mailbox.email,password:mailbox.password});
  const mailboxReset=await request("employees/temporary-password",200,admin,{id:mailboxId});
  process.env.WALSHKEN_STAFF_IDENTITY_ENABLED="0";
  try {
    await request("view/profile",401,mailbox);
    await request("session/login",401,mailbox,{email:mailbox.email,password:mailboxReset.temporaryPassword});
    const legacyReset=await request("employees/invite",200,admin,{id:mailboxId});
    await request("session/activate",200,mailbox,{email:mailbox.email,password:mailbox.password,code:legacyReset.code});
    await request("session/login",200,mailbox,{email:mailbox.email,password:mailbox.password});
  } finally { process.env.WALSHKEN_STAFF_IDENTITY_ENABLED="1"; }

  await request("employees/revoke-sessions",200,admin,{id:employeeRow.id});
  await request("view/profile",401,employee);
  await request("employees/status",200,admin,{id:employeeRow.id,status:"Suspended"});
  await login(employee,401);
  await request("employees/temporary-password",409,admin,{id:employeeRow.id});
  await request("employees/status",200,admin,{id:employeeRow.id,status:"Active"});
  await resetLimits();
  await login(employee,200);
  await request("employees/invite",409,admin,{id:employeeRow.id});
  const replacement=await request("employees/temporary-password",200,admin,{id:employeeRow.id});
  await request("view/profile",401,employee);
  await login(employee,401);
  await request("employees/status",200,admin,{id:employeeRow.id,status:"Suspended"});
  await request("employees/status",200,admin,{id:employeeRow.id,status:"Active"});
  const expired=await firstPassword(employee,401,replacement.temporaryPassword);
  assert.match(expired.error,/valid temporary password/i);
  const fresh = await request("employees/temporary-password",200,admin,{id:employeeRow.id});
  employee.password=secret();
  await firstPassword(employee,200,fresh.temporaryPassword);
  await login(employee,200);

  await resetLimits();
  await request("employees/role",200,admin,{id:employeeRow.id,role:"admin"});
  await request("view/profile",401,employee);
  await login(employee,200);
  assert.equal((await request("view/profile",200,employee)).enrollmentOnly,true);
  const secondFactor=await enroll(employee);
  const cookieBeforeDowngrade=employee.cookie;
  await request("employees/role",200,admin,{id:employeeRow.id,role:"employee"});
  await request("view/profile",401,{cookie:cookieBeforeDowngrade});
  await resetLimits();
  await login(employee,200);
  assert.equal((await request("view/profile",200,employee)).mfaRequired,false);
  const oldUnverifiedCookie=employee.cookie;
  await request("employees/role",200,admin,{id:employeeRow.id,role:"admin"});
  await request("view/profile",401,{cookie:oldUnverifiedCookie});
  await login(employee,428);
  await login(employee,200,secondFactor.recoveryCodes[0]);
  const session=await db.prepare("SELECT mfa_verified_at FROM sessions WHERE employee_id=? AND ended_at IS NULL",[employeeRow.id]).first();
  assert.ok(session.mfa_verified_at);

  // Test the production opt-in policy with the exact HTTP authentication routes.
  process.env.WALSHKEN_OPTIONAL_ADMIN_MFA_ENABLED="1";
  try {
    await resetLimits();
    const ownerProfile=await request("view/profile",200,admin);
    assert.equal(ownerProfile.mfaRequired,false);
    assert.equal(ownerProfile.mfaAvailable,true);
    await request("mfa/disable",401,admin,{password:admin.password});
    const optional=account("optional-admin@walshken.test");
    const username="optional-admin";
    const {code}=await request("employees/add",201,admin,{name:"Optional MFA Admin",email:optional.email,username,employeeNo:"OPTIONAL-ADMIN",role:"admin"});
    await request("session/activate",200,optional,{identifier:optional.email,password:optional.password,code});
    await login(optional,200);
    const profile=await request("view/profile",200,optional);
    assert.equal(profile.mfaRequired,false);
    assert.equal(profile.mfaAvailable,true);
    assert.equal(Boolean(profile.enrollmentOnly),false);
    assert.equal(Boolean(profile.row.mfa_enabled),false);
    await request("view/dashboard",200,optional);
    await request("session/login",200,optional,{identifier:username,password:optional.password});
    const candidate=(await request("view/employees?q=OPTIONAL-ADMIN",200,admin)).rows[0];
    // Voluntary enrollment must invalidate old password-only sessions and require a factor.
    await resetLimits();
    const factor=await enroll(optional);
    assert.equal((await request("view/profile",200,optional)).row.mfa_enabled,1);
    await request("session/login",428,null,{identifier:username,password:optional.password});
    await request("mfa/disable",200,optional,{password:optional.password,code:factor.recoveryCodes[0]});
    await request("view/profile",401,optional);
    assert.equal((await db.prepare("SELECT count(*)::int AS n FROM staff_recovery_codes WHERE employee_id=?",[candidate.id]).first()).n,0);
    await resetLimits();
    await request("session/login",200,optional,{identifier:username,password:optional.password});
    await request("view/dashboard",200,optional);
    // Owner approval still needs a fresh factor; the receiving Super Admin need not enroll.
    await request("governance/appoint-super",401,admin,{employee:candidate.id,password:admin.password});
    await request("governance/appoint-super",200,admin,{employee:candidate.id,password:admin.password,code:adminMfa.recoveryCodes[1]});
    await request("view/profile",401,optional);
    await resetLimits();
    await login(optional,200);
    const superProfile=await request("view/profile",200,optional);
    assert.equal(superProfile.row.role,"super_admin");
    assert.equal(superProfile.mfaRequired,false);
    assert.equal(superProfile.mfaAvailable,true);
    await request("session/login",200,optional,{identifier:username,password:optional.password});
    await request("view/employees",200,optional);
    // A voluntarily enrolled Super Admin must still verify MFA on both aliases.
    await resetLimits();
    const superFactor=await enroll(optional);
    assert.equal((await request("view/profile",200,optional)).row.mfa_enabled,1);
    const passwordOnly={...optional,cookie:""};
    assert.equal((await login(passwordOnly,428)).authenticatorRequired,true);
    await request("session/login",428,null,{identifier:username,password:optional.password});
    await login(passwordOnly,200,superFactor.recoveryCodes[0]);
    const oldSession=passwordOnly.cookie;
    await request("mfa/disable",401,optional,{password:optional.password});
    await request("mfa/disable",200,optional,{password:optional.password,code:superFactor.recoveryCodes[1]});
    await request("view/profile",401,{cookie:oldSession});
    await resetLimits();
    await request("session/login",200,optional,{identifier:username,password:optional.password});
    assert.equal((await request("view/profile",200,optional)).row.mfa_enabled,0);
    await login(optional,200);
    await request("view/employees",200,optional);
    // The former Owner/bootstrap exception is removed. Existing enrolled
    // authenticators are honored, then explicitly disabled via Profile.
    await resetLimits();
    await request("session/login",428,null,{identifier:admin.email,password:admin.password});
    await request("mfa/disable",200,admin,{password:admin.password,code:adminMfa.recoveryCodes[2]});
    await request("view/profile",401,admin);
    await login(admin,200);
    const ownerWithoutMfa=await request("view/profile",200,admin);
    assert.equal(ownerWithoutMfa.mfaRequired,false);
    assert.equal(ownerWithoutMfa.row.mfa_enabled,0);
    await request("view/employees",200,admin);
    await request("governance/appoint-super",409,admin,{employee:candidate.id,password:admin.password,code:"000000"});
    // Lower staff roles do not inherit administrative permissions or MFA-policy changes.
    await request("mfa/setup",403,mailbox,{password:mailbox.password});
    console.log("PASS opt-in Admin and Super Admin email/username password-only sign-in, optional authenticator enrollment and removal, factor enforcement, recovery-code cleanup, session revocation, and protected Owner approval");
  } finally {delete process.env.WALSHKEN_OPTIONAL_ADMIN_MFA_ENABLED;}
  await resetLimits();
  const nonExisting=account("nonexisting-user");
  for(let n=0;n<6;n++) await request("session/login",401,nonExisting,{identifier:n%2?nonExisting.email.toUpperCase():nonExisting.email,password:nonExisting.password});
  await login(nonExisting,429);
  console.log("PASS username onboarding, 48-hour one-time passwords, enrollment-only sessions, all built-in MFA levels, administrator-assisted recovery, legacy email, expiration, role changes, throttling and revocation");
}
