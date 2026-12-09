const walshkenProjectRef = "ssggjxyexwkshtcypsaq";
const walshkenPreviewSchema = "walshken_client_qa";
const walshkenPoolerHost = "aws-0-us-west-2.pooler.supabase.com";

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

  // Supabase direct connections use the bare role name. The IPv4-compatible
  // shared pooler uses role.project-ref; accept only this project's pooler.
  const directHost = target.hostname === `db.${projectRef}.supabase.co`;
  const poolerHost = target.hostname === walshkenPoolerHost;
  if (!directHost && !poolerHost) throw mismatch("HOST");

  const expectedUser = poolerHost ? `${schema}_runtime.${projectRef}` : `${schema}_runtime`;
  if (target.username !== expectedUser) throw mismatch("USER");
  if (directHost && target.port && target.port !== "5432") throw mismatch("PORT");
  if (poolerHost && !["5432", "6543"].includes(target.port)) throw mismatch("PORT");
  if (!target.password) throw mismatch("PASSWORD");
  if (["host", "user", "database", "dbname", "options"].some(key => target.searchParams.has(key))) throw mismatch("QUERY");
}
