/**
 * מצבי טעינת מסך ספירה — מונע מראה של «מלאי מאופס» בכשל GET.
 */

export type CountLoadPhase = "loading" | "loaded" | "error";

export type LoadFailureDisposition =
  | "initial_error"
  | "preserve_block_save";

/** בכשל טעינה — אף פעם לא מנקים כמויות ל־{} / [] כאילו אין מלאי */
export function shouldClearFormOnLoadFailure(): boolean {
  return false;
}

export function dispositionForLoadFailure(hadSuccessfulLoad: boolean): LoadFailureDisposition {
  return hadSuccessfulLoad ? "preserve_block_save" : "initial_error";
}

export function canSaveWithLoadGuards(args: {
  loadPhase: CountLoadPhase;
  baselineValidated: boolean;
}): boolean {
  return args.loadPhase === "loaded" && args.baselineValidated;
}

/** האם להציג רשימה ריקה כ«אין מלאי» — לא במצב שגיאת טעינה ראשונית */
export function shouldShowEmptyInventoryMessage(args: {
  loadPhase: CountLoadPhase;
  productCount: number;
}): boolean {
  if (args.loadPhase !== "loaded") return false;
  return args.productCount === 0;
}

export function shouldShowInitialLoadError(args: {
  loadPhase: CountLoadPhase;
  hadSuccessfulLoad: boolean;
}): boolean {
  return args.loadPhase === "error" && !args.hadSuccessfulLoad;
}

/** מזהה סבב מסך ספירה — מיקום/סשן/תאריך. שינוי מחייב הסתרת נתוני הסבב הקודם. */
export function countModalScopeKey(args: {
  open: boolean;
  locationId?: string | null;
  shelfName?: string | null;
  sessionId?: string | null;
  countDate?: string | null;
}): string {
  return [
    args.open ? "1" : "0",
    args.locationId?.trim() || "",
    args.shelfName?.trim() || "",
    args.sessionId?.trim() || "",
    args.countDate?.trim() || "",
  ].join("|");
}

export function shouldResetCountModalForScope(args: {
  previousScopeKey: string;
  nextScopeKey: string;
  open: boolean;
}): boolean {
  return args.open && args.previousScopeKey !== args.nextScopeKey;
}

/** בזמן טעינת מיקום חדש — לא מציגים שורות/כמויות מהמיקום הקודם */
export function shouldShowCountLoadingState(args: {
  loadPhase: CountLoadPhase;
  loading?: boolean;
}): boolean {
  return args.loadPhase === "loading";
}
