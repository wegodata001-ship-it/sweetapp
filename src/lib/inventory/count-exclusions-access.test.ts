/**
 * Run: npx tsx --test src/lib/inventory/count-exclusions-access.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canExcludeFromAllCounts,
  canRemoveCountRow,
} from "./count-access";

describe("count exclusion permissions", () => {
  it("allows ADMIN and SUPER_ADMIN for round and global", () => {
    for (const role of ["ADMIN", "SUPER_ADMIN"] as const) {
      assert.equal(canRemoveCountRow(role), true);
      assert.equal(canExcludeFromAllCounts(role), true);
    }
  });

  it("denies workers and missing roles", () => {
    for (const role of [null, undefined, "WORKER", "inventory", ""]) {
      assert.equal(canRemoveCountRow(role), false);
      assert.equal(canExcludeFromAllCounts(role), false);
    }
  });
});
