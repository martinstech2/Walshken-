const walshkenProjectRef = "ssggjxyexwkshtcypsaq";
const walshkenPreviewSchema = "walshken_client_qa";
const walshkenPoolerHost = /^aws-\d+-us-west-2\.pooler\.supabase\.com$/;

export function normalizeDatabaseUrl(value: string): string {
  let normalized = value.trim();
  normalized = normalized.replace(/^(?:export\s+)?DATABASE_URL\s*=\s*/i, "").trim();
  if (normalized.length >= 2) {
    const first = normalized[0];
    const last = normalized[normalized.length - 1];
    if ((first === '"' || first === "'") && last === first) {
      normalized = normalized.slice(1, -1).trim();
    }
  }
  return normalized;
}

export function databaseUrlShape(value: string) {
  const raw = value.trim();
  const normalized = normalizeDatabaseUrl(value);
  let parsed = false;
  try {
    const url = new URL(normalized);
    parsed = url.protocol === "postgres:" || url.protocol === "postgresql:";
  } catch {
    // Report structural flags only; never emit credentials or raw URL text.
  }
  return {
    configured: Boolean(raw),
    rawStartsWithAssignment: /^(?:export\s+)?DATABASE_URL\s*=/i.test(raw),
    rawStartsWithPostgresScheme: /^postgres(?:ql)?:\/\//i.test(raw),
    wrappedInQuotes: raw.length >= 2 && (raw[0] === '"' || raw[0] === "'") && raw[raw.length - 1] === raw[0],
    containsWhitespace: /\s/.test(normalized),
    normalizedStartsWithPostgresScheme: /^postgres(?:ql)?:\/\//i.test(normalized),
    parseablePostgresUrl: parsed,
  };
}

type TargetPart = "CONFIG" | "URL" | "PROTOCOL" | "DATABASE" | "HOST" | "USER" | "PORT" | "PASSWORD" | "QUERY";

function mismatch(part: TargetPart) {
  return Object.assign(
    new Error("Case file Preview database target does not match the approved Walshken project and isolated schema."),
    { code: "CASE_FILE_PREVIEW_TARGET_MISMATCH", targetPart: part },
  );
}

export function requireCaseFilePreviewTarget(
  databaseUrl: string,
  schema: string | undefined,
  projectRef: string | undefined,
) {
  if (schema !== walshkenPreviewSchema || projectRef !== walshkenProjectRef) {
    throw mismatch("CONFIG");
  }

  let target: URL;
  try {
    target = new URL(normalizeDatabaseUrl(databaseUrl));
  } catch {
    throw mismatch("URL");
  }

  if (target.protocol !== "postgres:" && target.protocol !== "postgresql:") {
    throw mismatch("PROTOCOL");
  }
  if (target.pathname !== "/postgres") throw mismatch("DATABASE");

  const directHost = target.hostname === "db." + projectRef + ".supabase.co";
  const poolerHost = walshkenPoolerHost.test(target.hostname);
  if (!directHost && !poolerHost) throw mismatch("HOST");

  // The pooler login must still be the dedicated schema-scoped runtime role
  // for this exact Supabase project. No postgres/superuser login is accepted.
  const expectedUser = poolerHost
    ? schema + "_runtime." + projectRef
    : schema + "_runtime";
  if (target.username !== expectedUser) throw mismatch("USER");

  if (directHost && target.port && target.port !== "5432") throw mismatch("PORT");
  if (poolerHost && target.port !== "5432" && target.port !== "6543") {
    throw mismatch("PORT");
  }
  if (!target.password) throw mismatch("PASSWORD");
  if (["host", "user", "database", "dbname", "options"].some(
    (key) => target.searchParams.has(key),
  )) {
    throw mismatch("QUERY");
  }
}
