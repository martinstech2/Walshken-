import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {requireCaseFilePreviewTarget} from "../lib/walshken/case-file-preview-target.ts";
import { workspaceDatabase } from "../lib/walshken/database.ts";

const schema = "walshken_client_qa";
const projectRef = "ssggjxyexwkshtcypsaq";
const login = `${schema}_runtime`;
const direct = `postgresql://${login}:fixture@db.${projectRef}.supabase.co:5432/postgres?sslmode=verify-full`;
assert.doesNotThrow(() => requireCaseFilePreviewTarget(direct,schema,projectRef));
for (const [url, expectedSchema, expectedProject] of [
  [direct,"public",projectRef],
  [direct,schema,undefined],
  [direct,schema,"aaaaaaaaaaaaaaaaaaaa"],
  [direct.replaceAll(projectRef,"aaaaaaaaaaaaaaaaaaaa"),schema,"aaaaaaaaaaaaaaaaaaaa"],
  [direct.replace("db.","wrong."),schema,projectRef],
  [direct.replace(login,"postgres"),schema,projectRef],
  [direct.replace("/postgres","/other"),schema,projectRef],
  [direct.replace(":fixture@",":@"),schema,projectRef],
  ["invalid",schema,projectRef],
]) assert.throws(() => requireCaseFilePreviewTarget(url,expectedSchema,expectedProject),{code:"CASE_FILE_PREVIEW_TARGET_MISMATCH"});
console.log("PASS Preview accepts only the existing Walshken project with the dedicated client QA schema login");

const pausedEnv = {
  VERCEL_ENV: "preview",
  WALSHKEN_CASE_FILE_ENABLED: "1",
  WALSHKEN_CLIENT_PREVIEW_SCHEMA: schema,
  WALSHKEN_CLIENT_PREVIEW_PROJECT_REF: projectRef,
  WALSHKEN_PREVIEW_DATABASE_PAUSED: "1",
  WALSHKEN_VERIFY_SERVER_INTEGRATIONS: "read-only",
  DATABASE_URL: "postgresql://fixture:fixture@preview-paused.invalid:5432/postgres",
};
Object.assign(process.env, pausedEnv);
assert.equal(workspaceDatabase(), null, "Paused Preview must skip even a configured PostgreSQL target");
delete process.env.DATABASE_URL;
assert.equal(workspaceDatabase(), null, "Paused Preview must skip the local test database as well");
process.env.DATABASE_URL = pausedEnv.DATABASE_URL;
process.env.VERCEL_ENV = "production";
assert.ok(workspaceDatabase(), "The Preview setting must not disable a production connection");

const verifyDeployment = (env) => spawnSync(process.execPath, ["--import", "tsx", "scripts/verify-deployment-providers.mjs"], {
  encoding: "utf8", env: { ...process.env, ...env }, timeout: 15_000,
});
const pausedBuild = verifyDeployment(pausedEnv);
assert.equal(pausedBuild.status, 0, pausedBuild.stderr);
assert.match(pausedBuild.stdout, /database and provider access paused/);
const connectedBuild = verifyDeployment({ ...pausedEnv, WALSHKEN_PREVIEW_DATABASE_PAUSED: "0" });
assert.equal(connectedBuild.status, 1, connectedBuild.stderr);
assert.match(connectedBuild.stderr, /CASE_FILE_PREVIEW_TARGET_MISMATCH/);
console.log("PASS paused Preview builds without database or provider access and connected Preview still requires the verified project and schema");
