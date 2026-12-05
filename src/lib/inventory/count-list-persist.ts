/**
 * Pure helpers for inventory-count list persistence (remove + reorder).
 * Used by the count UI, product-order API, and unit tests — no DB I/O here.
 */

/** Hide soft-removed products from the count roster without touching the catalog. */
export function applyExclusionsToOrderedIds(
  orderedIds: string[],
  excludedProductIds: Iterable<string>,
): string[] {
  const excluded = excludedProductIds instanceof Set
    ? excludedProductIds
    : new Set(excludedProductIds);
  if (excluded.size === 0) return orderedIds.slice();
  return orderedIds.filter((id) => !excluded.has(id));
}

/** Deep equality for product-order arrays (not reference equality). */
export function sameProductIdOrder(
  a: string[] | null | undefined,
  b: string[] | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * After a write finishes, decide whether pending local order can be cleared.
 * Stale in-flight writes must not clear a newer pending order.
 */
export function shouldClearPendingOrderAfterWrite(params: {
  pendingIds: string[] | null | undefined;
  writtenIds: string[];
}): boolean {
  return sameProductIdOrder(params.pendingIds, params.writtenIds);
}

/** אחרי כתיבת סדר מוצלחת — מנקים רק את הודעת כשל שמירת הסדר, לא שגיאות אחרות */
export function shouldClearOrderSaveErrorAfterWrite(params: {
  writeOk: boolean;
  currentError: string | null | undefined;
  orderSaveFailedMessage: string;
}): boolean {
  return (
    params.writeOk &&
    Boolean(params.currentError) &&
    params.currentError === params.orderSaveFailedMessage
  );
}

/**
 * Simulate serialized order-save drain: always persist the latest pending snapshot,
 * never let an older write win after a newer reorder.
 */
export function drainPendingOrderWrites(params: {
  writes: string[][];
  /** Mutated by the "server"; last successful write wins only if drained in order */
  applyWrite: (ids: string[]) => void;
}): string {
  let pending: string[] | null = null;
  let lastApplied = "";
  for (const next of params.writes) {
    pending = next.slice();
    while (pending && pending.length > 0) {
      const snapshot = pending.slice();
      params.applyWrite(snapshot);
      lastApplied = snapshot.join(",");
      if (shouldClearPendingOrderAfterWrite({ pendingIds: pending, writtenIds: snapshot })) {
        pending = null;
      }
      // If a newer reorder arrived during applyWrite, tests mutate via side channel —
      // production uses a lock + re-check of pendingOrderIdsRef.
      break;
    }
  }
  return lastApplied;
}

/**
 * Merge a drag-and-drop front list into the full shelf order.
 * Front ids that are not on this shelf are dropped; remaining shelf ids keep
 * relative order after the front — so other locations are never affected.
 */
export function mergeShelfProductOrder(
  frontProductIds: string[],
  shelfOrderedIds: string[],
): string[] {
  const shelfSet = new Set(shelfOrderedIds);
  const front: string[] = [];
  const seen = new Set<string>();
  for (const raw of frontProductIds) {
    const id = String(raw || "").trim();
    if (!id || seen.has(id) || !shelfSet.has(id)) continue;
    seen.add(id);
    front.push(id);
  }
  const rest = shelfOrderedIds.filter((id) => !seen.has(id));
  return [...front, ...rest];
}

/** 1-based displayOrder map for a shelf-local product list. */
export function displayOrderByProductId(orderedIds: string[]): Map<string, number> {
  const map = new Map<string, number>();
  orderedIds.forEach((id, index) => {
    map.set(id, index + 1);
  });
  return map;
}

/**
 * Re-apply a previously saved shelf order after a reload.
 * Unknown ids (new products) stay at the end in their incoming relative order.
 */
export function sortIdsBySavedOrder(
  incomingIds: string[],
  savedOrderedIds: string[],
): string[] {
  if (savedOrderedIds.length === 0) return incomingIds.slice();
  const incoming = new Set(incomingIds);
  const head = savedOrderedIds.filter((id) => incoming.has(id));
  const headSet = new Set(head);
  const tail = incomingIds.filter((id) => !headSet.has(id));
  return [...head, ...tail];
}
