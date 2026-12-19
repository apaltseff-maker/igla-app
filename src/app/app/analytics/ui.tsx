"use client";

import { useEffect, useMemo, useState } from "react";

export type ProductRate = { id: string; display: string; base_rate: number };
export type MonthFact = { month: string; packed: number; amount: number };

type Draft = {
  rent: string;
  cuttersCount: string;
  cutterRatePerDay: string;
  workingDays: string;
  officeSalary: string;
  overhead: string;
  monthlyVolume: string;
};

type Parsed = {
  rent: number;
  cuttersCount: number;
  cutterRatePerDay: number;
  workingDays: number;
  officeSalary: number;
  overhead: number;
  monthlyVolume: number | null;
};

const STORAGE_KEY = "igla.analytics.costParams.v1";

function weekdaysInMonth(year: number, monthIdx0: number): number {
  let count = 0;
  const d = new Date(Date.UTC(year, monthIdx0, 1));
  while (d.getUTCMonth() === monthIdx0) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) count++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return count;
}

function monthTitle(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("ru-RU", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function money(v: number): string {
  return Number(v ?? 0).toLocaleString("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function money0(v: number): string {
  return Math.round(Number(v ?? 0)).toLocaleString("ru-RU");
}

function num(v: number): string {
  return Number(v ?? 0).toLocaleString("ru-RU");
}

function toNum(s: string): number {
  const n = Number(String(s).replace(",", ".").trim());
  return Number.isFinite(n) ? n : 0;
}

function defaultDraft(now: Date): Draft {
  const wd = weekdaysInMonth(now.getUTCFullYear(), now.getUTCMonth());
  return {
    rent: "7500",
    cuttersCount: "2",
    cutterRatePerDay: "4000",
    workingDays: String(wd),
    officeSalary: "500000",
    overhead: "50000",
    monthlyVolume: "",
  };
}

function parseDraft(d: Draft): Parsed {
  return {
    rent: Math.max(0, toNum(d.rent)),
    cuttersCount: Math.max(0, toNum(d.cuttersCount)),
    cutterRatePerDay: Math.max(0, toNum(d.cutterRatePerDay)),
    workingDays: Math.max(0, toNum(d.workingDays)),
    officeSalary: Math.max(0, toNum(d.officeSalary)),
    overhead: Math.max(0, toNum(d.overhead)),
    monthlyVolume: d.monthlyVolume.trim() === "" ? null : Math.max(0, toNum(d.monthlyVolume)),
  };
}

function draftFromStorage(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<Draft>;
    const keys: (keyof Draft)[] = [
      "rent",
      "cuttersCount",
      "cutterRatePerDay",
      "workingDays",
      "officeSalary",
      "overhead",
      "monthlyVolume",
    ];
    const out = {} as Draft;
    for (const k of keys) {
      if (j[k] === undefined || j[k] === null) return null;
      out[k] = String(j[k]);
    }
    return out;
  } catch {
    return null;
  }
}

function NumField({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  suffix?: string;
}) {
  return (
    <label className="grid gap-1 min-w-0">
      <span className="text-xs text-muted">{label}</span>
      <div className="flex items-center gap-1">
        <input
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-full min-w-0 rounded-lg border border-border bg-card px-2 text-sm text-right tabular-nums focus:border-accent focus:ring-2 focus:ring-accent/20"
        />
        {suffix ? <span className="text-xs text-muted whitespace-nowrap">{suffix}</span> : null}
      </div>
    </label>
  );
}

export function AnalyticsClient({
  products,
  monthFacts,
}: {
  products: ProductRate[];
  monthFacts: MonthFact[];
}) {
  const [draft, setDraft] = useState<Draft>(() => defaultDraft(new Date()));
  const [hydrated, setHydrated] = useState(false);
  const [query, setQuery] = useState("");
  const [dbAvailable, setDbAvailable] = useState<boolean | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "local" | "error">("idle");
  const [saveMsg, setSaveMsg] = useState("");

  // Подгружаем сохранённые параметры: сначала из браузера, затем из БД (если таблица есть)
  useEffect(() => {
    const saved = draftFromStorage(window.localStorage.getItem(STORAGE_KEY));
    if (saved) setDraft(saved);
    setHydrated(true);

    let cancelled = false;
    fetch("/api/analytics/settings")
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return;
        setDbAvailable(j?.available === true);
        if (j?.available === true && j.settings) {
          const s = j.settings;
          setDraft({
            rent: String(s.rent ?? ""),
            cuttersCount: String(s.cutters_count ?? ""),
            cutterRatePerDay: String(s.cutter_rate_per_day ?? ""),
            workingDays: String(s.working_days_month ?? ""),
            officeSalary: String(s.office_salary_month ?? ""),
            overhead: String(s.overhead_month ?? ""),
            monthlyVolume: s.monthly_volume == null ? "" : String(s.monthly_volume),
          });
        }
      })
      .catch(() => {
        if (!cancelled) setDbAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveParams = async () => {
    const parsed = parseDraft(draft);
    setSaveState("saving");
    setSaveMsg("");
    try {
      const res = await fetch("/api/analytics/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rent: parsed.rent,
          cutters_count: parsed.cuttersCount,
          cutter_rate_per_day: parsed.cutterRatePerDay,
          office_salary_month: parsed.officeSalary,
          overhead_month: parsed.overhead,
          working_days_month: parsed.workingDays,
          monthly_volume: parsed.monthlyVolume,
        }),
      });
      const j = await res.json().catch(() => null);
      if (j?.ok && j?.available !== false) {
        setDbAvailable(true);
        setSaveState("saved");
        setSaveMsg("Сохранено — параметры будут доступны с любого компьютера.");
      } else if (j && j.available === false) {
        setDbAvailable(false);
        setSaveState("local");
        setSaveMsg(
          "Сохранено только в этом браузере: в базе ещё нет таблицы analytics_settings (нужно применить миграцию 20250226_analytics_settings.sql)."
        );
      } else {
        setSaveState("error");
        setSaveMsg(j?.error ? `Не удалось сохранить: ${j.error}` : "Не удалось сохранить.");
      }
    } catch {
      setSaveState("error");
      setSaveMsg("Не удалось сохранить: нет связи с сервером.");
    }
  };

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // storage может быть недоступен (приватный режим) — не критично
    }
  }, [draft, hydrated]);

  const p = useMemo(() => parseDraft(draft), [draft]);

  const set = (key: keyof Draft) => (v: string) => setDraft((prev) => ({ ...prev, [key]: v }));

  const cuttersMonth = p.cuttersCount * p.cutterRatePerDay * p.workingDays;
  const fixedMonth = p.rent + cuttersMonth + p.officeSalary + p.overhead;

  const currentMonth = monthFacts[monthFacts.length - 1];
  const factVolume = currentMonth?.packed ?? 0;
  const volume = p.monthlyVolume != null ? p.monthlyVolume : factVolume;
  const overheadPerUnit = volume > 0 ? fixedMonth / volume : null;

  const totalFix = fixedMonth;

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? products.filter((m) => m.display.toLowerCase().includes(q))
      : products;
    return [...list].sort((a, b) => a.display.localeCompare(b.display, "ru"));
  }, [products, query]);

  const avgRate =
    products.length > 0
      ? products.reduce((s, m) => s + m.base_rate, 0) / products.length
      : 0;

  const resetDefaults = () => {
    setDraft(defaultDraft(new Date()));
    setQuery("");
  };

  return (
    <div className="space-y-4">
      {/* Карточки-итоги */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Постоянные затраты в месяц</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">{money0(totalFix)} ₽</div>
          <div className="text-[12px] text-muted-foreground">без расценок швей</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Объём выпуска в месяц</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">
            {num(volume)} шт
          </div>
          <div className="text-[12px] text-muted-foreground">
            {p.monthlyVolume != null ? "задан вручную" : "факт упаковки за текущий месяц"}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Накладные на 1 шт</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">
            {overheadPerUnit != null ? `${money(overheadPerUnit)} ₽` : "—"}
          </div>
          <div className="text-[12px] text-muted-foreground">постоянные ÷ объём</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Средняя расценка швей</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">{money(avgRate)} ₽</div>
          <div className="text-[12px] text-muted-foreground">по активным моделям</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Параметры */}
        <section className="border border-border rounded-xl bg-card shadow-soft p-4">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
            <div>
              <div className="font-semibold">Параметры затрат</div>
              <div className="text-xs text-muted">
                Сохраняются в браузере. Меняйте — расчёт пересчитается сразу.
              </div>
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={saveParams}
                disabled={saveState === "saving"}
                className="h-9 px-3 rounded-lg bg-accent text-white text-sm font-medium hover:opacity-90 disabled:opacity-50"
              >
                {saveState === "saving" ? "Сохранение…" : "Сохранить параметры"}
              </button>
              <button
                type="button"
                onClick={resetDefaults}
                className="text-xs underline text-muted hover:text-text"
              >
                Сбросить к значениям по умолчанию
              </button>
            </div>
          </div>
          {saveMsg ? (
            <div
              className={`mb-3 rounded-lg border px-3 py-2 text-xs ${
                saveState === "error"
                  ? "border-danger/40 bg-danger/5 text-danger"
                  : "border-border bg-bg text-muted"
              }`}
            >
              {saveMsg}
            </div>
          ) : dbAvailable === false ? (
            <div className="mb-3 rounded-lg border border-border bg-bg px-3 py-2 text-xs text-muted">
              Параметры пока хранятся только в этом браузере (таблица analytics_settings в базе не
              создана).
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <NumField label="Аренда, ₽/мес" value={draft.rent} onChange={set("rent")} suffix="₽" />
            <NumField
              label="Окладники, ₽/мес"
              value={draft.officeSalary}
              onChange={set("officeSalary")}
              suffix="₽"
            />
            <NumField
              label="Хозрасходы, ₽/мес"
              value={draft.overhead}
              onChange={set("overhead")}
              suffix="₽"
            />
            <NumField
              label="Закройщиков, чел."
              value={draft.cuttersCount}
              onChange={set("cuttersCount")}
              suffix="чел."
            />
            <NumField
              label="Закройщик, ₽/день"
              value={draft.cutterRatePerDay}
              onChange={set("cutterRatePerDay")}
              suffix="₽/день"
            />
            <NumField
              label="Рабочих дней в месяце"
              value={draft.workingDays}
              onChange={set("workingDays")}
              suffix="дн."
            />
            <div className="sm:col-span-2">
              <NumField
                label="Объём выпуска в месяц (пусто — берём факт упаковки за текущий месяц)"
                value={draft.monthlyVolume}
                onChange={set("monthlyVolume")}
                suffix="шт"
              />
              <div className="mt-1 text-xs text-muted">
                Факт текущего месяца: {num(factVolume)} шт{" "}
                {p.monthlyVolume == null && factVolume > 0 ? (
                  <button
                    type="button"
                    className="underline ml-2"
                    onClick={() => set("monthlyVolume")(String(factVolume))}
                  >
                    зафиксировать как план
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </section>

        {/* Расчёт постоянных затрат */}
        <section className="border border-border rounded-xl bg-card shadow-soft p-4">
          <div className="font-semibold mb-3">Расчёт постоянных затрат за месяц</div>
          <div className="text-sm divide-y divide-border">
            <div className="flex justify-between gap-3 py-2">
              <span className="text-muted">Аренда</span>
              <span className="tabular-nums">{money0(p.rent)} ₽</span>
            </div>
            <div className="flex justify-between gap-3 py-2">
              <span className="text-muted">
                Закройщики: {num(p.cuttersCount)} чел. × {money0(p.cutterRatePerDay)} ₽ ×{" "}
                {num(p.workingDays)} дн.
              </span>
              <span className="tabular-nums">{money0(cuttersMonth)} ₽</span>
            </div>
            <div className="flex justify-between gap-3 py-2">
              <span className="text-muted">Окладники</span>
              <span className="tabular-nums">{money0(p.officeSalary)} ₽</span>
            </div>
            <div className="flex justify-between gap-3 py-2">
              <span className="text-muted">Хозрасходы</span>
              <span className="tabular-nums">{money0(p.overhead)} ₽</span>
            </div>
            <div className="flex justify-between gap-3 py-2 font-semibold">
              <span>Итого постоянные</span>
              <span className="tabular-nums">{money0(totalFix)} ₽</span>
            </div>
          </div>

          <div className="mt-4 rounded-lg bg-bg border border-border p-3 text-sm">
            <div className="font-semibold mb-1">Формула себестоимости</div>
            <div className="text-muted">
              Себестоимость 1 шт = расценка швеи + постоянные затраты ÷ объём выпуска.
              {overheadPerUnit != null && volume > 0 ? (
                <>
                  {" "}
                  Сейчас накладные на 1 шт = {money(totalFix)} ÷ {num(volume)} ={" "}
                  <b className="text-text">{money(overheadPerUnit)} ₽</b>.
                </>
              ) : (
                " Укажите объём выпуска (или дождитесь факта упаковки), чтобы посчитать накладные на 1 шт."
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Таблица моделей */}
      <section className="border border-border rounded-xl bg-card shadow-soft overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3 flex-wrap">
          <div>
            <div className="font-semibold">Себестоимость пошива по моделям</div>
            <div className="text-xs text-muted">
              Расценка швей — из справочника «Модели»; накладные — общие для всех.
            </div>
          </div>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск модели…"
            className="h-9 w-56 max-w-full rounded-lg border border-border bg-card px-3 text-sm"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead className="bg-bg">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Модель</th>
                <th className="px-3 py-2 text-right font-semibold">Расценка швей, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Накладные на 1 шт, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Себестоимость 1 шт, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Доля расценки</th>
              </tr>
            </thead>
            <tbody className="bg-card">
              {filteredModels.map((m) => {
                const cost = m.base_rate + (overheadPerUnit ?? 0);
                const share = cost > 0 ? (m.base_rate / cost) * 100 : null;
                return (
                  <tr key={m.id} className="border-t border-border hover:bg-bg/50">
                    <td className="px-3 py-2">{m.display}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(m.base_rate)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {overheadPerUnit != null ? money(overheadPerUnit) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">
                      {overheadPerUnit != null ? money(cost) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted">
                      {share != null ? `${share.toFixed(0)}%` : "—"}
                    </td>
                  </tr>
                );
              })}
              {filteredModels.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-muted">
                    {products.length === 0
                      ? "Нет активных моделей с расценкой."
                      : "По запросу ничего не найдено."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Факт по месяцам */}
      <section className="border border-border rounded-xl bg-card shadow-soft overflow-hidden">
        <div className="px-4 py-3 border-b border-border">
          <div className="font-semibold">Факт по месяцам</div>
          <div className="text-xs text-muted">
            Упаковка за последние 6 месяцев. Постоянные рассчитаны по будням (пн–пт) каждого
            месяца. ФОТ швей = упаковано × ставка пачки/модели.
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead className="bg-bg">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Месяц</th>
                <th className="px-3 py-2 text-right font-semibold">Упаковано, шт</th>
                <th className="px-3 py-2 text-right font-semibold">ФОТ швей, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Постоянные, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Всего затрат, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Себестоимость 1 шт, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Ср. расценка, ₽</th>
              </tr>
            </thead>
            <tbody className="bg-card">
              {[...monthFacts].reverse().map((f, idx, arr) => {
                const [y, m] = f.month.split("-").map(Number);
                const wd = weekdaysInMonth(y, m - 1);
                const fixed = p.rent + p.cuttersCount * p.cutterRatePerDay * wd + p.officeSalary + p.overhead;
                const total = f.amount + fixed;
                const has = f.packed > 0;
                const isCurrent = idx === 0;
                return (
                  <tr key={f.month} className="border-t border-border hover:bg-bg/50">
                    <td className="px-3 py-2 whitespace-nowrap">
                      {monthTitle(f.month)}
                      {isCurrent ? (
                        <span className="ml-2 text-[11px] text-muted">(текущий, неполный)</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(f.packed)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(f.amount)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money0(fixed)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">
                      {money(total)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">
                      {has ? money(total / f.packed) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted">
                      {has ? money(f.amount / f.packed) : "—"}
                    </td>
                  </tr>
                );
              })}
              {monthFacts.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-muted">
                    Нет данных.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
