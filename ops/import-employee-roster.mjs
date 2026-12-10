import { link, open, readFile, readdir, realpath, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Db } from "../lib/walshken/database.ts";
import { applyEmployeeRoster, planEmployeeRoster } from "../lib/walshken/employee-roster-import.ts";

const repository = fileURLToPath(new URL("../",import.meta.url));
const originalProject = "ssggjxyexwkshtcypsaq";

export async function localRosterDatabase(extraMigrations = []) {
  const {PGlite} = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const adapter = connection => ({
    async query(sql, values) {
      const row = await connection.query(sql,values);
      return {rows:row.rows,count:row.affectedRows ?? 0};
    },
    transaction: work => connection.transaction ? connection.transaction(tx=>work(adapter(tx))) : work(adapter(connection)),
  });
  try {
    await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
    const drizzle = resolve(repository,"drizzle");
    for (const file of (await readdir(drizzle)).filter(name=>name.endsWith(".sql")).sort()) {
      await pg.exec((await readFile(resolve(drizzle,file),"utf8")).replaceAll("--> statement-breakpoint",""));
    }
    for (const file of ["20261201110000_custom_staff_roles.sql","20261201110500_staff_username_identity.sql",
      "20261201110501_staff_username_identifier_required.sql","20261206090000_staff_employee_onboarding.sql"]) {
      await pg.exec(await readFile(resolve(repository,"supabase/migrations",file),"utf8"));
    }
    await pg.exec(`
      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS shift_id text;
      ALTER TABLE breaks ADD COLUMN IF NOT EXISTS voided_at text;
      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS release_stage text NOT NULL DEFAULT 'preview';
      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS workflow_version integer NOT NULL DEFAULT 1;
      CREATE TABLE IF NOT EXISTS shifts (
        id text PRIMARY KEY, org_id text NOT NULL, employee_id text NOT NULL,
        starts_at text NOT NULL, ends_at text NOT NULL, state text NOT NULL DEFAULT 'Published',
        release_stage text NOT NULL DEFAULT 'preview', workflow_version integer NOT NULL DEFAULT 1
      );
      ALTER TABLE shifts ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'Published';
      ALTER TABLE shifts ADD COLUMN IF NOT EXISTS release_stage text NOT NULL DEFAULT 'preview';
      ALTER TABLE shifts ADD COLUMN IF NOT EXISTS workflow_version integer NOT NULL DEFAULT 1;
    `);
    await pg.exec("CREATE ROLE walshken_client_qa_runtime NOLOGIN; CREATE ROLE walshken_production_app NOLOGIN;");
    for (const migration of extraMigrations) {
      if (!migration.startsWith("ops/screen-sharing/")) throw new Error("Only monitoring fixture migrations are allowed.");
      await pg.exec(await readFile(resolve(repository,migration),"utf8"));
    }
    await pg.exec("INSERT INTO organizations(id,name) VALUES('walshken','Walshken') ON CONFLICT DO NOTHING;");
    const driver = adapter(pg);
    return {db:new Db(async()=>driver),driver,close:()=>pg.close()};
  } catch(error) {
    await pg.close();
    throw error;
  }
}

async function approvedPreviewDatabase() {
  const projectRef = process.env.WALSHKEN_CLIENT_PREVIEW_PROJECT_REF;
  const schema = process.env.WALSHKEN_CLIENT_PREVIEW_SCHEMA;
  const target = new URL(process.env.WALSHKEN_ONBOARDING_DATABASE_URL ?? process.env.DATABASE_URL ?? "about:blank");
  if (projectRef !== originalProject || schema !== "walshken_client_qa"
    || !["postgres:","postgresql:"].includes(target.protocol) || target.pathname !== "/postgres"
    || target.hostname !== `db.${projectRef}.supabase.co` || target.username !== `${schema}_runtime`
    || (target.port && target.port !== "5432") || !target.password || target.search || target.hash) {
    throw new Error("Configure the restricted TLS database URL for the existing Walshken Preview schema.");
  }
  const {Client} = await import("pg");
  const ca = process.env.WALSHKEN_DATABASE_CA?.trim();
  const client = new Client({connectionString:target.href,ssl:{rejectUnauthorized:true,...(ca ? {ca}: {})},connectionTimeoutMillis:8000});
  await client.connect();
  try {
    await client.query('SET search_path TO "walshken_client_qa", pg_catalog');
    const {rows:[scope]} = await client.query(`SELECT current_schema() AS schema,current_user AS login_name,
      to_regclass('client_preview_migration_ledger') IS NOT NULL AS baseline,
      to_regclass('staff_onboarding_roster') IS NOT NULL AS onboarding,
      NOT has_schema_privilege(current_user,current_schema(),'CREATE') AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_roles r WHERE r.rolname=current_user AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
      ) AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('public','auth','storage','net','cron','vault','walshken_private','walshken_role_qa') AND c.relkind IN ('r','p','v','m','f')
        AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
      ) AS isolated`);
    if (scope.schema!==schema || scope.login_name!==`${schema}_runtime` || !scope.baseline || !scope.onboarding || !scope.isolated) {
      throw new Error("Install and verify the restricted onboarding schema in the existing Walshken project first.");
    }
    const query = async (sql, values) => {
      const row = await client.query(sql,values);
      return {rows:row.rows,count:row.rowCount ?? 0};
    };
    const tx = {query,transaction:work=>work(tx)};
    return {db:new Db(async()=>({
      query,
      async transaction(work) {
        await client.query("BEGIN");
        try {
          const result = await work(tx);
          await client.query("COMMIT");
          return result;
        } catch(error) {
          await client.query("ROLLBACK").catch(()=>undefined);
          throw error;
        }
      },
    })),close:()=>client.end()};
  } catch(error) {
    await client.end();
    throw error;
  }
}

async function privateOutput(value) {
  if (!value || !isAbsolute(value)) throw new Error("Choose an absolute path for the private report.");
  const parent = await realpath(dirname(resolve(value)));
  const path = resolve(parent,basename(value));
  const offset = relative(repository,path);
  if (!offset || (!isAbsolute(offset) && offset !== ".." && !offset.startsWith("../"))) {
    throw new Error("Keep roster and credential reports outside the Git checkout.");
  }
  return path;
}

async function main() {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{
    target:{type:"string"}, source:{type:"string"}, report:{type:"string"}, approve:{type:"string"}, "dedicated-admin":{type:"boolean"}, "existing-preview-roster":{type:"boolean"},
  }});
  const [mode] = positionals;
  if (positionals.length!==1 || !["plan","apply"].includes(mode) || !["local","preview"].includes(values.target)
    || !values.source || !values.report || (mode==="apply" && !values.approve)) {
    throw new Error("Usage: node --import tsx ops/import-employee-roster.mjs plan|apply --target local|preview --source /private/roster.json --report /private/report.json [--approve reviewed-plan-fingerprint] [--dedicated-admin] [--existing-preview-roster]");
  }
  const reportPath = await privateOutput(values.report);
  const source = JSON.parse(await readFile(values.source,"utf8"));
  const local = values.target==="local";
  if (values["existing-preview-roster"] && (local || !values["dedicated-admin"])) throw new Error("Existing roster provisioning is limited to the approved hosted Preview and dedicated administrator.");
  if (mode === "plan" && /\.csv$/i.test(reportPath)) throw new Error("Use a JSON file for the reviewed dry-run plan.");
  if (!local && values["dedicated-admin"] && process.env.WALSHKEN_STAFF_IDENTITY_ENABLED!=="1") {
    throw new Error("Staff username identity needs to be enabled on the isolated preview before creating its dedicated Super Admin.");
  }
  const {db,close} = await (local ? localRosterDatabase() : approvedPreviewDatabase());
  const pending = reportPath + ".pending";
  const report = async (data) => {
    const out = await open(pending,"wx",0o600);
    try {
      if (mode === "apply" && /\.csv$/i.test(reportPath)) {
        const cell = value => { const s=String(value ?? ""); return '"'+(/^[=+\-@\t\r]/.test(s)?"'"+s:s).replaceAll('"','""')+'"'; };
        const headers=["Name","Work email","Username","Permanent initial password","Department","Designation","System role","Account status","Mailbox review warning"];
        const lines=[headers.map(cell).join(","),...data.accounts.map(a=>[a.name,a.email,a.username,a.initialPassword,a.department,a.designation,a.role,a.activationStatus,a.hold].map(cell).join(","))];
        await out.writeFile(lines.join("\r\n")+"\r\n");
      } else await out.writeFile(JSON.stringify({environment:local?"local disposable verification":"isolated preview",...data},null,2)+"\n");
      await out.sync();
    } finally { await out.close(); }
  };
  try {
    const options = {dedicatedAdmin:values["dedicated-admin"],existingPreviewRoster:values["existing-preview-roster"]};
    let summary;
    if (mode==="plan") {
      const plan = await planEmployeeRoster(db,source,options);
      await report({
        fingerprint:plan.fingerprint, totals:plan.totals, cleanup:plan.cleanup, cleanupRoles:plan.cleanupRoles,
        unitReview:plan.unitReview, inventory:plan.inventory,
        accounts:plan.selected.map(({row,display_name,email,username,department,designation,role,activationStatus,hold})=>({
          row,name:display_name,email,username,department,designation,role,activationStatus,hold,
        })),
        dedicatedSuperAdmin:plan.admin==="create"?"Pending creation":plan.admin?"Existing account retained":"Omitted",
      });
      summary = {mode:values.target,rows:plan.totals.employees,fingerprint:plan.fingerprint};
    } else {
      const applied = await applyEmployeeRoster(db,source,values.approve,options,report);
      summary = {mode:values.target,...applied};
    }
    await link(pending,reportPath);
    await unlink(pending);
    process.stdout.write(JSON.stringify(summary)+"\n");
  } finally { await close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) main().catch(error=>{
  // Database diagnostics can contain identity values. Console output stays generic.
  const publicMessage = error?.code ? "Database operation failed. Review the target, migration, and private input." : error?.message;
  process.stderr.write((publicMessage || "Roster operation failed.")+"\n");
  process.exitCode = 1;
});
