/**
 * Unit tests for displayed-zero save lines (no DB).
 * Run: npx tsx --test src/lib/inventory/count-save-lines.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appendDisplayedZeroSaveLines,
  displayedQuantityForSave,
} from "./count-save-lines";

describe("count save displayed zeros", () => {
  it("treats a prefilled zero as a displayed quantity", () => {
    assert.equal(
      displayedQuantityForSave({
        hasWorkers: false,
        workers: [],
        actualRaw: "0",
      }),
      0,
    );
    assert.equal(
      displayedQuantityForSave({
        hasWorkers: false,
        workers: [],
        actualRaw: "",
      }),
      null,
    );
  });

  it("saves displayed zeros even when the row was not edited", () => {
    const lines = appendDisplayedZeroSaveLines({
      lines: [{ inventoryProductId: "p1", currentQuantity: 4 }],
      products: [{ id: "p1" }, { id: "p2" }, { id: "p3" }],
      hasWorkers: false,
      workers: [],
      actualById: { p1: "4", p2: "0", p3: "7" },
      workerQtyByProduct: {},
    });
    assert.deepEqual(
      lines.map((line) => [line.inventoryProductId, line.currentQuantity]),
      [
        ["p1", 4],
        ["p2", 0],
      ],
    );
  });

  it("saves a displayed worker total of zero and skips incomplete worker rows", () => {
    const workers = [{ id: "w1" }, { id: "w2" }];
    const lines = appendDisplayedZeroSaveLines({
      lines: [],
      products: [{ id: "zero" }, { id: "blank" }],
      hasWorkers: true,
      workers,
      actualById: {},
      workerQtyByProduct: {
        zero: { w1: "0", w2: "0" },
        blank: { w1: "", w2: "" },
      },
    });
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.inventoryProductId, "zero");
    assert.equal(lines[0]!.currentQuantity, 0);
    assert.deepEqual(lines[0]!.workers, [
      { inventoryLocationWorkerId: "w1", countedQuantity: 0 },
      { inventoryLocationWorkerId: "w2", countedQuantity: 0 },
    ]);
  });
});
