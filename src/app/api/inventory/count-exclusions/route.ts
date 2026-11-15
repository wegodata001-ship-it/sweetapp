import { NextRequest, NextResponse } from "next/server";
import { prismaAny } from "@/lib/prisma";
import { requireDb } from "@/lib/api-route";
import { getSessionFromCookie } from "@/lib/auth/get-session";
import { logActivity } from "@/lib/activity-log";
import {
  canExcludeFromAllCounts,
  canRemoveCountRow,
} from "@/lib/inventory/count-access";
import {
  listExcludedRows,
  parseExclusionScopeKind,
  resolveCountRoundScope,
  restoreCountExclusion,
  upsertCountExclusion,
  type CountRoundScope,
  type ExclusionScopeKind,
} from "@/lib/inventory/count-exclusions";
import { resolveShelf } from "@/lib/inventory/shelf-service";

/**
 * הסרת מוצר מספירה והשבתו — Soft Exclusion בלבד.
 * לא נמחק מוצר, שיוך למדף, שורת ספירה, סשן או היסטוריה.
 *
 * GET    — השורות שהוסרו (סבב נוכחי + גלובלי)
 * POST   — הסרה: exclusionScope=round|global
 * DELETE — שחזור: exclusionScope=round|global
 */

type ScopeInput = {
  locationId?: string | null;
  location?: string | null;
  countDate?: string | null;
};

async function resolveScope(
  input: ScopeInput,
): Promise<{ scope: CountRoundScope } | { error: NextResponse }> {
  const locationId = input.locationId?.trim() || null;
  const locationName = input.location?.trim() || undefined;
  if (!locationId && !locationName) {
    return {
      error: NextResponse.json(
        { ok: false, error: "נדרש locationId או location" },
        { status: 400 },
      ),
    };
  }
  const shelf = await resolveShelf(locationId, locationName);
  if (!shelf) {
    return {
      error: NextResponse.json({ ok: false, error: "מיקום האחסון לא נמצא" }, { status: 404 }),
    };
  }
  return { scope: resolveCountRoundScope(shelf, input.countDate) };
}

function auditDetail(
  extra: Record<string, string | null | undefined>,
  scope?: CountRoundScope | null,
): string {
  const parts: string[] = [];
  if (scope) {
    parts.push(
      `locationKey=${scope.locationKey}`,
      `locationId=${scope.locationId ?? "-"}`,
      `location=${scope.locationName || "-"}`,
      `countDay=${scope.countDay}`,
    );
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value != null && value !== "") parts.push(`${key}=${value}`);
  }
  return parts.join(" ");
}

export async function GET(req: NextRequest) {
  const block = await requireDb();
  if (block) return block;
  const session = await getSessionFromCookie();
  if (!session?.sub) {
    return NextResponse.json({ ok: false, error: "נדרשת התחברות" }, { status: 401 });
  }

  try {
    const { searchParams } = req.nextUrl;
    const resolved = await resolveScope({
      locationId: searchParams.get("locationId"),
      location: searchParams.get("location"),
      countDate: searchParams.get("countDate"),
    });
    if ("error" in resolved) return resolved.error;

    const data = await listExcludedRows(resolved.scope);
    return NextResponse.json({
      ok: true,
      data,
      meta: {
        locationId: resolved.scope.locationId,
        locationName: resolved.scope.locationName,
        countDay: resolved.scope.countDay,
        canRemove: canRemoveCountRow(session.role),
        canExcludeGlobal: canExcludeFromAllCounts(session.role),
      },
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "שגיאה" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const block = await requireDb();
  if (block) return block;
  const session = await getSessionFromCookie();
  if (!session?.sub) {
    return NextResponse.json({ ok: false, error: "נדרשת התחברות" }, { status: 401 });
  }

  try {
    const body = (await req.json()) as ScopeInput & {
      inventoryProductId?: string;
      productId?: string;
      reason?: string | null;
      exclusionScope?: string | null;
      scope?: string | null;
    };
    const productId = (body.inventoryProductId ?? body.productId)?.trim();
    if (!productId) {
      return NextResponse.json({ ok: false, error: "חסר מזהה מוצר" }, { status: 400 });
    }

    const kind: ExclusionScopeKind = parseExclusionScopeKind(
      body.exclusionScope ?? body.scope,
    );

    if (kind === "global") {
      if (!canExcludeFromAllCounts(session.role)) {
        return NextResponse.json(
          { ok: false, error: "אין הרשאה להסיר מוצר מכל הספירות" },
          { status: 403 },
        );
      }
    } else if (!canRemoveCountRow(session.role)) {
      return NextResponse.json(
        { ok: false, error: "אין הרשאה להסיר מוצר מהספירה" },
        { status: 403 },
      );
    }

    let roundScope: CountRoundScope | undefined;
    if (kind === "round") {
      const resolved = await resolveScope(body);
      if ("error" in resolved) return resolved.error;
      roundScope = resolved.scope;
    }

    const product = (await prismaAny.inventoryProduct.findUnique({
      where: { id: productId },
      select: { id: true, name: true, nameHe: true, nameAr: true },
    })) as { id: string; name: string; nameHe: string | null; nameAr: string | null } | null;
    if (!product) {
      return NextResponse.json({ ok: false, error: "המוצר לא נמצא" }, { status: 404 });
    }
    const productName =
      product.nameHe?.trim() || product.nameAr?.trim() || product.name;
    const reason = body.reason?.trim() || null;

    const row = await upsertCountExclusion({
      productId,
      productName,
      reason,
      removedById: session.sub,
      kind,
      roundScope,
    });

    await logActivity(
      session.sub,
      `inventory_count_row_remove ${auditDetail(
        {
          exclusionId: row.id,
          productId,
          product: productName,
          reason,
          exclusionScope: kind,
        },
        roundScope ?? null,
      )}`,
    );

    return NextResponse.json({
      ok: true,
      data: {
        id: row.id,
        inventoryProductId: productId,
        productName,
        removedAt: row.removedAt.toISOString(),
        countDay: row.countDay,
        locationKey: row.locationKey,
        exclusionScope: row.exclusionScope,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "שגיאה" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  const block = await requireDb();
  if (block) return block;
  const session = await getSessionFromCookie();
  if (!session?.sub) {
    return NextResponse.json({ ok: false, error: "נדרשת התחברות" }, { status: 401 });
  }

  try {
    const { searchParams } = req.nextUrl;
    const productId =
      searchParams.get("inventoryProductId")?.trim() || searchParams.get("productId")?.trim();
    if (!productId) {
      return NextResponse.json({ ok: false, error: "חסר מזהה מוצר" }, { status: 400 });
    }

    const kind = parseExclusionScopeKind(
      searchParams.get("exclusionScope") ?? searchParams.get("scope"),
    );

    if (kind === "global") {
      if (!canExcludeFromAllCounts(session.role)) {
        return NextResponse.json(
          { ok: false, error: "אין הרשאה לשחזר מוצר לכל הספירות" },
          { status: 403 },
        );
      }
    } else if (!canRemoveCountRow(session.role)) {
      return NextResponse.json(
        { ok: false, error: "אין הרשאה לשחזר מוצר לספירה" },
        { status: 403 },
      );
    }

    let roundScope: CountRoundScope | undefined;
    if (kind === "round") {
      const resolved = await resolveScope({
        locationId: searchParams.get("locationId"),
        location: searchParams.get("location"),
        countDate: searchParams.get("countDate"),
      });
      if ("error" in resolved) return resolved.error;
      roundScope = resolved.scope;
    }

    const restored = await restoreCountExclusion({
      productId,
      kind,
      restoredById: session.sub,
      roundScope,
    });

    if (restored > 0) {
      await logActivity(
        session.sub,
        `inventory_count_row_restore ${auditDetail(
          { productId, exclusionScope: kind },
          roundScope ?? null,
        )}`,
      );
    }

    return NextResponse.json({
      ok: true,
      data: {
        restored,
        inventoryProductId: productId,
        exclusionScope: kind,
        countDay: roundScope?.countDay ?? null,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "שגיאה" },
      { status: 500 },
    );
  }
}
