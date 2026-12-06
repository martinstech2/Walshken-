import { link, open, readFile, readdir, realpath, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Db } from "../lib/walshken/database.ts";
import { applyEmployeeRoster, planEmployeeRoster } from "../lib/walshken/employee-roster-import.ts";

const repository = fileURLToPath(new URL("../",import.meta.url));
const originalProject = "ssggjxyexwkshtcypsaq";

export async function localRosterDatabase() {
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
    await pg.exec("INSERT INTO organizations(id,name) VALUES('walshken','Walshken') ON CONFLICT DO NOTHING;");
    const driver = adapter(pg);
    return {db:new Db(async()=>driver),driver,close:()=>pg.close()};
  } catch(error) {
    await pg.close();
    throw error;
  }
}

async function approvedPreviewDatabase() {
  const branch = process.env.WALSHKEN_CASE_FILE_QA_BRANCH_REF;
  const schema = process.env.WALSHKEN_CLIENT_PREVIEW_SCHEMA;
  const token = process.env.WALSHKEN_ONBOARDING_SUPABASE_TOKEN;
  const target = new URL(process.env.WALSHKEN_ONBOARDING_DATABASE_URL ?? "about:blank");
  if (!branch || !/^[a-z0-9]{20}$/.test(branch) || branch===originalProject || schema!=="walshken_client_qa" || !token ||
      !["postgres:","postgresql:"].includes(target.protocol) || target.pathname!=="/postgres" || target.search || target.hash || !target.password) {
    throw new Error("Configure the operator URL, Management token and verified isolated Casework preview branch.");
  }
  const direct = target.hostname===`db.${branch}.supabase.co` && target.username==="postgres" && (!target.port || target.port==="5432");
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(target.hostname) && target.username===`postgres.${branch}` && target.port==="5432";
  if (!direct && !pooler) throw new Error("Use the exact isolated preview owner endpoint or session pooler supplied by Supabase.");
  const result = await fetch(`https://api.supabase.com/v1/projects/${originalProject}/branches`,{
    headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(10000),
  });
  if (!result.ok) throw new Error("Unable to verify the preview branch against the Walshken Supabase project.");
  const branches = await result.json();
  if (!Array.isArray(branches) || !branches.some(item=>item.project_ref===branch && item.parent_project_ref===originalProject &&
      item.is_default===false && item.with_data===false && !item.deletion_scheduled_at)) {
    throw new Error("The database must be a data-less development branch of the existing Walshken Supabase project.");
  }
  const {Client} = await import("pg");
  const ca = process.env.WALSHKEN_DATABASE_CA?.trim();
  const client = new Client({connectionString:target.href,ssl:{rejectUnauthorized:true,...(ca ? {ca}: {})},connectionTimeoutMillis:8000});
  await client.connect();
  try {
    await client.query('SET search_path TO "walshken_client_qa", pg_catalog');
    const {rows:[scope]} = await client.query(`SELECT current_schema() AS schema,
      to_regclass('client_preview_migration_ledger') IS NOT NULL AS baseline,
      to_regclass('staff_onboarding_roster') IS NOT NULL AS onboarding`);
    if (scope.schema!==schema || !scope.baseline || !scope.onboarding) throw new Error("Install the reviewed onboarding schema in the isolated branch first.");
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
    target:{type:"string"}, source:{type:"string"}, report:{type:"string"}, approve:{type:"string"}, "dedicated-admin":{type:"boolean"},
  }});
  const [mode] = positionals;
  if (positionals.length!==1 || !["plan","apply"].includes(mode) || !["local","preview"].includes(values.target)
    || !values.source || !values.report || (mode==="apply" && !values.approve)) {
    throw new Error("Usage: node --import tsx ops/import-employee-roster.mjs plan|apply --target local|preview --source /private/roster.json --report /private/report.json [--approve reviewed-plan-fingerprint] [--dedicated-admin]");
  }
  const reportPath = await privateOutput(values.report);
  const source = JSON.parse(await readFile(values.source,"utf8"));
  const local = values.target==="local";
  if (!local && values["dedicated-admin"] && process.env.WALSHKEN_STAFF_IDENTITY_ENABLED!=="1") {
    throw new Error("Staff username identity needs to be enabled on the isolated preview before creating its dedicated Super Admin.");
  }
  const {db,close} = await (local ? localRosterDatabase() : approvedPreviewDatabase());
  const pending = reportPath + ".pending";
  const report = async (data) => {
    const out = await open(pending,"wx",0o600);
    try {
      await out.writeFile(JSON.stringify({environment:local?"local disposable verification":"isolated preview",...data},null,2)+"\n");
      await out.sync();
    } finally { await out.close(); }
  };
  try {
    const options = {dedicatedAdmin:values["dedicated-admin"]};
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
