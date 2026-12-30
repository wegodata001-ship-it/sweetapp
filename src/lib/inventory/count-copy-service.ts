/**
 * העתקת ספירות היסטוריות — Read Only.
 * «من تاريخ» עד «إلى تاريخ» לפי לוח ישראל.
 * רשימת המוצרים = רוסטר המיקום ביום הספירה, כולל מוצרים שלא נשמרו.
 * כמות מוצגת = הכמות השמורה באותו סשן, כולל 0 מפורש.
 * מוצר בלי שורה ביום הספירה יורש את آخر جرد محفوظ سابق لنفس المنتج ونفس الموقع.
 * אין ירושה מיום מאוחר יותר או ממיקום אחר. בלי היסטוריה קודמת → «לא נספר».
 * ההבחנה בין כמות שנספרה בפועל לכמות מורשת נשמרת בשדות counted/inherited.
 * מוצר שנוסף למיקום אחרי יום הספירה לא נכנס לרשימה ההיסטורית.
 * לא יוצר/מעדכן/מוחק ספירות או מלאי.
 */

import { prismaAny } from "@/lib/prisma";
import {
  ACTIVE_COUNT_LINE_WHERE,
  ACTIVE_SESSION_WHERE,
} from "@/lib/inventory/count-session-status";
import { previousQtyFromCounts } from "@/lib/inventory/count-latest";
import {
  loadExcludedProductIds,
  resolveCountRoundScope,
} from "@/lib/inventory/count-exclusions";
import {
  orderedProductIdsOnShelf,
  resolveShelf,
} from "@/lib/inventory/shelf-service";
import {
  addCalendarDaysYmd,
  israelDayStartUtc,
  israelYmd,
} from "@/lib/inventory/count-history-audit";

export type CountCopyQuantitySource = "counted" | "inherited" | "missing";

export type CountCopyProduct = {
  inventoryProductId: string;
  name: string;
  nameHe: string | null;
  nameAr: string | null;
  nameEn: string | null;
  /**
   * הכמות המוצגת ברשימה ובהעתקה.
   * ספירה שמורה ביום/סשן (כולל 0) גוברת. אחרת — כמות מורשת מג'רד קודם.
   * null = אין ספירה ביום ואין جرد קודם → «לא נספר».
   */
  quantity: number | null;
  /** הכמות שנספרה בפועל בסשן זה. null = לא נשמרה שורה. */
  countedQuantity?: number | null;
  /** כמות מורשת מג'רד קודם לאותו מוצר ואותו מיקום. null = אין ירושה. */
  inheritedQuantity?: number | null;
  quantitySource?: CountCopyQuantitySource;
  /**
   * מלאי נוכחי אמיתי = SUM הספירה האחרונה בכל מיקום אחסון.
   * נפרד מסטטוס הספירה של הסשן — מוצר יכול להיות «לא נספר» ועדיין סה״כ > 0.
   */
  totalQuantity: number;
};

export type PreviousCountCandidate = {
  inventoryProductId: string;
  locationId: string | null;
  currentQuantity: number;
  countDate: Date | string;
  createdAt?: Date | string | null;
  id?: string | null;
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
    .map(
      (p) =>
        `${p.inventoryProductId}\u0000${p.quantity === null ? "null" : p.quantity}`,
    )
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

/**
 * שורות העתקה מג'רד המקור: רק מוצרים עם שורה שמורה, כולל 0.
 * הסדר הוא סדר המדף למוצרים השמורים, ואחריו מוצרים שמורים שאינם על המדף.
 */
export function buildSavedSessionCopyRows(params: {
  orderedProductIds: string[];
  savedProductIds: string[];
  productsById: Map<string, ProductNameMeta>;
  explicitCountsByProductId: Map<string, number>;
}): CountCopyProduct[] {
  const saved = new Set(
    params.savedProductIds.filter((id) => params.explicitCountsByProductId.has(id)),
  );
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of params.orderedProductIds) {
    if (!saved.has(id) || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }
  for (const id of params.savedProductIds) {
    if (!saved.has(id) || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }

  const rows: CountCopyProduct[] = [];
  for (const id of orderedIds) {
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

function timestampMs(value: Date | string | null | undefined): number {
  if (value == null) return -1;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : -1;
}

/**
 * آخر كمية محفوظة لنفس المنتج ونفس الموقع قبل تاريخ الجرد.
 * لا تستخدم يوم الجرد نفسه، ولا يومًا لاحقًا، ولا موقعًا مختلفًا.
 * الصفر المحفوظ سابقًا يبقى صفرًا. בלי היסטוריה → null.
 */
export function previousSavedQuantityForLocation(params: {
  counts: PreviousCountCandidate[];
  inventoryProductId: string;
  locationId: string;
  beforeExclusive: Date;
}): number | null {
  const productId = params.inventoryProductId.trim();
  const locationId = params.locationId.trim();
  if (!productId || !locationId) return null;
  const beforeMs = params.beforeExclusive.getTime();
  if (!Number.isFinite(beforeMs)) return null;

  let best: PreviousCountCandidate | null = null;
  for (const row of params.counts) {
    if (row.inventoryProductId?.trim() !== productId) continue;
    if ((row.locationId ?? "").trim() !== locationId) continue;
    const countMs = timestampMs(row.countDate);
    if (countMs < 0 || countMs >= beforeMs) continue;
    const qty = Number(row.currentQuantity);
    if (!Number.isFinite(qty) || qty < 0) continue;
    if (!best || isNewerCopyCountLine(row, best)) best = row;
  }
  return best ? Number(best.currentQuantity) : null;
}

export function resolveCopyDisplayQuantity(params: {
  hasCounted: boolean;
  countedQuantity: number | null;
  previousQuantity: number | null;
}): {
  quantity: number | null;
  countedQuantity: number | null;
  inheritedQuantity: number | null;
  quantitySource: CountCopyQuantitySource;
} {
  if (params.hasCounted && params.countedQuantity != null) {
    return {
      quantity: params.countedQuantity,
      countedQuantity: params.countedQuantity,
      inheritedQuantity: null,
      quantitySource: "counted",
    };
  }
  if (params.previousQuantity != null) {
    return {
      quantity: params.previousQuantity,
      countedQuantity: null,
      inheritedQuantity: params.previousQuantity,
      quantitySource: "inherited",
    };
  }
  return {
    quantity: null,
    countedQuantity: null,
    inheritedQuantity: null,
    quantitySource: "missing",
  };
}

/**
 * רוסטר היסטורי מלא: כל מוצרי היום בסדר המדף.
 * כמות שמורה נשארת כמות, כולל 0.
 * בלי שורה: ירושה מג'רד קודם לאותו מוצר+מיקום, אחרת null («לא נספר»).
 */
export function buildHistoricalRosterCopyRows(params: {
  orderedProductIds: string[];
  productsById: Map<string, ProductNameMeta>;
  explicitCountsByProductId: Map<string, number>;
  previousCountsByProductId?: Map<string, number>;
}): CountCopyProduct[] {
  const rows: CountCopyProduct[] = [];
  const seen = new Set<string>();
  for (const id of params.orderedProductIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = params.productsById.get(id);
    if (!meta) continue;
    const hasCount = params.explicitCountsByProductId.has(id);
    const previousRaw = params.previousCountsByProductId?.get(id);
    const resolved = resolveCopyDisplayQuantity({
      hasCounted: hasCount,
      countedQuantity: hasCount ? params.explicitCountsByProductId.get(id)! : null,
      previousQuantity:
        previousRaw != null && Number.isFinite(previousRaw) ? previousRaw : null,
    });
    rows.push({
      inventoryProductId: id,
      name: meta.nameHe?.trim() || meta.name,
      nameHe: meta.nameHe,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      quantity: resolved.quantity,
      countedQuantity: resolved.countedQuantity,
      inheritedQuantity: resolved.inheritedQuantity,
      quantitySource: resolved.quantitySource,
      totalQuantity: resolved.quantity ?? 0,
    });
  }
  return rows;
}

/** מוצר שייך למיקום ביום הספירה אם כבר נספר שם עד סוף היום, או שהשיוך נוצר לפני סוף היום. */
export function productBelongedToLocationOnCountDay(params: {
  placementCreatedAt?: Date | string | null;
  productCreatedAt?: Date | string | null;
  countDayEndExclusive: Date;
  hadCountOnOrBeforeDay: boolean;
}): boolean {
  if (params.hadCountOnOrBeforeDay) return true;
  const raw = params.placementCreatedAt ?? params.productCreatedAt;
  if (raw == null) return true;
  const created = new Date(raw);
  if (Number.isNaN(created.getTime())) return true;
  return created.getTime() < params.countDayEndExclusive.getTime();
}

export function historicalCopyRosterIds(params: {
  currentOrderedIds: string[];
  savedProductIds: string[];
  excludedProductIds: Iterable<string>;
  belongedIds: Iterable<string>;
}): string[] {
  const belonged = new Set(
    [...params.belongedIds].map((id) => String(id || "").trim()).filter(Boolean),
  );
  const saved = new Set(
    params.savedProductIds.map((id) => String(id || "").trim()).filter(Boolean),
  );
  const excluded = new Set(
    [...params.excludedProductIds].map((id) => String(id || "").trim()).filter(Boolean),
  );
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const id of params.currentOrderedIds) {
    if (!id || seen.has(id)) continue;
    if (!belonged.has(id) && !saved.has(id)) continue;
    if (excluded.has(id) && !saved.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  for (const id of params.savedProductIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  return ordered;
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
    return `${index + 1}. ${name} - ${formatCopyQuantityOrStatus(p.quantity, language)}`;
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

/**
 * ספירות COMPLETED (לא VOID) בטווח הימים from..to לפי לוח ישראל.
 * רשימת מוצרים = רוסטר המיקום ביום הסשן, כולל 0 שמור.
 * מוצר בלי שורה יורש آخر جرد سابق لنفس المنتج والموقع، وإلا «לא נספר».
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
  const locationIds = [
    ...new Set(
      typedSessions
        .map((s) => s.locationId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  const shelfByLocationId = new Map<
    string,
    {
      shelf: NonNullable<Awaited<ReturnType<typeof resolveShelf>>>;
      orderedIds: string[];
      placementCreatedAt: Map<string, Date>;
    }
  >();

  for (const lid of locationIds) {
    const shelf = await resolveShelf(lid);
    if (!shelf) continue;
    const orderedIds = await orderedProductIdsOnShelf(shelf);
    const placements =
      shelf.id
        ? ((await prismaAny.inventoryProductOnLocation.findMany({
            where: { locationId: shelf.id },
            select: { inventoryProductId: true, createdAt: true },
          })) as Array<{ inventoryProductId: string; createdAt: Date }>)
        : [];
    shelfByLocationId.set(lid, {
      shelf,
      orderedIds,
      placementCreatedAt: new Map(
        placements.map((row) => [row.inventoryProductId, row.createdAt]),
      ),
    });
  }

  const allProductIds = new Set<string>();
  for (const { orderedIds } of shelfByLocationId.values()) {
    for (const id of orderedIds) allProductIds.add(id);
  }
  for (const session of typedSessions) {
    for (const line of session.lines) allProductIds.add(line.inventoryProductId);
  }

  const productRows =
    allProductIds.size === 0
      ? []
      : ((await prismaAny.inventoryProduct.findMany({
          where: { id: { in: [...allProductIds] } },
          select: {
            id: true,
            name: true,
            nameHe: true,
            nameAr: true,
            nameEn: true,
            createdAt: true,
          },
        })) as Array<ProductNameMeta & { id: string; createdAt: Date }>);

  const productsById = new Map<string, ProductNameMeta>();
  const productCreatedAt = new Map<string, Date>();
  for (const p of productRows) {
    productsById.set(p.id, {
      name: p.name,
      nameHe: p.nameHe,
      nameAr: p.nameAr,
      nameEn: p.nameEn,
    });
    productCreatedAt.set(p.id, p.createdAt);
  }

  for (const session of typedSessions) {
    for (const line of session.lines) {
      if (!productsById.has(line.inventoryProductId)) {
        productsById.set(line.inventoryProductId, line.inventoryProduct);
      }
    }
  }

  const priorCountDays = new Map<string, string[]>();
  const priorCountRows: PreviousCountCandidate[] = [];
  if (locationIds.length > 0 && allProductIds.size > 0) {
    const priorCounts = (await prismaAny.inventoryCount.findMany({
      where: {
        locationId: { in: locationIds },
        inventoryProductId: { in: [...allProductIds] },
        countDate: { lt: end },
        ...ACTIVE_COUNT_LINE_WHERE,
      },
      select: {
        id: true,
        inventoryProductId: true,
        locationId: true,
        currentQuantity: true,
        countDate: true,
        createdAt: true,
      },
    })) as Array<{
      id: string;
      inventoryProductId: string;
      locationId: string | null;
      currentQuantity: number;
      countDate: Date;
      createdAt: Date;
    }>;
    for (const row of priorCounts) {
      if (!row.locationId) continue;
      priorCountRows.push(row);
      const key = `${row.locationId}|${row.inventoryProductId}`;
      const days = priorCountDays.get(key) ?? [];
      days.push(israelYmd(row.countDate));
      priorCountDays.set(key, days);
    }
  }

  const excludedByScope = new Map<string, string[]>();
  const result: CountCopySession[] = [];
  for (const session of typedSessions) {
    const explicitCounts = sessionLinesToExplicitCountMap(session.lines);
    const savedProductIds = sessionLineProductIdsInSavedOrder(session.lines);
    const countDay = israelYmd(session.countDate);
    const dayEnd = israelDayStartUtc(addCalendarDaysYmd(countDay, 1));
    const shelfInfo = session.locationId
      ? shelfByLocationId.get(session.locationId)
      : undefined;

    let orderedProductIds = savedProductIds;
    if (shelfInfo) {
      const belongedIds: string[] = [];
      for (const id of shelfInfo.orderedIds) {
        const countedDays =
          priorCountDays.get(`${session.locationId}|${id}`) ?? [];
        const hadCountOnOrBeforeDay = countedDays.some((ymd) => ymd <= countDay);
        if (
          productBelongedToLocationOnCountDay({
            placementCreatedAt: shelfInfo.placementCreatedAt.get(id) ?? null,
            productCreatedAt: productCreatedAt.get(id) ?? null,
            countDayEndExclusive: dayEnd,
            hadCountOnOrBeforeDay,
          })
        ) {
          belongedIds.push(id);
        }
      }

      const scope = resolveCountRoundScope(shelfInfo.shelf, countDay);
      const exclusionKey = `${scope.locationKey}|${scope.countDay}`;
      if (!excludedByScope.has(exclusionKey)) {
        excludedByScope.set(exclusionKey, await loadExcludedProductIds(scope));
      }

      orderedProductIds = historicalCopyRosterIds({
        currentOrderedIds: shelfInfo.orderedIds,
        savedProductIds,
        excludedProductIds: excludedByScope.get(exclusionKey) ?? [],
        belongedIds,
      });
    }

    const previousCountsByProductId = new Map<string, number>();
    if (session.locationId) {
      const dayStart = israelDayStartUtc(countDay);
      for (const id of orderedProductIds) {
        if (explicitCounts.has(id)) continue;
        const previous = previousSavedQuantityForLocation({
          counts: priorCountRows,
          inventoryProductId: id,
          locationId: session.locationId,
          beforeExclusive: dayStart,
        });
        if (previous != null) previousCountsByProductId.set(id, previous);
      }
    }

    const products = buildHistoricalRosterCopyRows({
      orderedProductIds,
      productsById,
      explicitCountsByProductId: explicitCounts,
      previousCountsByProductId,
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
