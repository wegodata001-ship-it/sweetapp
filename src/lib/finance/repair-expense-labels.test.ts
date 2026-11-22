import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getCashflowTypeSublabel } from "./cashflow-display";
import { EXPENSE_TYPE_I18N, EXPENSE_TYPE_VALUES, isPartyOnlyExpenseType } from "./expense-types";
import { createTranslator } from "@/lib/i18n/translator";
import type { CashFlowRow } from "./types";

function sampleRow(expenseType: string): CashFlowRow {
  return {
    id: "cf-repair",
    entry_date: "2026-11-22",
    entry_type: "expense",
    inflow: 0,
    outflow: 85,
    description: "تصليح",
    payment_method: "CASH",
    customer_name: "ورشة",
    notes: null,
    document_id: "doc-1",
    is_direct: false,
    source: null,
    z_report_id: null,
    expense_type: expenseType,
  };
}

describe("REPAIR_PAYMENTS Arabic labels and UI parity", () => {
  it("resolves Arabic filter/cashflow label to مدفوعات تصليحات", () => {
    const t = createTranslator("ar");
    assert.equal(t(EXPENSE_TYPE_I18N.REPAIR_PAYMENTS), "مدفوعات تصليحات");
    assert.equal(t("dashboard.redesign.expenseRepair"), "مدفوعات تصليحات");
    assert.equal(getCashflowTypeSublabel(sampleRow("REPAIR_PAYMENTS"), t), "مدفوعات تصليحات");
  });

  it("exposes REPAIR_PAYMENTS in filter option list with Arabic labels", () => {
    const t = createTranslator("ar");
    const labels = EXPENSE_TYPE_VALUES.map((type) => t(EXPENSE_TYPE_I18N[type]));
    assert.equal(labels.length, 6);
    assert.ok(labels.includes("مدفوعات تصليحات"));
    assert.ok(labels.includes("مدفوعات موردين"));
    assert.ok(labels.includes("مدفوعات يومية"));
    assert.ok(labels.includes("مدفوعات عمال"));
    assert.ok(labels.includes("مدفوعات خارجية"));
    assert.ok(labels.includes("مدفوعات تطوير واستثمارات"));
  });

  it("keeps repair expenses on the same party-only path as daily/external", () => {
    assert.equal(isPartyOnlyExpenseType("REPAIR_PAYMENTS"), true);
    assert.equal(isPartyOnlyExpenseType("DAILY_PAYMENTS"), true);
    assert.equal(isPartyOnlyExpenseType("EXTERNAL_PAYMENTS"), true);
    assert.equal(isPartyOnlyExpenseType("SUPPLIER_PAYMENTS"), false);
  });
});
