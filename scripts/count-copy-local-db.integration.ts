/**
 * Isolated local-DB checks for inventory count copy.
 * Refuses to run unless DATABASE_URL/DIRECT_URL are the Docker test DB.
 *
 *   npx tsx scripts/count-copy-local-db.integration.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { PrismaClient, type InventoryProduct } from "@prisma/client";
import {
  formatAllCountSessionsCopyText,
  formatCountSessionCopyText,
  listSessionsForCopy,
} from "../src/lib/inventory/count-copy-service";
import { appendDisplayedZeroSaveLines } from "../src/lib/inventory/count-save-lines";
import { israelDayStartUtc } from "../src/lib/inventory/count-history-audit";

const PREFIX = "COPYFIXTEST";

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

function productLines(text: string): string[] {
  return text.split("\n").filter((line) => /^\d+\./.test(line));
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
    await prisma.inventoryCountExclusion.deleteMany({
      where: { inventoryProductId: { in: productIds } },
    });
    await prisma.inventoryCount.deleteMany({
      where: { inventoryProductId: { in: productIds } },
    });
  }
  if (locationIds.length > 0) {
    await prisma.inventoryCountSession.deleteMany({
      where: { locationId: { in: locationIds } },
    });
    await prisma.inventoryLocationWorker.deleteMany({
      where: { inventoryLocationId: { in: locationIds } },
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
    const locA = await prisma.inventoryLocation.create({
      data: { name: `${PREFIX}-A`, locationType: "WAREHOUSE" },
    });
    const locB = await prisma.inventoryLocation.create({
      data: { name: `${PREFIX}-B`, locationType: "WAREHOUSE" },
    });

    const namesA = Array.from({ length: 23 }, (_, i) => `${PREFIX}-A-${String(i + 1).padStart(2, "0")}`);
    const productsA: InventoryProduct[] = [];
    for (const [index, name] of namesA.entries()) {
      const product = await prisma.inventoryProduct.create({
        data: {
          name,
          nameAr: name,
          placements: {
            create: {
              locationId: locA.id,
              displayOrder: index,
              createdAt: israelDayStartUtc("2026-12-01"),
            },
          },
        },
      });
      productsA.push(product);
    }

    const later = await prisma.inventoryProduct.create({
      data: {
        name: `${PREFIX}-A-LATER`,
        nameAr: `${PREFIX}-A-LATER`,
        placements: {
          create: {
            locationId: locA.id,
            displayOrder: 99,
            createdAt: israelDayStartUtc("2026-12-22"),
          },
        },
      },
    });

    const productsB: InventoryProduct[] = [];
    for (let i = 0; i < 4; i++) {
      const name = `${PREFIX}-B-${i + 1}`;
      productsB.push(
        await prisma.inventoryProduct.create({
          data: {
            name,
            nameAr: name,
            placements: {
              create: {
                locationId: locB.id,
                displayOrder: i,
                createdAt: israelDayStartUtc("2026-12-01"),
              },
            },
          },
        }),
      );
    }

    const zeroIds = new Set([
      productsA[1]!.id,
      productsA[4]!.id,
      productsA[7]!.id,
      productsA[10]!.id,
      productsA[13]!.id,
      productsA[16]!.id,
    ]);

    const saveLines = appendDisplayedZeroSaveLines({
      lines: productsA
        .filter((product) => !zeroIds.has(product.id))
        .map((product, index) => ({
          inventoryProductId: product.id,
          currentQuantity: index + 1,
        })),
      products: productsA.map((product) => ({ id: product.id })),
      hasWorkers: false,
      workers: [],
      actualById: Object.fromEntries(
        productsA.map((product, index) => [
          product.id,
          zeroIds.has(product.id) ? "0" : String(index + 1),
        ]),
      ),
      workerQtyByProduct: {},
    });
    assert.equal(saveLines.length, 23);
    assert.equal(saveLines.filter((line) => line.currentQuantity === 0).length, 6);

    const fullDay = israelDayStartUtc("2026-12-18");
    const fullSession = await prisma.inventoryCountSession.create({
      data: {
        locationId: locA.id,
        locationName: locA.name,
        countDate: fullDay,
        productCount: 23,
        totalCountedQty: saveLines.reduce((sum, line) => sum + line.currentQuantity, 0),
        lines: {
          create: saveLines.map((line) => ({
            inventoryProductId: line.inventoryProductId,
            previousQuantity: 0,
            currentQuantity: line.currentQuantity,
            difference: line.currentQuantity,
            countDate: fullDay,
            locationId: locA.id,
          })),
        },
      },
    });

    const partialDay = israelDayStartUtc("2026-12-19");
    await prisma.inventoryCountSession.create({
      data: {
        locationId: locA.id,
        locationName: locA.name,
        countDate: partialDay,
        productCount: 5,
        lines: {
          create: productsA.slice(0, 5).map((product, index) => ({
            inventoryProductId: product.id,
            previousQuantity: 1,
            currentQuantity: index === 1 ? 0 : index + 3,
            difference: 0,
            countDate: partialDay,
            locationId: locA.id,
          })),
        },
      },
    });

    await prisma.inventoryCountExclusion.create({
      data: {
        locationKey: locA.id,
        locationId: locA.id,
        locationName: locA.name,
        inventoryProductId: productsA[20]!.id,
        countDay: "2026-12-19",
        productName: productsA[20]!.name,
        isRemoved: true,
      },
    });
    await prisma.inventoryCountExclusion.create({
      data: {
        locationKey: "__all__",
        inventoryProductId: productsA[21]!.id,
        countDay: "*",
        productName: productsA[21]!.name,
        isRemoved: true,
      },
    });

    const otherDay = israelDayStartUtc("2026-12-18");
    await prisma.inventoryCountSession.create({
      data: {
        locationId: locB.id,
        locationName: locB.name,
        countDate: otherDay,
        productCount: 4,
        lines: {
          create: productsB.map((product, index) => ({
            inventoryProductId: product.id,
            previousQuantity: 0,
            currentQuantity: index === 3 ? 0 : index + 2,
            difference: 0,
            countDate: otherDay,
            locationId: locB.id,
          })),
        },
      },
    });

    const locC = await prisma.inventoryLocation.create({
      data: { name: `${PREFIX}-C`, locationType: "STORE" },
    });
    const workerC1 = await prisma.inventoryLocationWorker.create({
      data: {
        inventoryLocationId: locC.id,
        displayName: `${PREFIX}-W1`,
        workArea: "front",
        displayOrder: 1,
      },
    });
    const workerC2 = await prisma.inventoryLocationWorker.create({
      data: {
        inventoryLocationId: locC.id,
        displayName: `${PREFIX}-W2`,
        workArea: "back",
        displayOrder: 2,
      },
    });
    const productsC: InventoryProduct[] = [];
    for (let i = 0; i < 3; i++) {
      const name = `${PREFIX}-C-${i + 1}`;
      productsC.push(
        await prisma.inventoryProduct.create({
          data: {
            name,
            nameAr: name,
            placements: {
              create: {
                locationId: locC.id,
                displayOrder: i,
                createdAt: israelDayStartUtc("2026-12-01"),
              },
            },
          },
        }),
      );
    }
    const workerSaveLines = appendDisplayedZeroSaveLines({
      lines: [
        {
          inventoryProductId: productsC[0]!.id,
          currentQuantity: 5,
          workers: [
            { inventoryLocationWorkerId: workerC1.id, countedQuantity: 2 },
            { inventoryLocationWorkerId: workerC2.id, countedQuantity: 3 },
          ],
        },
      ],
      products: productsC.map((product) => ({ id: product.id })),
      hasWorkers: true,
      workers: [{ id: workerC1.id }, { id: workerC2.id }],
      actualById: {},
      workerQtyByProduct: {
        [productsC[0]!.id]: { [workerC1.id]: "2", [workerC2.id]: "3" },
        [productsC[1]!.id]: { [workerC1.id]: "0", [workerC2.id]: "0" },
        [productsC[2]!.id]: { [workerC1.id]: "", [workerC2.id]: "" },
      },
    });
    assert.equal(workerSaveLines.length, 2);
    assert.equal(
      workerSaveLines.find((line) => line.inventoryProductId === productsC[1]!.id)
        ?.currentQuantity,
      0,
    );

    const laterDay = israelDayStartUtc("2026-12-20");
    await prisma.inventoryCount.create({
      data: {
        inventoryProductId: productsA[0]!.id,
        previousQuantity: 1,
        currentQuantity: 99,
        difference: 98,
        countDate: laterDay,
        locationId: locA.id,
      },
    });

    const workerDay = israelDayStartUtc("2026-12-18");
    await prisma.inventoryCountSession.create({
      data: {
        locationId: locC.id,
        locationName: locC.name,
        countDate: workerDay,
        productCount: workerSaveLines.length,
        lines: {
          create: workerSaveLines.map((line) => ({
            inventoryProductId: line.inventoryProductId,
            previousQuantity: 0,
            currentQuantity: line.currentQuantity,
            difference: line.currentQuantity,
            countDate: workerDay,
            locationId: locC.id,
            workerLines: {
              create: (line.workers ?? []).map((worker) => ({
                inventoryLocationWorkerId: worker.inventoryLocationWorkerId,
                countedQuantity: worker.countedQuantity,
              })),
            },
          })),
        },
      },
    });

    const fullCopy = await listSessionsForCopy({
      from: "2026-12-18",
      to: "2026-12-18",
      locationId: locA.id,
    });
    assert.equal(fullCopy.length, 1);
    assert.equal(fullCopy[0]!.id, fullSession.id);
    assert.equal(fullCopy[0]!.products.length, 23);
    assert.equal(fullCopy[0]!.products.filter((p) => p.quantity === 0).length, 6);
    assert.equal(
      fullCopy[0]!.products.some((p) => p.inventoryProductId === later.id),
      false,
    );
    assert.equal(
      fullCopy[0]!.products.find((p) => p.inventoryProductId === productsA[0]!.id)?.quantity,
      saveLines.find((l) => l.inventoryProductId === productsA[0]!.id)?.currentQuantity,
    );
    const fullPreview = fullCopy[0]!.products.map(
      (p, i) => `${i + 1}. ${p.nameAr || p.name} - ${p.quantity}`,
    );
    const fullText = formatCountSessionCopyText(fullCopy[0]!, "ar");
    assert.deepEqual(productLines(fullText), fullPreview);
    assert.equal(productLines(formatAllCountSessionsCopyText(fullCopy, "ar")).length, 23);

    const reopen = await listSessionsForCopy({
      from: "2026-12-18",
      to: "2026-12-18",
      locationId: locA.id,
    });
    assert.equal(reopen[0]!.products.filter((p) => p.quantity === 0).length, 6);
    const savedZeros = await prisma.inventoryCount.count({
      where: {
        sessionId: fullSession.id,
        currentQuantity: 0,
      },
    });
    assert.equal(savedZeros, 6);

    const countsBeforeCopy = await prisma.inventoryCount.count();
    const sessionsBeforeCopy = await prisma.inventoryCountSession.count();
    const partialCopy = await listSessionsForCopy({
      from: "2026-12-19",
      to: "2026-12-19",
      locationId: locA.id,
    });
    assert.equal(await prisma.inventoryCount.count(), countsBeforeCopy);
    assert.equal(await prisma.inventoryCountSession.count(), sessionsBeforeCopy);
    assert.equal(partialCopy.length, 1);
    assert.equal(partialCopy[0]!.products.length, 21);
    assert.equal(
      partialCopy[0]!.products.find((p) => p.inventoryProductId === productsA[1]!.id)?.quantity,
      0,
    );
    assert.equal(
      partialCopy[0]!.products.find((p) => p.inventoryProductId === productsA[1]!.id)
        ?.quantitySource,
      "counted",
    );
    const inheritedPrev = saveLines.find(
      (line) => line.inventoryProductId === productsA[5]!.id,
    )?.currentQuantity;
    assert.equal(typeof inheritedPrev, "number");
    assert.equal(
      partialCopy[0]!.products.find((p) => p.inventoryProductId === productsA[5]!.id)?.quantity,
      inheritedPrev,
    );
    assert.equal(
      partialCopy[0]!.products.find((p) => p.inventoryProductId === productsA[5]!.id)
        ?.countedQuantity,
      null,
    );
    assert.equal(
      partialCopy[0]!.products.find((p) => p.inventoryProductId === productsA[5]!.id)
        ?.inheritedQuantity,
      inheritedPrev,
    );
    assert.equal(
      partialCopy[0]!.products.find((p) => p.inventoryProductId === productsA[5]!.id)
        ?.quantitySource,
      "inherited",
    );
    assert.equal(
      partialCopy[0]!.products.some((p) => p.inventoryProductId === productsA[20]!.id),
      false,
    );
    assert.equal(
      partialCopy[0]!.products.some((p) => p.inventoryProductId === productsA[21]!.id),
      false,
    );
    assert.equal(
      partialCopy[0]!.products.some((p) => p.inventoryProductId === later.id),
      false,
    );
    const partialText = formatCountSessionCopyText(partialCopy[0]!, "ar");
    assert.doesNotMatch(partialText, /لم يتم الجرد/);
    assert.doesNotMatch(partialText, /99/);
    assert.match(partialText, new RegExp(` - ${inheritedPrev}$`, "m"));
    const partialPreview = partialCopy[0]!.products.map((p, i) => {
      const qty = p.quantity === null ? "لم يتم الجرد" : String(p.quantity);
      return `${i + 1}. ${p.nameAr || p.name} - ${qty}`;
    });
    assert.deepEqual(productLines(partialText), partialPreview);

    const otherCopy = await listSessionsForCopy({
      from: "2026-12-18",
      to: "2026-12-18",
      locationId: locB.id,
    });
    assert.equal(otherCopy.length, 1);
    assert.equal(otherCopy[0]!.products.length, 4);
    assert.equal(otherCopy[0]!.products[3]!.quantity, 0);
    assert.equal(
      otherCopy[0]!.products.some((p) => p.inventoryProductId === productsA[0]!.id),
      false,
    );

    const rangeCopy = await listSessionsForCopy({
      from: "2026-12-18",
      to: "2026-12-19",
      locationId: locA.id,
    });
    assert.equal(rangeCopy.length, 2);

    const workerCopy = await listSessionsForCopy({
      from: "2026-12-18",
      to: "2026-12-18",
      locationId: locC.id,
    });
    assert.equal(workerCopy.length, 1);
    assert.equal(workerCopy[0]!.products.length, 3);
    assert.equal(
      workerCopy[0]!.products.find((p) => p.inventoryProductId === productsC[1]!.id)
        ?.quantity,
      0,
    );
    assert.equal(
      workerCopy[0]!.products.find((p) => p.inventoryProductId === productsC[2]!.id)
        ?.quantity,
      null,
    );
    const workerText = formatCountSessionCopyText(workerCopy[0]!, "ar");
    assert.match(workerText, / - 0/);
    assert.match(workerText, /لم يتم الجرد/);
    const workerPreview = workerCopy[0]!.products.map((p, i) => {
      const qty = p.quantity === null ? "لم يتم الجرد" : String(p.quantity);
      return `${i + 1}. ${p.nameAr || p.name} - ${qty}`;
    });
    assert.deepEqual(productLines(workerText), workerPreview);

    console.log("COUNT_COPY_LOCAL_DB_OK");
  } finally {
    await cleanup(prisma);
    await prisma.$disconnect();
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
