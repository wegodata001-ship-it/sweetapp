import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EXPENSE_TYPE_VALUES,
  isExpenseType,
  isPartyOnlyExpenseType,
  normalizeExpenseType,
} from "./expense-types";

describe("expense types — REPAIR_PAYMENTS", () => {
  it("includes REPAIR_PAYMENTS in the canonical list", () => {
    assert.ok(EXPENSE_TYPE_VALUES.includes("REPAIR_PAYMENTS"));
    assert.equal(EXPENSE_TYPE_VALUES.length, 6);
  });

  it("accepts and normalizes REPAIR_PAYMENTS", () => {
    assert.equal(isExpenseType("REPAIR_PAYMENTS"), true);
    assert.equal(normalizeExpenseType("REPAIR_PAYMENTS"), "REPAIR_PAYMENTS");
  });

  it("treats REPAIR_PAYMENTS as party-only without changing other types", () => {
    assert.equal(isPartyOnlyExpenseType("REPAIR_PAYMENTS"), true);
    assert.equal(isPartyOnlyExpenseType("DAILY_PAYMENTS"), true);
    assert.equal(isPartyOnlyExpenseType("EXTERNAL_PAYMENTS"), true);
    assert.equal(isPartyOnlyExpenseType("INVESTMENTS"), true);
    assert.equal(isPartyOnlyExpenseType("SUPPLIER_PAYMENTS"), false);
    assert.equal(isPartyOnlyExpenseType("WORKER_PAYMENTS"), false);
  });

  it("keeps unknown values mapped to the default supplier type", () => {
    assert.equal(normalizeExpenseType("NOT_A_TYPE"), "SUPPLIER_PAYMENTS");
  });
});
