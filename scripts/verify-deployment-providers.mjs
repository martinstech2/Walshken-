import { previewDatabasePaused } from "../lib/walshken/preview-database.ts";
import { databaseUrlShape, normalizeDatabaseUrl, requireCaseFilePreviewTarget } from "../lib/walshken/case-file-preview-target.ts";

const databasePaused = previewDatabasePaused();
if (databasePaused) console.log("Building Preview with database and provider access paused.");

function safeDatabaseTarget() {
  const raw = process.env.DATABASE_URL;
  if (!raw) return { configured: false };
  try {
    const url = new URL(normalizeDatabaseUrl(raw));
    return { configured: true, protocol: url.protocol, hostname: url.hostname,
      port: url.port || "default", username: url.username, database: url.pathname,
      passwordPresent: Boolean(url.password) };
  } catch { return { ...databaseUrlShape(raw), parseable: false }; }
}

if (!databasePaused && process.env.VERCEL_ENV === "preview" && process.env.WALSHKEN_CASE_FILE_ENABLED === "1") {
  const schema = process.env.WALSHKEN_CLIENT_PREVIEW_SCHEMA;
  try {
    if (!process.env.DATABASE_URL || !schema) {
      throw Object.assign(new Error("Case file Preview is missing its database configuration."), {
        code: !process.env.DATABASE_URL ? "CASE_FILE_DATABASE_URL_MISSING" : "CASE_FILE_SCHEMA_MISSING",
      });
    }
    requireCaseFilePreviewTarget(process.env.DATABASE_URL, schema, process.env.WALSHKEN_CLIENT_PREVIEW_PROJECT_REF);
    const { database } = await import("../lib/walshken/server.ts");
    const query = [
      "SELECT current_schema() AS schema_name, current_user AS login_name,",
      "to_regclass('client_cases') IS NOT NULL AS case_file_installed,",
      "NOT has_schema_privilege(current_user,current_schema(),'CREATE') AS restricted_login,",
      "NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class relation",
      "JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace",
      "WHERE namespace.nspname IN ('public','auth','storage','vault','walshken_private','walshken_role_qa')",
      "AND relation.relkind IN ('r','p','v','m','f')",
      "AND (has_table_privilege(current_user,relation.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",
      "OR has_any_column_privilege(current_user,relation.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS isolated_grants",
    ].join(" ");
    const scope = await database().prepare(query, []).first();
    if (scope?.schema_name !== schema || scope.login_name !== schema + "_runtime"
      || !scope.case_file_installed || !scope.restricted_login || !scope.isolated_grants) {
      throw Object.assign(new Error(), { code: "CASE_FILE_SCOPE_MISMATCH" });
    }
    console.log("PASS case file Preview database isolation and schema");
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{3,40}$/.test(error.code) ? error.code : "DATABASE_CONNECTION";
    const rawMessage = typeof error?.message === "string" ? error.message : "Unknown database preflight error";
    const safeMessage = rawMessage.replace(/postgres(?:ql)?:\/\/[^\s"'\x60]+/gi, "[redacted database URL]")
      .replace(/password\s*[=:]\s*[^\s,;]+/gi, "password=[redacted]").slice(0, 240);
    console.error("Case file Preview safe diagnostics", JSON.stringify({
      errorName: error instanceof Error ? error.name : "UnknownError",
      errorCode: typeof error?.code === "string" ? error.code : null,
      errorTargetPart: typeof error?.targetPart === "string" ? error.targetPart : null,
      errorMessage: safeMessage, databaseTarget: safeDatabaseTarget(),
      schemaConfigured: Boolean(schema),
      projectRefConfigured: Boolean(process.env.WALSHKEN_CLIENT_PREVIEW_PROJECT_REF),
    }));
    const reason = code === "28P01" ? "DATABASE_AUTHENTICATION"
      : /^Tenant or user not found/i.test(rawMessage) ? "POOLER_TENANT_UNAVAILABLE"
      : /^Client Portal Preview is missing an isolated database connection/.test(rawMessage) ? "CASE_FILE_LOGIN_MISMATCH" : code;
    throw new Error("Case file Preview could not verify its isolated database and migrations (" + reason + ").");
  }
}

const verification = databasePaused ? undefined : process.env.WALSHKEN_VERIFY_SERVER_INTEGRATIONS;
if (verification === '1' || verification === 'read-only') {
  const { liveKitSettings, recordingStorage, verifyLiveKitConnection, verifyPrivateStorageAccess, verifyRecordingStorage } = await import('../lib/walshken/livekit.ts');
  let providers;
  try {
    if (process.env.DATABASE_URL) {
      const { database } = await import('../lib/walshken/server.ts');
      const { documentStorage } = await import('../lib/walshken/document-storage.ts');
      const db = database();
      const [calling, recordings, documents] = await Promise.all([
        liveKitSettings(db), recordingStorage(db), documentStorage(db),
      ]);
      providers = { livekit: calling, 'recording-storage': recordings, 'document-storage': documents };
    } else {
      const settings = JSON.parse(process.env.WALSHKEN_SERVER_INTEGRATIONS ?? '{}');
      providers = { ...settings, 'document-storage': settings['document-storage-review'] };
    }
  } catch { throw new Error('Deployment provider settings could not be loaded securely.'); }
  for (const key of ['livekit', 'recording-storage', 'document-storage']) {
    if (!providers[key]) throw new Error("Required deployment provider is missing: " + key);
    try {
      if (key === 'livekit') await verifyLiveKitConnection(providers[key]);
      else if (verification === 'read-only') await verifyPrivateStorageAccess(providers[key]);
      else await verifyRecordingStorage(providers[key]);
    } catch { throw new Error("Deployment provider authentication or private-storage verification failed: " + key); }
    console.log("PASS deployment provider: " + key);
  }
}
