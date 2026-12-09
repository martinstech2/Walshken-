# Walshken employee onboarding

## Review the roster

Use the supplied roster file as a private input to `ops/import-employee-roster.mjs`. The planner matches existing staff by exact case-insensitive email, reuses matching departments, and provides a snapshot fingerprint for review. It retains existing account passwords and role assignments. New staff start with the Employee role. Department names and designations come from the roster. Assign managers, divisions, offices, and any elevated role explicitly when the source establishes them.

Review shared or generic mailboxes, repeated names or mailbox local parts, and external addresses before releasing invitations. The plan records held rows. An approved roster input may include `approved_email_rows` with the exact reviewed row numbers. A Super Admin can also approve an exact current address in the invitation dashboard.

Use the private dry-run report to check the target, counts, proposed usernames, and matched accounts. Apply only the matching fingerprint. Keep input and credential reports outside the checkout. The credential report is created with private file permissions. For the administrator-distributed workflow, new eligible accounts receive unique permanent initial passwords using the existing scrypt implementation. A CSV report may be selected with an absolute .csv report path in apply mode; keep it on administrator-controlled encrypted storage. The dedicated `super-admin` account uses the existing MFA enrollment gate.

Use `--target local` for a disposable dry run or `--target preview` for a hosted dry run and import. The hosted mode requires `WALSHKEN_CLIENT_PREVIEW_PROJECT_REF=ssggjxyexwkshtcypsaq`, `WALSHKEN_CLIENT_PREVIEW_SCHEMA=walshken_client_qa`, and a restricted, TLS-verified `WALSHKEN_ONBOARDING_DATABASE_URL`. The CLI checks the exact host, login, schema, required migrations, and access outside the QA schema. Never substitute a production login.

## Approved existing Preview roster only

After verified backup, cleanup, and isolation checks, the authorized administrator can use `--existing-preview-roster --dedicated-admin` on both plan and apply. This mode requires the exact 42 existing imported profiles, ten retained mailbox-review records, and no other demo identities. It provisions missing passwords without changing the existing profile or mailbox review rows, without sending email, and without resetting existing credentials. It will refuse mismatched data or an unsafe target. Keep the generated file outside the repository and restrict access. The administrator must enroll their own authenticator; no automated MFA bypass or enrollment is used.

## Protect live staff and history

Run import verification in a disposable database or a verified isolated branch of the existing Walshken Supabase project. The import does not write to the shared production database. Apply the onboarding migration and review the runtime permissions for the isolated target before testing there.

The cleanup plan only archives an explicitly reviewed demo employee that has no protected references. It retains the employee identity and history, revokes outstanding sessions and codes, and records the action. The private input can specify `archive_employees`, `pause_custom_roles`, and `review_units` with exact record identifiers and review rationale. Explicitly reviewed unused custom roles can be paused. Organizational units are listed with dependency evidence so review can preserve department, designation, office and reporting history. Keep existing roles and reporting links in place where the screenshot contains no replacement.

## Send invitations

The dashboard is under **Employees → Employee onboarding** for a Super Admin with MFA. A release must apply the database migration before enabling onboarding. Saving Resend settings does not send invitations. For production delivery, enable `WALSHKEN_EMPLOYEE_ONBOARDING_SEND_ENABLED=1` only after the owner approves the rollout and configures a verified sender. The preview send action stays disabled. Each bulk send and retry requires an explicit confirmation in the dashboard.

Configure the signed Resend webhook shown in **Integrations** to track delivered, delayed, bounced, complained and failed receipts. Keep click tracking disabled for activation links. The dashboard distinguishes provider acceptance from delivery, and delivery from account activation. Invitations contain an individual link to set a password. The portal stores activation codes as digests and keeps any retry payload encrypted only while required.

Use `node scripts/verify-tests.mjs employee-onboarding employee-roster-import staff-identity` to recheck import, permissions, activation, mail gating, and receipt processing with an isolated database and a fake provider.

## Production Owner-authorized initial password issuance

In Employees → Employee onboarding → Invitation dashboard, the existing Owner (employee number WK-ADMIN-8D13CD95FE) has an initial-provisioning action. It requires an authenticated MFA session, current password, fresh authenticator code, explicit confirmation and the exact 42-profile / 10-hold snapshot. It refuses existing credentials, active invitations, changed identities or an occupied dedicated administrator username. Production-only and exact runtime/schema checks apply. The actual sign-in implementation, identity and MFA-gate checks, and session revocation run in the same transaction; any failure rolls back the issuance. The browser receives a one-time no-store CSV response. Do not refresh or close the tab during issuance; save the file to private encrypted storage and do not upload it. No mail is sent. The username super-admin begins as an Admin; enroll an authenticator and sign in with it, then the Owner can use the existing governance appointment mechanism from the dashboard. MFA and the actual appointment cannot be bypassed. The first CSV honestly identifies the administrator's initial role and required next steps. Existing accounts are not reset or reissued by this action.
