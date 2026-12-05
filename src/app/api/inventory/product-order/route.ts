import { NextRequest, NextResponse } from "next/server";
import { requireDb } from "@/lib/api-route";
import { getSessionFromCookie } from "@/lib/auth/get-session";
import {
  persistShelfProductOrder,
  ProductOrderSaveError,
} from "@/lib/inventory/product-order-service";

/**
 * PATCH — סדר מוצרים בתוך מקום אחסון (Drag & Drop).
 * נשמר ב־InventoryProductOnLocation.displayOrder — לא משפיע על מחסנים אחרים.
 * לא נוגע בספירות / היסטוריה / כמויות.
 */
export async function PATCH(req: NextRequest) {
  const block = await requireDb();
  if (block) return block;
  const session = await getSessionFromCookie();
  if (!session?.sub) {
    return NextResponse.json({ ok: false, error: "נדרשת התחברות" }, { status: 401 });
  }

  try {
    const body = (await req.json()) as {
      productIds?: string[];
      locationId?: string | null;
      location?: string | null;
    };
    const productIds = Array.isArray(body.productIds)
      ? body.productIds.map((id) => String(id || "").trim()).filter(Boolean)
      : [];

    if (productIds.length === 0) {
      return NextResponse.json({ ok: false, error: "חסרים מזהי מוצרים" }, { status: 400 });
    }
    if (productIds.length > 2000) {
      return NextResponse.json({ ok: false, error: "יותר מדי מוצרים" }, { status: 400 });
    }

    const data = await persistShelfProductOrder({
      productIds,
      locationId: body.locationId,
      location: body.location,
    });

    return NextResponse.json({ ok: true, data });
  } catch (e) {
    if (e instanceof ProductOrderSaveError) {
      if (e.code === "LOCATION_NOT_FOUND") {
        return NextResponse.json({ ok: false, error: "מיקום לא נמצא" }, { status: 404 });
      }
      if (e.code === "EMPTY") {
        return NextResponse.json({ ok: false, error: "לא נמצאו מוצרים" }, { status: 400 });
      }
      return NextResponse.json(
        { ok: false, error: "ORDER_VERIFY_FAILED" },
        { status: 500 },
      );
    }
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "שגיאה" },
      { status: 500 },
    );
  }
}
