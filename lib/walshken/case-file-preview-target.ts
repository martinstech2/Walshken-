const walshkenProjectRef = "ssggjxyexwkshtcypsaq";
const walshkenPreviewSchema = "walshken_client_qa";

export function requireCaseFilePreviewTarget(databaseUrl: string, schema: string | undefined, projectRef: string | undefined) {
  const mismatch = () => Object.assign(new Error("Case file Preview database target does not match the approved Walshken project and isolated schema."), {
    code: "CASE_FILE_PREVIEW_TARGET_MISMATCH",
  });
  if (schema !== walshkenPreviewSchema || projectRef !== walshkenProjectRef) throw mismatch();

  let target: URL;
  try {
    target = new URL(databaseUrl);
  } catch {
    throw mismatch();
  }
  if (!["postgres:", "postgresql:"].includes(target.protocol) || target.pathname !== "/postgres"
    || target.hostname !== `db.${projectRef}.supabase.co` || target.username !== `${schema}_runtime`
    || (target.port && target.port !== "5432") || !target.password) throw mismatch();
  if (["host", "user", "database", "dbname", "options"].some(key => target.searchParams.has(key))) throw mismatch();
}
