/**
 * Isolated local-DB check for قائمة الكعك dated 28/12.
 * Refuses to run unless DATABASE_URL/DIRECT_URL are the local test DB.
 *
 *   npx tsx scripts/cake-list-previous-qty.integration.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { PrismaClient, type InventoryProduct } from "@prisma/client";
import {
  formatCountSessionCopyText,
  listSessionsForCopy,
} from "../src/lib/inventory/count-copy-service";
import { israelDayStartUtc } from "../src/lib/inventory/count-history-audit";

const PREFIX = "CAKE28TEST";
const PRODUCT_COUNT = 65;
const COUNTED_ON_28 = 40;
const NEVER_COUNTED = 3;

function assertLocalUrls() {
  const r = spawnSync(process.execPath, ["scripts/assert-local-test-db.mjs"], {
    env: process.env,
    encoding: "utf8",
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) {
    throw new Error("Refusing to run — local DB isolation not proven");
  }
}

async function cleanup(prisma: PrismaClient) {
  const locations = await prisma.inventoryLocation.findMany({
    where: { name: { startsWith: PREFIX } },
    select: { id: true },
  });
  const locationIds = locations.map((row) => row.id);
  const products = await prisma.inventoryProduct.findMany({
    where: { name: { startsWith: PREFIX } },
    select: { id: true },
  });
  const productIds = products.map((row) => row.id);
  if (productIds.length > 0) {
    await prisma.inventoryCount.deleteMany({
      where: { inventoryProductId: { in: productIds } },
    });
  }
  if (locationIds.length > 0) {
    await prisma.inventoryCountSession.deleteMany({
      where: { locationId: { in: locationIds } },
    });
    await prisma.inventoryProductOnLocation.deleteMany({
      where: { locationId: { in: locationIds } },
    });
    await prisma.inventoryLocation.deleteMany({
      where: { id: { in: locationIds } },
    });
  }
  if (productIds.length > 0) {
    await prisma.inventoryProduct.deleteMany({
      where: { id: { in: productIds } },
    });
  }
}

async function main() {
  assertLocalUrls();
  const prisma = new PrismaClient();
  await cleanup(prisma);

  try {
    const shop = await prisma.inventoryLocation.create({
      data: { name: `${PREFIX}-قائمة الكعك محل البيع`, locationType: "STORE" },
    });
    const warehouse = await prisma.inventoryLocation.create({
      data: { name: `${PREFIX}-مخزن آخر`, locationType: "WAREHOUSE" },
    });

    const products: InventoryProduct[] = [];
    for (let i = 0; i < PRODUCT_COUNT; i++) {
      const name = `${PREFIX}-صنف-${String(i + 1).padStart(2, "0")}`;
      products.push(
        await prisma.inventoryProduct.create({
          data: {
            name,
            nameAr: name,
            placements: {
              create: [
                {
                  locationId: shop.id,
                  displayOrder: i,
                  createdAt: israelDayStartUtc("2026-12-01"),
                },
                {
                  locationId: warehouse.id,
                  displayOrder: i,
                  createdAt: israelDayStartUtc("2026-12-01"),
                },
              ],
            },
          },
        }),
      );
    }

    const previouslyCounted = products.slice(0, PRODUCT_COUNT - NEVER_COUNTED);
    const neverCounted = products.slice(PRODUCT_COUNT - NEVER_COUNTED);
    const prevDay = israelDayStartUtc("2026-12-27");
    const day28 = israelDayStartUtc("2026-12-28");
    const laterDay = israelDayStartUtc("2026-12-29");

    const previousQtyById = new Map<string, number>();
    await prisma.inventoryCountSession.create({
      data: {
        locationId: shop.id,
        locationName: shop.name,
        countDate: prevDay,
        productCount: previouslyCounted.length,
        lines: {
          create: previouslyCounted.map((product, index) => {
            const qty = index % 11 === 0 ? 0 : index + 2;
            previousQtyById.set(product.id, qty);
            return {
              inventoryProductId: product.id,
              previousQuantity: 0,
              currentQuantity: qty,
              difference: qty,
              countDate: prevDay,
              locationId: shop.id,
            };
          }),
        },
      },
    });

    await prisma.inventoryCountSession.create({
      data: {
        locationId: warehouse.id,
        locationName: warehouse.name,
        countDate: prevDay,
        productCount: products.length,
        lines: {
          create: products.map((product) => ({
            inventoryProductId: product.id,
            previousQuantity: 0,
            currentQuantity: 77,
            difference: 77,
            countDate: prevDay,
            locationId: warehouse.id,
          })),
        },
      },
    });

    const countedOn28 = products.slice(0, COUNTED_ON_28);
    const savedOn28 = new Map<string, number>();
    const session28 = await prisma.inventoryCountSession.create({
      data: {
        locationId: shop.id,
        locationName: shop.name,
        countDate: day28,
        productCount: countedOn28.length,
        lines: {
          create: countedOn28.map((product, index) => {
            const qty = index % 9 === 0 ? 0 : index + 5;
            savedOn28.set(product.id, qty);
            return {
              inventoryProductId: product.id,
              previousQuantity: previousQtyById.get(product.id) ?? 0,
              currentQuantity: qty,
              difference: qty - (previousQtyById.get(product.id) ?? 0),
              countDate: day28,
              locationId: shop.id,
            };
          }),
        },
      },
    });

    await prisma.inventoryCount.create({
      data: {
        inventoryProductId: products[COUNTED_ON_28]!.id,
        previousQuantity: previousQtyById.get(products[COUNTED_ON_28]!.id) ?? 0,
        currentQuantity: 99,
        difference: 99,
        countDate: laterDay,
        locationId: shop.id,
      },
    });

    const countsBefore = await prisma.inventoryCount.findMany({
      where: { locationId: shop.id },
      select: { id: true, inventoryProductId: true, currentQuantity: true, countDate: true },
      orderBy: { id: "asc" },
    });
    const sessionsBefore = await prisma.inventoryCountSession.count({
      where: { locationId: { in: [shop.id, warehouse.id] } },
    });

    const copy28 = await listSessionsForCopy({
      from: "2026-12-28",
      to: "2026-12-28",
      locationId: shop.id,
    });
    const copy28Again = await listSessionsForCopy({
      from: "2026-12-28",
      to: "2026-12-28",
      locationId: shop.id,
    });
    const copyOtherDay = await listSessionsForCopy({
      from: "2026-12-27",
      to: "2026-12-27",
      locationId: shop.id,
    });

    const countsAfter = await prisma.inventoryCount.findMany({
      where: { locationId: shop.id },
      select: { id: true, inventoryProductId: true, currentQuantity: true, countDate: true },
      orderBy: { id: "asc" },
    });
    const sessionsAfter = await prisma.inventoryCountSession.count({
      where: { locationId: { in: [shop.id, warehouse.id] } },
    });

    assert.equal(copy28.length, 1);
    assert.equal(copy28[0]!.id, session28.id);
    assert.equal(copy28[0]!.products.length, PRODUCT_COUNT);
    assert.deepEqual(countsAfter, countsBefore);
    assert.equal(sessionsAfter, sessionsBefore);
    assert.deepEqual(
      copy28Again[0]!.products.map((p) => [p.inventoryProductId, p.quantity, p.quantitySource]),
      copy28[0]!.products.map((p) => [p.inventoryProductId, p.quantity, p.quantitySource]),
    );

    let inherited = 0;
    let missing = 0;
    let counted = 0;
    for (const product of products) {
      const row = copy28[0]!.products.find((p) => p.inventoryProductId === product.id);
      assert.ok(row, `missing roster row for ${product.name}`);
      if (savedOn28.has(product.id)) {
        counted += 1;
        assert.equal(row!.quantity, savedOn28.get(product.id));
        assert.equal(row!.countedQuantity, savedOn28.get(product.id));
        assert.equal(row!.quantitySource, "counted");
        continue;
      }
      if (previousQtyById.has(product.id)) {
        inherited += 1;
        assert.equal(row!.quantity, previousQtyById.get(product.id));
        assert.equal(row!.countedQuantity, null);
        assert.equal(row!.inheritedQuantity, previousQtyById.get(product.id));
        assert.equal(row!.quantitySource, "inherited");
        assert.notEqual(row!.quantity, 99);
        assert.notEqual(row!.quantity, 77);
        continue;
      }
      missing += 1;
      assert.equal(row!.quantity, null);
      assert.equal(row!.quantitySource, "missing");
    }

    assert.equal(counted, COUNTED_ON_28);
    assert.equal(inherited, PRODUCT_COUNT - COUNTED_ON_28 - NEVER_COUNTED);
    assert.equal(missing, NEVER_COUNTED);
    assert.equal(
      neverCounted.every((product) =>
        copy28[0]!.products.some(
          (row) => row.inventoryProductId === product.id && row.quantity === null,
        ),
      ),
      true,
    );

    const text = formatCountSessionCopyText(copy28[0]!, "ar");
    const lines = text.split("\n").filter((line) => /^\d+\./.test(line));
    assert.equal(lines.length, PRODUCT_COUNT);
    assert.equal(lines.filter((line) => line.endsWith("لم يتم الجرد")).length, NEVER_COUNTED);
    assert.doesNotMatch(text, / - 99$/m);
    assert.doesNotMatch(text, / - 77$/m);
    assert.match(text, / - 0/);

    const savedZero = [...savedOn28.entries()].find(([, qty]) => qty === 0);
    assert.ok(savedZero);
    const savedZeroRow = copy28[0]!.products.find((p) => p.inventoryProductId === savedZero![0]);
    assert.equal(savedZeroRow?.quantity, 0);
    assert.equal(savedZeroRow?.quantitySource, "counted");

    const inheritedZero = [...previousQtyById.entries()].find(
      ([id, qty]) => qty === 0 && !savedOn28.has(id),
    );
    assert.ok(inheritedZero);
    const inheritedZeroRow = copy28[0]!.products.find(
      (p) => p.inventoryProductId === inheritedZero![0],
    );
    assert.equal(inheritedZeroRow?.quantity, 0);
    assert.equal(inheritedZeroRow?.quantitySource, "inherited");

    assert.equal(copyOtherDay[0]!.products.length, PRODUCT_COUNT);
    for (const product of previouslyCounted) {
      const row = copyOtherDay[0]!.products.find((p) => p.inventoryProductId === product.id);
      assert.equal(row?.quantity, previousQtyById.get(product.id));
      assert.equal(row?.quantitySource, "counted");
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          products: PRODUCT_COUNT,
          counted,
          inherited,
          missing,
          neverCounted: neverCounted.map((p) => p.nameAr || p.name),
        },
        null,
        2,
      ),
    );
    console.log("CAKE_LIST_PREVIOUS_QTY_OK");
  } finally {
    await cleanup(prisma);
    await prisma.$disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
