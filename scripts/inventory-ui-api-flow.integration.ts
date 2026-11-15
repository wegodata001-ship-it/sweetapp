/**
 * Exercises the same HTTP APIs the inventory UI uses, with a real session cookie,
 * against the local Docker Postgres only.
 *
 * Prerequisites: next dev on 127.0.0.1:3000 with local DATABASE_URL + JWT_SECRET.
 */
import { spawnSync } from "node:child_process";

const BASE = process.env.UI_TEST_BASE_URL?.trim() || "http://127.0.0.1:3000";
const EMAIL = process.env.LOCAL_UI_TEST_EMAIL?.trim() || "ui-admin@wego.local.test";
const PASSWORD = process.env.LOCAL_UI_TEST_PASSWORD?.trim() ?? "";
if (!PASSWORD) {
  throw new Error("Set LOCAL_UI_TEST_PASSWORD in the shell — do not hardcode or commit passwords.");
}

function assertLocalDb() {
  const r = spawnSync(process.execPath, ["scripts/assert-local-test-db.mjs"], {
    env: process.env,
    encoding: "utf8",
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) throw new Error("DB isolation failed");
}

function parseSetCookie(res: Response): string[] {
  const anyHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === "function") {
    return anyHeaders.getSetCookie();
  }
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

function cookieHeader(cookies: string[]): string {
  return cookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
}

async function jsonFetch(
  path: string,
  opts: RequestInit & { cookie?: string } = {},
): Promise<{ status: number; body: any; setCookie: string[] }> {
  const headers = new Headers(opts.headers || {});
  if (opts.cookie) headers.set("cookie", opts.cookie);
  if (opts.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const res = await fetch(`${BASE}${path}`, { ...opts, headers });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, setCookie: parseSetCookie(res) };
}

function mark(name: string, ok: boolean, detail?: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
}

async function main() {
  assertLocalDb();
  const results: boolean[] = [];

  const login = await jsonFetch("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ identifier: EMAIL, password: PASSWORD }),
  });
  results.push(mark("login as local SUPER_ADMIN", login.status === 200 && login.body.ok === true));
  const cookie = cookieHeader(login.setCookie);
  if (!cookie) throw new Error("No session cookie from login");

  const shelves = await jsonFetch("/api/inventory/shelf-summaries", { cookie });
  const list = (shelves.body.data ?? []) as { name: string; locationId: string | null }[];
  const locA = list.find((s) => s.name === "TEST-LOC-A");
  const locB = list.find((s) => s.name === "TEST-LOC-B");
  results.push(mark("shelf-summaries returns TEST locations", Boolean(locA && locB), `n=${list.length}`));
  if (!locA?.locationId || !locB?.locationId) throw new Error("Missing location ids");

  const today = new Date().toISOString().slice(0, 10);
  const countA = await jsonFetch(
    `/api/inventory/monthly-count?locationId=${encodeURIComponent(locA.locationId)}&location=${encodeURIComponent(locA.name)}&countDate=${today}&page=1&pageSize=80`,
    { cookie },
  );
  const productsA = (countA.body.data ?? []) as { id: string; name: string }[];
  results.push(mark("open count list for TEST-LOC-A", countA.body.ok === true && productsA.length >= 3, `n=${productsA.length}`));
  const target = productsA.find((p) => p.name.includes("Alpha")) || productsA[0];
  if (!target) throw new Error("No product to exclude");

  const roundExclude = await jsonFetch("/api/inventory/count-exclusions", {
    method: "POST",
    cookie,
    body: JSON.stringify({
      inventoryProductId: target.id,
      exclusionScope: "round",
      locationId: locA.locationId,
      location: locA.name,
      countDate: today,
    }),
  });
  results.push(mark("UI API: exclude from current count", roundExclude.body.ok === true));

  const reloadA = await jsonFetch(
    `/api/inventory/monthly-count?locationId=${encodeURIComponent(locA.locationId)}&location=${encodeURIComponent(locA.name)}&countDate=${today}&page=1&pageSize=80`,
    { cookie },
  );
  const reloadIds = ((reloadA.body.data ?? []) as { id: string }[]).map((p) => p.id);
  results.push(mark("after reopen same day: product stays hidden", !reloadIds.includes(target.id)));

  const globalTarget =
    productsA.find((p) => p.name.includes("Beta")) ||
    productsA.find((p) => p.id !== target.id) ||
    productsA[1];
  if (!globalTarget) throw new Error("No product for global exclude");

  const globalExclude = await jsonFetch("/api/inventory/count-exclusions", {
    method: "POST",
    cookie,
    body: JSON.stringify({
      inventoryProductId: globalTarget.id,
      exclusionScope: "global",
    }),
  });
  results.push(mark("UI API: exclude from all counts", globalExclude.body.ok === true));

  const countB = await jsonFetch(
    `/api/inventory/monthly-count?locationId=${encodeURIComponent(locB.locationId)}&location=${encodeURIComponent(locB.name)}&countDate=${today}&page=1&pageSize=80`,
    { cookie },
  );
  const idsB = ((countB.body.data ?? []) as { id: string }[]).map((p) => p.id);
  results.push(mark("global exclude hidden on other location", !idsB.includes(globalTarget.id)));

  const restore = await jsonFetch(
    `/api/inventory/count-exclusions?inventoryProductId=${encodeURIComponent(globalTarget.id)}&exclusionScope=global`,
    { method: "DELETE", cookie },
  );
  results.push(mark("UI API: restore global exclusion", restore.body.ok === true));

  const afterRestoreB = await jsonFetch(
    `/api/inventory/monthly-count?locationId=${encodeURIComponent(locB.locationId)}&location=${encodeURIComponent(locB.name)}&countDate=${today}&page=1&pageSize=80`,
    { cookie },
  );
  const idsB2 = ((afterRestoreB.body.data ?? []) as { id: string }[]).map((p) => p.id);
  results.push(mark("after restore visible on other location", idsB2.includes(globalTarget.id)));

  const ordered = ((reloadA.body.data ?? []) as { id: string }[]).map((p) => p.id);
  const reordered = [...ordered].reverse();
  const orderSave = await jsonFetch("/api/inventory/product-order", {
    method: "PATCH",
    cookie,
    body: JSON.stringify({
      productIds: reordered,
      locationId: locA.locationId,
      location: locA.name,
    }),
  });
  results.push(mark("UI API: save product order", orderSave.body.ok === true));

  const rapid1 = reordered;
  const rapid2 = [...reordered].reverse();
  const rapid3 = rapid2.length > 1 ? [rapid2[1]!, rapid2[0]!, ...rapid2.slice(2)] : rapid2;
  await jsonFetch("/api/inventory/product-order", {
    method: "PATCH",
    cookie,
    body: JSON.stringify({ productIds: rapid1, locationId: locA.locationId }),
  });
  await jsonFetch("/api/inventory/product-order", {
    method: "PATCH",
    cookie,
    body: JSON.stringify({ productIds: rapid2, locationId: locA.locationId }),
  });
  const lastOrder = await jsonFetch("/api/inventory/product-order", {
    method: "PATCH",
    cookie,
    body: JSON.stringify({ productIds: rapid3, locationId: locA.locationId }),
  });
  const savedOrder = (lastOrder.body.data?.productIds ?? []) as string[];
  results.push(
    mark(
      "rapid reorder last write wins",
      lastOrder.body.ok === true && savedOrder[0] === rapid3[0],
      `first=${savedOrder[0]}`,
    ),
  );

  const reopenOrder = await jsonFetch(
    `/api/inventory/monthly-count?locationId=${encodeURIComponent(locA.locationId)}&location=${encodeURIComponent(locA.name)}&countDate=${today}&page=1&pageSize=80`,
    { cookie },
  );
  const reopenIds = ((reopenOrder.body.data ?? []) as { id: string }[]).map((p) => p.id);
  results.push(
    mark(
      "order persists after reopen count",
      reopenIds[0] === savedOrder[0],
      `uiFirst=${reopenIds[0]}`,
    ),
  );

  const qtyProduct = reopenIds.find((id) => id !== target.id) || reopenIds[0];
  const saveQty = await jsonFetch("/api/inventory/monthly-count", {
    method: "POST",
    cookie,
    body: JSON.stringify({
      countDate: today,
      locationId: locA.locationId,
      location: locA.name,
      lines: [
        {
          inventoryProductId: qtyProduct,
          currentQuantity: 11,
        },
      ],
    }),
  });
  results.push(
    mark(
      "save count quantity via UI API",
      saveQty.body.ok === true,
      saveQty.body.error ? String(saveQty.body.error) : `status=${saveQty.status}`,
    ),
  );

  const failed = results.filter((x) => !x).length;
  console.log(`\n--- UI API FLOW SUMMARY ---`);
  console.log(`passed=${results.length - failed} failed=${failed}`);
  if (failed) process.exitCode = 1;
  else console.log("ALL_UI_API_FLOWS_PASSED");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
