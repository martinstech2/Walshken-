const walshkenProjectRef = "ssggjxyexwkshtcypsaq";
const walshkenPreviewSchema = "walshken_client_qa";

type TargetPart = "CONFIG" | "URL" | "PROTOCOL" | "DATABASE" | "HOST" | "USER" | "PORT" | "PASSWORD" | "QUERY";

function mismatch(part: TargetPart) {
  return Object.assign(new Error("Case file Preview database target does not match the approved Walshken project and isolated schema."), {
    code: `CASE_FILE_PREVIEW_${part}_MISMATCH`,
  });
}

export function requireCaseFilePreviewTarget(databaseUrl: string, schema: string | undefined, projectRef: string | undefined) {
  if (schema !== walshkenPreviewSchema || projectRef !== walshkenProjectRef) throw mismatch("CONFIG");

  let target: URL;
  try {
    target = new URL(databaseUrl);
  } catch {
    throw mismatch("URL");
  }
  if (!["postgres:", "postgresql:"].includes(target.protocol)) throw mismatch("PROTOCOL");
  if (target.pathname !== "/postgres") throw mismatch("DATABASE");
  if (target.hostname !== `db.${projectRef}.supabase.co`) throw mismatch("HOST");
  if (target.username !== `${schema}_runtime`) throw mismatch("USER");
  if (target.port && target.port !== "5432") throw mismatch("PORT");
  if (!target.password) throw mismatch("PASSWORD");
  if (["host", "user", "database", "dbname", "options"].some(key => target.searchParams.has(key))) throw mismatch("QUERY");
}
