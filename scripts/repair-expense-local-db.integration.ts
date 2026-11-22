/**
 * Real write/read of REPAIR_PAYMENTS expense against local Docker Postgres ONLY.
 *
 *   Set POSTGRES_PASSWORD for docker-compose.test-db.yml
 *   Set DATABASE_URL/DIRECT_URL to postgresql://wego_test:***@127.0.0.1:54329/wego_erp_test
 *   npx tsx scripts/repair-expense-local-db.integration.ts
 *
 * Refuses to run unless DATABASE_URL/DIRECT_URL are proven local-only.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import {
  buildItemsFromIncomeExpense,
  emptyIncomeExpensePayload,
  incomeExpenseGrandTotal,
  normalizePartyOnlyExpensePayload,
} from "../src/lib/finance/document-payload";
import { persistIncomeExpenseDocument } from "../src/lib/finance/persist-document-create";
import { createTranslator } from "../src/lib/i18n/translator";
import { EXPENSE_TYPE_I18N } from "../src/lib/finance/expense-types";
import { getCashflowTypeSublabel } from "../src/lib/finance/cashflow-display";
import { EXPENSE_TYPE_VALUES } from "../src/lib/finance/expense-types";
import { normalizeExpenseType } from "../src/lib/finance/expense-types";

function assertLocalUrls() {
  const r = spawnSync(process.execPath, ["scripts/assert-local-test-db.mjs"], {
    env: process.env,
    encoding: "utf8",
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) {
    throw new Error("Refusing to run — local DB isolation not proven");
  }
}

async function main() {
  assertLocalUrls();
  const prisma = new PrismaClient();
  const marker = `REPAIR_TEST_${Date.now()}`;
  let docId = "";

  try {
    let ie = emptyIncomeExpensePayload("expense");
    ie.expenseType = "REPAIR_PAYMENTS";
    ie.counterpartyName = "ورشة تصليح اختبار";
    ie.docDate = "2026-11-22";
    ie.documentType = "חשבונית מס";
    ie.documentNotes = marker;
    ie.payments = [{ id: "pay-repair", instrument: "CASH", amount: "123.5", notes: "تصليح تجريبي" }];
    ie.lines = [{ id: "line-repair", itemName: "", quantity: "1", price: "", vatMode: "includes_vat", lineNote: "" }];
    ie = normalizePartyOnlyExpensePayload(ie);

    const items = buildItemsFromIncomeExpense(ie).map((row) => ({
      itemName: row.itemName,
      quantity: row.quantity,
      unitPrice: row.unitPrice,
      vatType: row.vatType,
      total: row.total,
      lineNote: row.lineNote,
    }));
    const total = incomeExpenseGrandTotal(ie);
    assert.equal(total, 123.5);

    const saved = await persistIncomeExpenseDocument({
      title: "مدفوعات تصليحات",
      category: "הוצאה",
      documentType: ie.documentType,
      ie,
      items,
      productTotal: total,
      depositAmount: 0,
      calculatedTotal: total,
      docDate: new Date("2026-11-22T00:00:00.000Z"),
      customerName: ie.counterpartyName,
      supplierId: null,
      supplierName: null,
      createSupplier: false,
      employeeId: null,
    });
    docId = saved.id;
    console.log("SAVED_DOC", docId);

    const reloaded = await prisma.financialDocument.findUnique({
      where: { id: docId },
      select: {
        id: true,
        title: true,
        category: true,
        totalAmount: true,
        paidAmount: true,
        metadata: true,
        notes: true,
      },
    });
    assert.ok(reloaded, "document missing after save");
    const meta = reloaded!.metadata as { expenseType?: string; kind?: string };
    assert.equal(meta.kind, "expense");
    assert.equal(normalizeExpenseType(meta.expenseType), "REPAIR_PAYMENTS");
    assert.equal(Number(reloaded!.totalAmount), 123.5);
    console.log("RELOAD_OK expenseType=REPAIR_PAYMENTS total=", reloaded!.totalAmount);

    const cf = await prisma.cashFlowEntry.findMany({
      where: { documentId: docId },
      select: { entryType: true, amount: true, expenseType: true, description: true },
    });
    assert.ok(cf.length >= 1, "expected cashflow rows");
    assert.ok(cf.every((r) => r.expenseType === "REPAIR_PAYMENTS"));
    assert.ok(cf.every((r) => r.entryType === "expense"));
    const cfSum = cf.reduce((s, r) => s + Number(r.amount), 0);
    assert.equal(cfSum, 123.5);
    console.log("CASHFLOW_OK rows=", cf.length, "sum=", cfSum);

    const ledger = await prisma.ledgerEntry.findMany({
      where: { financialDocumentId: docId },
    });
    assert.equal(ledger.length, 0, "party-only repair must not create supplier/employee ledger card rows");
    console.log("LEDGER_OK no supplier/employee card rows (same as daily/external)");

    const tAr = createTranslator("ar");
    assert.equal(tAr(EXPENSE_TYPE_I18N.REPAIR_PAYMENTS), "مدفوعات تصليحات");
    assert.equal(
      getCashflowTypeSublabel(
        {
          id: "x",
          entry_date: "2026-11-22",
          description: "x",
          inflow: 0,
          outflow: 123.5,
          is_direct: false,
          entry_type: "expense",
          expense_type: "REPAIR_PAYMENTS",
        },
        tAr,
      ),
      "مدفوعات تصليحات",
    );
    const filterLabels = EXPENSE_TYPE_VALUES.map((type) => tAr(EXPENSE_TYPE_I18N[type]));
    assert.ok(filterLabels.includes("مدفوعات تصليحات"));
    console.log("AR_LABEL_OK", "مدفوعات تصليحات");

    const again = await prisma.financialDocument.findUnique({
      where: { id: docId },
      select: { metadata: true },
    });
    const againMeta = again?.metadata as { expenseType?: string };
    assert.equal(againMeta.expenseType, "REPAIR_PAYMENTS");
    console.log("PERSIST_AFTER_REREAD_OK");

    console.log("REPAIR_EXPENSE_LOCAL_DB_INTEGRATION_PASSED");
  } finally {
    if (docId) {
      await prisma.cashFlowEntry.deleteMany({ where: { documentId: docId } });
      await prisma.financialDocumentItem.deleteMany({ where: { documentId: docId } }).catch(() => undefined);
      await prisma.payment.deleteMany({ where: { documentId: docId } }).catch(() => undefined);
      await prisma.ledgerEntry.deleteMany({ where: { financialDocumentId: docId } }).catch(() => undefined);
      await prisma.financialDocument.delete({ where: { id: docId } }).catch(() => undefined);
    }
    await prisma.$disconnect().catch(() => undefined);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
