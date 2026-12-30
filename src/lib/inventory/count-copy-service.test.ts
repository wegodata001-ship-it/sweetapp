/**
 * Unit tests for count-copy (no DB).
 * Run: npx tsx --test src/lib/inventory/count-copy-service.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCopyProductRows,
  collapseIdenticalCopySnapshots,
  formatAllCountSessionsCopyText,
  copyCountDateRange,
  formatCopyCountDate,
  formatCopyQuantity,
  locationTotalsFromLatestCounts,
  formatCopyQuantityOrStatus,
  formatCountSessionCopyText,
  isValidCopyYmd,
  notCountedCopyLabel,
  resolveCopyProductName,
  sessionLinesToExplicitCountMap,
  buildSavedSessionCopyRows,
  buildHistoricalRosterCopyRows,
  previousSavedQuantityForLocation,
  resolveCopyDisplayQuantity,
  historicalCopyRosterIds,
  productBelongedToLocationOnCountDay,
  canUseLoadedCopySessions,
  copyQueryKey,
  countedCopyLabel,
  totalCopyLabel,
  uniqueCopyProductsByRecordId,
  type CountCopyProduct,
  type CountCopySession,
} from "./count-copy-service";

describe("count-copy-service formatters", () => {
  it("validates YYYY-MM-DD", () => {
    assert.equal(isValidCopyYmd("2026-08-13"), true);
    assert.equal(isValidCopyYmd("2026-13-01"), false);
    assert.equal(isValidCopyYmd("13/08/2026"), false);
  });

  it("formats date as D/M on the Israel calendar", () => {
    assert.equal(formatCopyCountDate(new Date(2026, 7, 13)), "13/8");
    assert.equal(formatCopyCountDate(new Date(2026, 0, 5)), "5/1");
    // 22:00 UTC = 01:00 next Israel day in summer
    assert.equal(formatCopyCountDate("2026-08-12T22:00:00.000Z"), "13/8");
  });

  it("copy date range uses Israel day bounds", () => {
    const { start, end } = copyCountDateRange("2026-08-13", "2026-08-13");
    assert.ok(start.getTime() < new Date("2026-08-13T00:00:00.000Z").getTime());
    assert.ok(end.getTime() > new Date("2026-08-13T20:59:59.000Z").getTime());
    assert.equal(formatCopyCountDate(start), "13/8");
    assert.equal(formatCopyCountDate(new Date(end.getTime() - 1)), "13/8");
    assert.equal(formatCopyCountDate(end), "14/8");
  });

  it("source-day bounds ignore a later to-date", () => {
    const source = copyCountDateRange("2026-12-20", "2026-12-20");
    const spanned = copyCountDateRange("2026-12-20", "2026-12-23");
    assert.equal(formatCopyCountDate(source.start), "20/12");
    assert.equal(formatCopyCountDate(new Date(source.end.getTime() - 1)), "20/12");
    assert.notEqual(source.end.getTime(), spanned.end.getTime());
  });

  it("location totals match count-screen location qty, not business SUM", () => {
    const totals = locationTotalsFromLatestCounts(
      [
        { inventoryProductId: "p1", locationId: "locA", currentQuantity: 4 },
        { inventoryProductId: "p1", locationId: "locB", currentQuantity: 11 },
        { inventoryProductId: "p2", locationId: "locB", currentQuantity: 7 },
      ],
      "locA",
    );
    assert.equal(totals.get("p1"), 4);
    assert.equal(totals.get("p2"), 0);
  });

  it("blocks copy until the loaded result matches the current location query", () => {
    const locA = copyQueryKey("2026-12-05", "2026-12-05", "loc-a");
    const locB = copyQueryKey("2026-12-05", "2026-12-05", "loc-b");
    assert.notEqual(locA, locB);
    assert.equal(
      canUseLoadedCopySessions({
        sessions: [{ id: "s1" }],
        loadedQueryKey: locB,
        activeQueryKey: locA,
        loading: false,
      }),
      false,
    );
    assert.equal(
      canUseLoadedCopySessions({
        sessions: [{ id: "s1" }],
        loadedQueryKey: locA,
        activeQueryKey: locA,
        loading: true,
      }),
      false,
    );
    assert.equal(
      canUseLoadedCopySessions({
        sessions: [{ id: "s1" }],
        loadedQueryKey: locA,
        activeQueryKey: locA,
        loading: false,
      }),
      true,
    );
  });

  it("keeps explicit zero and arabic names", () => {
    const session: CountCopySession = {
      id: "s1",
      sessionNumber: 1,
      locationId: "loc1",
      locationName: "عجوت",
      countDate: new Date(2026, 7, 13).toISOString(),
      createdAt: new Date(2026, 7, 13, 10, 0, 0).toISOString(),
      products: [
        {
          inventoryProductId: "p1",
          name: "Regular",
          nameHe: "רגיל",
          nameAr: "ريجولاخ",
          nameEn: "Regular",
          quantity: 15,
          totalQuantity: 15,
        },
        {
          inventoryProductId: "p2",
          name: "Croissant",
          nameHe: "קרואסון",
          nameAr: "كروسون عادي",
          nameEn: null,
          quantity: 0,
          totalQuantity: 0,
        },
      ],
    };

    const text = formatCountSessionCopyText(session, "ar");
    assert.match(text, /^عجوت\n13\/8\n\n/);
    assert.match(text, /1\. ريجولاخ - 15/);
    assert.match(text, /2\. كروسون عادي - 0/);
    assert.doesNotMatch(text, /الإجمالي/);
    assert.doesNotMatch(text, /تم الجرد/);
    assert.doesNotMatch(text, /لم يتم الجرد/);
    assert.equal(formatCopyQuantity(0), "0");
    assert.equal(resolveCopyProductName(session.products[0]!, "ar"), "ريجولاخ");
  });

  it("separates multiple sessions", () => {
    const a: CountCopySession = {
      id: "a",
      sessionNumber: 1,
      locationId: null,
      locationName: "عجوت",
      countDate: new Date(2026, 7, 13).toISOString(),
      createdAt: new Date().toISOString(),
      products: [
        {
          inventoryProductId: "p1",
          name: "A",
          nameHe: "A",
          nameAr: "أ",
          nameEn: null,
          quantity: 1,
          totalQuantity: 1,
        },
      ],
    };
    const b: CountCopySession = {
      ...a,
      id: "b",
      locationName: "מחסן 1",
      countDate: new Date(2026, 7, 14).toISOString(),
    };
    const all = formatAllCountSessionsCopyText([a, b], "he");
    assert.match(all, /---/);
    assert.match(all, /عجوت/);
    assert.match(all, /מחסן 1/);
  });
});

describe("count-copy location products + not counted", () => {
  const meta = (id: string, name: string) =>
    [
      id,
      { name, nameHe: name, nameAr: name, nameEn: name },
    ] as const;

  it("TEST A: 23 location products + 18 counts → 23 rows, 5 not counted", () => {
    const ordered = Array.from({ length: 23 }, (_, i) => `p${i + 1}`);
    const productsById = new Map(ordered.map((id, i) => meta(id, `Product ${i + 1}`)));
    const explicit = new Map<string, number>();
    for (let i = 0; i < 18; i++) explicit.set(`p${i + 1}`, i + 1);

    const rows = buildCopyProductRows({
      orderedProductIds: ordered,
      productsById,
      explicitCountsByProductId: explicit,
    });

    assert.equal(rows.length, 23);
    assert.equal(rows.filter((r) => r.quantity !== null).length, 18);
    assert.equal(rows.filter((r) => r.quantity === null).length, 5);
    assert.equal(rows[18]!.quantity, null);
    assert.equal(rows[0]!.quantity, 1);
  });

  it("TEST B: all counted → no not-counted", () => {
    const ordered = ["a", "b", "c"];
    const productsById = new Map(ordered.map((id) => meta(id, id)));
    const explicit = new Map([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    const rows = buildCopyProductRows({
      orderedProductIds: ordered,
      productsById,
      explicitCountsByProductId: explicit,
    });
    assert.equal(rows.length, 3);
    assert.equal(rows.every((r) => r.quantity !== null), true);
  });

  it("TEST C: explicit zero stays 0", () => {
    assert.equal(formatCopyQuantityOrStatus(0, "he"), "0");
    assert.equal(formatCopyQuantityOrStatus(0, "ar"), "0");
    const rows = buildCopyProductRows({
      orderedProductIds: ["b"],
      productsById: new Map([meta("b", "B")]),
      explicitCountsByProductId: new Map([["b", 0]]),
    });
    assert.equal(rows[0]!.quantity, 0);
    const text = formatCountSessionCopyText(
      {
        id: "s",
        sessionNumber: 1,
        locationId: "loc",
        locationName: "Loc",
        countDate: new Date(2026, 8, 15).toISOString(),
        createdAt: new Date().toISOString(),
        products: rows,
      },
      "he",
    );
    assert.match(text, /1\. B - 0/);
    assert.doesNotMatch(text, /סה״כ/);
    assert.doesNotMatch(text, /נספר/);
    assert.doesNotMatch(text, /לא נספר/);
  });

  it("TEST D: missing count → not counted, not 0", () => {
    assert.equal(formatCopyQuantityOrStatus(null, "he"), "לא נספר");
    assert.equal(formatCopyQuantityOrStatus(null, "ar"), "لم يتم الجرد");
    assert.equal(notCountedCopyLabel("en"), "Not counted");
    const rows = buildCopyProductRows({
      orderedProductIds: ["a", "b", "c"],
      productsById: new Map([meta("a", "A"), meta("b", "B"), meta("c", "C")]),
      explicitCountsByProductId: new Map([
        ["a", 13],
        ["b", 0],
      ]),
    });
    assert.equal(rows[0]!.quantity, 13);
    assert.equal(rows[1]!.quantity, 0);
    assert.equal(rows[2]!.quantity, null);
    const text = formatCountSessionCopyText(
      {
        id: "s",
        sessionNumber: 1,
        locationId: "loc",
        locationName: "مخزن",
        countDate: new Date(2026, 8, 15).toISOString(),
        createdAt: new Date().toISOString(),
        products: rows,
      },
      "ar",
    );
    assert.match(text, /1\. A - 13/);
    assert.match(text, /2\. B - 0/);
    assert.match(text, /3\. C - لم يتم الجرد/);
    assert.equal(text.includes(" - تم الجرد"), false);
  });

  it("TEST E: copy order matches count-screen order (not alphabetical)", () => {
    const ordered = ["A", "C", "B", "D"];
    const productsById = new Map(ordered.map((id) => meta(id, id)));
    const rows = buildCopyProductRows({
      orderedProductIds: ordered,
      productsById,
      explicitCountsByProductId: new Map([
        ["A", 1],
        ["C", 2],
        ["B", 3],
        ["D", 4],
      ]),
      totalsByProductId: new Map([
        ["A", 1],
        ["C", 2],
        ["B", 3],
        ["D", 4],
      ]),
    });
    assert.deepEqual(
      rows.map((r) => r.inventoryProductId),
      ["A", "C", "B", "D"],
    );
    const text = formatCountSessionCopyText(
      {
        id: "s",
        sessionNumber: 1,
        locationId: "loc",
        locationName: "Shelf",
        countDate: new Date(2026, 8, 15).toISOString(),
        createdAt: new Date().toISOString(),
        products: rows,
      },
      "en",
    );
    const lines = text.split("\n").filter((l) => /^\d+\./.test(l));
    assert.deepEqual(lines, ["1. A - 1", "2. C - 2", "3. B - 3", "4. D - 4"]);
  });

  it("TEST F: inactive / not on ordered list is omitted", () => {
    const rows = buildCopyProductRows({
      orderedProductIds: ["a", "c"],
      productsById: new Map([meta("a", "A"), meta("b", "B"), meta("c", "C")]),
      explicitCountsByProductId: new Map([
        ["a", 1],
        ["b", 99],
        ["c", 3],
      ]),
    });
    assert.deepEqual(
      rows.map((r) => r.inventoryProductId),
      ["a", "c"],
    );
    assert.equal(rows.some((r) => r.inventoryProductId === "b"), false);
  });

  it("latest line wins for duplicate product in session", () => {
    const map = sessionLinesToExplicitCountMap([
      {
        inventoryProductId: "p1",
        currentQuantity: 5,
        createdAt: "2026-09-15T08:00:00.000Z",
        countDate: "2026-09-15T00:00:00.000Z",
        id: "c1",
      },
      {
        inventoryProductId: "p1",
        currentQuantity: 9,
        createdAt: "2026-09-15T10:00:00.000Z",
        countDate: "2026-09-15T00:00:00.000Z",
        id: "c2",
      },
    ]);
    assert.equal(map.get("p1"), 9);
  });

  it("tie-break by id matches LATEST_COUNT_ORDER_BY", () => {
    const map = sessionLinesToExplicitCountMap([
      {
        inventoryProductId: "p1",
        currentQuantity: 1,
        createdAt: "2026-09-15T10:00:00.000Z",
        countDate: "2026-09-15T00:00:00.000Z",
        id: "aaa",
      },
      {
        inventoryProductId: "p1",
        currentQuantity: 7,
        createdAt: "2026-09-15T10:00:00.000Z",
        countDate: "2026-09-15T00:00:00.000Z",
        id: "zzz",
      },
    ]);
    assert.equal(map.get("p1"), 7);
  });

  it("copy-all includes every product row from every session", () => {
    const session: CountCopySession = {
      id: "s1",
      sessionNumber: 1,
      locationId: "loc",
      locationName: "Loc",
      countDate: new Date(2026, 8, 15).toISOString(),
      createdAt: new Date().toISOString(),
      products: Array.from({ length: 23 }, (_, i) => ({
        inventoryProductId: `p${i + 1}`,
        name: `P${i + 1}`,
        nameHe: `P${i + 1}`,
        nameAr: null,
        nameEn: null,
        quantity: i < 18 ? i : null,
        totalQuantity: i < 18 ? i : 0,
      })),
    };
    const text = formatAllCountSessionsCopyText([session], "he");
    assert.match(text, /19\. P19 - לא נספר/);
    assert.match(text, /23\. P23 - לא נספר/);
    assert.match(text, /1\. P1 - 0/);
    assert.doesNotMatch(text, /(?<!לא )נספר/);
    assert.equal([...text.matchAll(/^\d+\./gm)].length, 23);
  });

  it("does not copy later stock when this session did not count the product", () => {
    assert.equal(totalCopyLabel("he"), "סה״כ");
    assert.equal(countedCopyLabel("ar"), "تم الجرد");
    const rows = buildHistoricalRosterCopyRows({
      orderedProductIds: ["makrouta", "croissant", "apple"],
      productsById: new Map([
        meta("makrouta", "مقروطة"),
        meta("croissant", "كروسون"),
        meta("apple", "تفاح"),
      ]),
      explicitCountsByProductId: new Map(),
    });
    assert.equal(rows[0]!.quantity, null);
    assert.equal(rows[1]!.quantity, null);
    assert.equal(rows[2]!.quantity, null);
    const text = formatCountSessionCopyText(
      {
        id: "s",
        sessionNumber: 1,
        locationId: "loc",
        locationName: "مخزن",
        countDate: new Date(2026, 8, 15).toISOString(),
        createdAt: new Date().toISOString(),
        products: rows,
      },
      "ar",
    );
    assert.match(text, /1\. مقروطة - لم يتم الجرد/);
    assert.match(text, /2\. كروسون - لم يتم الجرد/);
    assert.match(text, /3\. تفاح - لم يتم الجرد/);
    assert.equal(text.includes(" - تم الجرد"), false);
    assert.doesNotMatch(text, /الإجمالي/);
  });

  it("copy uses saved session quantity, including zero, and never later stock", () => {
    const session: CountCopySession = {
      id: "s",
      sessionNumber: 1,
      locationId: "loc",
      locationName: "قائمة البضاعة نص البلد (عدي ذياب)",
      countDate: new Date(2026, 8, 14).toISOString(),
      createdAt: new Date().toISOString(),
      products: [
        {
          inventoryProductId: "p1",
          name: "سدر مبرومة",
          nameHe: "سدر مبرومة",
          nameAr: "سدر مبرومة",
          nameEn: null,
          quantity: 7.5,
          totalQuantity: 4,
        },
        {
          inventoryProductId: "p2",
          name: "קקקוווו",
          nameHe: "קקקוווו",
          nameAr: "קקקוווו",
          nameEn: null,
          quantity: 11,
          totalQuantity: 25,
        },
        {
          inventoryProductId: "p3",
          name: "شوال جبنة شغاله",
          nameHe: "شوال جبنة شغاله",
          nameAr: "شوال جبنة شغاله",
          nameEn: null,
          quantity: 0,
          totalQuantity: 0,
        },
        {
          inventoryProductId: "p4",
          name: "كيس عجيب شماريم",
          nameHe: "كيس عجيب شماريم",
          nameAr: "كيس عجيب شماريم",
          nameEn: null,
          quantity: null,
          totalQuantity: 106,
        },
      ],
    };
    const text = formatCountSessionCopyText(session, "he");
    assert.equal(
      text,
      [
        "قائمة البضاعة نص البلد (عدي ذياب)",
        "14/9",
        "",
        "1. سدر مبرومة - 7.5",
        "2. קקקוווו - 11",
        "3. شوال جبنة شغاله - 0",
        "4. كيس عجيب شماريم - לא נספר",
      ].join("\n"),
    );
    assert.doesNotMatch(text, /סה״כ/);
    assert.doesNotMatch(text, /(?<!לא )נספר/);
  });

  it("copies all 34 products in displayOrder using saved quantity", () => {
    const ordered = Array.from({ length: 34 }, (_, i) => `p${i + 1}`);
    const rows = buildHistoricalRosterCopyRows({
      orderedProductIds: ordered,
      productsById: new Map(
        ordered.map((id, i) => [
          id,
          { name: `P${i + 1}`, nameHe: `P${i + 1}`, nameAr: `P${i + 1}`, nameEn: `P${i + 1}` },
        ]),
      ),
      explicitCountsByProductId: new Map(
        ordered.slice(0, 20).map((id, i) => [id, i === 0 ? 7.5 : i]),
      ),
    });
    assert.equal(rows.length, 34);
    assert.equal(rows[0]!.quantity, 7.5);
    assert.equal(rows[20]!.quantity, null);
    const text = formatCountSessionCopyText(
      {
        id: "s",
        sessionNumber: 1,
        locationId: "loc",
        locationName: "Shelf",
        countDate: new Date(2026, 8, 14).toISOString(),
        createdAt: new Date().toISOString(),
        products: rows,
      },
      "he",
    );
    const lines = text.split("\n").filter((l) => /^\d+\./.test(l));
    assert.equal(lines.length, 34);
    assert.equal(lines[0], "1. P1 - 7.5");
    assert.equal(lines[20], "21. P21 - לא נספר");
    assert.equal(lines[33], "34. P34 - לא נספר");
    assert.doesNotMatch(text, /(?<!לא )נספר/);
    assert.doesNotMatch(text, /סה״כ/);
  });
});

function copyProduct(
  id: string,
  name: string,
  totalQuantity: number,
  quantity: number | null = totalQuantity,
): CountCopyProduct {
  return {
    inventoryProductId: id,
    name,
    nameHe: name,
    nameAr: name,
    nameEn: null,
    quantity,
    totalQuantity,
  };
}

function copySession(
  id: string,
  overrides: Partial<CountCopySession> = {},
): CountCopySession {
  return {
    id,
    sessionNumber: 1,
    locationId: "loc-ajwa",
    locationName: "قائمة مخزن العجوت اول البلد (رامي جودة)",
    countDate: "2026-10-05T11:18:45.690Z",
    createdAt: "2026-10-05T11:18:45.690Z",
    products: [],
    ...overrides,
  };
}

function productLines(text: string): string[] {
  return text.split("\n").filter((line) => /^\d+\./.test(line));
}

describe("count-copy duplicate snapshots", () => {
  const shelf23 = Array.from({ length: 23 }, (_, i) =>
    copyProduct(`p${i + 1}`, `منتج ${i + 1}`, i === 4 ? 0 : i + 1),
  );

  it("three identical location-day saves copy as one list of 23", () => {
    const sessions = [
      copySession("s464", {
        sessionNumber: 464,
        createdAt: "2026-10-05T11:18:45.690Z",
        products: shelf23,
      }),
      copySession("s467", {
        sessionNumber: 467,
        createdAt: "2026-10-05T13:14:10.897Z",
        products: shelf23,
      }),
      copySession("s475", {
        sessionNumber: 475,
        createdAt: "2026-10-05T19:26:48.328Z",
        products: shelf23,
      }),
    ];
    const collapsed = collapseIdenticalCopySnapshots(sessions);
    assert.equal(collapsed.length, 1);
    assert.equal(collapsed[0]!.id, "s475");
    const text = formatAllCountSessionsCopyText(sessions, "ar");
    const lines = productLines(text);
    assert.equal(lines.length, 23);
    assert.equal(text.split("قائمة مخزن العجوت اول البلد (رامي جودة)").length - 1, 1);
    assert.equal([...text.matchAll(/^5\/10$/gm)].length, 1);
    assert.equal(lines[0], "1. منتج 1 - 1");
    assert.equal(lines[4], "5. منتج 5 - 0");
    assert.equal(lines[22], "23. منتج 23 - 23");
    assert.doesNotMatch(text, /---/);
    assert.equal(formatAllCountSessionsCopyText(sessions, "ar"), text);
  });

  it("keeps separate rows that share a display name but not a record id", () => {
    const products = [
      copyProduct("line-a", "كروسون", 4),
      copyProduct("line-b", "كروسون", 9),
    ];
    assert.equal(uniqueCopyProductsByRecordId(products).length, 2);
    const text = formatCountSessionCopyText(
      copySession("s", { products }),
      "ar",
    );
    assert.match(text, /1\. كروسون - 4/);
    assert.match(text, /2\. كروسون - 9/);
  });

  it("drops a repeated record id inside one count and keeps shelf order", () => {
    const products = [
      copyProduct("p1", "أول", 3),
      copyProduct("p1", "أول", 3),
      copyProduct("p1", "أول", 3),
      copyProduct("p2", "ثان", 0),
    ];
    const rows = buildCopyProductRows({
      orderedProductIds: ["p1", "p1", "p2", "p1"],
      productsById: new Map([
        ["p1", { name: "أول", nameHe: "أول", nameAr: "أول", nameEn: null }],
        ["p2", { name: "ثان", nameHe: "ثان", nameAr: "ثان", nameEn: null }],
      ]),
      explicitCountsByProductId: new Map([
        ["p1", 3],
        ["p2", 0],
      ]),
      totalsByProductId: new Map([
        ["p1", 3],
        ["p2", 0],
      ]),
    });
    assert.deepEqual(
      rows.map((r) => r.inventoryProductId),
      ["p1", "p2"],
    );
    const text = formatCountSessionCopyText(copySession("s", { products }), "ar");
    assert.deepEqual(productLines(text), ["1. أول - 3", "2. ثان - 0"]);
  });

  it("keeps other locations, other days, and different quantities", () => {
    const base = shelf23;
    const otherLocation = copySession("fridge", {
      locationId: "loc-fridge",
      locationName: "مخزون الثلاجة اول البلد (رامي جودة)",
      products: base,
    });
    const nextIsraelDay = copySession("next", {
      countDate: "2026-10-05T21:30:00.000Z",
      createdAt: "2026-10-05T21:30:00.000Z",
      products: base,
    });
    const differentQty = copySession("qty", {
      id: "qty",
      createdAt: "2026-10-05T12:00:00.000Z",
      products: base.map((p, i) =>
        i === 0 ? { ...p, quantity: 99, totalQuantity: 99 } : p,
      ),
    });
    const same = copySession("same", { products: base });
    const collapsed = collapseIdenticalCopySnapshots([
      same,
      otherLocation,
      nextIsraelDay,
      differentQty,
    ]);
    assert.equal(collapsed.length, 4);
    const text = formatAllCountSessionsCopyText(
      [same, otherLocation, nextIsraelDay, differentQty],
      "ar",
    );
    assert.equal(text.split("\n\n---\n\n").length, 4);
    assert.match(text, /مخزون الثلاجة/);
    assert.match(text, /99/);
  });

  it("copies an empty count once and a 100-product count once", () => {
    const empty = [
      copySession("e1", { products: [] }),
      copySession("e2", { createdAt: "2026-10-05T12:00:00.000Z", products: [] }),
      copySession("e3", { createdAt: "2026-10-05T13:00:00.000Z", products: [] }),
    ];
    const emptyText = formatAllCountSessionsCopyText(empty, "ar");
    assert.equal(productLines(emptyText).length, 0);
    assert.equal(emptyText.split("---").length, 1);
    assert.match(emptyText, /قائمة مخزن العجوت اول البلد \(رامي جودة\)/);

    const hundred = Array.from({ length: 100 }, (_, i) =>
      copyProduct(`h${i + 1}`, `صنف ${i + 1}`, i),
    );
    const big = [1, 2, 3].map((n) =>
      copySession(`h${n}`, {
        createdAt: `2026-10-05T1${n}:00:00.000Z`,
        products: hundred,
      }),
    );
    const bigText = formatAllCountSessionsCopyText(big, "ar");
    const lines = productLines(bigText);
    assert.equal(lines.length, 100);
    assert.equal(lines[0], "1. صنف 1 - 0");
    assert.equal(lines[99], "100. صنف 100 - 99");
    assert.equal(bigText.split("---").length, 1);
    assert.equal(lines.filter((line) => line.startsWith("1. ")).length, 1);
  });
});

describe("saved source copy keeps explicit zeros", () => {
  const meta = (id: string, name: string) =>
    [
      id,
      { name, nameHe: name, nameAr: name, nameEn: name },
    ] as const;

  it("keeps explicit zero inside the session count map", () => {
    const map = sessionLinesToExplicitCountMap([
      {
        inventoryProductId: "zero",
        currentQuantity: 0,
        createdAt: "2026-12-20T08:00:00.000Z",
        countDate: "2026-12-20T06:00:00.000Z",
        id: "z1",
      },
    ]);
    assert.equal(map.has("zero"), true);
    assert.equal(map.get("zero"), 0);
  });

  it("copies 23 saved products including 6 zeros, and does not invent uncounted rows", () => {
    const ordered = Array.from({ length: 24 }, (_, i) => `p${i + 1}`);
    const saved = ordered.slice(0, 23);
    const zeroIds = new Set(["p2", "p5", "p8", "p11", "p14", "p17"]);
    const explicit = new Map(
      saved.map((id, i) => [id, zeroIds.has(id) ? 0 : i + 1]),
    );
    const rows = buildSavedSessionCopyRows({
      orderedProductIds: ordered,
      savedProductIds: saved,
      productsById: new Map(ordered.map((id, i) => meta(id, `صنف ${i + 1}`))),
      explicitCountsByProductId: explicit,
    });
    assert.equal(rows.length, 23);
    assert.equal(rows.filter((r) => r.totalQuantity === 0).length, 6);
    assert.equal(rows.some((r) => r.inventoryProductId === "p24"), false);
    assert.deepEqual(
      rows.map((r) => r.inventoryProductId),
      saved,
    );
    const text = formatCountSessionCopyText(
      {
        id: "s",
        sessionNumber: 1,
        locationId: "loc",
        locationName: "مخزن",
        countDate: "2026-12-20T06:00:00.000Z",
        createdAt: "2026-12-20T08:00:00.000Z",
        products: rows,
      },
      "ar",
    );
    const lines = text.split("\n").filter((line) => /^\d+\./.test(line));
    assert.equal(lines.length, 23);
    assert.equal(lines[1], "2. صنف 2 - 0");
    assert.equal(lines[16], "17. صنف 17 - 0");
    assert.doesNotMatch(text, /صنف 24/);
  });

  it("shows the full day roster, keeps saved zeros, and marks unsaved products as not counted", () => {
    const ordered = Array.from({ length: 24 }, (_, i) => `p${i + 1}`);
    const saved = ordered.slice(0, 17);
    const zeroIds = new Set(["p2", "p5", "p8", "p11", "p14", "p17"]);
    const belonged = ordered.slice(0, 23);
    const roster = historicalCopyRosterIds({
      currentOrderedIds: ordered,
      savedProductIds: saved,
      excludedProductIds: [],
      belongedIds: belonged,
    });
    const rows = buildHistoricalRosterCopyRows({
      orderedProductIds: roster,
      productsById: new Map(ordered.map((id, i) => meta(id, `صنف ${i + 1}`))),
      explicitCountsByProductId: new Map(
        saved.map((id, i) => [id, zeroIds.has(id) ? 0 : i + 1]),
      ),
    });
    assert.equal(roster.length, 23);
    assert.equal(rows.length, 23);
    assert.equal(rows.filter((r) => r.quantity === 0).length, 6);
    assert.equal(rows.filter((r) => r.quantity === null).length, 6);
    assert.equal(rows.some((r) => r.inventoryProductId === "p24"), false);
    const text = formatCountSessionCopyText(
      copySession("s", {
        locationName: "مخزن",
        countDate: "2026-12-20T06:00:00.000Z",
        products: rows,
      }),
      "ar",
    );
    const lines = productLines(text);
    assert.equal(lines.length, 23);
    assert.equal(lines[1], "2. صنف 2 - 0");
    assert.equal(lines[17], "18. صنف 18 - لم يتم الجرد");
    assert.equal(formatAllCountSessionsCopyText([copySession("s", { products: rows })], "ar").includes("2. صنف 2 - 0"), true);
  });

  it("inherits previous same-location quantity when the worker left the product uncounted", () => {
    const rows = buildHistoricalRosterCopyRows({
      orderedProductIds: ["counted", "zero", "inherited", "never"],
      productsById: new Map([
        meta("counted", "مقروطة"),
        meta("zero", "كروسون"),
        meta("inherited", "تفاح"),
        meta("never", "جديد"),
      ]),
      explicitCountsByProductId: new Map([
        ["counted", 13],
        ["zero", 0],
      ]),
      previousCountsByProductId: new Map([
        ["counted", 99],
        ["zero", 8],
        ["inherited", 7],
      ]),
    });
    assert.equal(rows[0]!.quantity, 13);
    assert.equal(rows[0]!.countedQuantity, 13);
    assert.equal(rows[0]!.inheritedQuantity, null);
    assert.equal(rows[0]!.quantitySource, "counted");
    assert.equal(rows[1]!.quantity, 0);
    assert.equal(rows[1]!.countedQuantity, 0);
    assert.equal(rows[1]!.quantitySource, "counted");
    assert.equal(rows[2]!.quantity, 7);
    assert.equal(rows[2]!.countedQuantity, null);
    assert.equal(rows[2]!.inheritedQuantity, 7);
    assert.equal(rows[2]!.quantitySource, "inherited");
    assert.equal(rows[3]!.quantity, null);
    assert.equal(rows[3]!.quantitySource, "missing");
    const text = formatCountSessionCopyText(
      copySession("s", {
        locationName: "قائمة الكعك",
        countDate: "2026-12-28T06:00:00.000Z",
        products: rows,
      }),
      "ar",
    );
    assert.match(text, /1\. مقروطة - 13/);
    assert.match(text, /2\. كروسون - 0/);
    assert.match(text, /3\. تفاح - 7/);
    assert.match(text, /4\. جديد - لم يتم الجرد/);
  });

  it("picks the last previous count for the same product and location only", () => {
    const before = new Date("2026-12-28T00:00:00.000Z");
    const counts = [
      {
        inventoryProductId: "cake",
        locationId: "shop",
        currentQuantity: 4,
        countDate: "2026-12-20T06:00:00.000Z",
        createdAt: "2026-12-20T08:00:00.000Z",
        id: "a",
      },
      {
        inventoryProductId: "cake",
        locationId: "shop",
        currentQuantity: 9,
        countDate: "2026-12-27T06:00:00.000Z",
        createdAt: "2026-12-27T08:00:00.000Z",
        id: "b",
      },
      {
        inventoryProductId: "cake",
        locationId: "shop",
        currentQuantity: 0,
        countDate: "2026-12-26T06:00:00.000Z",
        createdAt: "2026-12-26T08:00:00.000Z",
        id: "c",
      },
      {
        inventoryProductId: "cake",
        locationId: "warehouse",
        currentQuantity: 55,
        countDate: "2026-12-27T06:00:00.000Z",
        createdAt: "2026-12-27T09:00:00.000Z",
        id: "d",
      },
      {
        inventoryProductId: "cake",
        locationId: "shop",
        currentQuantity: 99,
        countDate: "2026-12-29T06:00:00.000Z",
        createdAt: "2026-12-29T08:00:00.000Z",
        id: "e",
      },
      {
        inventoryProductId: "other",
        locationId: "shop",
        currentQuantity: 12,
        countDate: "2026-12-27T06:00:00.000Z",
        createdAt: "2026-12-27T08:00:00.000Z",
        id: "f",
      },
    ];
    assert.equal(
      previousSavedQuantityForLocation({
        counts,
        inventoryProductId: "cake",
        locationId: "shop",
        beforeExclusive: before,
      }),
      9,
    );
    assert.equal(
      previousSavedQuantityForLocation({
        counts: counts.filter((row) => row.id !== "b"),
        inventoryProductId: "cake",
        locationId: "shop",
        beforeExclusive: before,
      }),
      0,
    );
    assert.equal(
      previousSavedQuantityForLocation({
        counts,
        inventoryProductId: "cake",
        locationId: "missing-loc",
        beforeExclusive: before,
      }),
      null,
    );
    assert.equal(
      resolveCopyDisplayQuantity({
        hasCounted: true,
        countedQuantity: 0,
        previousQuantity: 9,
      }).quantity,
      0,
    );
  });

  it("omits later-added products and daily/global exclusions unless that session saved them", () => {
    const dayEnd = new Date("2026-12-21T00:00:00.000Z");
    assert.equal(
      productBelongedToLocationOnCountDay({
        placementCreatedAt: "2026-12-22T08:00:00.000Z",
        countDayEndExclusive: dayEnd,
        hadCountOnOrBeforeDay: false,
      }),
      false,
    );
    assert.equal(
      productBelongedToLocationOnCountDay({
        placementCreatedAt: "2026-12-22T08:00:00.000Z",
        countDayEndExclusive: dayEnd,
        hadCountOnOrBeforeDay: true,
      }),
      true,
    );
    const roster = historicalCopyRosterIds({
      currentOrderedIds: ["keep", "round-out", "global-out", "later", "saved-excluded"],
      savedProductIds: ["keep", "saved-excluded"],
      excludedProductIds: ["round-out", "global-out", "saved-excluded"],
      belongedIds: ["keep", "round-out", "global-out", "saved-excluded"],
    });
    assert.deepEqual(roster, ["keep", "saved-excluded"]);
  });
});
