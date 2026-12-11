import { spawnSync } from "node:child_process";

const readiness = { WALSHKEN_TEST_READINESS: "1", WALSHKEN_TEST_EMPLOYMENT: "1" };
const enterprise = { ...readiness, WALSHKEN_TEST_ENTERPRISE: "1", WALSHKEN_TEST_ENTERPRISE_ONLY: "1" };
const suites = {
  "screen-sharing": ["tests/verify-screen-sharing.mjs"],
  "staff-chat-realtime": ["tests/verify-staff-chat-realtime.mjs"],
  "staff-chat-productivity": ["tests/verify-staff-chat-productivity.mjs"],
  "staff-chat-extras": ["tests/verify-staff-chat-extras.mjs"],
  "staff-web-push": ["tests/verify-staff-web-push.mjs"],
  "staff-team-lifecycle": ["tests/verify-staff-team-lifecycle.mjs"],
  "workspace-roles": ["tests/verify-workspace-roles.mjs"],
  "client-production-access": ["tests/verify-production-client-access.mjs"],
  "case-file-overview": ["tests/verify-case-file-overview.mjs"],
  "case-file-preview-target": ["tests/verify-case-file-preview-target.mjs"],
  "client-security-phase-two": ["tests/verify-client-security-phase-two.mjs"],
  "client-communication": ["tests/verify-client-communication.mjs"],
  "client-journey": ["tests/verify-client-journey.mjs"],
  "client-cases": ["tests/verify-client-cases.mjs"],
  "client-case-followups": ["tests/verify-client-case-followups.mjs"],
  "client-appointments": ["tests/verify-client-appointments.mjs"],
  "client-calls": ["tests/verify-client-calls.mjs"],
  "client-documents": ["tests/verify-client-documents.mjs"],
  "client-integrations": ["tests/verify-client-integrations.mjs"],
  "client-finance": ["tests/verify-client-finance.mjs"],
  "client-identity": ["tests/verify-client-identity.mjs"],
  "public-seo": ["tests/verify-public-seo.mjs"],
  staff: ["tests/verify-staff.mjs"],
  "staff-identity": ["tests/verify-staff.mjs", { WALSHKEN_TEST_STAFF_IDENTITY: "1" }],
  "employee-onboarding": ["tests/verify-employee-onboarding.mjs"],
  "owner-roster-provisioning": ["tests/verify-owner-roster-provisioning.mjs"],
  "roster-credential-rotation": ["tests/verify-roster-credential-rotation.mjs"],
  "employee-roster-import": ["tests/verify-employee-roster-import.mjs"],
  "staff-search": ["tests/verify-staff-search.mjs"],
  "management-teams": ["tests/verify-staff.mjs", { WALSHKEN_TEST_MANAGEMENT_TEAMS: "1" }],
  "preview-maintenance-auth": ["tests/verify-preview-maintenance-auth.mjs"],
  "preview-reminder-scheduler": ["tests/verify-preview-reminder-scheduler.mjs"],
  performance: ["tests/verify-staff-performance.mjs"],
  notifications: ["tests/verify-staff.mjs", { WALSHKEN_TEST_NOTIFICATIONS: "1" }],
  messages: ["tests/verify-messages.mjs"],
  "communication-governance": ["tests/verify-messages.mjs", { WALSHKEN_TEST_COMMUNICATION_GOVERNANCE: "1" }],
  calls: ["tests/verify-livekit.mjs"],
  documents: ["tests/verify-documents.mjs"],
  tasks: ["tests/verify-tasks.mjs"],
  workforce: ["tests/verify-workforce.mjs"],
  payroll: ["tests/verify-payroll.mjs"],
  holidays: ["tests/verify-holidays.mjs"],
  employment: ["tests/verify-holidays.mjs", readiness],
  "country-payroll": ["tests/verify-country-payroll.mjs"],
  enterprise: ["tests/verify-holidays.mjs", enterprise],
  completion: ["tests/verify-holidays.mjs", { ...enterprise, WALSHKEN_TEST_SOURCE: "1", WALSHKEN_TEST_FINAL_OPS: "1" }],
};

const requested = process.argv.slice(2);
// Completion includes the enterprise suite; run it once in the aggregate gate.
const selected = requested.length ? requested : Object.keys(suites).filter(name => name !== "enterprise");
if (selected.some(name => !Object.hasOwn(suites, name))) {
  console.error(`Unknown test suite. Available suites: ${Object.keys(suites).join(", ")}`);
  process.exit(1);
}

// Tests create disposable PGlite databases and their own random credentials.
// Never let a developer's or deployment's live connection leak into a fixture.
const runtimeKeys = new Set([
  "PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT",
  "TZ", "CI", "FORCE_COLOR", "NO_COLOR",
]);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => runtimeKeys.has(key)));
env.NODE_ENV = "test";

// Each suite runs in its own process and disposable database. Report every
// failure, without allowing a failing test to pass the release gate.
const failures = [];
for (const name of selected) {
  const [file, flags = {}] = suites[name];
  console.log(`\nRunning ${name} with isolated test configuration`);
  const result = spawnSync(process.execPath, ["--import", "tsx", file], {
    cwd: process.cwd(), env: { ...env, ...flags }, stdio: "inherit", timeout: 300_000,
  });
  if (result.error || result.signal || result.status !== 0) {
    console.error(`Test suite failed: ${name}${result.signal ? ` (${result.signal})` : ""}`);
    failures.push(name);
  }
}
if (failures.length) {
  console.error(`\nFAIL ${failures.length} of ${selected.length} isolated test suites: ${failures.join(", ")}`);
  process.exit(1);
}
console.log(`\nPASS ${selected.length} isolated test suites`);
