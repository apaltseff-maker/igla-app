"use client";

import { useMemo, useState } from "react";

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
  pace7: number;
  pace14: number;
  pace30: number;
  pace7Qty: number;
  pace14Qty: number;
  pace30Qty: number;
};

export type Totals = {
  total: number;
  closed: number;
  remaining: number;
  inWork: number;
  free: number;
  fotRemain: number;
  pace7Qty: number;
  pace14Qty: number;
  pace30Qty: number;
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

function plural(nn: number, one: string, few: string, many: string): string {
  const a = Math.abs(Math.trunc(nn)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

type Dur = { main: string; sub: string; cls: string };

/**
 * Сколько времени хватит `qty` штук при темпе `perCalDay` шт/календарный день.
 * При рабочей неделе меньше 7 дней дополнительно показываем рабочие дни.
 */
function durationText(qty: number, perCalDay: number, workDays: number): Dur {
  if (qty <= 0) return { main: "—", sub: "крой закончился", cls: "text-muted" };
  if (!(perCalDay > 0)) return { main: "∞", sub: "темп 0 — не шьётся", cls: "text-muted" };
  const wd = Math.min(7, Math.max(1, workDays));
  const calDays = qty / perCalDay;
  const cls = calDays < 3 ? "text-red-600" : calDays < 7 ? "text-amber-700" : "text-emerald-700";
  if (calDays >= 120) {
    return { main: `${(calDays / 30).toFixed(1)} мес.`, sub: `≈ ${Math.round(calDays)} календ. дн.`, cls };
  }
  if (calDays >= 30) {
    return { main: `${Math.round(calDays)} ${plural(Math.round(calDays), "день", "дня", "дней")}`, sub: `≈ ${(calDays / 30).toFixed(1)} мес.`, cls };
  }
  const d = Math.round(calDays);
  const workLeft = calDays * (wd / 7);
  const sub =
    wd < 7
      ? `≈ ${Math.max(1, Math.round(workLeft))} ${plural(Math.round(workLeft), "раб. день", "раб. дня", "раб. дней")}`
      : "";
  return { main: `${d} ${plural(d, "день", "дня", "дней")}`, sub, cls };
}

function StatCard({
  title,
  value,
  hint,
  tone,
}: {
  title: string;
  value: string;
  hint?: string;
  tone?: "warn" | "ok" | "bad";
}) {
  const valueCls =
    tone === "bad" ? "text-red-600" : tone === "warn" ? "text-amber-700" : tone === "ok" ? "text-emerald-700" : "text-text";
  return (
    <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-soft">
      <div className="text-[12px] text-muted">{title}</div>
      <div className={`mt-1 text-[22px] font-semibold leading-none tabular-nums ${valueCls}`}>{value}</div>
      {hint ? <div className="mt-1 text-[12px] text-muted">{hint}</div> : null}
    </div>
  );
}

export default function CutSupplyClient({
  rows,
  totals,
  asOf,
}: {
  rows: ModelRow[];
  totals: Totals;
  asOf: string;
}) {
  const [win, setWin] = useState<WindowKey>("14");
  const [workDays, setWorkDays] = useState<number>(7);
  const [query, setQuery] = useState("");
  const [onlyRemaining, setOnlyRemaining] = useState(false);

  const paceQty = (r: { pace7Qty: number; pace14Qty: number; pace30Qty: number }) =>
    win === "7" ? r.pace7Qty : win === "14" ? r.pace14Qty : r.pace30Qty;

  const paceTotal = paceQty(totals) / WINDOW_DAYS[win]; // шт/календарный день
  const totalDur = durationText(totals.remaining, paceTotal, workDays);
  const inWorkDur = durationText(totals.inWork, paceTotal, workDays);
  const freeDur = durationText(totals.free, paceTotal, workDays);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((r) => !q || r.display.toLowerCase().includes(q))
      .filter((r) => !onlyRemaining || r.remaining > 0)
      .map((r) => {
        const perDay = paceQty(r) / WINDOW_DAYS[win];
        const days = perDay > 0 ? r.remaining / perDay : null;
        return { ...r, perDay, days };
      })
      .sort((a, b) => {
        const da = a.days ?? Number.POSITIVE_INFINITY;
        const db = b.days ?? Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return b.remaining - a.remaining;
      });
  }, [rows, query, onlyRemaining, win]);

  const paceLabel = WINDOW_LABEL[win];

  return (
    <div className="space-y-4">
      {/* Сводка */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <StatCard
          title="Хватит работы швеям (при текущем темпе)"
          value={totalDur.main}
          hint={
            paceTotal > 0
              ? `Остаток кроя ${n(totals.remaining)} шт · темп ${Math.round(paceTotal)} шт/день${totalDur.sub ? " · " + totalDur.sub : ""}`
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
            totals.free > 0 && paceTotal > 0
              ? `не выдан, лежит на складе ≈ ${freeDur.main}`
              : "не выдан швеям (лежит на складе)"
          }
        />
      </div>

      {/* Параметры расчёта */}
      <div className="rounded-xl border border-border bg-card p-4 shadow-soft flex items-end gap-4 flex-wrap">
        <div>
          <div className="text-xs text-muted mb-1">Темп пошива за период</div>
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
            value={workDays}
            onChange={(e) => {
              const raw = String(e.target.value).replace(",", ".").trim();
              if (raw === "") return;
              const v = Math.trunc(Number(raw));
              if (Number.isFinite(v)) setWorkDays(Math.min(7, Math.max(1, v)));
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
        <div className="text-[12px] text-muted pb-2 ml-auto">
          Темп: <b>{Math.round(paceTotal)} шт/день</b> (упаковано за {paceLabel}: {n(paceQty(totals))} шт) · на {asOf}
        </div>
      </div>

      {/* Таблица по моделям */}
      <div className="border border-border rounded-xl overflow-x-auto bg-card">
        <table className="w-full min-w-[1000px] text-[13px]">
          <thead className="bg-bg">
            <tr className="text-left">
              <th className="px-3 py-2 font-semibold">Модель</th>
              <th className="px-3 py-2 font-semibold text-right w-[90px]">Накроено, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[110px]">Остаток кроя, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[110px]">В работе, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[110px]">Свободно, шт</th>
              <th className="px-3 py-2 font-semibold text-right w-[100px]">Темп, шт/день</th>
              <th className="px-3 py-2 font-semibold text-right w-[140px]">Хватит на</th>
              <th className="px-3 py-2 font-semibold text-right w-[140px]">ФОТ швей по остатку</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const dur = durationText(r.remaining, r.perDay, workDays);
              return (
                <tr key={r.product_id ?? "__none__"} className="border-t border-border hover:bg-bg/50">
                  <td className="px-3 py-2 font-medium">{r.display}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.total)}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold">{n(r.remaining)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.inWork)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.free)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {r.perDay > 0 ? Math.round(r.perDay * 10) / 10 : "—"}
                  </td>
                  <td className={`px-3 py-2 text-right tabular-nums font-semibold ${dur.cls}`}>
                    {dur.main}
                    {dur.sub ? <div className="text-[11px] font-normal text-muted">{dur.sub}</div> : null}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted">
                    {r.fotRemain > 0 ? `${money(r.fotRemain)} ₽` : "—"}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-muted">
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
                <td className="px-3 py-2 text-right tabular-nums">
                  {paceTotal > 0 ? Math.round(paceTotal * 10) / 10 : "—"}
                </td>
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
          не выдано, лежит на складе.
        </div>
        <div>
          Темп пошива = упаковано (включая брак) за выбранный период ÷ число календарных дней периода. «Хватит на» =
          остаток ÷ темп (в календарных днях); если рабочая неделя короче 7 дней — под сроком показано, сколько это
          рабочих дней.
        </div>
        <div>
          Сроки выделены цветом: <span className="text-red-600">красный</span> — меньше 3 дней (пора срочно кроить),{" "}
          <span className="text-amber-700">жёлтый</span> — меньше 7 дней, <span className="text-emerald-700">зелёный</span> —
          неделя и больше. «ФОТ швей по остатку» — сколько нужно заплатить швеям, чтобы закрыть весь остаток (остаток ×
          ставка пачки или базовая расценка модели).
        </div>
      </div>
    </div>
  );
}
