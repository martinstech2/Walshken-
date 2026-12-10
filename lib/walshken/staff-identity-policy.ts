import type { Role } from "./catalog";

export const staffIdentityEnabled = () => process.env.WALSHKEN_STAFF_IDENTITY_ENABLED === "1";
export const protectedStaffRole = (role: Role) => role === "super_admin" || role === "admin";
// Opt-in release flag: only the new staff identity system changes its enrollment policy.
// The designated Owner and the original workspace bootstrap administrator remain protected.
export const optionalAdminMfaEnabled = () => staffIdentityEnabled() && process.env.WALSHKEN_OPTIONAL_ADMIN_MFA_ENABLED === "1";
type StaffMfaIdentity = {role:Role;employee_no?:string;it_super_admin?:boolean};
export const protectedStaffOwner = (actor:StaffMfaIdentity) => actor.role==="super_admin" &&
  (actor.employee_no==="WK-ADMIN-8D13CD95FE" || actor.employee_no==="WK-001");
// Optional enrollment never means bypassing an already enabled authenticator.
export const staffMfaChallengeApplies = (actor:StaffMfaIdentity) =>
  protectedStaffRole(actor.role) && (optionalAdminMfaEnabled() || actor.it_super_admin!==true);
export const loginUsernamePattern = /^[a-z0-9][a-z0-9._-]{0,59}$/;
