/**
 * בניית שורות שמירת ספירה.
 * Prefill אינו dirty, אבל 0 שמוצג במסך הוא כמות שצריך לשמור.
 * מוצר עם שדה ריק / נקודות עובדים חסרות לא נשמר ולא מקבל 0 מומצא.
 */

import {
  analyzeWorkerQuantities,
  parseWorkerQtyField,
} from "@/lib/inventory/count-worker-qty";

export type CountSaveWorker = {
  id: string;
};

export type CountSaveProduct = {
  id: string;
};

export type CountSaveLine = {
  inventoryProductId: string;
  currentQuantity: number;
  workers?: { inventoryLocationWorkerId: string; countedQuantity: number }[];
};

export function displayedQuantityForSave(params: {
  hasWorkers: boolean;
  workers: CountSaveWorker[];
  actualRaw?: string | null;
  workerQty?: Record<string, string> | null;
}): number | null {
  if (params.hasWorkers) {
    const analysis = analyzeWorkerQuantities(
      params.workers.map((worker) => ({
        id: worker.id,
        displayName: "",
        workArea: "",
        displayOrder: 0,
      })),
      params.workerQty ?? {},
    );
    if (!analysis.complete || analysis.total === null || Number.isNaN(analysis.total)) {
      return null;
    }
    if (analysis.total < 0) return null;
    return analysis.total;
  }
  const raw = params.actualRaw ?? "";
  if (raw === "") return null;
  const qty = Number(raw);
  if (!Number.isFinite(qty) || qty < 0) return null;
  return qty;
}

/**
 * מוסיף אפסים שמוצגים במסך גם אם השדה לא נערך אחרי מילוי מוקדם.
 * כמויות חיוביות שלא נערכו נשארות «לא נספר» — שמירה חלקית נשארת חלקית.
 */
export function appendDisplayedZeroSaveLines(params: {
  lines: CountSaveLine[];
  products: CountSaveProduct[];
  hasWorkers: boolean;
  workers: CountSaveWorker[];
  actualById: Record<string, string>;
  workerQtyByProduct: Record<string, Record<string, string>>;
}): CountSaveLine[] {
  const saved = new Set(params.lines.map((line) => line.inventoryProductId));
  const next = params.lines.slice();

  for (const product of params.products) {
    if (saved.has(product.id)) continue;
    const qty = displayedQuantityForSave({
      hasWorkers: params.hasWorkers,
      workers: params.workers,
      actualRaw: params.actualById[product.id],
      workerQty: params.workerQtyByProduct[product.id],
    });
    if (qty !== 0) continue;

    if (params.hasWorkers) {
      const map = params.workerQtyByProduct[product.id] ?? {};
      next.push({
        inventoryProductId: product.id,
        currentQuantity: 0,
        workers: params.workers.map((worker) => {
          const parsed = parseWorkerQtyField(map[worker.id]);
          if (parsed === null || Number.isNaN(parsed)) {
            throw new Error("incomplete");
          }
          return {
            inventoryLocationWorkerId: worker.id,
            countedQuantity: parsed,
          };
        }),
      });
    } else {
      next.push({
        inventoryProductId: product.id,
        currentQuantity: 0,
      });
    }
    saved.add(product.id);
  }

  return next;
}
