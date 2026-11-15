/**
 * Hard gate: refuse any DATABASE_URL / DIRECT_URL that is not the local Docker test DB.
 * Exit 0 only when both URLs are proven local-only.
 *
 * Expected:
 *   postgresql://wego_test:...@127.0.0.1:54329/wego_erp_test
 */
const REQUIRED_PORT = "54329";
const REQUIRED_DB = "wego_erp_test";
const REQUIRED_USER = "wego_test";
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost"]);

const FORBIDDEN_SUBSTRINGS = [
  "supabase.co",
  "supabase.com",
  "pooler.supabase",
  "aws-0-",
  "neon.tech",
  "railway.app",
  "vercel-storage",
  "sweet",
  "production",
  "prod-",
];

function fail(msg) {
  console.error(`ASSERT_LOCAL_TEST_DB_FAILED: ${msg}`);
  process.exit(1);
}

function assertUrl(label, raw) {
  const value = String(raw || "").trim();
  if (!value) fail(`${label} is missing`);

  const lower = value.toLowerCase();
  for (const bad of FORBIDDEN_SUBSTRINGS) {
    if (lower.includes(bad)) fail(`${label} contains forbidden token "${bad}"`);
  }

  let u;
  try {
    u = new URL(value);
  } catch {
    fail(`${label} is not a valid URL`);
  }

  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") {
    fail(`${label} must be postgres/postgresql`);
  }

  const host = u.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    fail(`${label} host must be 127.0.0.1 or localhost (got ${host})`);
  }

  if (u.port !== REQUIRED_PORT) {
    fail(`${label} port must be ${REQUIRED_PORT} (got ${u.port || "default"})`);
  }

  const dbName = decodeURIComponent(u.pathname.replace(/^\//, "").split("/")[0] || "");
  if (dbName !== REQUIRED_DB) {
    fail(`${label} database must be ${REQUIRED_DB} (got ${dbName})`);
  }

  if (decodeURIComponent(u.username) !== REQUIRED_USER) {
    fail(`${label} user must be ${REQUIRED_USER}`);
  }

  console.log(`OK ${label} -> ${host}:${u.port}/${dbName} user=${REQUIRED_USER}`);
}

assertUrl("DATABASE_URL", process.env.DATABASE_URL);
assertUrl("DIRECT_URL", process.env.DIRECT_URL);
console.log("LOCAL_TEST_DB_ISOLATION_CONFIRMED");
