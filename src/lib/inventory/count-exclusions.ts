import { prismaAny } from "@/lib/prisma";
import type { ResolvedShelf } from "@/lib/inventory/shelf-service";
import { israelYmd } from "@/lib/inventory/count-history-audit";

/**
 * הסרת מוצר מספירה — Soft Exclusion בלבד.
 *
 * ROUND  — מיקום + יום (countDay). חוזר אוטומטית ביום הבא.
 * GLOBAL — כל המיקומים והימים הבאים, עד שחזור מפורש.
 *
 * GLOBAL נשמר באותה טבלה עם מפתחות סימן:
 *   locationKey = __all__ , countDay = *
 * כך אין צורך ב־migration / עמודה חדשה לפני Deploy.
 *
 * לא נמחק Product, Placement, InventoryCount, Session או תנועות.
 */

/** Soft-exclusion for one location on one count day */
export type ExclusionScopeKind = "round" | "global";

/** Sentinel keys for all-locations / all-days exclusion (no schema change). */
export const GLOBAL_EXCLUSION_LOCATION_KEY = "__all__";
export const GLOBAL_EXCLUSION_COUNT_DAY = "*";

export type CountRoundScope = {
  /** מפתח הסבב — locationId, או "name:<שם מדף>" למדפי טקסט ישנים */
  locationKey: string;
  locationId: string | null;
  locationName: string;
  /** YYYY-MM-DD */
  countDay: string;
};

/**
 * מפתח מדף יציב. locationId עשוי להיות null (מדף טקסט ישן ללא InventoryLocation),
 * ובפוסטגרס NULL אינו ייחודי — לכן משתמשים במפתח טקסט שאינו null.
 */
export function shelfLocationKey(shelf: Pick<ResolvedShelf, "id" | "name">): string {
  if (shelf.id?.trim()) return shelf.id.trim();
  return `name:${shelf.name.trim().toLowerCase()}`;
}

/**
 * נרמול יום הספירה. מקבל "YYYY-MM-DD" מהלקוח; כל קלט אחר (או חסר)
 * נופל ליום העסקים בישראל (Asia/Jerusalem) — אותו מפתח ב־exclusion
 * בשמירה ובטעינה מחדש, גם כשהשרת רץ ב־UTC.
 */
export function normalizeCountDay(raw: string | null | undefined): string {
  const value = raw?.trim();
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (value) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return israelYmd(parsed);
  }
  return israelYmd(new Date());
}

export function resolveCountRoundScope(
  shelf: Pick<ResolvedShelf, "id" | "name">,
  countDate: string | null | undefined,
): CountRoundScope {
  return {
    locationKey: shelfLocationKey(shelf),
    locationId: shelf.id?.trim() || null,
    locationName: shelf.name,
    countDay: normalizeCountDay(countDate),
  };
}

export function parseExclusionScopeKind(
  raw: string | null | undefined,
): ExclusionScopeKind {
  const value = raw?.trim().toLowerCase();
  if (value === "global" || value === "all" || value === "all_counts") return "global";
  return "round";
}

/** Pure merge used by loaders + unit tests (round ∪ global). */
export function mergeExcludedProductIds(
  roundIds: Iterable<string>,
  globalIds: Iterable<string>,
): string[] {
  const out = new Set<string>();
  for (const id of roundIds) {
    const v = String(id || "").trim();
    if (v) out.add(v);
  }
  for (const id of globalIds) {
    const v = String(id || "").trim();
    if (v) out.add(v);
  }
  return [...out];
}

/**
 * Next calendar day still shows round-only removals (by design).
 * Global removals remain hidden until explicitly restored.
 */
export function shouldProductStayExcludedAfterDayChange(params: {
  wasRoundExcluded: boolean;
  wasGlobalExcluded: boolean;
  sameCountDay: boolean;
}): boolean {
  if (params.wasGlobalExcluded) return true;
  if (params.wasRoundExcluded && params.sameCountDay) return true;
  return false;
}

/** מזהי המוצרים שהוסרו מהסבב (מיקום+יום) ו/או מהספירות כולן (GLOBAL) */
export async function loadExcludedProductIds(
  scope: Pick<CountRoundScope, "locationKey" | "countDay">,
): Promise<string[]> {
  const rows = (await prismaAny.inventoryCountExclusion.findMany({
    where: {
      isRemoved: true,
      OR: [
        {
          locationKey: scope.locationKey,
          countDay: scope.countDay,
        },
        {
          locationKey: GLOBAL_EXCLUSION_LOCATION_KEY,
          countDay: GLOBAL_EXCLUSION_COUNT_DAY,
        },
      ],
    },
    select: { inventoryProductId: true },
  })) as { inventoryProductId: string }[];
  return [...new Set(rows.map((r) => r.inventoryProductId))];
}

export type ExcludedRowDto = {
  id: string;
  inventoryProductId: string;
  productName: string;
  removedAt: string;
  removedByName: string | null;
  reason: string | null;
  exclusionScope: ExclusionScopeKind;
};

function rowScopeKind(row: {
  locationKey: string;
  countDay: string;
}): ExclusionScopeKind {
  if (
    row.locationKey === GLOBAL_EXCLUSION_LOCATION_KEY &&
    row.countDay === GLOBAL_EXCLUSION_COUNT_DAY
  ) {
    return "global";
  }
  return "round";
}

/** רשימת השורות שהוסרו — לתצוגת "הוסרו מהספירה" ולשחזור */
export async function listExcludedRows(
  scope: Pick<CountRoundScope, "locationKey" | "countDay">,
): Promise<ExcludedRowDto[]> {
  const rows = (await prismaAny.inventoryCountExclusion.findMany({
    where: {
      isRemoved: true,
      OR: [
        {
          locationKey: scope.locationKey,
          countDay: scope.countDay,
        },
        {
          locationKey: GLOBAL_EXCLUSION_LOCATION_KEY,
          countDay: GLOBAL_EXCLUSION_COUNT_DAY,
        },
      ],
    },
    orderBy: { removedAt: "desc" },
    select: {
      id: true,
      inventoryProductId: true,
      productName: true,
      reason: true,
      removedAt: true,
      locationKey: true,
      countDay: true,
      removedBy: { select: { fullName: true } },
      inventoryProduct: { select: { name: true, nameHe: true, nameAr: true } },
    },
  })) as {
    id: string;
    inventoryProductId: string;
    productName: string;
    reason: string | null;
    removedAt: Date;
    locationKey: string;
    countDay: string;
    removedBy: { fullName: string } | null;
    inventoryProduct: { name: string; nameHe: string | null; nameAr: string | null } | null;
  }[];

  return rows.map((r) => ({
    id: r.id,
    inventoryProductId: r.inventoryProductId,
    productName:
      r.productName.trim() ||
      r.inventoryProduct?.nameHe?.trim() ||
      r.inventoryProduct?.nameAr?.trim() ||
      r.inventoryProduct?.name ||
      "",
    removedAt: r.removedAt.toISOString(),
    removedByName: r.removedBy?.fullName ?? null,
    reason: r.reason,
    exclusionScope: rowScopeKind(r),
  }));
}

export type UpsertExclusionInput = {
  productId: string;
  productName: string;
  reason: string | null;
  removedById: string;
  kind: ExclusionScopeKind;
  /** Required for round scope */
  roundScope?: CountRoundScope;
};

export async function upsertCountExclusion(input: UpsertExclusionInput): Promise<{
  id: string;
  removedAt: Date;
  locationKey: string;
  countDay: string;
  exclusionScope: ExclusionScopeKind;
}> {
  const kind = input.kind;
  const locationKey =
    kind === "global"
      ? GLOBAL_EXCLUSION_LOCATION_KEY
      : input.roundScope?.locationKey;
  const countDay =
    kind === "global" ? GLOBAL_EXCLUSION_COUNT_DAY : input.roundScope?.countDay;
  if (!locationKey || !countDay) {
    throw new Error("missing_exclusion_scope");
  }

  const locationId = kind === "global" ? null : (input.roundScope?.locationId ?? null);
  const locationName =
    kind === "global" ? "" : (input.roundScope?.locationName ?? "");
  const reason =
    input.reason?.trim() ||
    (kind === "global" ? "exclusionScope=global" : "exclusionScope=round");

  const row = (await prismaAny.inventoryCountExclusion.upsert({
    where: {
      locationKey_inventoryProductId_countDay: {
        locationKey,
        inventoryProductId: input.productId,
        countDay,
      },
    },
    create: {
      locationKey,
      locationId,
      locationName,
      inventoryProductId: input.productId,
      countDay,
      isRemoved: true,
      productName: input.productName,
      reason,
      removedById: input.removedById,
    },
    update: {
      isRemoved: true,
      productName: input.productName,
      reason,
      removedAt: new Date(),
      removedById: input.removedById,
      restoredAt: null,
      restoredById: null,
      locationId,
      locationName,
    },
    select: { id: true, removedAt: true, locationKey: true, countDay: true },
  })) as { id: string; removedAt: Date; locationKey: string; countDay: string };

  return {
    id: row.id,
    removedAt: row.removedAt,
    locationKey: row.locationKey,
    countDay: row.countDay,
    exclusionScope: kind,
  };
}

export async function restoreCountExclusion(params: {
  productId: string;
  kind: ExclusionScopeKind;
  restoredById: string;
  roundScope?: CountRoundScope;
}): Promise<number> {
  const locationKey =
    params.kind === "global"
      ? GLOBAL_EXCLUSION_LOCATION_KEY
      : params.roundScope?.locationKey;
  const countDay =
    params.kind === "global"
      ? GLOBAL_EXCLUSION_COUNT_DAY
      : params.roundScope?.countDay;
  if (!locationKey || !countDay) {
    throw new Error("missing_exclusion_scope");
  }

  const updated = await prismaAny.inventoryCountExclusion.updateMany({
    where: {
      locationKey,
      inventoryProductId: params.productId,
      countDay,
      isRemoved: true,
    },
    data: {
      isRemoved: false,
      restoredAt: new Date(),
      restoredById: params.restoredById,
    },
  });
  return updated.count as number;
}
