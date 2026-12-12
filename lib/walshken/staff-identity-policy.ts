import type { Role } from "./catalog";

export const staffIdentityEnabled = () => process.env.WALSHKEN_STAFF_IDENTITY_ENABLED === "1";
export const protectedStaffRole = (role: Role) => role === "super_admin" || role === "admin";
// Existing opt-in policy for regular Admin enrollment. Super Admin enrollment
// is optional in staff identity; fresh-factor checks for protected operations
// remain separate from the sign-in policy.
export const optionalAdminMfaEnabled = () => staffIdentityEnabled() && process.env.WALSHKEN_OPTIONAL_ADMIN_MFA_ENABLED === "1";
type StaffMfaIdentity = {role:Role;employee_no?:string;it_super_admin?:boolean};
export const protectedStaffOwner = (actor:StaffMfaIdentity) => actor.role==="super_admin" &&
  (actor.employee_no==="WK-ADMIN-8D13CD95FE" || actor.employee_no==="WK-001");
// Optional enrollment never means bypassing an already enabled authenticator.
export const staffMfaChallengeApplies = (actor:StaffMfaIdentity) =>
  protectedStaffRole(actor.role) && actor.it_super_admin!==true;
export const loginUsernamePattern = /^[a-z0-9][a-z0-9._-]{0,59}$/;
