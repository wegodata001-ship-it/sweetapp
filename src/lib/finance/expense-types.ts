/** ערכים נשמרים ב-metadata.expenseType — רק מסמכי הוצאה */
export const EXPENSE_TYPE_VALUES = [
  "SUPPLIER_PAYMENTS",
  "DAILY_PAYMENTS",
  "WORKER_PAYMENTS",
  "EXTERNAL_PAYMENTS",
  "INVESTMENTS",
  "REPAIR_PAYMENTS",
] as const;

export type ExpenseType = (typeof EXPENSE_TYPE_VALUES)[number];

export const DEFAULT_EXPENSE_TYPE: ExpenseType = "SUPPLIER_PAYMENTS";

export const EXPENSE_TYPE_I18N: Record<ExpenseType, string> = {
  SUPPLIER_PAYMENTS: "register.expenseTypes.supplierPayments",
  DAILY_PAYMENTS: "register.expenseTypes.dailyPayments",
  WORKER_PAYMENTS: "register.expenseTypes.workerPayments",
  EXTERNAL_PAYMENTS: "register.expenseTypes.externalPayments",
  INVESTMENTS: "register.expenseTypes.investments",
  REPAIR_PAYMENTS: "register.expenseTypes.repairPayments",
};

export function isExpenseType(v: unknown): v is ExpenseType {
  return typeof v === "string" && (EXPENSE_TYPE_VALUES as readonly string[]).includes(v);
}

export function normalizeExpenseType(v: unknown): ExpenseType {
  return isExpenseType(v) ? v : DEFAULT_EXPENSE_TYPE;
}

/** הוצאה בלי כרטסת ספק/עובד — סכום + צד, לא מחירון. */
export function isPartyOnlyExpenseType(v: unknown): boolean {
  return (
    v === "DAILY_PAYMENTS" ||
    v === "EXTERNAL_PAYMENTS" ||
    v === "INVESTMENTS" ||
    v === "REPAIR_PAYMENTS"
  );
}
