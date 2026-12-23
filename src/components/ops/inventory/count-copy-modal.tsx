"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ClipboardCopy, Loader2, X } from "lucide-react";
import { useI18n } from "@/components/i18n-provider";
import { useToast } from "@/components/toast-provider";
import {
  canUseLoadedCopySessions,
  collapseIdenticalCopySnapshots,
  copyQueryKey,
  formatAllCountSessionsCopyText,
  formatCopyCountDate,
  formatCopyQuantity,
  formatCountSessionCopyText,
  resolveCopyProductName,
  uniqueCopyProductsByRecordId,
  type CountCopySession,
} from "@/lib/inventory/count-copy-service";
import { israelCalendarDateString } from "@/lib/staff/work-date";

type LocationOption = { id: string; name: string };

type Props = {
  open: boolean;
  onClose: () => void;
  /** מיקומים פעילים לבחירה */
  locations: LocationOption[];
};

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fallback below */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function defaultFrom(): string {
  const d = new Date();
  d.setDate(d.getDate() - 7);
  return israelCalendarDateString(d);
}

function localizeCopyError(
  raw: string | undefined,
  tC: (key: string, vars?: Record<string, string | number>) => string,
): string {
  if (!raw) return tC("loadFailed");
  if (raw === "LOCATION_REQUIRED") return tC("currentNeedLocation");
  if (raw === "LOCATION_NOT_FOUND") return tC("locationNotFound");
  if (raw === "INVALID_DATE_RANGE" || raw.includes("YYYY-MM-DD")) return tC("invalidDates");
  if (raw === "FROM_AFTER_TO" || raw.includes("מתאריך")) return tC("fromAfterTo");
  if (/^[A-Z0-9_]+$/.test(raw)) return tC("loadFailed");
  return raw;
}

function ProductCopyList({
  session,
  locale,
}: {
  session: CountCopySession;
  locale: string;
}) {
  return (
    <ul className="max-h-[min(28rem,55dvh)] space-y-0.5 overflow-y-auto overflow-x-hidden overscroll-contain px-3 py-2">
      {uniqueCopyProductsByRecordId(session.products).map((product, index) => {
        const name = resolveCopyProductName(product, locale);
        return (
          <li
            key={product.inventoryProductId}
            className="break-words px-1 py-1 text-sm font-bold leading-5 text-slate-900"
          >
            {index + 1}. {name} -{" "}
            <span className="tabular-nums">{formatCopyQuantity(product.totalQuantity)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function CountCopyModal({ open, onClose, locations }: Props) {
  const { t, dir, locale } = useI18n();
  const { showToast } = useToast();
  const tC = useCallback(
    (key: string, vars?: Record<string, string | number>) =>
      t(`ops.inventory.warehouse.copyCounts.${key}`, vars),
    [t],
  );

  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(() => israelCalendarDateString(new Date()));
  const [locationId, setLocationId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<CountCopySession[] | null>(null);
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [currentLoading, setCurrentLoading] = useState(false);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [currentSession, setCurrentSession] = useState<CountCopySession | null>(null);
  const [currentLoadedKey, setCurrentLoadedKey] = useState<string | null>(null);
  const copyLock = useRef(false);
  const loadSeq = useRef(0);
  const currentSeq = useRef(0);
  const activeQueryKey = copyQueryKey(from, to, locationId);
  const todayCountDate = israelCalendarDateString(new Date());
  const currentQueryKey = locationId ? `current|${locationId}|${todayCountDate}` : "";

  if (sessions !== null && loadedQueryKey !== activeQueryKey) {
    setSessions(null);
    setLoadedQueryKey(null);
    setCopiedId(null);
  }
  if (currentSession !== null && currentLoadedKey !== currentQueryKey) {
    setCurrentSession(null);
    setCurrentLoadedKey(null);
  }

  useEffect(() => {
    if (!open) return;
    setFrom(defaultFrom());
    setTo(israelCalendarDateString(new Date()));
    setLocationId("");
    setSessions(null);
    setLoadedQueryKey(null);
    setError(null);
    setCopiedId(null);
    setCurrentSession(null);
    setCurrentLoadedKey(null);
    setCurrentError(null);
  }, [open]);

  const sortedLocations = useMemo(
    () => [...locations].sort((a, b) => a.name.localeCompare(b.name, "he")),
    [locations],
  );

  const loadCurrent = useCallback(async () => {
    if (!locationId) {
      setCurrentSession(null);
      setCurrentLoadedKey(null);
      setCurrentError(null);
      return;
    }
    const requestKey = `current|${locationId}|${todayCountDate}`;
    const seq = ++currentSeq.current;
    setCurrentLoading(true);
    setCurrentError(null);
    setCurrentSession(null);
    setCurrentLoadedKey(null);
    try {
      const qs = new URLSearchParams({
        mode: "current",
        locationId,
        countDate: todayCountDate,
      });
      const res = await fetch(`/api/inventory/count-copy?${qs.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const j = (await res.json()) as {
        ok?: boolean;
        error?: string;
        data?: { current?: CountCopySession };
      };
      if (seq !== currentSeq.current) return;
      if (!res.ok || !j.ok || !j.data?.current) {
        setCurrentError(localizeCopyError(j.error, tC));
        return;
      }
      setCurrentSession(j.data.current);
      setCurrentLoadedKey(requestKey);
    } catch {
      if (seq !== currentSeq.current) return;
      setCurrentError(tC("loadFailed"));
    } finally {
      if (seq === currentSeq.current) setCurrentLoading(false);
    }
  }, [locationId, tC, todayCountDate]);

  useEffect(() => {
    if (!open) return;
    void loadCurrent();
  }, [open, loadCurrent]);

  const load = useCallback(async () => {
    const requestKey = copyQueryKey(from, to, locationId);
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    setSessions(null);
    setLoadedQueryKey(null);
    try {
      const qs = new URLSearchParams({ from, to });
      if (locationId) qs.set("locationId", locationId);
      const res = await fetch(`/api/inventory/count-copy?${qs.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const j = (await res.json()) as {
        ok?: boolean;
        error?: string;
        data?: { sessions?: CountCopySession[] };
      };
      if (seq !== loadSeq.current) return;
      if (!res.ok || !j.ok) {
        setError(localizeCopyError(j.error, tC));
        return;
      }
      setSessions(collapseIdenticalCopySnapshots(j.data?.sessions ?? []));
      setLoadedQueryKey(requestKey);
    } catch {
      if (seq !== loadSeq.current) return;
      setError(tC("loadFailed"));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [from, to, locationId, tC]);

  const flashCopied = (id: string) => {
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
  };

  const writeCopy = async (id: string, text: string, titleKey: "copiedOne" | "copiedAll") => {
    if (copyLock.current) return;
    copyLock.current = true;
    try {
      const ok = await copyToClipboard(text);
      if (ok) {
        flashCopied(id);
        showToast({
          tone: "success",
          title: tC(titleKey),
          durationMs: titleKey === "copiedAll" ? 2500 : 2000,
        });
      } else {
        showToast({ tone: "error", title: tC("copyFailed"), durationMs: 3000 });
      }
    } finally {
      copyLock.current = false;
    }
  };

  const canCopyLoaded = canUseLoadedCopySessions({
    sessions,
    loadedQueryKey,
    activeQueryKey,
    loading,
  });
  const canCopyCurrent = Boolean(
    currentSession && currentLoadedKey === currentQueryKey && !currentLoading,
  );

  const handleCopySession = (session: CountCopySession) => {
    if (!canCopyLoaded) return;
    void writeCopy(session.id, formatCountSessionCopyText(session, locale), "copiedOne");
  };

  const handleCopyAll = () => {
    if (!canCopyLoaded || !sessions) return;
    void writeCopy("__all__", formatAllCountSessionsCopyText(sessions, locale), "copiedAll");
  };

  const handleCopyCurrent = () => {
    if (!canCopyCurrent || !currentSession) return;
    void writeCopy("__current__", formatCountSessionCopyText(currentSession, locale), "copiedOne");
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[210] flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[94dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[24px] bg-white shadow-2xl sm:rounded-[24px]"
        dir={dir}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="count-copy-title"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e7ecf5] px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="grid h-11 w-11 place-items-center rounded-xl text-slate-500 hover:bg-slate-100"
            aria-label={tC("close")}
          >
            <X className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1 text-end">
            <h2 id="count-copy-title" className="truncate text-base font-black text-slate-900">
              {tC("title")}
            </h2>
            <p className="text-[11px] font-semibold text-slate-500">{tC("hint")}</p>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-3">
          <label className="block text-end">
            <span className="mb-1 block text-[11px] font-bold text-slate-500">
              {tC("location")}
            </span>
            <select
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className="h-12 w-full touch-manipulation rounded-2xl border border-[#e7ecf5] bg-[#f6f8fc] px-3 text-sm font-bold outline-none focus:border-[#6c4cff]"
            >
              <option value="">{tC("allLocations")}</option>
              {sortedLocations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </label>

          <section className="mt-3 rounded-2xl border border-[#e7ecf5] bg-slate-50/80 p-3">
            <p className="text-end text-sm font-black text-slate-900">{tC("currentTitle")}</p>
            <p className="mt-1 text-end text-[11px] font-semibold text-slate-500">
              {tC("currentHint")}
            </p>
            {!locationId ? (
              <p className="mt-3 text-center text-xs font-bold text-slate-500">
                {tC("currentNeedLocation")}
              </p>
            ) : null}
            {currentLoading ? (
              <div className="mt-4 flex flex-col items-center justify-center gap-2 py-4">
                <Loader2 className="h-6 w-6 animate-spin text-[#6c4cff]" />
                <p className="text-sm font-semibold text-slate-500">{tC("loading")}</p>
              </div>
            ) : null}
            {currentError ? (
              <p className="mt-3 rounded-2xl bg-rose-50 px-3 py-2 text-center text-xs font-black text-rose-700 ring-1 ring-rose-200">
                {currentError}
              </p>
            ) : null}
            {!currentLoading && canCopyCurrent && currentSession ? (
              <article className="mt-3 overflow-hidden rounded-2xl border border-[#e7ecf5] bg-white">
                <div className="flex items-center justify-between gap-2 border-b border-[#e7ecf5] px-3 py-2">
                  <button
                    type="button"
                    onClick={() => handleCopyCurrent()}
                    disabled={!canCopyCurrent}
                    className="inline-flex h-10 touch-manipulation items-center gap-1.5 rounded-xl border border-[#e7ecf5] bg-white px-3 text-[11px] font-black text-[#6c4cff] disabled:opacity-40"
                  >
                    {copiedId === "__current__" ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <ClipboardCopy className="h-3.5 w-3.5" />
                    )}
                    {copiedId === "__current__" ? tC("copied") : tC("copyCurrent")}
                  </button>
                  <div className="min-w-0 flex-1 text-end">
                    <p className="truncate text-sm font-black text-slate-900">
                      {currentSession.locationName}
                    </p>
                    <p className="text-[11px] font-bold text-slate-500">
                      {tC("currentCount", { n: currentSession.products.length })}
                    </p>
                  </div>
                </div>
                <ProductCopyList session={currentSession} locale={locale} />
              </article>
            ) : null}
          </section>

          <section className="mt-4">
            <p className="text-end text-sm font-black text-slate-900">{tC("historyTitle")}</p>
            <p className="mt-1 text-end text-[11px] font-semibold text-slate-500">
              {tC("historyHint")}
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="block text-end">
                <span className="mb-1 block text-[11px] font-bold text-slate-500">{tC("from")}</span>
                <input
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  className="h-12 w-full touch-manipulation rounded-2xl border border-[#e7ecf5] bg-[#f6f8fc] px-2 text-sm font-bold outline-none focus:border-[#6c4cff]"
                />
              </label>
              <label className="block text-end">
                <span className="mb-1 block text-[11px] font-bold text-slate-500">{tC("to")}</span>
                <input
                  type="date"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  className="h-12 w-full touch-manipulation rounded-2xl border border-[#e7ecf5] bg-[#f6f8fc] px-2 text-sm font-bold outline-none focus:border-[#6c4cff]"
                />
              </label>
            </div>

            <button
              type="button"
              onClick={() => void load()}
              disabled={loading || !from || !to}
              className="mt-3 flex h-12 w-full touch-manipulation items-center justify-center gap-2 rounded-2xl bg-[#6c4cff] text-sm font-black text-white shadow-sm disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : null}
              {tC("show")}
            </button>

            {error ? (
              <p className="mt-3 rounded-2xl bg-rose-50 px-3 py-2 text-center text-xs font-black text-rose-700 ring-1 ring-rose-200">
                {error}
              </p>
            ) : null}

            {loading ? (
              <div className="mt-6 flex flex-col items-center justify-center gap-2 py-8">
                <Loader2 className="h-7 w-7 animate-spin text-[#6c4cff]" />
                <p className="text-sm font-semibold text-slate-500">{tC("loading")}</p>
              </div>
            ) : null}

            {!loading && sessions && sessions.length === 0 ? (
              <p className="mt-4 text-center text-sm font-semibold text-slate-500">{tC("empty")}</p>
            ) : null}

            {!loading && canCopyLoaded && sessions && sessions.length > 0 ? (
              <div className="mt-4 space-y-3">
                <p className="text-center text-[11px] font-bold text-slate-500">
                  {tC("found", { n: sessions.length })}
                </p>
                {sessions.map((session) => {
                  return (
                    <article
                      key={session.id}
                      className="overflow-hidden rounded-2xl border border-[#e7ecf5] bg-slate-50/80"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-[#e7ecf5] bg-white px-3 py-2">
                        <button
                          type="button"
                          onClick={() => handleCopySession(session)}
                          disabled={!canCopyLoaded}
                          className="inline-flex h-10 touch-manipulation items-center gap-1.5 rounded-xl border border-[#e7ecf5] bg-white px-3 text-[11px] font-black text-[#6c4cff] disabled:opacity-40"
                        >
                          {copiedId === session.id ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <ClipboardCopy className="h-3.5 w-3.5" />
                          )}
                          {copiedId === session.id ? tC("copied") : tC("copyOne")}
                        </button>
                        <div className="min-w-0 flex-1 text-end">
                          <p className="truncate text-sm font-black text-slate-900">
                            {session.locationName}
                          </p>
                          <p className="text-[11px] font-bold text-slate-500">
                            {formatCopyCountDate(session.countDate)} · #{session.sessionNumber} ·{" "}
                            {tC("historyCount", { n: session.products.length })}
                          </p>
                        </div>
                      </div>
                      <ProductCopyList session={session} locale={locale} />
                    </article>
                  );
                })}
              </div>
            ) : null}
          </section>
        </div>

        <footer className="shrink-0 border-t border-[#e7ecf5] bg-white px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={() => handleCopyCurrent()}
            disabled={!canCopyCurrent}
            className="mb-2 flex h-14 w-full touch-manipulation items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-base font-black text-white shadow-md disabled:opacity-40"
          >
            {copiedId === "__current__" ? (
              <Check className="h-5 w-5" />
            ) : (
              <ClipboardCopy className="h-5 w-5" />
            )}
            {tC("copyCurrent")}
          </button>
          <button
            type="button"
            onClick={() => handleCopyAll()}
            disabled={!canCopyLoaded}
            className="flex h-12 w-full touch-manipulation items-center justify-center gap-2 rounded-2xl bg-[#6c4cff] text-sm font-black text-white shadow-md disabled:opacity-40"
          >
            {copiedId === "__all__" ? (
              <Check className="h-5 w-5" />
            ) : (
              <ClipboardCopy className="h-5 w-5" />
            )}
            {tC("copyAll")}
          </button>
        </footer>
      </div>
    </div>
  );
}
