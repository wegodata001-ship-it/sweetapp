"use client";

import { Loader2, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "@/components/i18n-provider";
import type { ExclusionScopeKind } from "@/lib/inventory/count-exclusions";

type Props = {
  open: boolean;
  productName: string;
  busy: boolean;
  /** Global exclusion option — managers only */
  canExcludeGlobal?: boolean;
  onCancel: () => void;
  onConfirm: (scope: ExclusionScopeKind) => void;
};

/**
 * בחירת סוג הסרה מהספירה:
 *  - round  = מיקום+יום בלבד (חוזר מחר)
 *  - global = כל הספירות עד שחזור מפורש
 */
export function CountRowRemoveConfirmModal({
  open,
  productName,
  busy,
  canExcludeGlobal = false,
  onCancel,
  onConfirm,
}: Props) {
  const { t, dir } = useI18n();
  const tR = (key: string, vars?: Record<string, string | number>) =>
    t(`ops.inventory.warehouse.removeRow.${key}`, vars);

  const [scope, setScope] = useState<ExclusionScopeKind>("round");
  const [globalConfirmed, setGlobalConfirmed] = useState(false);

  useEffect(() => {
    if (!open) return;
    setScope("round");
    setGlobalConfirmed(false);
  }, [open, productName]);

  if (!open) return null;

  const canSubmit =
    !busy &&
    (scope === "round" || (scope === "global" && canExcludeGlobal && globalConfirmed));

  return (
    <div
      dir={dir}
      className="fixed inset-0 z-[220] flex items-end justify-center bg-slate-950/50 p-3 backdrop-blur-sm sm:items-center"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-[24px] bg-white p-5 shadow-2xl">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-2xl bg-rose-100 text-rose-700">
            <Trash2 className="h-5 w-5" aria-hidden />
          </span>
          <h3 className="text-lg font-black text-slate-900">{tR("title")}</h3>
        </div>
        <p className="mt-3 text-sm font-semibold text-slate-700">
          {tR("body", { name: productName })}
        </p>

        <div className="mt-4 space-y-2">
          <label
            className={`flex cursor-pointer gap-3 rounded-2xl border p-3 transition ${
              scope === "round"
                ? "border-[#6c4cff] bg-violet-50/70 ring-1 ring-[#6c4cff]/30"
                : "border-[#e7ecf5] bg-white hover:bg-slate-50"
            }`}
          >
            <input
              type="radio"
              name="count-exclude-scope"
              className="mt-1"
              checked={scope === "round"}
              disabled={busy}
              onChange={() => {
                setScope("round");
                setGlobalConfirmed(false);
              }}
            />
            <span className="min-w-0">
              <span className="block text-sm font-black text-slate-900">
                {tR("optionRoundTitle")}
              </span>
              <span className="mt-0.5 block text-xs font-semibold text-slate-600">
                {tR("optionRoundHint")}
              </span>
            </span>
          </label>

          {canExcludeGlobal ? (
            <label
              className={`flex cursor-pointer gap-3 rounded-2xl border p-3 transition ${
                scope === "global"
                  ? "border-rose-500 bg-rose-50/70 ring-1 ring-rose-300"
                  : "border-[#e7ecf5] bg-white hover:bg-slate-50"
              }`}
            >
              <input
                type="radio"
                name="count-exclude-scope"
                className="mt-1"
                checked={scope === "global"}
                disabled={busy}
                onChange={() => setScope("global")}
              />
              <span className="min-w-0">
                <span className="block text-sm font-black text-rose-800">
                  {tR("optionGlobalTitle")}
                </span>
                <span className="mt-0.5 block text-xs font-semibold text-rose-700/90">
                  {tR("optionGlobalHint")}
                </span>
              </span>
            </label>
          ) : null}
        </div>

        {scope === "global" && canExcludeGlobal ? (
          <label className="mt-3 flex items-start gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 ring-1 ring-amber-200">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={globalConfirmed}
              disabled={busy}
              onChange={(e) => setGlobalConfirmed(e.target.checked)}
            />
            <span>{tR("optionGlobalConfirm")}</span>
          </label>
        ) : (
          <p className="mt-3 rounded-2xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 ring-1 ring-amber-200">
            {tR("hint")}
          </p>
        )}

        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 rounded-2xl border border-[#e7ecf5] py-2.5 text-sm font-black text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={() => onConfirm(scope)}
            disabled={!canSubmit}
            className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-rose-600 py-2.5 text-sm font-black text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {scope === "global" ? tR("confirmGlobal") : tR("confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
