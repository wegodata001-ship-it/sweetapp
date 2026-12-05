/**
 * Persist shelf-local product displayOrder atomically.
 * Does not touch counts, history, or quantities.
 */
import { Prisma } from "@prisma/client";
import { prismaAny } from "@/lib/prisma";
import {
  displayOrderByProductId,
  mergeShelfProductOrder,
  sameProductIdOrder,
} from "@/lib/inventory/count-list-persist";
import {
  orderedProductIdsOnShelf,
  resolveShelf,
} from "@/lib/inventory/shelf-service";

const ORDER_TX = { timeout: 20_000, maxWait: 10_000 } as const;

export class ProductOrderSaveError extends Error {
  constructor(
    message: string,
    readonly code: "LOCATION_NOT_FOUND" | "EMPTY" | "VERIFY_FAILED",
  ) {
    super(message);
    this.name = "ProductOrderSaveError";
  }
}

export async function persistShelfProductOrder(params: {
  productIds: string[];
  locationId?: string | null;
  location?: string | null;
}): Promise<{ saved: number; productIds: string[]; locationId: string }> {
  const shelf = await resolveShelf(
    params.locationId?.trim() ?? null,
    params.location?.trim(),
  );
  if (!shelf?.id) {
    throw new ProductOrderSaveError("LOCATION_NOT_FOUND", "LOCATION_NOT_FOUND");
  }
  const locationId = shelf.id;
  const shelfOrdered = await orderedProductIdsOnShelf(shelf);
  const ordered = mergeShelfProductOrder(params.productIds, shelfOrdered);
  if (ordered.length === 0) {
    throw new ProductOrderSaveError("EMPTY", "EMPTY");
  }

  const orderById = displayOrderByProductId(ordered);

  await prismaAny.$transaction(async (tx: typeof prismaAny) => {
    const existing = (await tx.inventoryProductOnLocation.findMany({
      where: { locationId, inventoryProductId: { in: ordered } },
      select: { inventoryProductId: true },
    })) as { inventoryProductId: string }[];
    const have = new Set(existing.map((r) => r.inventoryProductId));
    const missing = ordered.filter((id) => !have.has(id));
    if (missing.length > 0) {
      await tx.inventoryProductOnLocation.createMany({
        data: missing.map((inventoryProductId) => ({
          inventoryProductId,
          locationId,
          displayOrder: orderById.get(inventoryProductId) ?? 0,
          minimumQuantity: 0,
        })),
        skipDuplicates: true,
      });
    }

    const values = Prisma.join(
      ordered.map(
        (id) =>
          Prisma.sql`(${id}::text, ${orderById.get(id) ?? 0}::int)`,
      ),
    );
    await tx.$executeRaw`
      UPDATE "InventoryProductOnLocation" AS p
      SET "displayOrder" = v.ord
      FROM (VALUES ${values}) AS v(pid, ord)
      WHERE p."locationId" = ${locationId}
        AND p."inventoryProductId" = v.pid
    `;
  }, ORDER_TX);

  const verified = await orderedProductIdsOnShelf(shelf);
  if (!sameProductIdOrder(verified.slice(0, ordered.length), ordered)) {
    throw new ProductOrderSaveError("VERIFY_FAILED", "VERIFY_FAILED");
  }

  return { saved: ordered.length, productIds: ordered, locationId };
}
