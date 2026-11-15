/**
 * Real write/read integration against local Docker Postgres ONLY.
 *
 * Run (after docker compose up + prisma db push with local URLs):
 *   npx tsx scripts/inventory-local-db.integration.ts
 *
 * Refuses to start unless DATABASE_URL/DIRECT_URL point at 127.0.0.1:54329/wego_erp_test.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import {
  GLOBAL_EXCLUSION_COUNT_DAY,
  GLOBAL_EXCLUSION_LOCATION_KEY,
  loadExcludedProductIds,
  restoreCountExclusion,
  resolveCountRoundScope,
  upsertCountExclusion,
} from "../src/lib/inventory/count-exclusions";
import {
  mergeShelfProductOrder,
  shouldClearPendingOrderAfterWrite,
} from "../src/lib/inventory/count-list-persist";

function assertLocalUrls() {
  const r = spawnSync(process.execPath, ["scripts/assert-local-test-db.mjs"], {
    env: process.env,
    encoding: "utf8",
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) {
    throw new Error("Refusing to run integration tests — local DB isolation not proven");
  }
}

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function tomorrowYmd(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function orderedPlacementIds(prisma: PrismaClient, locationId: string) {
  const rows = await prisma.inventoryProductOnLocation.findMany({
    where: { locationId },
    orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    select: { inventoryProductId: true, displayOrder: true },
  });
  return rows;
}

async function applyProductOrder(
  prisma: PrismaClient,
  locationId: string,
  frontIds: string[],
) {
  const shelfOrdered = (
    await prisma.inventoryProductOnLocation.findMany({
      where: { locationId },
      orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
      select: { inventoryProductId: true },
    })
  ).map((r) => r.inventoryProductId);
  const ordered = mergeShelfProductOrder(frontIds, shelfOrdered);
  await prisma.$transaction(
    ordered.map((productId, index) =>
      prisma.inventoryProductOnLocation.update({
        where: {
          inventoryProductId_locationId: {
            inventoryProductId: productId,
            locationId,
          },
        },
        data: { displayOrder: index + 1 },
      }),
    ),
  );
  return ordered;
}

async function main() {
  assertLocalUrls();

  const prisma = new PrismaClient();
  const results: { name: string; ok: boolean; detail?: string }[] = [];

  const mark = (name: string, ok: boolean, detail?: string) => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  };

  try {
    // Wipe only our tagged test rows (fresh db push is empty, but keep idempotent)
    await prisma.inventoryCountWorker.deleteMany({});
    await prisma.inventoryCount.deleteMany({});
    await prisma.inventoryCountSession.deleteMany({});
    await prisma.inventoryCountExclusion.deleteMany({});
    await prisma.inventoryProductOnLocation.deleteMany({});
    await prisma.inventoryProduct.deleteMany({});
    await prisma.inventoryLocation.deleteMany({});
    await prisma.user.deleteMany({ where: { email: "local-test-admin@wego.test" } });

    const admin = await prisma.user.create({
      data: {
        fullName: "Local Test Admin",
        email: "local-test-admin@wego.test",
        passwordHash: "not-used-local-test",
        role: "SUPER_ADMIN",
      },
    });

    const locA = await prisma.inventoryLocation.create({
      data: { name: "TEST-LOC-A", locationType: "WAREHOUSE", displayOrder: 1 },
    });
    const locB = await prisma.inventoryLocation.create({
      data: { name: "TEST-LOC-B", locationType: "STORE", displayOrder: 2 },
    });

    const products = await Promise.all(
      ["Alpha Flour", "Beta Sugar", "Gamma Oil", "Delta Yeast"].map((name, i) =>
        prisma.inventoryProduct.create({
          data: {
            name: `TEST-${name}`,
            nameHe: name,
            nameAr: name,
            unit: "kg",
            displayOrder: i + 1,
            minimumQuantity: 5,
          },
        }),
      ),
    );
    const [p1, p2, p3, p4] = products;

    for (const loc of [locA, locB]) {
      let order = 1;
      for (const p of products) {
        await prisma.inventoryProductOnLocation.create({
          data: {
            inventoryProductId: p!.id,
            locationId: loc.id,
            displayOrder: order++,
            minimumQuantity: 5,
          },
        });
      }
    }

    // Historical count (yesterday) for p2 — must survive global exclusion
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const histSession = await prisma.inventoryCountSession.create({
      data: {
        locationId: locA.id,
        locationName: locA.name,
        countDate: yesterday,
        productCount: 1,
        totalCountedQty: 12,
        status: "COMPLETED",
        countedByUserId: admin.id,
      },
    });
    const histCount = await prisma.inventoryCount.create({
      data: {
        inventoryProductId: p2!.id,
        locationId: locA.id,
        sessionId: histSession.id,
        countDate: yesterday,
        previousQuantity: 10,
        currentQuantity: 12,
        difference: 2,
        minimumQuantity: 5,
        countedByUserId: admin.id,
      },
    });

    const today = todayYmd();
    const tomorrow = tomorrowYmd();
    const scopeAToday = resolveCountRoundScope({ id: locA.id, name: locA.name }, today);
    const scopeBToday = resolveCountRoundScope({ id: locB.id, name: locB.name }, today);
    const scopeATomorrow = resolveCountRoundScope({ id: locA.id, name: locA.name }, tomorrow);

    // --- 1) Round exclude today, still hidden after "reopen" (reload exclusions) ---
    await upsertCountExclusion({
      productId: p1!.id,
      productName: p1!.name,
      reason: "round-test",
      removedById: admin.id,
      kind: "round",
      roundScope: scopeAToday,
    });
    const excludedTodayA = await loadExcludedProductIds(scopeAToday);
    mark(
      "round exclude persists on same day (loc A)",
      excludedTodayA.includes(p1!.id),
      `excluded=${excludedTodayA.length}`,
    );
    const excludedTodayB = await loadExcludedProductIds(scopeBToday);
    mark(
      "round exclude does NOT hide product on other location",
      !excludedTodayB.includes(p1!.id),
    );

    // --- 2) Next day: round exclusion gone ---
    const excludedTomorrowA = await loadExcludedProductIds(scopeATomorrow);
    mark(
      "round exclude returns on next count day",
      !excludedTomorrowA.includes(p1!.id),
    );

    // --- 3) Global exclude: hidden on all locations ---
    await upsertCountExclusion({
      productId: p2!.id,
      productName: p2!.name,
      reason: "global-test",
      removedById: admin.id,
      kind: "global",
    });
    const gA = await loadExcludedProductIds(scopeAToday);
    const gB = await loadExcludedProductIds(scopeBToday);
    const gTomorrow = await loadExcludedProductIds(scopeATomorrow);
    mark("global exclude hides on location A", gA.includes(p2!.id));
    mark("global exclude hides on location B", gB.includes(p2!.id));
    mark("global exclude still hides tomorrow", gTomorrow.includes(p2!.id));

    const globalRow = await prisma.inventoryCountExclusion.findFirst({
      where: {
        inventoryProductId: p2!.id,
        locationKey: GLOBAL_EXCLUSION_LOCATION_KEY,
        countDay: GLOBAL_EXCLUSION_COUNT_DAY,
        isRemoved: true,
      },
    });
    mark("global row uses sentinel keys", Boolean(globalRow));

    // Product + history untouched
    const productStill = await prisma.inventoryProduct.findUnique({ where: { id: p2!.id } });
    const histStill = await prisma.inventoryCount.findUnique({ where: { id: histCount.id } });
    const sessionStill = await prisma.inventoryCountSession.findUnique({
      where: { id: histSession.id },
    });
    mark("global exclude does not delete InventoryProduct", Boolean(productStill));
    mark(
      "global exclude does not alter historical InventoryCount qty",
      histStill?.currentQuantity === 12 && histStill.previousQuantity === 10,
    );
    mark("global exclude does not delete historical session", Boolean(sessionStill));

    // --- 4) Restore global ---
    const restored = await restoreCountExclusion({
      productId: p2!.id,
      kind: "global",
      restoredById: admin.id,
    });
    mark("global restore updates row", restored === 1);
    const afterRestoreA = await loadExcludedProductIds(scopeAToday);
    const afterRestoreB = await loadExcludedProductIds(scopeBToday);
    mark("after restore visible on A", !afterRestoreA.includes(p2!.id));
    mark("after restore visible on B", !afterRestoreB.includes(p2!.id));

    // --- 5) Product order persist + reload ---
    const before = await orderedPlacementIds(prisma, locA.id);
    assert.deepEqual(
      before.map((r) => r.inventoryProductId),
      [p1!.id, p2!.id, p3!.id, p4!.id],
    );
    const newOrder = [p3!.id, p1!.id, p4!.id, p2!.id];
    await applyProductOrder(prisma, locA.id, newOrder);
    const afterReload = await orderedPlacementIds(prisma, locA.id);
    mark(
      "product order persists after reload",
      afterReload.map((r) => r.inventoryProductId).join(",") === newOrder.join(","),
      afterReload.map((r) => r.displayOrder).join(","),
    );

    // Location B unchanged
    const orderB = await orderedPlacementIds(prisma, locB.id);
    mark(
      "order change isolated to location A",
      orderB.map((r) => r.inventoryProductId).join(",") ===
        [p1!.id, p2!.id, p3!.id, p4!.id].join(","),
    );

    // --- 6) Rapid reorder — last write wins (serialized drain semantics) ---
    let pending: string[] | null = [p4!.id, p3!.id, p2!.id, p1!.id];
    const rapid = [
      [p2!.id, p1!.id, p3!.id, p4!.id],
      [p1!.id, p4!.id, p2!.id, p3!.id],
      [p4!.id, p2!.id, p1!.id, p3!.id],
    ];
    for (const next of rapid) {
      pending = next.slice();
      const snapshot = pending.slice();
      await applyProductOrder(prisma, locA.id, snapshot);
      if (shouldClearPendingOrderAfterWrite({ pendingIds: pending, writtenIds: snapshot })) {
        pending = null;
      }
    }
    const rapidReload = await orderedPlacementIds(prisma, locA.id);
    const expectedLast = rapid[rapid.length - 1]!;
    mark(
      "rapid reorder keeps last saved order",
      rapidReload.map((r) => r.inventoryProductId).join(",") === expectedLast.join(","),
    );

    // --- 7) Count quantities unaffected by exclude/reorder ---
    const qtyBefore = await prisma.inventoryCount.findUnique({ where: { id: histCount.id } });
    await upsertCountExclusion({
      productId: p3!.id,
      productName: p3!.name,
      reason: "qty-guard",
      removedById: admin.id,
      kind: "round",
      roundScope: scopeAToday,
    });
    await applyProductOrder(prisma, locA.id, [p4!.id, p2!.id, p1!.id, p3!.id]);
    const qtyAfter = await prisma.inventoryCount.findUnique({ where: { id: histCount.id } });
    mark(
      "historical quantities unchanged after exclude+reorder",
      qtyBefore?.currentQuantity === qtyAfter?.currentQuantity &&
        qtyBefore?.previousQuantity === qtyAfter?.previousQuantity &&
        qtyBefore?.difference === qtyAfter?.difference,
    );

    // Fresh count save simulation (create new count line) — still intact product rows
    const liveCount = await prisma.inventoryCount.create({
      data: {
        inventoryProductId: p4!.id,
        locationId: locA.id,
        countDate: new Date(`${today}T10:00:00.000Z`),
        previousQuantity: 0,
        currentQuantity: 7,
        difference: 7,
        minimumQuantity: 5,
        countedByUserId: admin.id,
      },
    });
    const liveReload = await prisma.inventoryCount.findUnique({ where: { id: liveCount.id } });
    mark("new count quantity saved and readable", liveReload?.currentQuantity === 7);

    const failed = results.filter((r) => !r.ok);
    console.log("\n--- SUMMARY ---");
    console.log(`passed=${results.length - failed.length} failed=${failed.length}`);
    if (failed.length) {
      for (const f of failed) console.error(`FAIL: ${f.name}`);
      process.exitCode = 1;
    } else {
      console.log("ALL_LOCAL_DB_SCENARIOS_PASSED");
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
