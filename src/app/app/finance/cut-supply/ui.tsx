"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export type ModelSeat = {
  name: string;
  /** Упаковано за 30 дней, шт */
  qty: number;
  /** В среднем за календарный день, шт/день */
  perDay: number;
};

export type ModelBundle = {
  bundle_id: string;
  bundle_no: string | null;
  cut_name: string | null;
  cut_date: string | null;
  product_id: string | null;
  /** ID кроя — для перехода в карту кроя */
  cut_id: string | null;
  total: number;
  closed: number;
  remaining: number;
  inWork: number;
  free: number;
  rate: number;
  fotRemain: number;
  currentSewers: { name: string; qty: number }[];
  /** Можно удалить пачку (нет выдач/упаковки/бригад) */
  deletable: boolean;
  /** Причина, по которой пачку нельзя удалить ("" — можно) */
  blockReason: string;
};

export type ModelRow = {
  product_id: string | null;
  display: string;
  total: number;
  closed: number;
  remaining: number;
  inWork: number;
  free: number;
  /** ФОТ швей по остатку кроя этой модели, ₽ (остаток × ставка пачки/модели). */
  fotRemain: number;
  /** Сколько швей шили модель за последние 30 дней */
  sewers30Count: number;
  sewers30: string[];
  /** Швеи за 30 дней с количеством упакованного */
  seats: ModelSeat[];
  /** Упаковано (включая брак) за окно, шт */
  win7Qty: number;
  win14Qty: number;
  win30Qty: number;
  /** Сколько швей шили модель за окно */
  win7Sewers: number;
  win14Sewers: number;
  win30Sewers: number;
  /** Темп одной швеи за окно, шт/календарный день */
  perSewer7: number;
  perSewer14: number;
  perSewer30: number;
  /** Пачки модели с остатком (для раскрытия строки) */
  bundles: ModelBundle[];
};

export type FreeBundle = {
  bundle_id: string;
  bundle_no: string | null;
  cut_name: string | null;
  cut_date: string | null;
  product_id: string | null;
  /** ID кроя — ссылка на карту кроя */
  cut_id: string | null;
  display: string;
  remaining: number;
  inWork: number;
  free: number;
  total: number;
  fotRemain: number;
  /** Упаковано (включая брак), шт */
  closed: number;
  /** Удалять можно, только если по пачке нет ни одной выдачи/упаковки/бригады */
  deletable: boolean;
  /** По какой причине пачку нельзя удалить ("" — можно) */
  blockReason: string;
  /** Темп модели, к которой относится пачка, шт/календ. день (для «хватит на») */
  modelPace7: number;
  modelPace14: number;
  modelPace30: number;
};

type SkippedBundle = { id: string; reason: string; error: string };
type FreeDeleteResult = {
  ok: boolean;
  deleted: string[];
  deleted_count: number;
  skipped: SkippedBundle[];
  error?: string;
};

export type DayPoint = { date: string; qty: number };

export type Totals = {
  total: number;
  closed: number;
  remaining: number;
  inWork: number;
  free: number;
  fotRemain: number;
  win7Qty: number;
  win14Qty: number;
  win30Qty: number;
  pace7: number;
  pace14: number;
  pace30: number;
};

type WindowKey = "7" | "14" | "30";

const WINDOW_DAYS: Record<WindowKey, number> = { "7": 7, "14": 14, "30": 30 };
const WINDOW_LABEL: Record<WindowKey, string> = {
  "7": "7 дней",
  "14": "14 дней",
  "30": "30 дней",
};

function n(v: number): string {
  return Math.round(Number(v ?? 0)).toLocaleString("ru-RU");
}

function money(v: number): string {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function qty1(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return (Math.round(v * 10) / 10).toLocaleString("ru-RU");
}

function qty2(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return (Math.round(v * 100) / 100).toLocaleString("ru-RU");
}

function plural(nn: number, one: string, few: string, many: string): string {
  const a = Math.abs(Math.trunc(nn)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("ru-RU");
}

function fmtDateShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

type Dur = { main: string; sub: string; cls: string };

/**
 * Сколько времени хватит `qty` штук при темпе `perCalDay` шт/календарный день.
 * Рабочая неделя `workDays` (1..7) переводит календарные дни в рабочие:
 * рабочий темп = perCalDay × 7 / workDays, срок = qty ÷ рабочий темп.
 */
function durationText(qty: number, perCalDay: number, workDays: number): Dur {
  if (qty <= 0) return { main: "—", sub: "крой закончился", cls: "text-muted" };
  if (!(perCalDay > 0)) return { main: "∞", sub: "темп 0 — не шьётся", cls: "text-muted" };
  const wd = Math.min(7, Math.max(1, workDays));
  const calDays = qty / perCalDay;
  const workDaysLeft = calDays * (wd / 7);
  const cls = calDays < 3 ? "text-red-600" : calDays < 7 ? "text-amber-700" : "text-emerald-700";

  if (wd < 7) {
    // Основной срок — рабочие дни (он и меняется при смене рабочей недели)
    const w = workDaysLeft;
    if (w >= 120) {
      return { main: `${(w / 30).toFixed(1)} мес.`, sub: `≈ ${Math.round(w)} раб. дн. · ${Math.round(calDays)} календ.`, cls };
    }
    if (w >= 30) {
      return { main: `${Math.round(w)} раб. дн.`, sub: `≈ ${(w / 30).toFixed(1)} мес. · ${Math.round(calDays)} календ.`, cls };
    }
    const wr = Math.max(1, Math.round(w));
    return {
      main: `${wr} ${plural(wr, "раб. день", "раб. дня", "раб. дней")}`,
      sub: `≈ ${Math.round(calDays)} ${plural(Math.round(calDays), "календ. день", "календ. дня", "календ. дней")}`,
      cls,
    };
  }

  if (calDays >= 120) {
    return { main: `${(calDays / 30).toFixed(1)} мес.`, sub: `≈ ${Math.round(calDays)} календ. дн.`, cls };
  }
  if (calDays >= 30) {
    return {
      main: `${Math.round(calDays)} ${plural(Math.round(calDays), "день", "дня", "дней")}`,
      sub: `≈ ${(calDays / 30).toFixed(1)} мес.`,
      cls,
    };
  }
  const d = Math.round(calDays);
  return { main: `${d} ${plural(d, "день", "дня", "дней")}`, sub: "", cls };
}

function StatCard({
  title,
  value,
  hint,
  tone,
  onClick,
  active,
}: {
  title: string;
  value: string;
  hint?: string;
  tone?: "warn" | "ok" | "bad";
  onClick?: () => void;
  active?: boolean;
}) {
  const valueCls =
    tone === "bad" ? "text-red-600" : tone === "warn" ? "text-amber-700" : tone === "ok" ? "text-emerald-700" : "text-text";
  const cls = `rounded-xl border border-border bg-card px-4 py-3 shadow-soft text-left ${
    onClick ? "cursor-pointer transition hover:border-accent hover:bg-bg/40" : ""
  } ${active ? "border-accent ring-2 ring-accent/40" : ""}`;
  const inner = (
    <>
      <div className="text-[12px] text-muted flex items-center gap-1">
        {title}
        {onClick ? <span className="ml-auto text-[11px] text-accent">{active ? "скрыть ▲" : "показать ▼"}</span> : null}
      </div>
      <div className={`mt-1 text-[22px] font-semibold leading-none tabular-nums ${valueCls}`}>{value}</div>
      {hint ? <div className="mt-1 text-[12px] text-muted">{hint}</div> : null}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className={cls} aria-expanded={!!active}>
      {inner}
    </button>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

function MiniBars({ points, className }: { points: DayPoint[]; className?: string }) {
  const max = Math.max(1, ...points.map((p) => p.qty));
  const total = points.reduce((s, p) => s + p.qty, 0);
  const avg = total / Math.max(1, points.length);
  const avgY = 100 - (avg / max) * 100;
  return (
    <div>
      <div className={`relative flex items-end gap-[2px] h-16 ${className ?? ""}`}>
        {points.map((p) => (
          <div
            key={p.date}
            className={`flex-1 rounded-t ${p.qty > 0 ? "bg-accent/70" : "bg-muted/20"}`}
            style={{ height: p.qty > 0 ? `${Math.max(4, (p.qty / max) * 100)}%` : "2px" }}
            title={`${fmtDateShort(p.date)}: ${n(p.qty)} шт`}
          />
        ))}
        {avg > 0 && (
          <div
            className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-text/50"
            style={{ bottom: `${Math.max(0, Math.min(100, avgY))}%` }}
          />
        )}
      </div>
      <div className="flex justify-between text-[11px] text-muted mt-1">
        <span>{fmtDateShort(points[0]?.date ?? "")}</span>
        <span>
          всего {n(total)} шт · в среднем {(Math.round(avg * 10) / 10).toLocaleString("ru-RU")} шт/день (пунктир)
        </span>
        <span>{fmtDateShort(points[points.length - 1]?.date ?? "")}</span>
      </div>
    </div>
  );
}

/** Средний срок под графиком: горизонты 30, 60 и 90 дней — как меняется срок при разном числе рабочих дней */
function AvgLine({ perDay, workDays }: { perDay: number; workDays: number }) {
  if (!(perDay > 0)) return null;
  const items = [30, 60, 90].map((d) => {
    const work = (d / perDay) * (workDays / 7);
    return { d, work };
  });
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted pt-1 border-t border-border">
      {items.map((it) => (
        <span key={it.d}>
          В среднем за <b>{it.d} дн.</b>:{" "}
          <span className="font-semibold text-emerald-700">
            {Math.round(it.work)} {plural(Math.round(it.work), "раб. день", "раб. дня", "раб. дней")}
          </span>{" "}
          ({it.work >= 30 ? `${(it.work / 30).toFixed(1)} мес.` : `${Math.max(1, Math.round(it.work))} раб. дн.`})
        </span>
      ))}
    </div>
  );
}

function PaceCell({ perDay, perSewer, sewers }: { perDay: number; perSewer: number; sewers: number }) {
  if (!(perDay > 0)) return <span className="text-muted">—</span>;
  return (
    <div>
      <div className="font-semibold">{qty1(perDay)}</div>
      <div className="text-[11px] font-normal text-muted">
        {sewers} {plural(sewers, "швея", "швеи", "швей")} × {qty2(perSewer)}
      </div>
    </div>
  );
}

export default function CutSupplyClient({
  rows,
  totals,
  freeBundles,
  days30,
  days30Total,
  lastPkg,
  excludedCount,
  excludedQty,
  excludedNames,
  asOf,
}: {
  rows: ModelRow[];
  totals: Totals;
  freeBundles: FreeBundle[];
  days30: DayPoint[];
  days30Total: number;
  lastPkg: Record<string, string>;
  excludedCount: number;
  excludedQty: number;
  excludedNames: string[];
  asOf: string;
}) {
  const router = useRouter();
  const [win, setWin] = useState<WindowKey>("30");
  const [workDaysRaw, setWorkDaysRaw] = useState<string>("6");
  const parsedWd = Math.trunc(Number(String(workDaysRaw).replace(",", ".")));
  const workDays = Number.isFinite(parsedWd) && parsedWd >= 1 && parsedWd <= 7 ? parsedWd : 6;
  const [query, setQuery] = useState("");
  const [onlyRemaining, setOnlyRemaining] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [freeOpen, setFreeOpen] = useState(false);
  const [freeQuery, setFreeQuery] = useState("");

  // Свободный крой: галочки и массовое удаление пачек
  const [freeSelected, setFreeSelected] = useState<Set<string>>(new Set());
  const [freeDeleting, setFreeDeleting] = useState(false);
  const [freeNotice, setFreeNotice] = useState<string | null>(null);
  const [freeSkipped, setFreeSkipped] = useState<SkippedBundle[]>([]);
  const [freeError, setFreeError] = useState<string | null>(null);
  const freeHeadRef = useRef<HTMLInputElement>(null);

  const perSewer = (r: { perSewer7: number; perSewer14: number; perSewer30: number }) =>
    win === "7" ? r.perSewer7 : win === "14" ? r.perSewer14 : r.perSewer30;

  /** Темп модели = швеи, которые шили модель за последние 30 дней × темп одной швеи за выбранный период */
  const modelPace = (r: { perSewer7: number; perSewer14: number; perSewer30: number; sewers30Count: number }) =>
    r.sewers30Count * perSewer(r);

  const winQty = (r: { win7Qty: number; win14Qty: number; win30Qty: number }) =>
    win === "7" ? r.win7Qty : win === "14" ? r.win14Qty : r.win30Qty;

  const paceTotal = totals[`pace${win}`]; // шт/календарный день по всем моделям
  const totalDur = durationText(totals.remaining, paceTotal, workDays);
  const inWorkDur = durationText(totals.inWork, paceTotal, workDays);
  const freeDur = durationText(totals.free, paceTotal, workDays);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((r) => !q || r.display.toLowerCase().includes(q))
      .filter((r) => !onlyRemaining || r.remaining > 0)
      .map((r) => {
        const perDay = modelPace(r);
        const days = perDay > 0 ? r.remaining / perDay : null;
        return { ...r, perDay, days };
      })
      .sort((a, b) => {
        const da = a.days ?? Number.POSITIVE_INFINITY;
        const db = b.days ?? Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return b.remaining - a.remaining;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query, onlyRemaining, win]);

  const freeFiltered = useMemo(() => {
    const q = freeQuery.trim().toLowerCase();
    if (!q) return freeBundles;
    return freeBundles.filter((b) =>
      [b.display, b.cut_name ?? "", b.bundle_no ?? ""].some((s) => s.toLowerCase().includes(q))
    );
  }, [freeBundles, freeQuery]);

  const freeBundlePace = (b: FreeBundle) => (win === "7" ? b.modelPace7 : win === "14" ? b.modelPace14 : b.modelPace30);
  const freeDeletableCount = freeBundles.reduce((s, b) => s + (b.deletable ? 1 : 0), 0);
  const freeLockedCount = freeBundles.length - freeDeletableCount;
  const freeSelectedBundles = freeBundles.filter((b) => freeSelected.has(b.bundle_id));

  // Убрать из выделения пачки, которые пропали или стали недоступны после перезагрузки данных
  const freeSig = useMemo(
    () =>
      freeBundles
        .filter((b) => b.deletable)
        .map((b) => b.bundle_id)
        .join("|"),
    [freeBundles]
  );
  useEffect(() => {
    const present = new Set(freeSig.split("|").filter(Boolean));
    setFreeSelected((prev) => {
      const next = new Set<string>();
      for (const id of prev) if (present.has(id)) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, [freeSig]);

  const freeFilteredDeletable = freeFiltered.filter((b) => b.deletable);
  const freeAllSelected =
    freeFilteredDeletable.length > 0 && freeFilteredDeletable.every((b) => freeSelected.has(b.bundle_id));
  const freeSomeSelected = freeFilteredDeletable.some((b) => freeSelected.has(b.bundle_id)) && !freeAllSelected;
  useEffect(() => {
    if (freeHeadRef.current) freeHeadRef.current.indeterminate = freeSomeSelected;
  }, [freeSomeSelected, freeOpen]);

  function toggleFree(id: string) {
    setFreeSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setFreeNotice(null);
    setFreeError(null);
  }

  function toggleFreeAll() {
    setFreeSelected((prev) => {
      const next = new Set(prev);
      if (freeAllSelected) for (const b of freeFiltered) next.delete(b.bundle_id);
      else for (const b of freeFilteredDeletable) next.add(b.bundle_id);
      return next;
    });
    setFreeNotice(null);
    setFreeError(null);
  }

  function clearFreeSelection() {
    setFreeSelected(new Set());
    setFreeSkipped([]);
    setFreeNotice(null);
    setFreeError(null);
  }

  /** Возраст пачки, дни: от даты кроя до «на дату» (asOf) — детерминированно, без времени клиента. */
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  const ageDays = (cutDate: string | null): number | null => {
    if (!cutDate) return null;
    const t = Date.parse(`${cutDate}T00:00:00Z`);
    if (!Number.isFinite(t) || !Number.isFinite(asOfMs)) return null;
    return Math.max(0, Math.floor((asOfMs - t) / 86400000));
  };
  const ageLabel = (cutDate: string | null) => {
    const d = ageDays(cutDate);
    if (d == null) return "";
    if (d < 1) return "сегодня";
    return `${d} ${plural(d, "день", "дня", "дней")} назад`;
  };

  /** Короткий текст для списка «не удалено»: модель · № пачки */
  const bundleTitle = (id: string) => {
    const b = freeBundles.find((x) => x.bundle_id === id);
    if (!b) return `пачка ${id.slice(0, 8)}…`;
    return [b.display, b.bundle_no ? `№ ${b.bundle_no}` : null].filter(Boolean).join(" · ");
  };

  async function deleteFreeSelected() {
    const selected = freeSelectedBundles.filter((b) => b.deletable);
    if (selected.length === 0 || freeDeleting) return;
    const ids = selected.map((b) => b.bundle_id);
    const totalFree = selected.reduce((s, b) => s + b.free, 0);
    const ok = confirm(
      `Удалить выбранные пачки (${ids.length} шт, свободного кроя ${n(totalFree)} шт)?\n` +
        "Пачка удаляется целиком вместе со строками кроя (модель, цвет, размер).\n" +
        "Действие необратимо. Если по пачке уже была выдача швее, упаковка или выдача бригаде — пачка останется."
    );
    if (!ok) return;

    setFreeDeleting(true);
    setFreeError(null);
    setFreeNotice(null);
    setFreeSkipped([]);
    try {
      const res = await fetch("/api/cut-bundles/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bundle_ids: ids }),
      });
      const body = (await res.json().catch(() => ({}))) as FreeDeleteResult;
      if (!res.ok) {
        setFreeError(body?.error || `Ошибка удаления (${res.status})`);
        return;
      }
      const deletedIds = new Set((body.deleted ?? []) as string[]);
      const skipped = Array.isArray(body.skipped) ? body.skipped : [];
      // Обновляем расчёт на сервере: удалённые пачки пропадут из «Свободного кроя» и итогов
      if (deletedIds.size > 0) {
        router.refresh();
      }
      const deletedQty = selected.filter((b) => deletedIds.has(b.bundle_id)).reduce((s, b) => s + b.free, 0);
      if (deletedIds.size > 0) {
        setFreeNotice(`Удалено пачек: ${deletedIds.size} (свободного кроя ${n(deletedQty)} шт)`);
      }
      if (skipped.length > 0) {
        setFreeSkipped(skipped);
        // оставляем в выделении только те, что действительно не удалились
        setFreeSelected(new Set(skipped.map((s) => s.id)));
      } else {
        setFreeSkipped([]);
        setFreeSelected(new Set());
      }
    } catch (e) {
      setFreeError(e instanceof Error ? e.message : "Ошибка сети при удалении");
    } finally {
      setFreeDeleting(false);
    }
  }

  /** Сколько дней пошива «заберет» свободный остаток пачки при темпе её модели. */
  const freeDurText = (b: FreeBundle): string => {
    const pace = freeBundlePace(b);
    if (!(pace > 0)) return "";
    const d = durationText(b.free, pace, workDays);
    return d.main;
  };

  const paceLabel = WINDOW_LABEL[win];
  const wd = Math.min(7, Math.max(1, workDays));
  const avgDay = days30.length > 0 ? days30Total / days30.length : 0;

  return (
    <div className="space-y-4">
      {/* Сводка */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <StatCard
          title="Хватит работы швеям (при текущем темпе)"
          value={totalDur.main}
          hint={
            paceTotal > 0
              ? `Остаток кроя ${n(totals.remaining)} шт · темп ${qty1(paceTotal)} шт/день${totalDur.sub ? " · " + totalDur.sub : ""}`
              : `Остаток кроя ${n(totals.remaining)} шт · за ${paceLabel} ничего не упаковано`
          }
          tone={
            totals.remaining <= 0
              ? undefined
              : paceTotal <= 0
              ? "warn"
              : totalDur.cls === "text-red-600"
              ? "bad"
              : totalDur.cls === "text-amber-700"
              ? "warn"
              : "ok"
          }
        />
        <StatCard
          title="Остаток кроя, шт"
          value={n(totals.remaining)}
          hint={`Всего накроено ${n(totals.total)} · закрыто ${n(totals.closed)}`}
        />
        <StatCard
          title="В работе у швей, шт"
          value={n(totals.inWork)}
          hint={
            totals.inWork > 0 && paceTotal > 0
              ? `это ≈ ${inWorkDur.main} работы`
              : "выдано швеям и бригадам, ещё не упаковано"
          }
        />
        <StatCard
          title="Свободный крой, шт"
          value={n(totals.free)}
          hint={
            totals.free > 0
              ? `${freeBundles.length} ${plural(freeBundles.length, "пачка", "пачки", "пачек")} не выдано${
                  paceTotal > 0 ? ` · ≈ ${freeDur.main}` : ""
                } · нажмите, чтобы посмотреть`
              : "не выдан швеям (лежит на складе)"
          }
          onClick={() => setFreeOpen((v) => !v)}
          active={freeOpen}
        />
      </div>

      {/* Свободный крой: список пачек, которые ещё не выданы швеям */}
      {freeOpen && (() => {
        const freeFilteredDeletable = freeFiltered.filter((b) => b.deletable);
        const selectedDeletable = freeSelectedBundles.filter((b) => b.deletable);
        return (
        <div className="border border-accent/50 rounded-xl bg-card overflow-hidden">
          <div className="px-4 py-3 bg-bg/60 flex items-center gap-3 flex-wrap border-b border-border">
            <div className="font-semibold">
              Свободный крой — {n(totals.free)} шт в {freeBundles.length}{" "}
              {plural(freeBundles.length, "пачке", "пачках", "пачках")} (не выдан швеям)
            </div>
            <input
              className="h-8 w-56 rounded-lg border border-border bg-background px-2 text-[13px] text-text"
              placeholder="Модель, крой или № пачки…"
              value={freeQuery}
              onChange={(e) => setFreeQuery(e.target.value)}
            />
            <button
              type="button"
              className="ml-auto h-8 px-3 rounded-lg border border-border text-[13px] hover:bg-muted/40"
              onClick={() => setFreeOpen(false)}
            >
              Скрыть
            </button>
          </div>

          {/* Панель действий над выделением */}
          <div className="px-4 py-2 flex items-center gap-2 flex-wrap border-b border-border min-h-[44px]">
            {freeSelectedBundles.length > 0 ? (
              <>
                <span className="text-[13px] text-muted">
                  Выбрано: <b className="text-text">{freeSelectedBundles.length}</b>{" "}
                  {plural(freeSelectedBundles.length, "пачка", "пачки", "пачек")}
                  {freeSelectedBundles.length - selectedDeletable.length > 0
                    ? ` (${freeSelectedBundles.length - selectedDeletable.length} нельзя удалить)`
                    : ""}
                </span>
                <button
                  type="button"
                  disabled={freeDeleting || selectedDeletable.length === 0}
                  onClick={deleteFreeSelected}
                  className="h-8 px-3 rounded-lg bg-red-600 text-white text-[13px] font-medium disabled:opacity-50 hover:bg-red-700"
                >
                  {freeDeleting ? "Удаление…" : `Удалить выбранные (${selectedDeletable.length})`}
                </button>
                <button
                  type="button"
                  disabled={freeDeleting}
                  onClick={clearFreeSelection}
                  className="h-8 px-3 rounded-lg border border-border text-[13px] hover:bg-muted/40 disabled:opacity-50"
                >
                  Снять выделение
                </button>
              </>
            ) : (
              <span className="text-[13px] text-muted">
                Отметьте галочками пачки, чтобы удалить несколько сразу (пачки без выдач и упаковки).
                {freeLockedCount > 0
                  ? ` ${freeLockedCount} ${plural(freeLockedCount, "пачка", "пачки", "пачек")} с движениями удалить нельзя.`
                  : ""}
              </span>
            )}
          </div>

          {freeNotice && (
            <div className="mx-4 my-2 text-[13px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-3 py-2">
              {freeNotice}
            </div>
          )}
          {freeError && (
            <div className="mx-4 my-2 text-[13px] text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
              {freeError}
            </div>
          )}
          {freeSkipped.length > 0 && (
            <div className="mx-4 my-2 text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              <div className="font-medium mb-1">Не удалено пачек: {freeSkipped.length}</div>
              <ul className="list-disc pl-5 space-y-0.5">
                {freeSkipped.map((s) => (
                  <li key={s.id}>
                    {bundleTitle(s.id)} — {s.error}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
            <table className="w-full min-w-[860px] text-[13px]">
              <thead className="bg-bg sticky top-0 z-10">
                <tr className="text-left">
                  <th className="px-3 py-2 w-8">
                    <input
                      ref={freeHeadRef}
                      type="checkbox"
                      aria-label="Выбрать все пачки, которые можно удалить"
                      title="Выбрать все пачки, которые можно удалить"
                      className="h-4 w-4 cursor-pointer align-middle"
                      checked={freeAllSelected}
                      disabled={freeFilteredDeletable.length === 0 || freeDeleting}
                      onChange={toggleFreeAll}
                    />
                  </th>
                  <th className="px-3 py-2 font-semibold">Модель</th>
                  <th className="px-3 py-2 font-semibold">Крой</th>
                  <th className="px-3 py-2 font-semibold">Дата кроя</th>
                  <th className="px-3 py-2 font-semibold">№ пачки</th>
                  <th className="px-3 py-2 font-semibold text-right">В пачке, шт</th>
                  <th className="px-3 py-2 font-semibold text-right">Остаток, шт</th>
                  <th className="px-3 py-2 font-semibold text-right">В работе, шт</th>
                  <th className="px-3 py-2 font-semibold text-right">Свободно, шт</th>
                  <th className="px-3 py-2 font-semibold text-right">ФОТ по свободному</th>
                </tr>
              </thead>
              <tbody>
                {freeFiltered.map((b) => {
                  const isSel = freeSelected.has(b.bundle_id);
                  const d = ageDays(b.cut_date);
                  const old = d != null && d >= 180;
                  const durTxt = freeDurText(b);
                  return (
                    <tr
                      key={b.bundle_id}
                      className={`border-t border-border hover:bg-bg/50 ${isSel ? "bg-red-50/60" : ""}`}
                    >
                      <td className="px-3 py-2 align-middle">
                        <input
                          type="checkbox"
                          className="h-4 w-4 cursor-pointer align-middle disabled:cursor-not-allowed"
                          aria-label={`Выбрать пачку ${b.bundle_no ?? ""}`}
                          title={b.deletable ? "Выбрать пачку" : b.blockReason || "Нельзя удалить"}
                          checked={isSel}
                          disabled={!b.deletable || freeDeleting}
                          onChange={() => toggleFree(b.bundle_id)}
                        />
                      </td>
                      <td className="px-3 py-2 font-medium">
                        {b.display}
                        {!b.deletable && (
                          <span
                            className="ml-1.5 text-[11px] text-muted align-middle"
                            title={`Нельзя удалить: ${b.blockReason || "есть движения по пачке"}`}
                          >
                            🔒
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">{b.cut_name ?? "—"}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div>{fmtDate(b.cut_date)}</div>
                        {ageLabel(b.cut_date) && (
                          <div className={`text-[11px] ${old ? "text-red-600" : "text-muted"}`}>
                            {ageLabel(b.cut_date)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-semibold">
                        {b.cut_id && b.bundle_no ? (
                          <Link
                            href={`/app/cuts/${b.cut_id}?bundle_no=${encodeURIComponent(b.bundle_no)}`}
                            className="text-accent hover:underline"
                            title="Открыть карту кроя: накроено / в работе / упаковано, изменить количество или списать в брак"
                          >
                            {b.bundle_no}
                          </Link>
                        ) : (
                          b.bundle_no ?? "—"
                        )}
                        {b.closed > 0 && (
                          <div className="text-[11px] font-normal text-amber-700" title="По пачке уже есть упаковка/брак">
                            упаковано {n(b.closed)} из {n(b.total)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(b.total)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(b.remaining)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(b.inWork)}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-semibold">
                        <div>{n(b.free)}</div>
                        {durTxt && <div className="text-[11px] font-normal text-muted">≈ {durTxt}</div>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted">
                        {b.fotRemain > 0 ? `${money(b.fotRemain)} ₽` : "—"}
                      </td>
                    </tr>
                  );
                })}
                {freeFiltered.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3 py-6 text-muted">
                      {freeBundles.length === 0
                        ? "Свободного кроя нет — весь остаток выдан швеям или бригадам."
                        : "Ничего не найдено по фильтру."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}

      {/* Параметры расчёта */}
      <div className="rounded-xl border border-border bg-card p-4 shadow-soft flex items-end gap-4 flex-wrap">
        <div>
          <div className="text-xs text-muted mb-1">Темп швеи за период</div>
          <div className="inline-flex rounded-lg border border-border overflow-hidden">
            {(Object.keys(WINDOW_DAYS) as WindowKey[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setWin(k)}
                className={`h-9 px-3 text-[13px] transition ${
                  win === k ? "bg-accent/10 text-accent font-semibold" : "hover:bg-muted/40 text-text"
                }`}
              >
                {WINDOW_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
        <label className="grid gap-1">
          <span className="text-xs text-muted">Рабочих дней в неделю</span>
          <input
            className="h-9 w-20 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
            inputMode="numeric"
            value={workDaysRaw}
            onChange={(e) => {
              const raw = String(e.target.value).replace(/[^0-9]/g, "").slice(0, 1);
              setWorkDaysRaw(raw);
            }}
          />
        </label>
        <label className="grid gap-1 flex-1 min-w-[180px]">
          <span className="text-xs text-muted">Поиск модели</span>
          <input
            className="h-9 w-full rounded-lg border border-border bg-background px-2 text-[13px] text-text"
            placeholder="Название модели…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="flex items-center gap-2 text-[13px] pb-2">
          <input type="checkbox" checked={onlyRemaining} onChange={(e) => setOnlyRemaining(e.target.checked)} />
          только с остатком
        </label>
        <div className="text-[12px] text-muted pb-2 ml-auto max-w-[420px]">
          Темп всего цеха: <b>{qty1(paceTotal)} шт/день</b> (упаковано за {paceLabel}: {n(winQty(totals))} шт) ·{" "}
          {wd < 7 ? (
            <>
              рабочий день = темп × 7/{wd} = <b>{qty1(paceTotal * (7 / wd))} шт</b> ·{" "}
            </>
          ) : null}
          на {asOf}
        </div>
      </div>

      {/* Динамика упаковки за 30 дней */}
      <div className="rounded-xl border border-border bg-card p-4 shadow-soft">
        <div className="flex items-baseline justify-between gap-3 flex-wrap mb-2">
          <div className="text-[13px] font-medium">Упаковка по дням за последние 30 дней</div>
          <div className="text-[12px] text-muted">
            всего {n(days30Total)} шт · в среднем {qty1(avgDay)} шт/календарный день
          </div>
        </div>
        <MiniBars points={days30} />
      </div>

      {/* Таблица по моделям */}
      <div className="border border-border rounded-xl overflow-x-auto bg-card">
        <table className="w-full min-w-[1080px] text-[13px]">
          <thead className="bg-bg">
            <tr className="text-left">
              <th className="px-3 py-2 font-semibold">Модель</th>
              <th className="px-3 py-2 font-semibold text-right w-[90px]">Накроено, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[110px]">Остаток кроя, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[105px]">В работе, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[110px]">Свободно, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[110px]">Швей за 30 дн.</th>
              <th className="px-3 py-2 font-semibold text-right w-[125px]">Темп модели, шт/день</th>
              <th className="px-3 py-2 font-semibold text-right w-[150px]">Хватит на</th>
              <th className="px-3 py-2 font-semibold text-right w-[135px]">ФОТ швей по остатку</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const key = r.product_id ?? "__none__";
              const isOpen = expanded === key;
              const dur = durationText(r.remaining, r.perDay, workDays);
              const perCalDay = perSewer(r);
              const perWorkDay = perCalDay * (7 / wd);
              const last = r.product_id ? lastPkg[r.product_id] : undefined;
              return (
                <Fragment key={key}>
                  <tr
                    className={`border-t border-border cursor-pointer ${isOpen ? "bg-bg/70" : "hover:bg-bg/50"}`}
                    onClick={() => setExpanded(isOpen ? null : key)}
                    aria-expanded={isOpen}
                  >
                    <td className="px-3 py-2 font-medium">
                      <span className="inline-flex items-start gap-1.5">
                        <span className="text-muted text-[11px] leading-5 w-3 shrink-0">{isOpen ? "▼" : "▶"}</span>
                        <span>
                          {r.display}
                          {r.remaining <= 0 ? (
                            <span className="ml-2 text-[11px] font-normal text-muted">остатка нет</span>
                          ) : null}
                        </span>
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{n(r.total)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">{n(r.remaining)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n(r.inWork)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n(r.free)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {r.sewers30Count > 0 ? (
                        <span title={r.sewers30.join(", ")}>{r.sewers30Count}</span>
                      ) : (
                        <span className="text-muted">0</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {r.remaining > 0 ? (
                        <PaceCell perDay={r.perDay} perSewer={perCalDay} sewers={r.sewers30Count} />
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className={`px-3 py-2 text-right tabular-nums font-semibold ${dur.cls}`}>
                      {dur.main}
                      {dur.sub ? <div className="text-[11px] font-normal text-muted">{dur.sub}</div> : null}
                      {r.remaining > 0 ? <AvgLine perDay={r.perDay} workDays={wd} /> : null}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted">
                      {r.fotRemain > 0 ? `${money(r.fotRemain)} ₽` : "—"}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="border-t border-border bg-bg/30">
                      <td colSpan={9} className="px-4 py-4">
                        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                          {/* Расчёт темпа */}
                          <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                            <div className="text-[13px] font-semibold">Темп пошива модели</div>
                            <div className="text-[12px] text-muted">Упаковано (с браком), шт</div>
                            <table className="w-full text-[12px]">
                              <thead>
                                <tr className="text-muted text-left">
                                  <th className="py-1 font-normal">Период</th>
                                  <th className="py-1 font-normal text-right">Упаковано</th>
                                  <th className="py-1 font-normal text-right">Швей</th>
                                  <th className="py-1 font-normal text-right">Темп 1 швеи</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(
                                  [
                                    ["7", r.win7Qty, r.win7Sewers, r.perSewer7],
                                    ["14", r.win14Qty, r.win14Sewers, r.perSewer14],
                                    ["30", r.win30Qty, r.win30Sewers, r.perSewer30],
                                  ] as const
                                ).map(([k, q, s, ps]) => (
                                  <tr
                                    key={k}
                                    className={`border-t border-border ${k === win ? "font-semibold" : ""}`}
                                  >
                                    <td className="py-1">
                                      {WINDOW_DAYS[k]} дн.{k === win ? " (выбран)" : ""}
                                    </td>
                                    <td className="py-1 text-right tabular-nums">{n(q)}</td>
                                    <td className="py-1 text-right tabular-nums">{s}</td>
                                    <td className="py-1 text-right tabular-nums">{qty2(ps)} шт/день</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            <div className="text-[12px] pt-1 border-t border-border space-y-1">
                              <div>
                                Швей, которые шили модель за последние 30 дней: <b>{r.sewers30Count}</b>
                              </div>
                              <div>
                                Темп модели = {r.sewers30Count} {plural(r.sewers30Count, "швея", "швеи", "швей")} ×{" "}
                                {qty2(perCalDay)} шт/день (1 швея за {paceLabel}) ={" "}
                                <b>{qty1(r.perDay)} шт/календ. день</b>
                              </div>
                              <div>
                                При {wd} {plural(wd, "рабочем", "рабочих", "рабочих")}{" "}
                                {plural(wd, "дне", "днях", "днях")} в неделю рабочий темп ={" "}
                                <b>{qty1(r.perDay * (7 / wd))} шт/рабочий день</b> ({qty2(perWorkDay)} шт на швею)
                              </div>
                              {r.remaining > 0 && r.perDay > 0 && (
                                <div>
                                  Остаток {n(r.remaining)} шт ÷ {qty1(r.perDay)} = {dur.main} ({dur.sub})
                                </div>
                              )}
                              {r.remaining > 0 && (
                                <AvgLine perDay={r.perDay} workDays={wd} />
                              )}
                              {r.remaining > 0 && r.perDay <= 0 && (
                                <div className="text-amber-700">
                                  За {paceLabel} модель не шилась — темп не определить.
                                  {last ? ` Последняя упаковка: ${fmtDate(last)}.` : ""}
                                </div>
                              )}
                              {last && <div className="text-muted">Последняя упаковка: {fmtDate(last)}</div>}
                            </div>
                            {r.remaining > 0 && (
                              <MiniBars points={days30} className="h-12" />
                            )}
                          </div>

                          {/* Швеи */}
                          <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                            <div className="text-[13px] font-semibold">
                              Кто шил модель за 30 дней ({r.sewers30Count})
                            </div>
                            {r.seats.length > 0 ? (
                              <div className="max-h-[220px] overflow-y-auto">
                                <table className="w-full text-[12px]">
                                  <thead className="text-muted text-left">
                                    <tr>
                                      <th className="py-1 font-normal">Швея</th>
                                      <th className="py-1 font-normal text-right">Упаковано, шт</th>
                                      <th className="py-1 font-normal text-right">В среднем/день</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {r.seats.map((s) => (
                                      <tr key={s.name} className="border-t border-border">
                                        <td className="py-1">{s.name}</td>
                                        <td className="py-1 text-right tabular-nums">{n(s.qty)}</td>
                                        <td className="py-1 text-right tabular-nums">{qty2(s.qty / 30)}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            ) : (
                              <div className="text-[12px] text-muted">За последние 30 дней никто не упаковывал модель.</div>
                            )}
                            {r.sewers30Count > 0 && (
                              <div className="text-[12px] text-muted">
                                Темп одной швеи за {paceLabel}: {qty2(perCalDay)} шт/день · при {wd} раб. дн./нед. —{" "}
                                {qty2(perWorkDay)} шт/рабочий день
                              </div>
                            )}
                          </div>

                          {/* Пачки */}
                          <div className="rounded-lg border border-border bg-card p-3 space-y-2 xl:col-span-1">
                            <div className="text-[13px] font-semibold">
                              Пачки с остатком ({r.bundles.filter((b) => b.remaining > 0).length})
                            </div>
                            <div className="max-h-[260px] overflow-y-auto">
                              <table className="w-full text-[12px]">
                                <thead className="text-muted text-left sticky top-0 bg-card">
                                  <tr>
                                    <th className="py-1 font-normal">№ пачки</th>
                                    <th className="py-1 font-normal">Крой</th>
                                    <th className="py-1 font-normal text-right">В пачке</th>
                                    <th className="py-1 font-normal text-right">Упак.</th>
                                    <th className="py-1 font-normal text-right">Остаток</th>
                                    <th className="py-1 font-normal text-right">В работе</th>
                                    <th className="py-1 font-normal text-right">Свободно</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {r.bundles.map((b) => (
                                    <tr key={b.bundle_id} className="border-t border-border">
                                      <td className="py-1 font-semibold">
                                        {b.cut_id && b.bundle_no ? (
                                          <Link
                                            href={`/app/cuts/${b.cut_id}?bundle_no=${encodeURIComponent(b.bundle_no)}`}
                                            className="text-accent hover:underline"
                                            title="Открыть карту кроя"
                                          >
                                            {b.bundle_no}
                                          </Link>
                                        ) : (
                                          b.bundle_no ?? "—"
                                        )}
                                      </td>
                                      <td className="py-1">
                                        {b.cut_name ?? "—"}
                                        {b.cut_date ? (
                                          <span className="text-muted"> · {fmtDate(b.cut_date)}</span>
                                        ) : null}
                                      </td>
                                      <td className="py-1 text-right tabular-nums">{n(b.total)}</td>
                                      <td className="py-1 text-right tabular-nums">{n(b.closed)}</td>
                                      <td className="py-1 text-right tabular-nums font-semibold">{n(b.remaining)}</td>
                                      <td className="py-1 text-right tabular-nums">
                                        {n(b.inWork)}
                                        {b.currentSewers.length > 0 ? (
                                          <div className="text-[11px] text-muted font-normal">
                                            {b.currentSewers.map((s) => `${s.name} (${s.qty})`).join(", ")}
                                          </div>
                                        ) : null}
                                      </td>
                                      <td className="py-1 text-right tabular-nums">{n(b.free)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-6 text-muted">
                  {rows.length === 0
                    ? "Нет пачек с остатком кроя — весь накроенный крой уже закрыт."
                    : "Нет моделей по текущим фильтрам."}
                </td>
              </tr>
            )}
          </tbody>
          {filtered.length > 0 && (
            <tfoot>
              <tr className="border-t border-border bg-bg/50 font-semibold">
                <td className="px-3 py-2">Итого</td>
                <td className="px-3 py-2 text-right tabular-nums">{n(totals.total)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{n(totals.remaining)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{n(totals.inWork)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{n(totals.free)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-muted">—</td>
                <td className="px-3 py-2 text-right tabular-nums">{paceTotal > 0 ? qty1(paceTotal) : "—"}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${totalDur.cls}`}>{totalDur.main}</td>
                <td className="px-3 py-2 text-right tabular-nums text-muted">
                  {totals.fotRemain > 0 ? `${money(totals.fotRemain)} ₽` : ""}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div className="text-[12px] text-muted space-y-1">
        <div>
          <b>Как считается.</b> Остаток кроя = накроено по пачкам минус уже закрытое (упаковано + брак по упаковке и
          закрыто + брак по бригадам). «В работе» — выдано швеям или бригадам, но ещё не упаковано. «Свободно» — ещё
          не выдано, лежит на складе (нажмите на карточку «Свободный крой», чтобы увидеть список пачек и удалить
          устаревшие — галочки + «Удалить выбранные»; под датой кроя показан возраст пачки). Клик по № пачки
          открывает карту кроя: по каждой пачке видно, сколько накроили, в работе и упаковано, и там можно изменить
          количество или списать остаток в брак. Нажмите на строку модели, чтобы раскрыть расчёт по ней.
        </div>
        <div>
          <b>Темп модели</b> = число швей, которые шили модель за последние 30 дней, × темп одной швеи (упаковано за
          выбранный период ÷ число швей за этот период ÷ число календарных дней). Именно поэтому модель, которую шьёт
          одна швея, не даёт прогноз на весь цех. «Темп всего цеха» = сумма темпов всех моделей.
        </div>
        <div>
          <b>Рабочие дни.</b> «Хватит на» = остаток ÷ темп (в календарных днях); при рабочей неделе {wd} из 7 дней
          срок считается в рабочих днях: рабочий темп = темп × 7/{wd} ({qty1(paceTotal * (7 / wd))} шт/рабочий день по
          всему цеху). Меняйте «Рабочих дней в неделю» — сроки и подсказки пересчитаются.
        </div>
        <div>
          Сроки выделены цветом: <span className="text-red-600">красный</span> — меньше 3 дней (пора срочно кроить),{" "}
          <span className="text-amber-700">жёлтый</span> — меньше 7 дней, <span className="text-emerald-700">зелёный</span> —
          неделя и больше. «ФОТ швей по остатку» — сколько нужно заплатить швеям, чтобы закрыть весь остаток (остаток ×
          ставка пачки или базовая расценка модели).
        </div>
        <div>
          <b>Не учитываются:</b> крои «образцы» и «фбс»{excludedNames.length > 0 ? ` (${excludedNames.join(", ")})` : ""}
          , а также пачки, где меньше 5 шт. Сейчас исключено {excludedCount}{" "}
          {plural(excludedCount, "пачка", "пачки", "пачек")} — {n(excludedQty)} шт.
        </div>
      </div>
    </div>
  );
}
