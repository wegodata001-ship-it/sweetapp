/**
 * Run: npx tsx --test src/lib/inventory/count-exclusions.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GLOBAL_EXCLUSION_COUNT_DAY,
  GLOBAL_EXCLUSION_LOCATION_KEY,
  mergeExcludedProductIds,
  normalizeCountDay,
  parseExclusionScopeKind,
  shouldProductStayExcludedAfterDayChange,
} from "./count-exclusions";

describe("parseExclusionScopeKind", () => {
  it("defaults to round", () => {
    assert.equal(parseExclusionScopeKind(undefined), "round");
    assert.equal(parseExclusionScopeKind(""), "round");
    assert.equal(parseExclusionScopeKind("ROUND"), "round");
  });

  it("accepts global aliases", () => {
    assert.equal(parseExclusionScopeKind("global"), "global");
    assert.equal(parseExclusionScopeKind("ALL"), "global");
    assert.equal(parseExclusionScopeKind("all_counts"), "global");
  });
});

describe("mergeExcludedProductIds", () => {
  it("unions round and global without duplicates", () => {
    assert.deepEqual(
      mergeExcludedProductIds(["a", "b"], ["b", "c"]).sort(),
      ["a", "b", "c"],
    );
  });

  it("ignores blank ids", () => {
    assert.deepEqual(mergeExcludedProductIds(["", "a"], ["  ", "a"]), ["a"]);
  });
});

describe("shouldProductStayExcludedAfterDayChange", () => {
  it("round exclusion disappears on a new count day", () => {
    assert.equal(
      shouldProductStayExcludedAfterDayChange({
        wasRoundExcluded: true,
        wasGlobalExcluded: false,
        sameCountDay: false,
      }),
      false,
    );
  });

  it("round exclusion stays on the same count day", () => {
    assert.equal(
      shouldProductStayExcludedAfterDayChange({
        wasRoundExcluded: true,
        wasGlobalExcluded: false,
        sameCountDay: true,
      }),
      true,
    );
  });

  it("global exclusion stays across days", () => {
    assert.equal(
      shouldProductStayExcludedAfterDayChange({
        wasRoundExcluded: false,
        wasGlobalExcluded: true,
        sameCountDay: false,
      }),
      true,
    );
  });
});

describe("normalizeCountDay", () => {
  it("keeps valid YYYY-MM-DD", () => {
    assert.equal(normalizeCountDay("2026-11-15"), "2026-11-15");
  });
});

describe("global exclusion sentinels", () => {
  it("uses stable sentinel keys so no schema migration is required", () => {
    assert.equal(GLOBAL_EXCLUSION_LOCATION_KEY, "__all__");
    assert.equal(GLOBAL_EXCLUSION_COUNT_DAY, "*");
  });
});
