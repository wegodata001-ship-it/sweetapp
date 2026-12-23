/**
 * העתקת ספירות — Read Only.
 *
 * שני מסלולים נפרדים, בלי לערבב ביניהם:
 * 1) Current full location inventory = same list/order/qty as today's count screen,
 *    including explicit 0, after the screen exclusions.
 * 2) Historical count = session lines as saved. Do not invent 0 for uncounted
 *    products, and do not replace historical qty with current stock.
 *
 * לא יוצר/מעדכן/מוחק ספירות או מלאי.
 */

import { prismaAny } from "@/lib/prisma";
import {
  ACTIVE_COUNT_LINE_WHERE,
  ACTIVE_SESSION_WHERE,
} from "@/lib/inventory/count-session-status";
import {
  LATEST_COUNT_ORDER_BY,
  previousQtyFromCounts,
} from "@/lib/inventory/count-latest";
import {
  loadExcludedProductIds,
  normalizeCountDay,
  resolveCountRoundScope,
} from "@/lib/inventory/count-exclusions";
import { applyExclusionsToOrderedIds } from "@/lib/inventory/count-list-persist";
import {
  orderedProductIdsOnShelf,
  productsOnShelfWhere,
  resolveShelf,
} from "@/lib/inventory/shelf-service";
import {
  addCalendarDaysYmd,
  israelDayStartUtc,
  israelYmd,
} from "@/lib/inventory/count-history-audit";

export type CountCopyProduct = {
  inventoryProductId: string;
  name: string;
  nameHe: string | null;
  nameAr: string | null;
  nameEn: string | null;
  /**
   * הכמות שנשמרה בספירה ההיסטורית (כולל 0 מפורש).
   * null = אין רשומת ספירה ליום/סשן → «לא נספר».
   */
  quantity: number | null;
  /**
   * מלאי נוכחי אמיתי = SUM הספירה האחרונה בכל מיקום אחסון.
   * נפרד מסטטוס הספירה של הסשן — מוצר יכול להיות «לא נספר» ועדיין סה״כ > 0.
   */
  totalQuantity: number;
};

export type CountCopySession = {
  id: string;
  sessionNumber: number;
  locationId: string | null;
  locationName: string;
  /** ISO — יום הספירה העסקי */
  countDate: string;
  createdAt: string;
  products: CountCopyProduct[];
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidCopyYmd(value: string): boolean {
  if (!YMD_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(y, (m ?? 1) - 1, d ?? 1);
  return (
    dt.getFullYear() === y &&
    dt.getMonth() === (m ?? 1) - 1 &&
    dt.getDate() === d
  );
}

type ProductNameMeta = {
  name: string;
  nameHe: string | null;
  nameAr: string | null;
  nameEn: string | null;
};

type SessionLineQty = {
  inventoryProductId: string;
  currentQuantity: number;
  createdAt?: Date | string | null;
  countDate?: Date | string | null;
  id?: string | null;
};

/**
 * האם a «חדש יותר» מ־b לפי LATEST_COUNT_ORDER_BY:
 * createdAt desc → countDate desc → id desc
 */
export function isNewerCopyCountLine(
  a: Pick<SessionLineQty, "createdAt" | "countDate" | "id">,
  b: Pick<SessionLineQty, "createdAt" | "countDate" | "id">,
): boolean {
  const aCreated = a.createdAt != null ? new Date(a.createdAt).getTime() : -1;
  const bCreated = b.createdAt != null ? new Date(b.createdAt).getTime() : -1;
  if (aCreated !== bCreated) return aCreated > bCreated;
  const aCount = a.countDate != null ? new Date(a.countDate).getTime() : -1;
  const bCount = b.countDate != null ? new Date(b.countDate).getTime() : -1;
  if (aCount !== bCount) return aCount > bCount;
  const aId = a.id ?? "";
  const bId = b.id ?? "";
  return aId > bId;
}

/**
 * מפה productId → כמות מפורשת מהסשן.
 * כפילות: latest לפי LATEST_COUNT_ORDER_BY (createdAt/countDate/id).
 */
export function sessionLinesToExplicitCountMap(
  lines: SessionLineQty[],
): Map<string, number> {
  const best = new Map<string, { qty: number; meta: SessionLineQty }>();
  for (const line of lines) {
    const pid = line.inventoryProductId?.trim();
    if (!pid) continue;
    const qty = Number(line.currentQuantity);
    if (!Number.isFinite(qty) || qty < 0) continue;
    const prev = best.get(pid);
    if (!prev || isNewerCopyCountLine(line, prev.meta)) {
      best.set(pid, { qty, meta: line });
    }
  }
  const out = new Map<string, number>();
  for (const [pid, row] of best) out.set(pid, row.qty);
  return out;
}

/**
 * אותו inventoryProductId לא מופיע פעמיים.
 * שורות עם מזהים שונים נשארות גם אם שם התצוגה זהה.
 * הסדר הוא סדר ההופעה הראשון.
 */
export function uniqueCopyProductsByRecordId(
  products: CountCopyProduct[],
): CountCopyProduct[] {
  const seen = new Set<string>();
  const out: CountCopyProduct[] = [];
  for (const product of products) {
    const id = product.inventoryProductId?.trim() ?? "";
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    out.push(product);
  }
  return out;
}

/** מפתח יום+מיקום. היום הוא לוח ישראל, כמו שאר מודול הספירה. */
export function copySnapshotGroupKey(session: CountCopySession): string {
  const loc = session.locationId?.trim() || `name:${session.locationName.trim()}`;
  const parsed = new Date(session.countDate);
  const day = Number.isNaN(parsed.getTime()) ? session.countDate : israelYmd(parsed);
  return `${loc}|${day}`;
}

/**
 * חתימת המבנה שמועתק בפועל: מזהה רשומת מוצר + הכמות שמופיעה בטקסט.
 * לא כולל שם מוצר — שמות זהים אינם סיבה לאיחוד.
 */
export function copySnapshotStructureKey(session: CountCopySession): string {
  return uniqueCopyProductsByRecordId(session.products)
    .map((p) => `${p.inventoryProductId}\u0000${p.totalQuantity}`)
    .join("\u0001");
}

function laterCopySession(a: CountCopySession, b: CountCopySession): CountCopySession {
  const at = new Date(a.createdAt).getTime();
  const bt = new Date(b.createdAt).getTime();
  if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt > at ? b : a;
  return b.id > a.id ? b : a;
}

/**
 * כמה שמירות באותו מקום ובאותו יום מייצרות אותו צילום מדף (אותם מזהי מוצר
 * ואותן כמויות מועתקות). «העתק הכל» היה משרשר את הצילום פעם לכל שמירה.
 * מאחדים רק כשהמבנה זהה. מקום אחר, יום אחר, או כמות אחרת — נשארים בנפרד.
 */
export function collapseIdenticalCopySnapshots(
  sessions: CountCopySession[],
): CountCopySession[] {
  const groups = new Map<string, CountCopySession[]>();
  const order: string[] = [];
  for (const session of sessions) {
    const key = copySnapshotGroupKey(session);
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(session);
  }

  const out: CountCopySession[] = [];
  for (const key of order) {
    const group = groups.get(key)!;
    if (group.length === 1) {
      out.push(group[0]!);
      continue;
    }
    const structure = copySnapshotStructureKey(group[0]!);
    const identical = group.every((s) => copySnapshotStructureKey(s) === structure);
    if (!identical) {
      out.push(...group);
      continue;
    }
    out.push(group.reduce(laterCopySession));
  }
  return out;
}

/**
 * בונה שורות העתקה: כל מוצרי המיקום בסדר מסך הספירה,
 * עם כמות מהסשן או null (= לא נספר).
 * מזהה מוצר כפול ברשימת הסדר לא יוצר שורה נוספת.
 */
export function buildCopyProductRows(params: {
  orderedProductIds: string[];
  productsById: Map<string, ProductNameMeta>;
  explicitCountsByProductId: Map<string, number>;
  totalsByProductId?: Map<string, number>;
}): CountCopyProduct[] {
  const rows: CountCopyProduct[] = [];
  const seen = new Set<string>();
  for (const id of params.orderedProductIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = params.productsById.get(id);
    if (!meta) continue;
    const hasCount = params.explicitCountsByProductId.has(id);
    const totalRaw = params.totalsByProductId?.get(id);
    rows.push({
      inventoryProductId: id,
      name: meta.nameHe?.trim() || meta.name,
      nameHe: meta.nameHe,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      quantity: hasCount ? params.explicitCountsByProductId.get(id)! : null,
      totalQuantity: Number.isFinite(totalRaw) ? Number(totalRaw) : 0,
    });
  }
  return rows;
}

/**
 * Current-inventory copy rows: every product on the count screen, including 0.
 * Copied quantity is the current location stock.
 */
export function buildCurrentInventoryCopyRows(params: {
  orderedProductIds: string[];
  productsById: Map<string, ProductNameMeta>;
  locationQtyByProductId: Map<string, number>;
}): CountCopyProduct[] {
  return buildCopyProductRows({
    orderedProductIds: params.orderedProductIds,
    productsById: params.productsById,
    explicitCountsByProductId: params.locationQtyByProductId,
    totalsByProductId: params.locationQtyByProductId,
  }).map((row) => ({
    ...row,
    quantity: row.totalQuantity,
  }));
}

/**
 * Historical copy rows: only products counted in the session, with saved qty.
 * A product without a session line is omitted and does not receive a default 0.
 */
export function buildHistoricalCopyProductRows(params: {
  orderedProductIds: string[];
  productsById: Map<string, ProductNameMeta>;
  explicitCountsByProductId: Map<string, number>;
}): CountCopyProduct[] {
  const rows: CountCopyProduct[] = [];
  const seen = new Set<string>();
  for (const id of params.orderedProductIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (!params.explicitCountsByProductId.has(id)) continue;
    const meta = params.productsById.get(id);
    if (!meta) continue;
    const qty = params.explicitCountsByProductId.get(id)!;
    rows.push({
      inventoryProductId: id,
      name: meta.nameHe?.trim() || meta.name,
      nameHe: meta.nameHe,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      quantity: qty,
      totalQuantity: qty,
    });
  }
  return rows;
}

/** Session line product ids in save order, unique by product id. */
export function sessionLineProductIdsInSavedOrder(
  lines: Array<{ inventoryProductId: string; createdAt?: Date | string | null; id?: string | null }>,
): string[] {
  const sorted = [...lines].sort((a, b) => {
    const at = a.createdAt != null ? new Date(a.createdAt).getTime() : 0;
    const bt = b.createdAt != null ? new Date(b.createdAt).getTime() : 0;
    if (at !== bt) return at - bt;
    return String(a.id ?? "").localeCompare(String(b.id ?? ""));
  });
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of sorted) {
    const id = line.inventoryProductId?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** טווח ימי לוח ישראל — [תחילת from, תחילת היום שאחרי to) */
export function copyCountDateRange(from: string, to: string): { start: Date; end: Date } {
  return {
    start: israelDayStartUtc(from),
    end: israelDayStartUtc(addCalendarDaysYmd(to, 1)),
  };
}

/**
 * כמות להעתקה = מלאי המיקום של הסשן (כמו מסך הספירה), לא SUM בין מחסנים.
 */
export function locationTotalsFromLatestCounts(
  counts: Array<{
    inventoryProductId: string;
    locationId: string | null;
    currentQuantity: number;
  }>,
  locationId: string | null,
): Map<string, number> {
  const byProduct = new Map<
    string,
    { locationId: string | null; currentQuantity: number }[]
  >();
  for (const row of counts) {
    const pid = String(row.inventoryProductId ?? "").trim();
    if (!pid) continue;
    const list = byProduct.get(pid) ?? [];
    list.push({ locationId: row.locationId, currentQuantity: row.currentQuantity });
    byProduct.set(pid, list);
  }
  const out = new Map<string, number>();
  for (const [pid, list] of byProduct) {
    out.set(pid, previousQtyFromCounts(list, locationId));
  }
  return out;
}

/** מפתח טווח/מיקום לתוצאת העתקה — תוצאה ישנה לא תואמת בחירה חדשה */
export function copyQueryKey(from: string, to: string, locationId: string): string {
  return `${from.trim()}|${to.trim()}|${locationId.trim()}`;
}

/** מותר להעתיק רק תוצאה שנטענה עבור הבחירה הנוכחית, ולא בזמן טעינה */
export function canUseLoadedCopySessions(args: {
  sessions: unknown[] | null | undefined;
  loadedQueryKey: string | null | undefined;
  activeQueryKey: string;
  loading: boolean;
}): boolean {
  if (args.loading) return false;
  if (!args.sessions || args.sessions.length === 0) return false;
  return Boolean(args.loadedQueryKey) && args.loadedQueryKey === args.activeQueryKey;
}

/** תאריך להעתקה לפי לוח ישראל: 13/8 (ללא אפס מוביל) */
export function formatCopyCountDate(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return "—";
  const ymd = israelYmd(d);
  const [, m, day] = ymd.split("-").map(Number);
  return `${day}/${m}`;
}

export function formatCopyQuantity(qty: number): string {
  if (!Number.isFinite(qty)) return "0";
  if (Number.isInteger(qty)) return String(qty);
  const rounded = Math.round(qty * 1000) / 1000;
  return String(rounded);
}

export function notCountedCopyLabel(language?: string | null): string {
  const lang = (language || "").toLowerCase();
  if (lang.startsWith("ar")) return "لم يتم الجرد";
  if (lang.startsWith("en")) return "Not counted";
  return "לא נספר";
}

export function countedCopyLabel(language?: string | null): string {
  const lang = (language || "").toLowerCase();
  if (lang.startsWith("ar")) return "تم الجرد";
  if (lang.startsWith("en")) return "Counted";
  return "נספר";
}

export function totalCopyLabel(language?: string | null): string {
  const lang = (language || "").toLowerCase();
  if (lang.startsWith("ar")) return "الإجمالي";
  if (lang.startsWith("en")) return "Total";
  return "סה״כ";
}

/** כמות להעתקה — 0 מפורש נשאר "0"; null → לא נספר */
export function formatCopyQuantityOrStatus(
  quantity: number | null,
  language?: string | null,
): string {
  if (quantity === null) return notCountedCopyLabel(language);
  return formatCopyQuantity(quantity);
}

export function resolveCopyProductName(
  product: Pick<CountCopyProduct, "name" | "nameHe" | "nameAr" | "nameEn">,
  language?: string | null,
): string {
  const lang = (language || "").toLowerCase();
  if (lang.startsWith("ar") && product.nameAr?.trim()) return product.nameAr.trim();
  if (lang.startsWith("en") && product.nameEn?.trim()) return product.nameEn.trim();
  if (lang.startsWith("he") && product.nameHe?.trim()) return product.nameHe.trim();
  return (
    product.nameAr?.trim() ||
    product.nameHe?.trim() ||
    product.nameEn?.trim() ||
    product.name ||
    "—"
  );
}

/** טקסט מסודר להדבקה ב־WhatsApp / מייל — שם - סה״כ, בלי סטטוס ובלי כמות נספרת */
export function formatCountSessionCopyText(
  session: CountCopySession,
  language?: string | null,
): string {
  const header = [
    session.locationName.trim() || "—",
    formatCopyCountDate(session.countDate),
  ].join("\n");
  const body = uniqueCopyProductsByRecordId(session.products).map((p, index) => {
    const name = resolveCopyProductName(p, language);
    return `${index + 1}. ${name} - ${formatCopyQuantity(p.totalQuantity)}`;
  });
  return [header, body.join("\n")].filter(Boolean).join("\n\n");
}

export function formatAllCountSessionsCopyText(
  sessions: CountCopySession[],
  language?: string | null,
): string {
  return collapseIdenticalCopySnapshots(sessions)
    .map((s) => formatCountSessionCopyText(s, language))
    .join("\n\n---\n\n");
}

async function loadCountScreenOrderedIds(shelf: NonNullable<Awaited<ReturnType<typeof resolveShelf>>>): Promise<string[]> {
  if (!shelf.id) return orderedProductIdsOnShelf(shelf);
  const placed = (
    (await prismaAny.inventoryProductOnLocation.findMany({
      where: { locationId: shelf.id },
      orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
      select: { inventoryProductId: true },
    })) as { inventoryProductId: string }[]
  ).map((row) => row.inventoryProductId);
  const placedSet = new Set(placed);
  const legacy = (
    (await prismaAny.inventoryProduct.findMany({
      where: {
        AND: [productsOnShelfWhere(shelf), { placements: { none: { locationId: shelf.id } } }],
      },
      orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
      select: { id: true },
    })) as { id: string }[]
  )
    .map((row) => row.id)
    .filter((id) => !placedSet.has(id));
  return [...placed, ...legacy];
}

async function loadProductsById(productIds: string[]): Promise<Map<string, ProductNameMeta>> {
  const productsById = new Map<string, ProductNameMeta>();
  if (productIds.length === 0) return productsById;
  const productRows = (await prismaAny.inventoryProduct.findMany({
    where: { id: { in: productIds } },
    select: {
      id: true,
      name: true,
      nameHe: true,
      nameAr: true,
      nameEn: true,
    },
  })) as Array<ProductNameMeta & { id: string }>;
  for (const p of productRows) {
    productsById.set(p.id, {
      name: p.name,
      nameHe: p.nameHe,
      nameAr: p.nameAr,
      nameEn: p.nameEn,
    });
  }
  return productsById;
}

async function loadLatestLocationQty(
  productIds: string[],
  locationId: string | null,
): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map();
  const latestCountRows = (await prismaAny.inventoryCount.findMany({
    where: {
      inventoryProductId: { in: productIds },
      ...ACTIVE_COUNT_LINE_WHERE,
    },
    orderBy: LATEST_COUNT_ORDER_BY,
    distinct: ["inventoryProductId", "locationId"],
    select: {
      inventoryProductId: true,
      locationId: true,
      currentQuantity: true,
    },
  })) as Array<{
    inventoryProductId: string;
    locationId: string | null;
    currentQuantity: number;
  }>;
  return locationTotalsFromLatestCounts(latestCountRows, locationId);
}

/**
 * Current full inventory for one location — same roster as the count screen.
 */
export async function listCurrentInventoryForCopy(params: {
  locationId: string;
  countDate?: string | null;
}): Promise<CountCopySession> {
  const locationId = params.locationId.trim();
  if (!locationId) throw new Error("LOCATION_REQUIRED");
  const shelf = await resolveShelf(locationId);
  if (!shelf?.id) throw new Error("LOCATION_NOT_FOUND");

  const countDay = normalizeCountDay(params.countDate);
  const orderedIds = await loadCountScreenOrderedIds(shelf);
  const excluded = await loadExcludedProductIds(resolveCountRoundScope(shelf, countDay));
  const visibleIds = applyExclusionsToOrderedIds(orderedIds, excluded);
  const productsById = await loadProductsById(visibleIds);
  const qtyById = await loadLatestLocationQty(visibleIds, shelf.id);
  const products = buildCurrentInventoryCopyRows({
    orderedProductIds: visibleIds,
    productsById,
    locationQtyByProductId: qtyById,
  });

  return {
    id: `current:${shelf.id}:${countDay}`,
    sessionNumber: 0,
    locationId: shelf.id,
    locationName: shelf.name,
    countDate: israelDayStartUtc(countDay).toISOString(),
    createdAt: new Date().toISOString(),
    products,
  };
}

/**
 * Historical COMPLETED sessions in the Israel date range.
 * Product rows are the session lines as saved, not the current shelf.
 */
export async function listSessionsForCopy(params: {
  from: string;
  to: string;
  locationId?: string | null;
  /** מגבלת סשנים — הגנה מפני טווחים ענקיים */
  take?: number;
}): Promise<CountCopySession[]> {
  const from = params.from.trim();
  const to = params.to.trim();
  if (!isValidCopyYmd(from) || !isValidCopyYmd(to)) {
    throw new Error("INVALID_DATE_RANGE");
  }
  if (from > to) {
    throw new Error("FROM_AFTER_TO");
  }

  const take = Math.min(200, Math.max(1, params.take ?? 100));
  const locationId = params.locationId?.trim() || null;
  const { start, end } = copyCountDateRange(from, to);

  const sessions = await prismaAny.inventoryCountSession.findMany({
    where: {
      ...ACTIVE_SESSION_WHERE,
      countDate: { gte: start, lt: end },
      ...(locationId ? { locationId } : {}),
    },
    orderBy: [
      { countDate: "asc" },
      { locationName: "asc" },
      { createdAt: "asc" },
      { sessionNumber: "asc" },
    ],
    take,
    select: {
      id: true,
      sessionNumber: true,
      locationId: true,
      locationName: true,
      countDate: true,
      createdAt: true,
      lines: {
        select: {
          id: true,
          inventoryProductId: true,
          currentQuantity: true,
          createdAt: true,
          countDate: true,
          inventoryProduct: {
            select: {
              name: true,
              nameHe: true,
              nameAr: true,
              nameEn: true,
            },
          },
        },
      },
    },
  });

  type SessionRow = {
    id: string;
    sessionNumber: number;
    locationId: string | null;
    locationName: string;
    countDate: Date;
    createdAt: Date;
    lines: Array<{
      id: string;
      inventoryProductId: string;
      currentQuantity: number;
      createdAt: Date;
      countDate: Date;
      inventoryProduct: ProductNameMeta;
    }>;
  };

  const typedSessions = sessions as SessionRow[];
  const allProductIds = new Set<string>();
  for (const session of typedSessions) {
    for (const line of session.lines) allProductIds.add(line.inventoryProductId);
  }

  const productsById = await loadProductsById([...allProductIds]);
  for (const session of typedSessions) {
    for (const line of session.lines) {
      if (!productsById.has(line.inventoryProductId)) {
        productsById.set(line.inventoryProductId, line.inventoryProduct);
      }
    }
  }

  const result: CountCopySession[] = [];
  for (const session of typedSessions) {
    const explicitCounts = sessionLinesToExplicitCountMap(session.lines);
    const orderedIds = sessionLineProductIdsInSavedOrder(session.lines);
    const products = buildHistoricalCopyProductRows({
      orderedProductIds: orderedIds,
      productsById,
      explicitCountsByProductId: explicitCounts,
    });

    result.push({
      id: session.id,
      sessionNumber: session.sessionNumber,
      locationId: session.locationId,
      locationName: session.locationName,
      countDate: session.countDate.toISOString(),
      createdAt: session.createdAt.toISOString(),
      products,
    });
  }

  return collapseIdenticalCopySnapshots(result);
}
