"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  History,
  Loader2,
  Mail,
  RotateCcw,
  Save,
  ScanLine,
  Settings2,
  X,
} from "lucide-react";
import { resolveCountLineStatus } from "@/components/ops/inventory-count/count-product-status";
import type {
  InventoryCountProductRow,
  LocationWorkerDto,
  ShelfSummary,
} from "@/components/ops/inventory-count/types";
import type { CountSessionDetail } from "@/lib/inventory/count-session-service";
import {
  ShelfCountLineRow,
  ShelfCountTableHeader,
  sumWorkerQuantities,
  type WorkerQtyMap,
} from "./shelf-count-line-row";
import { requiredQtyToMinimum } from "@/lib/inventory/count-latest";
import { buildPrefillFromLastCount } from "@/lib/inventory/count-prefill";
import { appendDisplayedZeroSaveLines } from "@/lib/inventory/count-save-lines";
import { analyzeWorkerQuantities, parseWorkerQtyField, stepCountQtyField } from "@/lib/inventory/count-worker-qty";
import {
  buildBaseCountsFromProducts,
  canOfferDraftRestore,
  clearCountDraft,
  CURRENT_COUNT_DRAFT_VERSION,
  isCountDraftStale,
  isLegacyCountDraft,
  loadCountDraft,
  saveCountDraft,
  type CountDraftBaseCount,
  type CountDraftPayload,
} from "@/lib/inventory/count-draft";
import {
  canSaveWithLoadGuards,
  countModalScopeKey,
  shouldResetCountModalForScope,
  shouldShowCountLoadingState,
  shouldShowEmptyInventoryMessage,
  shouldShowInitialLoadError,
  type CountLoadPhase,
} from "@/lib/inventory/count-load-state";
import { LocationWorkersModal } from "./location-workers-modal";
import { ProductEditModal, type ProductEditValues } from "./product-edit-modal";
import { ProductTransferModal } from "./product-transfer-modal";
import { ProductTransferDropStrip } from "./product-transfer-drop-strip";
import type { ProductRowMenuAction } from "./product-row-actions-menu";
import {
  transferProduct,
  type ProductTransferMode,
  type ProductTransferResult,
} from "@/lib/inventory/product-transfer-client";
import { CountRowRemoveConfirmModal } from "./count-row-remove-confirm-modal";
import type { ExclusionScopeKind } from "@/lib/inventory/count-exclusions";
import {
  shouldClearOrderSaveErrorAfterWrite,
  shouldClearPendingOrderAfterWrite,
} from "@/lib/inventory/count-list-persist";
import { CountSummaryModal } from "./count-summary-modal";
import { CountSummaryEmailModal } from "./count-summary-email-modal";

/** גובה משוער לשורת טבלה / כרטיס — כולל ריבועי مواقع الجرد */
const TABLE_ROW_BASE = 112;
const TABLE_SITE_ROW = 78;
const CARD_ROW_BASE = 300;
/** כל מיקום ספירה בכרטיס: תווית + שורת ➖ כמות ➕ */
const CARD_SITE_ROW = 92;
const REFRESH_SHELVES_MS = 1200;
const ORDER_SAVE_MS = 500;
const MOBILE_MQ = "(max-width: 767px)";
/** מתחת לסף הזה מדובר בסרגל כתובת ולא במקלדת */
const KEYBOARD_MIN_INSET = 120;
/** עמוד ראשון קטן — אין pageSize 500; המשך ב־infinite scroll */
const COUNT_PAGE_SIZE = 80;

function useIsMobileLayout() {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(MOBILE_MQ);
    const apply = () => setIsMobile(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return isMobile;
}

/**
 * כמה פיקסלים מהמסך מכוסים במקלדת הווירטואלית.
 * אנדרואיד/ספארי מרחפים את המקלדת מעל ה־layout viewport, כך ש־100dvh נשאר
 * בגובה המלא וסרגלי sticky bottom נשארים מתחת למקלדת. הקיזוז מחזיר אותם למסך.
 * סף KEYBOARD_MIN_INSET מונע רעידות כשסרגל הכתובת נפתח/נסגר בגלילה.
 */
function useKeyboardInset(active: boolean) {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const vv = window.visualViewport;
    if (!vv) return;
    const apply = () => {
      const hidden = window.innerHeight - vv.height - vv.offsetTop;
      setInset(hidden > KEYBOARD_MIN_INSET ? Math.round(hidden) : 0);
    };
    apply();
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    return () => {
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      setInset(0);
    };
  }, [active]);
  return inset;
}

/** ספירות שכבר נשמרו היום לאותו מיקום — מגיע מ־meta של /api/inventory/monthly-count */
type ExistingCountToday = {
  sessionCount: number;
  lastSessionNumber: number | null;
  lastSavedAt: string | null;
  lastCountedByName: string | null;
};

type Props = {
  open: boolean;
  shelfName: string;
  locationId?: string | null;
  countDate: string;
  /** שעת פתיחת הספירה — נשמרת עם הסשן לחישוב משך הספירה בדוחות */
  startedAt?: string | null;
  /** צפייה בספירה מההיסטוריה */
  sessionId?: string | null;
  readOnly?: boolean;
  /** הסרת שורה מהספירה — מנהל מערכת / בעל העסק בלבד */
  canRemoveRows?: boolean;
  /** צפייה בסיכומי ספירות ושליחתם במייל — מנהל מערכת / בעל העסק בלבד */
  canViewSummaries?: boolean;
  /** פתיחת היסטוריית ספירות למיקום הנוכחי */
  onOpenHistory?: () => void;
  /** BCP-47 לעיצוב שעות באזהרת ספירה כפולה */
  locale?: string;
  onClose: () => void;
  onShelfStatsChange?: () => void;
  /** מיקומים פעילים — להעברת מוצר */
  locations?: { id: string; name: string }[];
  onProductPlacementChange?: (payload: {
    result: ProductTransferResult;
    sourceSummary?: ShelfSummary;
    targetSummary?: ShelfSummary;
  }) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
};

/** שורה שהוסרה — נשמרת בזיכרון כדי לאפשר שחזור מיידי ללא טעינה מחדש */
type RemovedRowSnapshot = {
  row: InventoryCountProductRow;
  index: number;
  actual?: string;
  workerQty?: WorkerQtyMap;
  exclusionScope: ExclusionScopeKind;
};

async function downloadSessionExport(sessionId: string, format: "pdf" | "xlsx") {
  const res = await fetch(
    `/api/inventory/count-sessions/${encodeURIComponent(sessionId)}/export?format=${format}`,
    { credentials: "same-origin" },
  );
  if (!res.ok) throw new Error("export failed");
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const raw =
    res.headers.get("Content-Disposition")?.match(/filename\*=UTF-8''(.+)/)?.[1] ??
    `count.${format}`;
  try {
    a.download = decodeURIComponent(raw);
  } catch {
    a.download = raw;
  }
  a.click();
  URL.revokeObjectURL(a.href);
}

function ShelfCountModalInner({
  open,
  shelfName,
  locationId,
  countDate,
  startedAt = null,
  sessionId = null,
  readOnly = false,
  canRemoveRows = false,
  canViewSummaries = false,
  onOpenHistory,
  locale = "he-IL",
  onClose,
  onShelfStatsChange,
  locations = [],
  onProductPlacementChange,
  t,
}: Props) {
  const [products, setProducts] = useState<InventoryCountProductRow[]>([]);
  const [workers, setWorkers] = useState<LocationWorkerDto[]>([]);
  const [loadPhase, setLoadPhase] = useState<CountLoadPhase>("loading");
  const [baselineValidated, setBaselineValidated] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listTotal, setListTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextPage, setNextPage] = useState(2);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionNumber, setSessionNumber] = useState<number | null>(null);
  const [exporting, setExporting] = useState<"pdf" | "xlsx" | null>(null);
  /** תאימות לאחור — כשאין עובדים במיקום */
  const [actualById, setActualById] = useState<Record<string, string>>({});
  /** productId → workerId → qty */
  const [workerQtyByProduct, setWorkerQtyByProduct] = useState<
    Record<string, WorkerQtyMap>
  >({});
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [savingAll, setSavingAll] = useState(false);
  /** רק מוצרים שהמשתמש שינה — prefill לא נחשב dirty */
  const [touchedIds, setTouchedIds] = useState<Set<string>>(new Set());
  /**
   * מוצרים שאושרו/נערכו בסבב הנוכחי (כולל אחרי שמירה) —
   * מבדיל «לא נספר» מ־«נספר: 0». prefill לבדו לא מסמן.
   */
  const [sessionCountedIds, setSessionCountedIds] = useState<Set<string>>(new Set());
  /** מובייל: הכול | לא נספר | מתחת למינימום */
  const [mobileFilter, setMobileFilter] = useState<"all" | "uncounted" | "belowMin">("all");
  const [focusedProductId, setFocusedProductId] = useState<string | null>(null);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  /** ספירות שכבר נשמרו היום למיקום — בסיס לאזהרת ספירה כפולה */
  const [existingCountToday, setExistingCountToday] = useState<ExistingCountToday | null>(null);
  const [duplicateNoticeDismissed, setDuplicateNoticeDismissed] = useState(false);
  const [duplicateDetailsOpen, setDuplicateDetailsOpen] = useState(false);
  const [summariesOpen, setSummariesOpen] = useState(false);
  const [summaryEmailOpen, setSummaryEmailOpen] = useState(false);
  /** הסרת שורה מהספירה — יעד האישור, מזהה בתהליך, ואחרונה שהוסרה (לשחזור) */
  const [removeTarget, setRemoveTarget] = useState<{ id: string; name: string } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [lastRemoved, setLastRemoved] = useState<RemovedRowSnapshot | null>(null);
  /** שורות Soft-Exclusion פעילות (סבב + גלובלי) — לשחזור אחרי יציאה/כניסה */
  const [excludedRows, setExcludedRows] = useState<
    {
      inventoryProductId: string;
      productName: string;
      exclusionScope: ExclusionScopeKind;
    }[]
  >([]);
  const [workersOpen, setWorkersOpen] = useState(false);
  const [editProduct, setEditProduct] = useState<ProductEditValues | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** סיכום מוצרים מתחת למינימום אחרי שמירת ספירה */
  const [belowMinReport, setBelowMinReport] = useState<
    { id: string; name: string; counted: number; minimum: number; shortage: number }[] | null
  >(null);
  /** Draft מקומי — הצעה להמשיך אחרי refresh (גרסה נוכחית בלבד) */
  const [draftOffer, setDraftOffer] = useState<CountDraftPayload | null>(null);
  /** Draft מיושן — ספירה חדשה בשרת מאז התחלת הטיוטה */
  const [draftStale, setDraftStale] = useState<CountDraftPayload | null>(null);
  /** Draft מלפני Safety Fix — לא לשחזר כמויות */
  const [draftLegacy, setDraftLegacy] = useState<CountDraftPayload | null>(null);
  /** baseline לכל מוצר בפתיחה — concurrency + Draft v3 */
  const [countBaseByProduct, setCountBaseByProduct] = useState<
    Record<string, CountDraftBaseCount>
  >({});
  const [transferModal, setTransferModal] = useState<{
    mode: ProductTransferMode;
    product: { id: string; name: string };
  } | null>(null);
  const [transferDragProductId, setTransferDragProductId] = useState<string | null>(null);
  const [transferBusyTargetId, setTransferBusyTargetId] = useState<string | null>(null);
  const [scanQ, setScanQ] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(480);
  const [dragProductId, setDragProductId] = useState<string | null>(null);
  const isMobile = useIsMobileLayout();
  const keyboardInset = useKeyboardInset(open && isMobile);
  const rowVariant = isMobile ? ("card" as const) : ("table" as const);
  const siteCount = Math.max(workers.length, 1);
  const rowHeight = isMobile
    ? CARD_ROW_BASE + siteCount * CARD_SITE_ROW
    : TABLE_ROW_BASE + Math.ceil(siteCount / 3) * TABLE_SITE_ROW;

  const listRef = useRef<HTMLDivElement>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const orderTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** סדר ממתין לשמירה — לא נאבד ב־debounce / סגירת מודאל */
  const pendingOrderIdsRef = useRef<string[] | null>(null);
  /** שרשור כתיבות סדר — מונע שכתיבה ישנה תדרוס סדר חדש יותר */
  const orderSaveTailRef = useRef<Promise<boolean>>(Promise.resolve(true));
  /** מוצרים שהוסרו בסבב הנוכחי — נשמרים שוב ב־«שמור ספירה» למקרה שה־POST המיידי נקטע */
  const pendingExcludedIdsRef = useRef<Map<string, ExclusionScopeKind>>(new Map());
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const qtyInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const loadingMoreRef = useRef(false);
  const hadSuccessfulLoadRef = useRef(false);
  const loadAbortRef = useRef<AbortController | null>(null);
  const tRef = useRef(t);
  /** Snapshot לסcope שמירת סדר/החרגות ב־cleanup — מתעדכן ב־effect בלבד (לא ב־render) */
  const persistScopeRef = useRef({
    countDate,
    locationId: locationId?.trim() || "",
    shelfName: shelfName.trim(),
  });
  tRef.current = t;

  const scopeKey = countModalScopeKey({
    open,
    locationId,
    shelfName,
    sessionId,
    countDate,
  });
  const [activeScopeKey, setActiveScopeKey] = useState(scopeKey);
  if (
    shouldResetCountModalForScope({
      previousScopeKey: activeScopeKey,
      nextScopeKey: scopeKey,
      open,
    })
  ) {
    setActiveScopeKey(scopeKey);
    setLoading(true);
    setLoadPhase("loading");
    setBaselineValidated(false);
    setProducts([]);
    setWorkers([]);
    setActualById({});
    setWorkerQtyByProduct({});
    setExistingCountToday(null);
    setHasMore(false);
    setListTotal(0);
    setActiveSessionId(null);
    setSessionNumber(null);
    setError(null);
    setNotice(null);
    setRefreshWarning(null);
    setExcludedRows([]);
    setDraftOffer(null);
    setDraftStale(null);
    setDraftLegacy(null);
  } else if (!open && activeScopeKey !== scopeKey) {
    setActiveScopeKey(scopeKey);
  }

  useLayoutEffect(() => {
    if (!open) return;
    hadSuccessfulLoadRef.current = false;
    loadAbortRef.current?.abort();
  }, [open, scopeKey]);

  useEffect(() => {
    persistScopeRef.current = {
      countDate,
      locationId: locationId?.trim() || "",
      shelfName: shelfName.trim(),
    };
  }, [countDate, locationId, shelfName]);

  const markTouched = useCallback((productId: string) => {
    setTouchedIds((prev) => {
      if (prev.has(productId)) return prev;
      const next = new Set(prev);
      next.add(productId);
      return next;
    });
    setSessionCountedIds((prev) => {
      if (prev.has(productId)) return prev;
      const next = new Set(prev);
      next.add(productId);
      return next;
    });
  }, []);

  /**
   * טעינה יחידה בפתיחה — ללא תלות ב־t / callbacks לא יציבים.
   * (ההורה מרענן כל שנייה לטיימר ספירה; t inline היה גורם ללולאת refetch + loading אינסופי)
   *
   * בכשל: לא מנקים כמויות ל־{} / [] כאילו המלאי התאפס.
   * אם כבר היה load מוצלח — משמרים state וחוסמים Save עד revalidation.
   */
  const runCountLoad = useCallback(
    async (mode: "initial" | "retry" | "revalidate") => {
      const preserveOnFail = mode === "revalidate" || hadSuccessfulLoadRef.current;
      loadAbortRef.current?.abort();
      const ac = new AbortController();
      loadAbortRef.current = ac;

      if (mode === "initial") {
        hadSuccessfulLoadRef.current = false;
        setSavingIds(new Set());
        setTouchedIds(new Set());
        setSessionCountedIds(new Set());
        setMobileFilter("all");
        setFocusedProductId(null);
        setDuplicateDetailsOpen(false);
        setDragProductId(null);
        setConfirmCloseOpen(false);
        setWorkersOpen(false);
        setEditProduct(null);
        setRemoveTarget(null);
        setRemovingId(null);
        setLastRemoved(null);
        setNotice(null);
        setError(null);
        setBelowMinReport(null);
        setDraftOffer(null);
        setDraftStale(null);
        setDraftLegacy(null);
        setCountBaseByProduct({});
        setTransferModal(null);
        setTransferDragProductId(null);
        setTransferBusyTargetId(null);
        setScanQ("");
        setScrollTop(0);
        setExporting(null);
        setProducts([]);
        setWorkers([]);
        setActualById({});
        setWorkerQtyByProduct({});
        setExistingCountToday(null);
        setHasMore(false);
        setNextPage(2);
        setListTotal(0);
      setRefreshWarning(null);
        setBaselineValidated(false);
      }

      if (mode !== "revalidate") {
        setLoadPhase("loading");
      }
      setLoading(true);
      setLoadingMore(false);
      loadingMoreRef.current = false;
      if (mode !== "revalidate") {
        setRefreshWarning(null);
      }

      const fail = (message: string) => {
        if (ac.signal.aborted) return;
        if (preserveOnFail) {
          setRefreshWarning(tRef.current("refreshFailedWarning"));
          setBaselineValidated(false);
          setLoadPhase("loaded");
          setError(null);
        } else {
          setLoadPhase("error");
          setError(message);
          setBaselineValidated(false);
          // לא מנקים products/quantities — מראים Error State במקום «אין מלאי»
        }
      };

      try {
        if (sessionId) {
          setActiveSessionId(sessionId);
          const res = await fetch(
            `/api/inventory/count-sessions/${encodeURIComponent(sessionId)}`,
            { credentials: "same-origin", cache: "no-store", signal: ac.signal },
          );
          const j = (await res.json()) as {
            ok?: boolean;
            data?: CountSessionDetail;
            error?: string;
          };
          if (ac.signal.aborted) return;
          if (!res.ok || !j.ok || !j.data) {
            fail(j.error ?? tRef.current("loadFailedTitle"));
            return;
          }
          const detail = j.data;
          setActiveSessionId(detail.id);
          setSessionNumber(detail.sessionNumber);
          const workerMap = new Map<string, LocationWorkerDto>();
          const nextWorkerQty: Record<string, WorkerQtyMap> = {};
          const nextActual: Record<string, string> = {};
          for (const line of detail.lines) {
            nextActual[line.inventoryProductId] = String(line.currentQuantity);
            const wmap: WorkerQtyMap = {};
            for (const w of line.workers) {
              wmap[w.inventoryLocationWorkerId] = String(w.countedQuantity);
              if (!workerMap.has(w.inventoryLocationWorkerId)) {
                workerMap.set(w.inventoryLocationWorkerId, {
                  id: w.inventoryLocationWorkerId,
                  displayName: w.workerDisplayName,
                  workArea: w.workerWorkArea,
                  displayOrder: workerMap.size,
                });
              }
            }
            nextWorkerQty[line.inventoryProductId] = wmap;
          }
          setWorkers([...workerMap.values()]);
          setWorkerQtyByProduct(nextWorkerQty);
          setActualById(nextActual);
          const sessionProducts = detail.lines.map((line) => ({
            id: line.inventoryProductId,
            name: line.name,
            nameHe: line.nameHe,
            nameAr: line.nameAr,
            nameEn: line.nameEn,
            barcode: line.barcode,
            sku: line.sku,
            location: detail.locationName,
            locationId: detail.locationId,
            unit: line.unit,
            previousQuantity: line.previousQuantity,
            systemTotalQuantity: line.previousQuantity,
            systemShortage: requiredQtyToMinimum(line.currentQuantity, line.minimumQuantity),
            minimumQuantity: line.minimumQuantity,
            lastCountedAt: detail.createdAt,
          }));
          setProducts(sessionProducts);
          setListTotal(sessionProducts.length);
          setHasMore(false);
          hadSuccessfulLoadRef.current = true;
          setLoadPhase("loaded");
          setBaselineValidated(true);
          setRefreshWarning(null);
          setError(null);
          return;
        }

        setActiveSessionId(null);
        setSessionNumber(null);

        if (!shelfName.trim() && !locationId?.trim()) {
          if (ac.signal.aborted) return;
          setProducts([]);
          setWorkers([]);
          setActualById({});
          setWorkerQtyByProduct({});
          hadSuccessfulLoadRef.current = true;
          setLoadPhase("loaded");
          setBaselineValidated(true);
          return;
        }

        const params = new URLSearchParams({
          page: "1",
          pageSize: String(COUNT_PAGE_SIZE),
        });
        if (locationId?.trim()) params.set("locationId", locationId.trim());
        if (shelfName.trim()) params.set("location", shelfName.trim());
        if (countDate) params.set("countDate", countDate);
        const res = await fetch(`/api/inventory/monthly-count?${params}`, {
          credentials: "same-origin",
          cache: "no-store",
          signal: ac.signal,
        });
        const j = (await res.json()) as {
          data?: InventoryCountProductRow[];
          meta?: {
            workers?: LocationWorkerDto[];
            total?: number;
            hasMore?: boolean;
            page?: number;
            pageSize?: number;
            existingCountToday?: ExistingCountToday;
          };
          ok?: boolean;
          error?: string;
        };
        if (ac.signal.aborted) return;
        if (!res.ok) {
          fail(j.error ?? tRef.current("loadFailedTitle"));
          return;
        }
        const rows = j.data ?? [];
        const nextWorkers = j.meta?.workers ?? [];
        const prefill = buildPrefillFromLastCount(rows, nextWorkers);
        setProducts(rows);
        setWorkers(nextWorkers);
        if (mode === "revalidate" && hadSuccessfulLoadRef.current) {
          // שמירת הזנות המשתמש; baseline מתעדכן מהשרת
          setActualById((prev) => ({ ...prefill.actual, ...prev }));
          setWorkerQtyByProduct((prev) => ({ ...prefill.workerQty, ...prev }));
          setCountBaseByProduct(buildBaseCountsFromProducts(rows));
        } else {
          setActualById(prefill.actual);
          setWorkerQtyByProduct(prefill.workerQty);
          setTouchedIds(new Set());
          setCountBaseByProduct(buildBaseCountsFromProducts(rows));
        }
        setExistingCountToday(j.meta?.existingCountToday ?? null);
        setListTotal(j.meta?.total ?? rows.length);
        setHasMore(Boolean(j.meta?.hasMore));
        setNextPage(2);
        hadSuccessfulLoadRef.current = true;
        setLoadPhase("loaded");
        setBaselineValidated(true);
        setRefreshWarning(null);
        setError(null);
        void (async () => {
          try {
            const exParams = new URLSearchParams();
            if (locationId?.trim()) exParams.set("locationId", locationId.trim());
            if (shelfName.trim()) exParams.set("location", shelfName.trim());
            if (countDate) exParams.set("countDate", countDate);
            const exRes = await fetch(`/api/inventory/count-exclusions?${exParams}`, {
              credentials: "same-origin",
              cache: "no-store",
              signal: ac.signal,
            });
            const exJson = (await exRes.json()) as {
              ok?: boolean;
              data?: {
                inventoryProductId: string;
                productName: string;
                exclusionScope?: ExclusionScopeKind;
              }[];
            };
            if (ac.signal.aborted || !exRes.ok || !exJson.ok) return;
            setExcludedRows(
              (exJson.data ?? []).map((row) => ({
                inventoryProductId: row.inventoryProductId,
                productName: row.productName,
                exclusionScope: row.exclusionScope === "global" ? "global" : "round",
              })),
            );
          } catch {
            /* ignore secondary list errors */
          }
        })();

        if (mode !== "revalidate" && locationId?.trim() && !sessionId) {
          const draft = loadCountDraft(locationId.trim(), countDate);
          if (draft && draft.touchedIds.length > 0) {
            if (isLegacyCountDraft(draft)) {
              setDraftLegacy(draft);
              setDraftOffer(null);
              setDraftStale(null);
            } else if (isCountDraftStale(draft, rows)) {
              setDraftStale(draft);
              setDraftOffer(null);
              setDraftLegacy(null);
            } else if (canOfferDraftRestore(draft, rows)) {
              setDraftOffer(draft);
              setDraftStale(null);
              setDraftLegacy(null);
            } else {
              setDraftOffer(null);
              setDraftStale(null);
              setDraftLegacy(null);
            }
          } else {
            setDraftOffer(null);
            setDraftStale(null);
            setDraftLegacy(null);
          }
        } else if (mode !== "revalidate") {
          setDraftOffer(null);
          setDraftStale(null);
          setDraftLegacy(null);
        }
      } catch (e) {
        if (ac.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
        fail(tRef.current("loadFailedTitle"));
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
    },
    [countDate, locationId, sessionId, shelfName],
  );

  useEffect(() => {
    if (!open) return;
    pendingOrderIdsRef.current = null;
    pendingExcludedIdsRef.current = new Map();
    setExcludedRows([]);
    void runCountLoad("initial");
    return () => {
      loadAbortRef.current?.abort();
      // אל תאבד סדר/הסרות ממתינים בסגירת המודאל — שלח עם keepalive
      if (orderTimer.current) {
        clearTimeout(orderTimer.current);
        orderTimer.current = null;
      }
      const scope = persistScopeRef.current;
      const pendingOrder = pendingOrderIdsRef.current;
      if (pendingOrder && pendingOrder.length > 0) {
        void fetch("/api/inventory/product-order", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          keepalive: true,
          body: JSON.stringify({
            productIds: pendingOrder,
            locationId: scope.locationId || undefined,
            location: scope.shelfName || undefined,
          }),
        }).catch(() => undefined);
      }
      for (const [productId, exclusionScope] of pendingExcludedIdsRef.current) {
        void fetch("/api/inventory/count-exclusions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          keepalive: true,
          body: JSON.stringify({
            inventoryProductId: productId,
            exclusionScope,
            locationId: exclusionScope === "round" ? scope.locationId || undefined : undefined,
            location: exclusionScope === "round" ? scope.shelfName || undefined : undefined,
            countDate: exclusionScope === "round" ? scope.countDate : undefined,
          }),
        }).catch(() => undefined);
      }
    };
  }, [open, runCountLoad]);

  const retryCountLoad = useCallback(() => {
    void runCountLoad(hadSuccessfulLoadRef.current ? "revalidate" : "retry");
  }, [runCountLoad]);
  const loadMoreProducts = useCallback(async () => {
    if (sessionId || readOnly) return;
    if (!hasMore || loading || loadingMoreRef.current) return;
    if (!shelfName.trim() && !locationId?.trim()) return;

    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        page: String(nextPage),
        pageSize: String(COUNT_PAGE_SIZE),
      });
      if (locationId?.trim()) params.set("locationId", locationId.trim());
      if (shelfName.trim()) params.set("location", shelfName.trim());
      if (countDate) params.set("countDate", countDate);
      const res = await fetch(`/api/inventory/monthly-count?${params}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const j = (await res.json()) as {
        data?: InventoryCountProductRow[];
        meta?: { total?: number; hasMore?: boolean };
        ok?: boolean;
      };
      if (!res.ok) return;
      const rows = j.data ?? [];
      setProducts((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const merged = [...prev];
        for (const row of rows) {
          if (!seen.has(row.id)) {
            seen.add(row.id);
            merged.push(row);
          }
        }
        return merged;
      });
      // prefill רק לשורות חדשות — prev גובר (כבר נטען / נערך)
      const prefill = buildPrefillFromLastCount(rows, workers);
      setActualById((prev) => ({ ...prefill.actual, ...prev }));
      setWorkerQtyByProduct((prev) => ({ ...prefill.workerQty, ...prev }));
      setCountBaseByProduct((prev) => ({
        ...prev,
        ...buildBaseCountsFromProducts(rows),
      }));
      setListTotal(j.meta?.total ?? listTotal);
      setHasMore(Boolean(j.meta?.hasMore));
      setNextPage((p) => p + 1);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [
    countDate,
    hasMore,
    listTotal,
    loading,
    locationId,
    nextPage,
    readOnly,
    sessionId,
    shelfName,
    workers,
  ]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    setViewportH(el.clientHeight);
    return () => ro.disconnect();
  }, [open, loading, products.length]);

  /** אם הרשימה קצרה מהמסך ועדיין יש עמודים — טען אוטומטית (אין גלילה) */
  useEffect(() => {
    if (!open || loading || sessionId || readOnly) return;
    if (!hasMore || loadingMore) return;
    const el = listRef.current;
    if (!el) return;
    if (el.scrollHeight <= el.clientHeight + 80) {
      void loadMoreProducts();
    }
  }, [open, loading, sessionId, readOnly, hasMore, loadingMore, products.length, loadMoreProducts]);

  /** Draft מקומי — לא DB; רק אחרי load תקין (לא מ-state כושל) */
  useEffect(() => {
    if (!open || sessionId || readOnly || !locationId?.trim()) return;
    if (loadPhase !== "loaded" || !baselineValidated) return;
    if (touchedIds.size === 0) return;
    const timer = window.setTimeout(() => {
      const baseLatestCountsByProduct: Record<string, CountDraftBaseCount> = {};
      for (const pid of touchedIds) {
        const base = countBaseByProduct[pid];
        if (base) baseLatestCountsByProduct[pid] = base;
      }
      saveCountDraft({
        version: CURRENT_COUNT_DRAFT_VERSION,
        locationId: locationId.trim(),
        countDate,
        actualById,
        workerQtyByProduct,
        touchedIds: [...touchedIds],
        savedAt: new Date().toISOString(),
        baseLatestCountsByProduct,
      });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    open,
    sessionId,
    readOnly,
    locationId,
    countDate,
    actualById,
    workerQtyByProduct,
    touchedIds,
    countBaseByProduct,
    loadPhase,
    baselineValidated,
  ]);

  const applyDraft = useCallback(() => {
    if (!draftOffer || !canOfferDraftRestore(draftOffer, products)) return;
    setActualById({ ...draftOffer.actualById });
    setWorkerQtyByProduct({ ...draftOffer.workerQtyByProduct });
    setTouchedIds(new Set(draftOffer.touchedIds));
    setSessionCountedIds(new Set(draftOffer.touchedIds));
    setDraftOffer(null);
    setNotice(t("draftRestored"));
  }, [draftOffer, products, t]);

  const dismissStaleDraft = useCallback(() => {
    if (locationId?.trim()) clearCountDraft(locationId.trim(), countDate);
    setDraftStale(null);
  }, [locationId, countDate]);

  const dismissLegacyDraft = useCallback(() => {
    if (locationId?.trim()) clearCountDraft(locationId.trim(), countDate);
    setDraftLegacy(null);
  }, [locationId, countDate]);
  const transferTargets = useMemo(
    () => locations.filter((l) => l.id && l.id !== locationId?.trim()),
    [locations, locationId],
  );

  const transferDragProduct = useMemo(
    () => products.find((p) => p.id === transferDragProductId) ?? null,
    [products, transferDragProductId],
  );

  const removeProductFromList = useCallback(
    (productId: string): RemovedRowSnapshot | null => {
      const idx = products.findIndex((p) => p.id === productId);
      if (idx < 0) return null;
      const snap: RemovedRowSnapshot = {
        row: products[idx]!,
        index: idx,
        actual: actualById[productId],
        workerQty: workerQtyByProduct[productId],
        exclusionScope: "round",
      };
      setProducts((prev) => prev.filter((p) => p.id !== productId));
      setActualById((prev) => {
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      setWorkerQtyByProduct((prev) => {
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      setTouchedIds((prev) => {
        const next = new Set(prev);
        next.delete(productId);
        return next;
      });
      setSessionCountedIds((prev) => {
        const next = new Set(prev);
        next.delete(productId);
        return next;
      });
      setListTotal((n) => Math.max(0, n - 1));
      return snap;
    },
    [actualById, products, workerQtyByProduct],
  );

  const restoreRemovedProduct = useCallback((snap: RemovedRowSnapshot) => {
    setProducts((prev) => {
      const next = [...prev];
      next.splice(Math.min(snap.index, next.length), 0, snap.row);
      return next;
    });
    if (snap.actual !== undefined) {
      setActualById((prev) => ({ ...prev, [snap.row.id]: snap.actual! }));
    }
    if (snap.workerQty) {
      setWorkerQtyByProduct((prev) => ({ ...prev, [snap.row.id]: snap.workerQty! }));
    }
    setListTotal((n) => n + 1);
  }, []);

  const applyTransferSuccess = useCallback(
    (result: ProductTransferResult) => {
      onProductPlacementChange?.({
        result,
        sourceSummary: result.sourceSummary,
        targetSummary: result.targetSummary,
      });
      if (result.mode === "move") {
        removeProductFromList(result.productId);
      }
      setNotice(t("transferSuccess"));
      setError(null);
    },
    [onProductPlacementChange, removeProductFromList, t],
  );

  const runProductTransfer = useCallback(
    async (
      productId: string,
      targetLocationId: string,
      targetName: string,
      mode: ProductTransferMode,
      opts?: { optimistic?: boolean },
    ) => {
      if (transferBusyTargetId) return false;
      const rollback =
        opts?.optimistic && mode === "move" ? removeProductFromList(productId) : null;
      setTransferBusyTargetId(targetLocationId);
      setError(null);
      try {
        const result = await transferProduct({
          mode,
          sourceLocationId: locationId ?? null,
          sourceName: shelfName,
          targetLocationId,
          targetName,
          productId,
        });
        if (rollback) {
          /* כבר הוסר אופטימית — לא להחזיר */
        }
        applyTransferSuccess(result);
        return true;
      } catch (e) {
        if (rollback) restoreRemovedProduct(rollback);
        setError(e instanceof Error ? e.message : t("transferFailed"));
        return false;
      } finally {
        setTransferBusyTargetId(null);
        setTransferDragProductId(null);
      }
    },
    [
      applyTransferSuccess,
      locationId,
      removeProductFromList,
      restoreRemovedProduct,
      shelfName,
      t,
      transferBusyTargetId,
    ],
  );

  const scheduleShelfRefresh = useCallback(() => {
    if (!onShelfStatsChange) return;
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      onShelfStatsChange();
      refreshTimer.current = null;
    }, REFRESH_SHELVES_MS);
  }, [onShelfStatsChange]);

  const setActual = useCallback(
    (productId: string, value: string) => {
      setNotice(null);
      setError(null);
      markTouched(productId);
      setActualById((prev) => ({ ...prev, [productId]: value }));
    },
    [markTouched],
  );

  const setWorkerQty = useCallback(
    (productId: string, workerId: string, value: string) => {
      setNotice(null);
      setError(null);
      markTouched(productId);
      setWorkerQtyByProduct((prev) => ({
        ...prev,
        [productId]: { ...(prev[productId] ?? {}), [workerId]: value },
      }));
    },
    [markTouched],
  );

  const bump = useCallback(
    (productId: string, _systemQty: number, delta: number) => {
      setNotice(null);
      setError(null);
      markTouched(productId);
      if (workers.length > 0) {
        const firstWorkerId = workers[0]?.id;
        if (!firstWorkerId) return;
        setWorkerQtyByProduct((prev) => {
          const map = prev[productId] ?? {};
          const raw = map[firstWorkerId] ?? "";
          const next = stepCountQtyField(raw, delta);
          if (next === raw) return prev;
          return { ...prev, [productId]: { ...map, [firstWorkerId]: next } };
        });
        return;
      }
      // ללא נקודות ספירה: אותו כלל — ריק + מינוס נשאר ריק; ריק + פלוס = 1
      setActualById((prev) => {
        const raw = prev[productId] ?? "";
        const next = stepCountQtyField(raw, delta);
        if (next === raw) return prev;
        return { ...prev, [productId]: next };
      });
    },
    [markTouched, workers],
  );

  const writeProductOrderSnapshot = useCallback(
    async (orderedIds: string[]): Promise<boolean> => {
      if (orderedIds.length === 0) return true;
      const payload = JSON.stringify({
        productIds: orderedIds,
        locationId: locationId?.trim() || undefined,
        location: shelfName.trim() || undefined,
      });
      const attempt = async (): Promise<boolean> => {
        const res = await fetch("/api/inventory/product-order", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          keepalive: true,
          body: payload,
        });
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          data?: { productIds?: unknown; saved?: unknown };
        };
        if (!res.ok || !j.ok) return false;
        const savedIds = Array.isArray(j.data?.productIds)
          ? j.data.productIds.map((id) => String(id ?? "").trim()).filter(Boolean)
          : [];
        if (savedIds.length === 0) return false;
        if (Number(j.data?.saved) !== savedIds.length) return false;
        let cursor = 0;
        for (const id of orderedIds) {
          const idx = savedIds.indexOf(id, cursor);
          if (idx < 0) return false;
          cursor = idx + 1;
        }
        if (
          shouldClearPendingOrderAfterWrite({
            pendingIds: pendingOrderIdsRef.current,
            writtenIds: orderedIds,
          })
        ) {
          pendingOrderIdsRef.current = null;
        }
        return true;
      };
      try {
        if (await attempt()) return true;
        return await attempt();
      } catch {
        try {
          return await attempt();
        } catch {
          return false;
        }
      }
    },
    [locationId, shelfName],
  );

  /**
   * כתיבת סדר בסריאליזציה: תמיד מרוקנים את ה־pending העדכני.
   * כתיבה ישנה לא יכולה לדרוס סדר חדש שנקבע בזמן שהבקשה הייתה באוויר.
   */
  const flushProductOrder = useCallback(async (): Promise<boolean> => {
    if (orderTimer.current) {
      clearTimeout(orderTimer.current);
      orderTimer.current = null;
    }
    const run = orderSaveTailRef.current
      .catch(() => true)
      .then(async () => {
        let ok = true;
        // Drain loop — אם המשתמש שינה סדר תוך כדי שמירה, נכתוב שוב את האחרון
        while (pendingOrderIdsRef.current && pendingOrderIdsRef.current.length > 0) {
          const snapshot = pendingOrderIdsRef.current.slice();
          ok = await writeProductOrderSnapshot(snapshot);
          if (!ok) return false;
          if (
            shouldClearPendingOrderAfterWrite({
              pendingIds: pendingOrderIdsRef.current,
              writtenIds: snapshot,
            })
          ) {
            pendingOrderIdsRef.current = null;
          }
        }
        return ok;
      });
    orderSaveTailRef.current = run.then(
      () => true,
      () => true,
    );
    return run;
  }, [writeProductOrderSnapshot]);

  const persistProductOrder = useCallback(
    (orderedIds: string[]) => {
      pendingOrderIdsRef.current = orderedIds.slice();
      if (orderTimer.current) clearTimeout(orderTimer.current);
      orderTimer.current = setTimeout(() => {
        orderTimer.current = null;
        void flushProductOrder().then((ok) => {
          if (!ok) {
            setNotice(null);
            setError(t("orderSaveFailed"));
            return;
          }
          setError((current) =>
            shouldClearOrderSaveErrorAfterWrite({
              writeOk: true,
              currentError: current,
              orderSaveFailedMessage: t("orderSaveFailed"),
            })
              ? null
              : current,
          );
          setNotice(t("orderSaved"));
        });
      }, ORDER_SAVE_MS);
    },
    [flushProductOrder, t],
  );

  const writeCountExclusion = useCallback(
    async (
      productId: string,
      exclusionScope: ExclusionScopeKind,
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        const body: Record<string, string> = {
          inventoryProductId: productId,
          exclusionScope,
        };
        if (exclusionScope === "round") {
          if (locationId?.trim()) body.locationId = locationId.trim();
          if (shelfName.trim()) body.location = shelfName.trim();
          if (countDate) body.countDate = countDate;
        }
        const res = await fetch("/api/inventory/count-exclusions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          keepalive: true,
          body: JSON.stringify(body),
        });
        const j = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !j.ok) {
          return { ok: false, error: j.error };
        }
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
    [countDate, locationId, shelfName],
  );

  const flushPendingExclusions = useCallback(async (): Promise<boolean> => {
    const entries = [...pendingExcludedIdsRef.current.entries()];
    if (entries.length === 0) return true;
    for (const [productId, exclusionScope] of entries) {
      const result = await writeCountExclusion(productId, exclusionScope);
      if (!result.ok) return false;
    }
    // נשמרו ב־DB — אין צורך לשלוח שוב ב־keepalive בסגירה
    pendingExcludedIdsRef.current = new Map();
    return true;
  }, [writeCountExclusion]);

  const reorderProduct = useCallback(
    (fromId: string, toId: string) => {
      if (!fromId || !toId || fromId === toId) return;
      if (scanQ.trim()) return;
      setProducts((prev) => {
        const fromIdx = prev.findIndex((p) => p.id === fromId);
        const toIdx = prev.findIndex((p) => p.id === toId);
        if (fromIdx < 0 || toIdx < 0) return prev;
        const next = [...prev];
        const [item] = next.splice(fromIdx, 1);
        if (!item) return prev;
        next.splice(toIdx, 0, item);
        const withOrder = next.map((p, i) => ({ ...p, displayOrder: i + 1 }));
        persistProductOrder(withOrder.map((p) => p.id));
        return withOrder;
      });
    },
    [persistProductOrder, scanQ],
  );

  /** פרמטרי הסבב הנוכחי — מיקום + יום הספירה */
  const roundParams = useCallback(() => {
    const params = new URLSearchParams();
    if (locationId?.trim()) params.set("locationId", locationId.trim());
    if (shelfName.trim()) params.set("location", shelfName.trim());
    if (countDate) params.set("countDate", countDate);
    return params;
  }, [countDate, locationId, shelfName]);

  const refreshExcludedRows = useCallback(async () => {
    if (!locationId?.trim() && !shelfName.trim()) {
      setExcludedRows([]);
      return;
    }
    try {
      const res = await fetch(`/api/inventory/count-exclusions?${roundParams()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const j = (await res.json()) as {
        ok?: boolean;
        data?: {
          inventoryProductId: string;
          productName: string;
          exclusionScope?: ExclusionScopeKind;
        }[];
      };
      if (!res.ok || !j.ok) return;
      setExcludedRows(
        (j.data ?? []).map((row) => ({
          inventoryProductId: row.inventoryProductId,
          productName: row.productName,
          exclusionScope: row.exclusionScope === "global" ? "global" : "round",
        })),
      );
    } catch {
      /* רשימת שחזור משנית — לא חוסמת ספירה */
    }
  }, [locationId, roundParams, shelfName]);

  /**
   * הסרת מוצר מהספירה — Optimistic.
   * השורה נעלמת מיד וה־KPI מתעדכן; אם השרת מסרב, השורה מוחזרת בדיוק למקומה.
   * המוצר עצמו אינו נמחק — לא מהקטלוג, לא מהמדף ולא מספירות עבר.
   * round = מיקום+יום · global = כל הספירות עד שחזור.
   */
  const removeRowFromCount = useCallback(
    async (productId: string, exclusionScope: ExclusionScopeKind = "round") => {
      const index = products.findIndex((p) => p.id === productId);
      if (index < 0) return;
      const snapshot: RemovedRowSnapshot = {
        row: products[index]!,
        index,
        actual: actualById[productId],
        workerQty: workerQtyByProduct[productId],
        exclusionScope,
      };

      setRemovingId(productId);
      setError(null);
      setNotice(null);

      // הסרה אופטימית — כולל ניקוי כל ה-state הנלווה ועדכון סך הפריטים
      setProducts((prev) => prev.filter((p) => p.id !== productId));
      setListTotal((prev) => Math.max(0, prev - 1));
      setActualById((prev) => {
        if (!(productId in prev)) return prev;
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      setWorkerQtyByProduct((prev) => {
        if (!(productId in prev)) return prev;
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      setTouchedIds((prev) => {
        if (!prev.has(productId)) return prev;
        const next = new Set(prev);
        next.delete(productId);
        return next;
      });
      setSavingIds((prev) => {
        if (!prev.has(productId)) return prev;
        const next = new Set(prev);
        next.delete(productId);
        return next;
      });
      rowRefs.current.delete(productId);

      pendingExcludedIdsRef.current.set(productId, exclusionScope);

      const rollback = () => {
        pendingExcludedIdsRef.current.delete(productId);
        setProducts((prev) => {
          if (prev.some((p) => p.id === productId)) return prev;
          const next = [...prev];
          next.splice(Math.min(snapshot.index, next.length), 0, snapshot.row);
          return next;
        });
        setListTotal((prev) => prev + 1);
        if (snapshot.actual !== undefined) {
          setActualById((prev) => ({ ...prev, [productId]: snapshot.actual! }));
        }
        if (snapshot.workerQty !== undefined) {
          setWorkerQtyByProduct((prev) => ({ ...prev, [productId]: snapshot.workerQty! }));
        }
      };

      try {
        const result = await writeCountExclusion(productId, exclusionScope);
        if (!result.ok) {
          rollback();
          setError(result.error ?? t("removeRowFailed"));
          return;
        }
        setLastRemoved(snapshot);
        setExcludedRows((prev) => {
          if (prev.some((r) => r.inventoryProductId === productId)) return prev;
          return [
            {
              inventoryProductId: productId,
              productName: snapshot.row.name,
              exclusionScope,
            },
            ...prev,
          ];
        });
        setNotice(
          t(
            exclusionScope === "global" ? "removeRowDoneGlobal" : "removeRowDone",
            { name: snapshot.row.name },
          ),
        );
        scheduleShelfRefresh();
        void refreshExcludedRows();
      } catch {
        rollback();
        setError(t("removeRowFailed"));
      } finally {
        setRemovingId(null);
      }
    },
    [
      actualById,
      products,
      refreshExcludedRows,
      scheduleShelfRefresh,
      t,
      workerQtyByProduct,
      writeCountExclusion,
    ],
  );

  /** שחזור המוצר האחרון שהוסר — מחזיר את השורה למקומה ללא טעינה מחדש */
  const restoreLastRemoved = useCallback(async () => {
    const snapshot = lastRemoved;
    if (!snapshot) return;
    const productId = snapshot.row.id;
    setRemovingId(productId);
    setError(null);
    try {
      const params =
        snapshot.exclusionScope === "global"
          ? new URLSearchParams({
              inventoryProductId: productId,
              exclusionScope: "global",
            })
          : (() => {
              const p = roundParams();
              p.set("inventoryProductId", productId);
              p.set("exclusionScope", "round");
              return p;
            })();
      const res = await fetch(`/api/inventory/count-exclusions?${params}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const j = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !j.ok) {
        setError(j.error ?? t("removeRowFailed"));
        return;
      }
      pendingExcludedIdsRef.current.delete(productId);
      setProducts((prev) => {
        if (prev.some((p) => p.id === productId)) return prev;
        const next = [...prev];
        next.splice(Math.min(snapshot.index, next.length), 0, snapshot.row);
        return next;
      });
      setListTotal((prev) => prev + 1);
      if (snapshot.actual !== undefined) {
        setActualById((prev) => ({ ...prev, [productId]: snapshot.actual! }));
      } else {
        const prefill = buildPrefillFromLastCount([snapshot.row], workers);
        setActualById((prev) => ({ ...prefill.actual, ...prev }));
        setWorkerQtyByProduct((prev) => ({ ...prefill.workerQty, ...prev }));
      }
      if (snapshot.workerQty !== undefined) {
        setWorkerQtyByProduct((prev) => ({ ...prev, [productId]: snapshot.workerQty! }));
      }
      setLastRemoved(null);
      setExcludedRows((prev) =>
        prev.filter((r) => r.inventoryProductId !== productId),
      );
      setNotice(t("restoreRowDone", { name: snapshot.row.name }));
      scheduleShelfRefresh();
      void refreshExcludedRows();
    } catch {
      setError(t("removeRowFailed"));
    } finally {
      setRemovingId(null);
    }
  }, [lastRemoved, refreshExcludedRows, roundParams, scheduleShelfRefresh, t, workers]);

  /** שחזור מפורש מרשימת ההחרגות (כולל אחרי יציאה וכניסה מחדש) */
  const restoreExcludedProduct = useCallback(
    async (productId: string, exclusionScope: ExclusionScopeKind) => {
      const label =
        excludedRows.find((r) => r.inventoryProductId === productId)?.productName ??
        lastRemoved?.row.name ??
        productId;
      setRemovingId(productId);
      setError(null);
      try {
        const params =
          exclusionScope === "global"
            ? new URLSearchParams({
                inventoryProductId: productId,
                exclusionScope: "global",
              })
            : (() => {
                const p = roundParams();
                p.set("inventoryProductId", productId);
                p.set("exclusionScope", "round");
                return p;
              })();
        const res = await fetch(`/api/inventory/count-exclusions?${params}`, {
          method: "DELETE",
          credentials: "same-origin",
        });
        const j = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !j.ok) {
          setError(j.error ?? t("removeRowFailed"));
          return;
        }
        pendingExcludedIdsRef.current.delete(productId);
        setExcludedRows((prev) =>
          prev.filter((r) => r.inventoryProductId !== productId),
        );
        if (lastRemoved?.row.id === productId) setLastRemoved(null);
        setNotice(t("restoreRowDone", { name: label }));
        scheduleShelfRefresh();
        await runCountLoad("revalidate");
        void refreshExcludedRows();
      } catch {
        setError(t("removeRowFailed"));
      } finally {
        setRemovingId(null);
      }
    },
    [
      excludedRows,
      lastRemoved?.row.id,
      lastRemoved?.row.name,
      refreshExcludedRows,
      roundParams,
      runCountLoad,
      scheduleShelfRefresh,
      t,
    ],
  );

  const hasWorkers = workers.length > 0;

  const productMatchesSearch = useCallback(
    (p: InventoryCountProductRow, q: string) => {
      if (!q) return true;
      return (
        p.id === q ||
        (p.barcode ?? "").toLowerCase() === q ||
        (p.sku ?? "").toLowerCase() === q ||
        p.name.toLowerCase().includes(q) ||
        (p.nameAr ?? "").toLowerCase().includes(q) ||
        (p.nameEn ?? "").toLowerCase().includes(q)
      );
    },
    [],
  );

  const getCountedQty = useCallback(
    (productId: string): number | null => {
      if (workers.length > 0) {
        return sumWorkerQuantities(workers, workerQtyByProduct[productId] ?? {});
      }
      const raw = actualById[productId];
      if (raw === "" || raw == null) return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    },
    [actualById, workerQtyByProduct, workers],
  );

  const sortedProducts = useMemo(() => {
    const q = scanQ.trim().toLowerCase();
    let list = products;
    if (q) {
      const hit = products.filter((p) => productMatchesSearch(p, q));
      // מובייל: סינון אמיתי. דסקטופ: התאמות בראש (סריקה) בלי להסתיר את השאר.
      if (isMobile) {
        list = hit;
      } else if (hit.length > 0) {
        const hitSet = new Set(hit.map((p) => p.id));
        list = [...hit, ...products.filter((p) => !hitSet.has(p.id))];
      }
    }
    if (!isMobile || mobileFilter === "all") return list;
    if (mobileFilter === "uncounted") {
      return list.filter((p) => !sessionCountedIds.has(p.id));
    }
    // belowMin — לפי הכמות הנוכחית בשדה (כולל prefill) מול מינימום המיקום
    return list.filter((p) => {
      const counted = getCountedQty(p.id);
      const onHand =
        counted !== null && Number.isFinite(counted)
          ? counted
          : (p.systemTotalQuantity ?? p.previousQuantity);
      return requiredQtyToMinimum(onHand, p.minimumQuantity) > 0;
    });
  }, [
    getCountedQty,
    isMobile,
    mobileFilter,
    productMatchesSearch,
    products,
    scanQ,
    sessionCountedIds,
  ]);

  /** הכרטיס שהסריקה הגיעה אליו — מודגש כל עוד יש טקסט חיפוש */
  const highlightId =
    scanQ.trim() && sortedProducts.length > 0 ? sortedProducts[0].id : null;

  useEffect(() => {
    if (!highlightId) return;
    rowRefs.current.get(highlightId)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [highlightId]);

  const countedProgress = useMemo(() => {
    const total = listTotal > 0 ? listTotal : products.length;
    const done = sessionCountedIds.size;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    return { done, total, pct };
  }, [listTotal, products.length, sessionCountedIds]);

  const focusNextProduct = useCallback(
    (currentId: string) => {
      markTouched(currentId);
      const idx = sortedProducts.findIndex((p) => p.id === currentId);
      if (idx < 0) return;
      const next = sortedProducts[idx + 1];
      if (!next) {
        qtyInputRefs.current.get(currentId)?.blur();
        setFocusedProductId(null);
        return;
      }
      setFocusedProductId(next.id);
      requestAnimationFrame(() => {
        rowRefs.current.get(next.id)?.scrollIntoView({ block: "center", behavior: "smooth" });
        const input = qtyInputRefs.current.get(next.id);
        if (input) {
          input.focus();
          input.select();
        }
      });
    },
    [markTouched, sortedProducts],
  );

  /** במובייל — בלי virtual list כדי ש־Next/פוקוס יישארו יציבים */
  const useVirtual = !isMobile && sortedProducts.length > 40;
  const totalH = sortedProducts.length * rowHeight;
  const startIdx = useVirtual ? Math.max(0, Math.floor(scrollTop / rowHeight) - 2) : 0;
  const endIdx = useVirtual
    ? Math.min(sortedProducts.length, Math.ceil((scrollTop + viewportH) / rowHeight) + 2)
    : sortedProducts.length;
  const visible = sortedProducts.slice(startIdx, endIdx);
  const padTop = startIdx * rowHeight;
  const padBottom = Math.max(0, (sortedProducts.length - endIdx) * rowHeight);
  const dirtyProductIds = touchedIds;
  const hasDirtyChanges = dirtyProductIds.size > 0;
  const canDragReorder = !sessionId && !readOnly && !scanQ.trim();
  const hasInvalidChanges = useMemo(() => {
    if (hasWorkers) {
      for (const productId of dirtyProductIds) {
        const sum = sumWorkerQuantities(workers, workerQtyByProduct[productId] ?? {});
        if (sum !== null && Number.isNaN(sum)) return true;
      }
      return false;
    }
    return Object.entries(actualById)
      .filter(([, raw]) => raw !== "")
      .some(([, raw]) => {
        const n = Number(raw);
        return !Number.isFinite(n) || n < 0;
      });
  }, [actualById, dirtyProductIds, hasWorkers, workerQtyByProduct, workers]);
  const minimumSummary = useMemo(() => {
    let below = 0;
    for (const product of products) {
      const counted = hasWorkers
        ? sumWorkerQuantities(workers, workerQtyByProduct[product.id] ?? {})
        : actualById[product.id] === "" || actualById[product.id] == null
          ? null
          : Number(actualById[product.id]);
      const onHand =
        counted !== null && Number.isFinite(counted)
          ? counted
          : (product.systemTotalQuantity ?? product.previousQuantity);
      if (requiredQtyToMinimum(onHand, product.minimumQuantity) > 0) below += 1;
    }
    const total = listTotal > 0 ? listTotal : products.length;
    return {
      total,
      below,
      ok: Math.max(0, products.length - below),
      loaded: products.length,
    };
  }, [actualById, hasWorkers, listTotal, products, workerQtyByProduct, workers]);

  /**
   * עודפים — צבירה של אותו סטטוס שכל כרטיס כבר מציג (נספר > הספירה הקודמת במיקום).
   * תצוגה בלבד; אינו נוגע בחישובי השמירה.
   */
  const surplusCount = useMemo(() => {
    let surplus = 0;
    for (const product of products) {
      const counted = hasWorkers
        ? sumWorkerQuantities(workers, workerQtyByProduct[product.id] ?? {})
        : actualById[product.id] === "" || actualById[product.id] == null
          ? null
          : Number(actualById[product.id]);
      if (counted === null || !Number.isFinite(counted)) continue;
      if (resolveCountLineStatus(counted, product.previousQuantity) === "surplus") surplus += 1;
    }
    return surplus;
  }, [actualById, hasWorkers, products, workerQtyByProduct, workers]);

  const saveCount = useCallback(
    async (opts?: { closeAfterSave?: boolean }) => {
      if (
        shouldShowCountLoadingState({ loadPhase, loading }) ||
        !canSaveWithLoadGuards({ loadPhase, baselineValidated })
      ) {
        setError(t("refreshFailedWarning"));
        return false;
      }
      type SaveLine = {
        inventoryProductId: string;
        currentQuantity: number;
        baseLatestCountId?: string;
        baseLatestCountCreatedAt?: string;
        workers?: { inventoryLocationWorkerId: string; countedQuantity: number }[];
      };
      const lines: SaveLine[] = [];

      if (hasWorkers) {
        const incomplete: string[] = [];
        for (const productId of dirtyProductIds) {
          const map = workerQtyByProduct[productId] ?? {};
          const analysis = analyzeWorkerQuantities(workers, map);
          if (!analysis.complete) {
            const name = products.find((p) => p.id === productId)?.name ?? productId;
            incomplete.push(name);
            continue;
          }
          if (analysis.total === null || Number.isNaN(analysis.total) || analysis.total < 0) continue;
          const base = countBaseByProduct[productId];
          lines.push({
            inventoryProductId: productId,
            currentQuantity: analysis.total,
            baseLatestCountId: base?.countId,
            baseLatestCountCreatedAt: base?.createdAt,
            workers: workers.map((w) => {
              const parsed = parseWorkerQtyField(map[w.id]);
              if (parsed === null || Number.isNaN(parsed)) {
                throw new Error("incomplete");
              }
              return {
                inventoryLocationWorkerId: w.id,
                countedQuantity: parsed,
              };
            }),
          });
        }
        if (incomplete.length > 0) {
          setError(t("incompleteSitesSave", { name: incomplete[0] }));
          return false;
        }
        const zeroAwareWorkerLines = appendDisplayedZeroSaveLines({
          lines,
          products,
          hasWorkers: true,
          workers,
          actualById,
          workerQtyByProduct,
        });
        lines.length = 0;
        for (const line of zeroAwareWorkerLines) {
          const base = countBaseByProduct[line.inventoryProductId];
          lines.push({
            ...line,
            baseLatestCountId: base?.countId,
            baseLatestCountCreatedAt: base?.createdAt,
          });
        }
      } else {
        for (const id of dirtyProductIds) {
          const raw = actualById[id] ?? "";
          if (raw === "") continue;
          const qty = Number(raw);
          if (!Number.isFinite(qty) || qty < 0) continue;
          const base = countBaseByProduct[id];
          lines.push({
            inventoryProductId: id,
            currentQuantity: qty,
            baseLatestCountId: base?.countId,
            baseLatestCountCreatedAt: base?.createdAt,
          });
        }
        const zeroAwareLines = appendDisplayedZeroSaveLines({
          lines,
          products,
          hasWorkers: false,
          workers: [],
          actualById,
          workerQtyByProduct,
        });
        lines.length = 0;
        for (const line of zeroAwareLines) {
          const base = countBaseByProduct[line.inventoryProductId];
          lines.push({
            ...line,
            baseLatestCountId: base?.countId,
            baseLatestCountCreatedAt: base?.createdAt,
          });
        }
      }

      const hasPendingOrder = Boolean(pendingOrderIdsRef.current?.length);
      const hasPendingExclusions = pendingExcludedIdsRef.current.size > 0;

      if (lines.length === 0 && !hasPendingOrder && !hasPendingExclusions) {
        setError(t("nothingToSave"));
        return false;
      }

      setSavingAll(true);
      setError(null);
      setNotice(null);
      setSavingIds(new Set(lines.map((line) => line.inventoryProductId)));
      try {
        // סדר + הסרות חייבים להישמר ב־DB לפני הודעת הצלחה — לא רק ב־React state
        const orderOk = await flushProductOrder();
        if (!orderOk) {
          setError(t("saveFailed"));
          return false;
        }
        const exclusionsOk = await flushPendingExclusions();
        if (!exclusionsOk) {
          setError(t("removeRowFailed"));
          return false;
        }

        if (lines.length === 0) {
          setConfirmCloseOpen(false);
          setNotice(t("savedSuccess"));
          scheduleShelfRefresh();
          if (opts?.closeAfterSave) onClose();
          return true;
        }

        const res = await fetch("/api/inventory/monthly-count", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            countDate,
            startedAt: startedAt ?? undefined,
            location: shelfName.trim() || undefined,
            locationId: locationId?.trim() || undefined,
            lines,
          }),
        });
        const j = (await res.json()) as {
          ok?: boolean;
          error?: string;
          data?: {
            saved?: number;
            sessionId?: string;
            sessionNumber?: number;
            rows?: {
              inventoryProductId: string;
              currentQuantity: number;
              systemTotalQuantity?: number;
              systemShortage?: number;
              requiredQuantity?: number;
              minimumQuantity?: number;
              latestCountId?: string;
              latestCountCreatedAt?: string | null;
              workers?: {
                inventoryLocationWorkerId: string;
                countedQuantity: number;
              }[];
            }[];
          };
        };

        if (!res.ok || !j.ok) {
          setError(
            j.error ??
              (res.status === 409 ? t("countConflict") : t("saveFailed")),
          );
          return false;
        }

        const savedRows = j.data?.rows ?? [];
        let report: {
          id: string;
          name: string;
          counted: number;
          minimum: number;
          shortage: number;
        }[] = [];
        setProducts((prev) => {
          const next = prev.map((product) => {
            const saved = savedRows.find((row) => row.inventoryProductId === product.id);
            if (!saved) return product;
            const systemTotal =
              saved.systemTotalQuantity ?? product.systemTotalQuantity ?? saved.currentQuantity;
            const savedMin =
              saved.minimumQuantity != null && Number.isFinite(Number(saved.minimumQuantity))
                ? Math.max(0, Number(saved.minimumQuantity))
                : product.minimumQuantity || 0;
            const required =
              saved.requiredQuantity ??
              saved.systemShortage ??
              requiredQtyToMinimum(systemTotal, savedMin);
            return {
              ...product,
              previousQuantity: saved.currentQuantity,
              systemTotalQuantity: systemTotal,
              systemShortage: required,
              requiredQuantity: required,
              minimumQuantity: savedMin,
              latestCountId: saved.latestCountId ?? product.latestCountId,
              latestCountCreatedAt:
                saved.latestCountCreatedAt ?? product.latestCountCreatedAt,
              lastWorkerQtys:
                saved.workers?.map((w) => ({
                  inventoryLocationWorkerId: w.inventoryLocationWorkerId,
                  countedQuantity: w.countedQuantity,
                })) ?? product.lastWorkerQtys,
            };
          });
          report = next
            .map((product) => {
              const counted = product.previousQuantity;
              const minimum = product.minimumQuantity || 0;
              const shortage = requiredQtyToMinimum(counted, minimum);
              if (shortage <= 0) return null;
              return {
                id: product.id,
                name: product.name,
                counted,
                minimum,
                shortage,
              };
            })
            .filter((r): r is NonNullable<typeof r> => !!r);
          // אחרי שמירה — ברירת המחדל = מה שנשמר (לא איפוס ל־0)
          const prefill = buildPrefillFromLastCount(next, workers);
          setActualById(prefill.actual);
          setWorkerQtyByProduct(prefill.workerQty);
          return next;
        });
        setCountBaseByProduct((prev) => {
          const merged = { ...prev };
          for (const saved of savedRows) {
            if (saved.latestCountId) {
              merged[saved.inventoryProductId] = {
                countId: saved.latestCountId,
                createdAt: saved.latestCountCreatedAt ?? "",
              };
            }
          }
          return merged;
        });
        setBelowMinReport(report);
        if (j.data?.sessionId) setActiveSessionId(j.data.sessionId);
        if (j.data?.sessionNumber != null) setSessionNumber(j.data.sessionNumber);
        setTouchedIds(new Set());
        setConfirmCloseOpen(false);
        setNotice(t("savedSuccess"));
        if (locationId?.trim()) clearCountDraft(locationId.trim(), countDate);
        scheduleShelfRefresh();
        if (opts?.closeAfterSave) onClose();
        return true;
      } catch {
        setError(t("saveFailed"));
        return false;
      } finally {
        setSavingAll(false);
        setSavingIds(new Set());
      }
    },
    [
      actualById,
      countDate,
      countBaseByProduct,
      dirtyProductIds,
      flushPendingExclusions,
      flushProductOrder,
      hasWorkers,
      loading,
      loadPhase,
      baselineValidated,
      locationId,
      onClose,
      products,
      scheduleShelfRefresh,
      shelfName,
      startedAt,
      t,
      workerQtyByProduct,
      workers,
    ],
  );

  const requestClose = useCallback(() => {
    if (savingAll) return;
    void (async () => {
      // סדר שעדיין לא נשמר — לא סוגרים לפני ניסיון flush (אחרת keepalive עלול להפסיד למירוץ)
      if (!readOnly && pendingOrderIdsRef.current?.length) {
        const ok = await flushProductOrder();
        if (!ok) {
          setNotice(null);
          setError(t("orderSaveFailed"));
          setConfirmCloseOpen(true);
          return;
        }
        setError((current) =>
          shouldClearOrderSaveErrorAfterWrite({
            writeOk: true,
            currentError: current,
            orderSaveFailedMessage: t("orderSaveFailed"),
          })
            ? null
            : current,
        );
        setNotice(t("orderSaved"));
      }
      if (!readOnly && hasDirtyChanges) {
        setConfirmCloseOpen(true);
        return;
      }
      onClose();
    })();
  }, [flushProductOrder, hasDirtyChanges, onClose, readOnly, savingAll, t]);

  const exportSession = useCallback(
    async (format: "pdf" | "xlsx") => {
      if (!activeSessionId) return;
      setExporting(format);
      setError(null);
      try {
        await downloadSessionExport(activeSessionId, format);
      } catch {
        setError(t("exportFailed"));
      } finally {
        setExporting(null);
      }
    },
    [activeSessionId, t],
  );

  const hasIncompleteDirtyCounts = useMemo(() => {
    if (!hasWorkers) return false;
    for (const productId of dirtyProductIds) {
      const analysis = analyzeWorkerQuantities(workers, workerQtyByProduct[productId] ?? {});
      if (!analysis.complete) return true;
    }
    return false;
  }, [dirtyProductIds, hasWorkers, workerQtyByProduct, workers]);

  if (!open) return null;
  const isReadOnly = readOnly || !!sessionId;
  const canRemoveRow = canRemoveRows && !isReadOnly;
  const saveDisabled =
    savingAll ||
    !hasDirtyChanges ||
    hasInvalidChanges ||
    hasIncompleteDirtyCounts ||
    !canSaveWithLoadGuards({ loadPhase, baselineValidated });
  const showInitialLoadError = shouldShowInitialLoadError({
    loadPhase,
    hadSuccessfulLoad: hadSuccessfulLoadRef.current,
  });
  const showEmptyInventory = shouldShowEmptyInventoryMessage({
    loadPhase,
    productCount: sortedProducts.length,
  });
  const dirtyCount = dirtyProductIds.size;
  /**
   * שמירה נוספת יוצרת סבב ספירה חדש ולא מעדכנת את הקיים. האזהרה מתריעה בלבד —
   * ספירה חוזרת מכוונת נשארת אפשרית.
   */
  const showDuplicateNotice =
    !isReadOnly &&
    !duplicateNoticeDismissed &&
    (existingCountToday?.sessionCount ?? 0) > 0;
  const lastCountTodayTime = existingCountToday?.lastSavedAt
    ? new Date(existingCountToday.lastSavedAt).toLocaleTimeString(locale, {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

  const saveButton = (extraClass: string) => (
    <button
      type="button"
      onClick={() => void saveCount()}
      disabled={saveDisabled}
      className={`inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 font-black text-white shadow-md shadow-emerald-600/25 transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 ${extraClass}`}
    >
      {savingAll ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      ) : (
        <Save className="h-4 w-4" aria-hidden />
      )}
      {t("saveCount")}
      {dirtyCount > 0 ? (
        <span className="rounded-full bg-white/25 px-1.5 text-[11px] tabular-nums">
          {dirtyCount}
        </span>
      ) : null}
    </button>
  );

  // z-200 ומעלה — מעל סרגלי המובייל של האפליקציה (header z-130, bottom nav z-120),
  // שאחרת מכסים את כפתור השמירה ואת סרגל הפעולות.
  return (
    <div className="fixed inset-0 z-[200] flex items-stretch justify-center bg-slate-950/55 p-0 md:items-center md:p-3 lg:p-4">
      <div
        className="flex h-[100dvh] w-full max-w-[100vw] flex-col overflow-hidden rounded-none border border-white/10 bg-white md:h-[96dvh] md:w-full md:max-w-none md:rounded-[24px] lg:h-[95dvh] lg:w-[95vw] lg:max-w-[95vw]"
        style={
          keyboardInset > 0 ? { height: `calc(100dvh - ${keyboardInset}px)` } : undefined
        }
        role="dialog"
        aria-modal="true"
        dir="rtl"
      >
        <header className="sticky top-0 z-10 shrink-0 border-b border-[#e7ecf5]/80 bg-white/90 px-2.5 py-2 backdrop-blur-md sm:px-5 sm:py-4">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={requestClose}
              aria-label={t("cancel")}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-slate-500 transition hover:bg-slate-100 sm:h-11 sm:w-11"
            >
              <X className="h-5 w-5" />
            </button>
            <div className="min-w-0 flex-1 text-end">
              <p className="hidden text-[10px] font-bold uppercase tracking-wide text-[#6c4cff] sm:block">
                {t("kicker")}
                {isReadOnly ? ` · ${t("readOnlyBadge")}` : ""}
              </p>
              <h2 className="truncate text-[15px] font-black text-slate-900 sm:text-xl">
                {shelfName}
              </h2>
              {isMobile ? (
                <div className="mt-1 flex items-center justify-end gap-2">
                  <p className="text-[11px] font-bold tabular-nums text-slate-600">
                    {countedProgress.done}/{countedProgress.total} · {countedProgress.pct}%
                  </p>
                  <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-[#6c4cff] transition-[width]"
                      style={{ width: `${countedProgress.pct}%` }}
                    />
                  </div>
                </div>
              ) : sessionNumber != null ? (
                <p className="truncate text-[11px] font-bold text-slate-500 sm:text-xs">
                  {t("sessionNumber", { n: sessionNumber })}
                </p>
              ) : null}
            </div>
            {!isReadOnly && !isMobile ? saveButton("h-12 shrink-0 px-4 text-sm") : null}
          </div>

          {/* פעולות משניות — במובייל הן יורדות לסרגל התחתון */}
          <div className="mt-3 hidden flex-wrap gap-2 md:flex">
            {!isReadOnly ? (
              <button
                type="button"
                disabled={!locationId}
                onClick={() => setWorkersOpen(true)}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl border border-[#e7ecf5] bg-white px-3 text-xs font-black text-slate-700 disabled:opacity-40 sm:flex-none"
              >
                <Settings2 className="h-4 w-4" />
                {t("editWorkers")}
              </button>
            ) : null}
            <button
              type="button"
              disabled={!activeSessionId || exporting !== null}
              onClick={() => void exportSession("pdf")}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl border border-[#e7ecf5] bg-white px-3 text-xs font-black text-slate-700 disabled:opacity-40 sm:flex-none"
            >
              {exporting === "pdf" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileText className="h-4 w-4" />
              )}
              {t("exportPdf")}
            </button>
            <button
              type="button"
              disabled={!activeSessionId || exporting !== null}
              onClick={() => void exportSession("xlsx")}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl border border-[#e7ecf5] bg-white px-3 text-xs font-black text-slate-700 disabled:opacity-40 sm:flex-none"
            >
              {exporting === "xlsx" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-4 w-4" />
              )}
              {t("exportExcel")}
            </button>
            {onOpenHistory ? (
              <button
                type="button"
                onClick={onOpenHistory}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl border border-[#e7ecf5] bg-white px-3 text-xs font-black text-slate-700 sm:flex-none"
              >
                <History className="h-4 w-4" />
                {t("openHistory")}
              </button>
            ) : null}
            {canViewSummaries ? (
              <>
                <button
                  type="button"
                  onClick={() => setSummariesOpen(true)}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl border border-[#e7ecf5] bg-white px-3 text-xs font-black text-slate-700 sm:flex-none"
                >
                  <BarChart3 className="h-4 w-4" />
                  {t("openSummaries")}
                </button>
                <button
                  type="button"
                  onClick={() => setSummaryEmailOpen(true)}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl border border-[#e7ecf5] bg-white px-3 text-xs font-black text-slate-700 sm:flex-none"
                >
                  <Mail className="h-4 w-4" />
                  {t("sendSummaryEmail")}
                </button>
              </>
            ) : null}
          </div>

          {/* KPI — דסקטופ בלבד; במובייל progress + פילטרים */}
          <div className="mt-2.5 hidden grid-cols-4 gap-2 text-center text-[11px] font-black md:grid">
            <div className="rounded-2xl bg-slate-50 px-2 py-1.5 text-slate-700 ring-1 ring-slate-200">
              <p className="truncate text-[10px] text-slate-500">{t("summaryTotal")}</p>
              <p className="text-base tabular-nums">{minimumSummary.total}</p>
            </div>
            <div className="rounded-2xl bg-emerald-50 px-2 py-1.5 text-emerald-700 ring-1 ring-emerald-200">
              <p className="truncate text-[10px]">{t("summaryOk")}</p>
              <p className="text-base tabular-nums">{minimumSummary.ok}</p>
            </div>
            <div className="rounded-2xl bg-rose-50 px-2 py-1.5 text-rose-700 ring-1 ring-rose-200">
              <p className="truncate text-[10px]">{t("summaryBelowMinimum")}</p>
              <p className="text-base tabular-nums">{minimumSummary.below}</p>
            </div>
            <div className="rounded-2xl bg-amber-50 px-2 py-1.5 text-amber-700 ring-1 ring-amber-200">
              <p className="truncate text-[10px]">{t("summarySurplus")}</p>
              <p className="text-base tabular-nums">{surplusCount}</p>
            </div>
          </div>

          {belowMinReport && belowMinReport.length > 0 ? (
            <div className="mt-2 rounded-2xl border border-rose-200 bg-rose-50/90 p-3 text-end">
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setBelowMinReport(null)}
                  className="text-[11px] font-bold text-rose-700 underline"
                >
                  {t("dismissBelowMin")}
                </button>
                <div>
                  <p className="text-xs font-black text-rose-800">{t("belowMinTitle")}</p>
                  <p className="mt-0.5 text-[11px] font-bold text-rose-700">
                    {t("belowMinKpi", { n: belowMinReport.length })}
                  </p>
                </div>
              </div>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[16rem] text-[11px] font-bold text-rose-900">
                  <thead>
                    <tr className="text-rose-700">
                      <th className="px-1 py-1 text-end">{t("productCol")}</th>
                      <th className="px-1 py-1 text-center">{t("countedTotal")}</th>
                      <th className="px-1 py-1 text-center">{t("minimum")}</th>
                      <th className="px-1 py-1 text-center">{t("shortageCol")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {belowMinReport.map((r) => (
                      <tr key={r.id} className="border-t border-rose-200/70">
                        <td className="px-1 py-1 text-end">{r.name}</td>
                        <td className="px-1 py-1 text-center tabular-nums">{r.counted}</td>
                        <td className="px-1 py-1 text-center tabular-nums">{r.minimum}</td>
                        <td className="px-1 py-1 text-center tabular-nums">{r.shortage}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {draftStale && !isReadOnly ? (
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-amber-50 px-3 py-2 ring-1 ring-amber-300/60">
              <p className="text-[11px] font-bold text-amber-900">{t("draftStalePrompt")}</p>
              <button
                type="button"
                onClick={dismissStaleDraft}
                className="rounded-lg bg-amber-700 px-3 py-1.5 text-[11px] font-black text-white"
              >
                {t("draftStaleLoadNew")}
              </button>
            </div>
          ) : null}

          {draftLegacy && !draftStale && !isReadOnly ? (
            <div className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-end ring-1 ring-amber-300/60">
              <p className="text-[11px] font-black text-amber-950">{t("draftLegacyPrompt")}</p>
              <p className="mt-0.5 text-[11px] font-bold text-amber-900">{t("draftLegacyBody")}</p>
              <button
                type="button"
                onClick={dismissLegacyDraft}
                className="mt-2 rounded-lg bg-amber-700 px-3 py-1.5 text-[11px] font-black text-white"
              >
                {t("draftLegacyDiscard")}
              </button>
            </div>
          ) : null}

          {draftOffer && !draftStale && !draftLegacy && !isReadOnly ? (
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-[#f5f3ff] px-3 py-2 ring-1 ring-[#6c4cff]/25">
              <p className="text-[11px] font-bold text-slate-700">{t("draftRestorePrompt")}</p>
              <button
                type="button"
                onClick={applyDraft}
                className="rounded-lg bg-[#6c4cff] px-3 py-1.5 text-[11px] font-black text-white"
              >
                {t("draftRestoreAction")}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (locationId?.trim()) clearCountDraft(locationId.trim(), countDate);
                  setDraftOffer(null);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-black text-slate-600"
              >
                {t("draftDiscard")}
              </button>
            </div>
          ) : null}

          {refreshWarning ? (
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-amber-50 px-3 py-2 ring-1 ring-amber-300/60">
              <p className="text-[11px] font-bold text-amber-900">{refreshWarning}</p>
              <button
                type="button"
                onClick={retryCountLoad}
                disabled={loading}
                className="rounded-lg bg-amber-700 px-3 py-1.5 text-[11px] font-black text-white disabled:opacity-50"
              >
                {t("loadRetry")}
              </button>
            </div>
          ) : null}

          {notice ? (
            <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-black text-emerald-700 ring-1 ring-emerald-200">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              {notice}
            </p>
          ) : null}
          {error && !showInitialLoadError ? (
            <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-rose-50 px-3 py-1 text-xs font-black text-rose-700 ring-1 ring-rose-200">
              <AlertTriangle className="h-4 w-4" aria-hidden />
              {error}
            </p>
          ) : null}
          {showDuplicateNotice ? (
            <div className="mt-1.5 rounded-xl bg-amber-50 px-2.5 py-1.5 ring-1 ring-amber-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                <p className="min-w-0 flex-1 truncate text-[11px] font-black text-amber-900">
                  {t("duplicateCountShort", { count: existingCountToday!.sessionCount })}
                </p>
                <button
                  type="button"
                  onClick={() => setDuplicateDetailsOpen((v) => !v)}
                  className="h-9 shrink-0 rounded-lg px-2 text-[11px] font-black text-amber-800 underline"
                >
                  {duplicateDetailsOpen ? t("duplicateCountHide") : t("duplicateCountDetails")}
                </button>
                <button
                  type="button"
                  onClick={() => setDuplicateNoticeDismissed(true)}
                  className="h-9 shrink-0 rounded-lg border border-amber-300 bg-white px-2 text-[11px] font-black text-amber-800"
                >
                  {t("duplicateCountDismiss")}
                </button>
              </div>
              {duplicateDetailsOpen ? (
                <p className="mt-1 text-[11px] font-semibold leading-snug text-amber-800">
                  {t("duplicateCountBody", {
                    number: existingCountToday!.lastSessionNumber ?? "—",
                    time: lastCountTodayTime,
                    name: existingCountToday!.lastCountedByName ?? "—",
                  })}
                </p>
              ) : null}
            </div>
          ) : null}
          {lastRemoved && canRemoveRow ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
              <p className="text-xs font-bold text-slate-600">
                {t("removedFromCount", { name: lastRemoved.row.name })}
              </p>
              <button
                type="button"
                onClick={() => void restoreLastRemoved()}
                disabled={removingId !== null}
                className="inline-flex items-center gap-1 rounded-xl border border-[#e7ecf5] bg-white px-3 py-1.5 text-xs font-black text-[#6c4cff] transition hover:bg-[#f6f8fc] disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                {t("restoreRow")}
              </button>
            </div>
          ) : null}
          {canRemoveRow && excludedRows.length > 0 ? (
            <div className="mt-2 space-y-1.5 rounded-2xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
              <p className="text-[11px] font-black text-slate-700">{t("excludedListTitle")}</p>
              {excludedRows.slice(0, 8).map((row) => (
                <div
                  key={`${row.exclusionScope}:${row.inventoryProductId}`}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <p className="min-w-0 flex-1 truncate text-xs font-bold text-slate-600">
                    {row.productName}
                    <span className="ms-1 font-semibold text-slate-400">
                      (
                      {row.exclusionScope === "global"
                        ? t("excludedScopeGlobal")
                        : t("excludedScopeRound")}
                      )
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void restoreExcludedProduct(row.inventoryProductId, row.exclusionScope)
                    }
                    disabled={removingId !== null}
                    className="inline-flex items-center gap-1 rounded-xl border border-[#e7ecf5] bg-white px-3 py-1.5 text-xs font-black text-[#6c4cff] transition hover:bg-[#f6f8fc] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    {t("restoreRow")}
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="relative mt-1.5">
            <ScanLine className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2 text-[#6c4cff] ltr:left-2.5 rtl:right-2.5" />
            <input
              type="search"
              value={scanQ}
              onChange={(e) => setScanQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault();
              }}
              placeholder={isMobile ? t("mobileSearchPlaceholder") : t("scanPlaceholder")}
              enterKeyHint="search"
              className="h-11 w-full touch-manipulation rounded-xl border border-[#e7ecf5] bg-[#f6f8fc] text-sm font-bold outline-none focus:border-[#6c4cff] focus:ring-2 focus:ring-[#6c4cff]/15 ltr:pl-9 ltr:pr-10 rtl:pl-10 rtl:pr-9 sm:h-12 sm:rounded-2xl sm:ltr:pl-11 sm:rtl:pr-11"
              autoFocus={!isMobile}
            />
            {scanQ ? (
              <button
                type="button"
                onClick={() => setScanQ("")}
                aria-label={t("clearSearch")}
                className="absolute top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 ltr:right-0.5 rtl:left-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>

          {isMobile ? (
            <div className="mt-1.5 flex gap-1" role="tablist" aria-label={t("mobileFiltersLabel")}>
              {(
                [
                  ["all", t("filterAll")],
                  ["uncounted", t("filterUncounted")],
                  ["belowMin", t("filterBelowMin")],
                ] as const
              ).map(([key, label]) => {
                const active = mobileFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setMobileFilter(key)}
                    className={`h-10 min-w-0 flex-1 touch-manipulation truncate rounded-xl px-1.5 text-[10px] font-black transition ${
                      active
                        ? "bg-[#6c4cff] text-white shadow-sm"
                        : "bg-slate-50 text-slate-600 ring-1 ring-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          ) : null}
        </header>

        <div
          ref={listRef}
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-4 ${
            isMobile ? "overflow-x-hidden overflow-y-auto pb-24" : "overflow-x-auto"
          }`}
          onScroll={(e) => {
            const el = e.currentTarget;
            setScrollTop(el.scrollTop);
            const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 480;
            if (nearBottom) void loadMoreProducts();
          }}
        >
          {shouldShowCountLoadingState({ loadPhase, loading }) ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16">
              <Loader2 className="h-8 w-8 animate-spin text-[#6c4cff]" />
              <p className="text-sm font-semibold text-slate-500">{t("loading")}</p>
            </div>
          ) : showInitialLoadError ? (
            <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
              <AlertTriangle className="h-10 w-10 text-rose-500" aria-hidden />
              <p className="text-base font-black text-slate-900">{t("loadFailedTitle")}</p>
              <p className="text-sm font-semibold text-slate-600">{t("loadFailedBody")}</p>
              <button
                type="button"
                onClick={retryCountLoad}
                disabled={loading}
                className="mt-1 inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-[#6c4cff] px-5 text-sm font-black text-white disabled:opacity-50"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                {t("loadRetry")}
              </button>
            </div>
          ) : showEmptyInventory ? (
            <p className="py-12 text-center text-sm font-semibold text-slate-500">{t("empty")}</p>
          ) : (
            <div
              className={isMobile ? "w-full" : "min-w-max"}
              style={{ minHeight: useVirtual ? totalH : undefined }}
            >
              {!isMobile ? (
                <div className="sticky top-0 z-[1] mb-2 bg-white/95 pb-1 backdrop-blur-sm">
                  <ShelfCountTableHeader workers={workers} t={t} />
                </div>
              ) : null}
              {useVirtual ? <div style={{ height: padTop }} aria-hidden /> : null}
              <div className={isMobile ? "space-y-2" : "space-y-2"}>
                {visible.map((row, visibleIdx) => {
                  const requiredQty =
                    row.requiredQuantity ??
                    row.systemShortage ??
                    Math.max(
                      0,
                      (row.minimumQuantity || 0) -
                        (row.systemTotalQuantity ?? row.previousQuantity),
                    );
                  const listIdx = useVirtual ? startIdx + visibleIdx : visibleIdx;
                  const isLastInList = listIdx === sortedProducts.length - 1;
                  return (
                    <div
                      key={row.id}
                      className={
                        highlightId === row.id && !isMobile
                          ? "rounded-2xl ring-2 ring-[#6c4cff] ring-offset-2 transition-shadow"
                          : undefined
                      }
                      ref={(el) => {
                        if (el) rowRefs.current.set(row.id, el);
                        else rowRefs.current.delete(row.id);
                      }}
                      onDragOver={(e) => {
                        if (!canDragReorder) return;
                        e.preventDefault();
                      }}
                      onDrop={(e) => {
                        if (!canDragReorder || !dragProductId || transferDragProductId) return;
                        e.preventDefault();
                        reorderProduct(dragProductId, row.id);
                        setDragProductId(null);
                      }}
                    >
                      <ShelfCountLineRow
                        id={row.id}
                        name={row.name}
                        unit={row.unit}
                        locationName={isMobile ? shelfName : null}
                        systemQty={row.previousQuantity}
                        systemTotalQuantity={row.systemTotalQuantity ?? row.previousQuantity}
                        requiredQuantity={requiredQty}
                        minimumQuantity={row.minimumQuantity}
                        workers={workers}
                        workerQtys={workerQtyByProduct[row.id] ?? {}}
                        actualRaw={actualById[row.id] ?? ""}
                        saving={savingIds.has(row.id)}
                        readOnly={isReadOnly}
                        variant={rowVariant}
                        showColumnLabels={false}
                        draggable={canDragReorder && !isMobile}
                        canRemove={canRemoveRow}
                        removing={removingId === row.id}
                        sessionCounted={sessionCountedIds.has(row.id)}
                        focused={isMobile && focusedProductId === row.id}
                        isLastInList={isLastInList}
                        qtyInputRef={(el) => {
                          if (el) qtyInputRefs.current.set(row.id, el);
                          else qtyInputRefs.current.delete(row.id);
                        }}
                        onRemoveFromCount={() => {
                          if (isReadOnly || !canRemoveRow) return;
                          setRemoveTarget({ id: row.id, name: row.name });
                        }}
                        onDragStart={() => setDragProductId(row.id)}
                        onProductMenuAction={(action) => {
                          if (action === "move") {
                            setTransferModal({
                              mode: "move",
                              product: { id: row.id, name: row.name },
                            });
                          } else if (action === "addAlso") {
                            setTransferModal({
                              mode: "add",
                              product: { id: row.id, name: row.name },
                            });
                          }
                        }}
                        onTransferDragStart={() => setTransferDragProductId(row.id)}
                        onTransferDragEnd={() => setTransferDragProductId(null)}
                        transferDragging={transferDragProductId === row.id}
                        onWorkerQtyChange={(workerId, v) => {
                          if (!isReadOnly) setWorkerQty(row.id, workerId, v);
                        }}
                        onActualChange={(v) => {
                          if (!isReadOnly) setActual(row.id, v);
                        }}
                        onBump={(d) => {
                          if (!isReadOnly) bump(row.id, row.previousQuantity, d);
                        }}
                        onQtyFocus={() => setFocusedProductId(row.id)}
                        onQtyEnterNext={() => focusNextProduct(row.id)}
                        onEditProduct={() => {
                          if (isReadOnly) return;
                          setEditProduct({
                            id: row.id,
                            nameHe: row.nameHe ?? row.name,
                            unit: row.unit ?? "",
                            minimumQuantity: row.minimumQuantity,
                            maximumQuantity: row.maximumQuantity ?? null,
                          });
                        }}
                        t={t}
                      />
                    </div>
                  );
                })}
              </div>
              {useVirtual ? <div style={{ height: padBottom }} aria-hidden /> : null}
              {loadingMore ? (
                <div className="flex justify-center py-4">
                  <Loader2 className="h-6 w-6 animate-spin text-[#6c4cff]" />
                </div>
              ) : null}
            </div>
          )}
        </div>

        {transferDragProduct && !isReadOnly ? (
          <ProductTransferDropStrip
            targets={transferTargets}
            busyTargetId={transferBusyTargetId}
            productName={transferDragProduct.name}
            onDragEnd={() => {
              setTransferDragProductId(null);
            }}
            onDropTarget={(targetId, targetName) => {
              void runProductTransfer(
                transferDragProduct.id,
                targetId,
                targetName,
                "move",
                { optimistic: true },
              );
            }}
            t={t}
          />
        ) : null}

        <footer className="sticky bottom-0 z-10 shrink-0 border-t border-[#e7ecf5]/80 bg-white/95 px-2.5 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-md md:hidden">
          <p className="mb-1 text-center text-[11px] font-black tabular-nums text-slate-600">
            {t("countProgressLabel", {
              done: countedProgress.done,
              total: countedProgress.total,
            })}
          </p>
          <div className="flex gap-2">
            {onOpenHistory ? (
              <button
                type="button"
                onClick={onOpenHistory}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-1 rounded-2xl border border-[#e7ecf5] bg-white px-3 text-xs font-black text-slate-700"
              >
                <History className="h-4 w-4" />
                {t("openHistory")}
              </button>
            ) : null}
            {!isReadOnly ? (
              <div className="min-w-0 flex-1">{saveButton("h-12 w-full text-sm")}</div>
            ) : null}
          </div>
        </footer>

        <footer className="sticky bottom-0 z-10 hidden shrink-0 items-center justify-between gap-2 border-t border-[#e7ecf5]/80 bg-white/95 px-3 py-3 backdrop-blur-md md:flex md:px-5">
          <button
            type="button"
            onClick={requestClose}
            disabled={savingAll}
            className="min-h-12 rounded-2xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
          >
            {t("cancel")}
          </button>
          {!isReadOnly ? saveButton("min-h-12 px-5 text-sm") : null}
        </footer>
      </div>

      {confirmCloseOpen ? (
        <div className="fixed inset-0 z-[205] flex items-center justify-center bg-slate-950/50 p-4">
          <div
          className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[24px] bg-white p-5 text-end shadow-2xl"
          dir="rtl"
        >
            <div className="flex items-start gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-amber-50 text-amber-600">
                <AlertTriangle className="h-5 w-5" aria-hidden />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-lg font-black text-slate-900">{t("unsavedTitle")}</h3>
                <p className="mt-1 text-sm font-semibold text-slate-600">{t("unsavedBody")}</p>
              </div>
            </div>
            <div className="mt-5 grid gap-2 md:grid-cols-3">
              <button
                type="button"
                onClick={() => void saveCount({ closeAfterSave: true })}
                disabled={savingAll || hasInvalidChanges}
                className="min-h-12 rounded-2xl bg-emerald-600 px-4 text-sm font-black text-white transition hover:bg-emerald-700 disabled:opacity-50"
              >
                {t("saveAndExit")}
              </button>
              <button
                type="button"
                onClick={onClose}
                disabled={savingAll}
                className="min-h-12 rounded-2xl border border-rose-200 bg-rose-50 px-4 text-sm font-black text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
              >
                {t("exitWithoutSaving")}
              </button>
              <button
                type="button"
                onClick={() => setConfirmCloseOpen(false)}
                disabled={savingAll}
                className="min-h-12 rounded-2xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                {t("backToEdit")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* סיכומי ספירות — חוצה מיקומים וטווחי תאריכים, אינו נוגע בסבב הנוכחי */}
      <CountSummaryModal open={summariesOpen} onClose={() => setSummariesOpen(false)} />
      <CountSummaryEmailModal
        open={summaryEmailOpen}
        onClose={() => setSummaryEmailOpen(false)}
      />

      <CountRowRemoveConfirmModal
        open={removeTarget !== null}
        productName={removeTarget?.name ?? ""}
        busy={removingId !== null}
        canExcludeGlobal={canRemoveRow}
        onCancel={() => {
          if (removingId !== null) return;
          setRemoveTarget(null);
        }}
        onConfirm={(scope) => {
          const target = removeTarget;
          if (!target) return;
          setRemoveTarget(null);
          void removeRowFromCount(target.id, scope);
        }}
      />

      <LocationWorkersModal
        open={workersOpen}
        locationId={locationId ?? null}
        onClose={() => setWorkersOpen(false)}
        onSaved={(next) => {
          setWorkers(next);
          // שומרים כמויות לפי workerId קיים; עובדים חדשים מתחילים מ־0
          setWorkerQtyByProduct((prev) => {
            const out: Record<string, WorkerQtyMap> = {};
            for (const [productId, map] of Object.entries(prev)) {
              const nextMap: WorkerQtyMap = {};
              for (const w of next) {
                nextMap[w.id] = map[w.id] ?? "";
              }
              out[productId] = nextMap;
            }
            return out;
          });
        }}
        t={t}
      />

      <ProductEditModal
        open={editProduct !== null}
        initial={editProduct}
        onClose={() => setEditProduct(null)}
        onSaved={(p) => {
          setProducts((prev) =>
            prev.map((row) => {
              if (row.id !== p.id) return row;
              /** nameAr/nameEn/barcode/sku נשמרים מ-row — הטופס אינו עורך אותם */
              return {
                ...row,
                name: p.name,
                nameHe: p.nameHe,
                unit: p.unit || null,
                maximumQuantity: p.maximumQuantity,
              };
            }),
          );
          setNotice(t("productUpdated"));
        }}
        t={t}
      />

      <ProductTransferModal
        open={transferModal !== null}
        mode={transferModal?.mode ?? "move"}
        product={transferModal?.product ?? null}
        sourceName={shelfName}
        sourceLocationId={locationId ?? null}
        locations={locations}
        onClose={() => setTransferModal(null)}
        onSuccess={(result) => applyTransferSuccess(result)}
        t={t}
      />
    </div>
  );
}

export const ShelfCountModal = memo(ShelfCountModalInner);
