"use client";

import { useEffect, useMemo, useState } from "react";

export type ProductRate = { id: string; display: string; base_rate: number };
export type MonthFact = {
  month: string;
  packed: number;
  amount: number;
  byProduct: Record<string, { qty: number; amount: number }>;
};

type Draft = {
  rent: string;
  officeSalary: string;
  overhead: string;
  monthlyVolume: string;
};

type Parsed = {
  rent: number;
  officeSalary: number;
  overhead: number;
  monthlyVolume: number | null;
};

const STORAGE_KEY = "igla.analytics.costParams.v2";
const SECTIONS_KEY = "igla.analytics.sections.v1";

type SectionKey = "cost" | "alloc" | "fact";

function defaultOpen(): Record<SectionKey, boolean> {
  return { cost: false, alloc: false, fact: false };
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

function defaultDraft(): Draft {
  return {
    rent: "7500",
    officeSalary: "500000",
    overhead: "50000",
    monthlyVolume: "",
  };
}

function parseDraft(d: Draft): Parsed {
  return {
    rent: Math.max(0, toNum(d.rent)),
    officeSalary: Math.max(0, toNum(d.officeSalary)),
    overhead: Math.max(0, toNum(d.overhead)),
    monthlyVolume: d.monthlyVolume.trim() === "" ? null : Math.max(0, toNum(d.monthlyVolume)),
  };
}

function draftFromStorage(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<Draft>;
    const keys: (keyof Draft)[] = ["rent", "officeSalary", "overhead", "monthlyVolume"];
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
  const [draft, setDraft] = useState<Draft>(() => defaultDraft());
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
          office_salary_month: parsed.officeSalary,
          overhead_month: parsed.overhead,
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

  // Закройщики входят в окладников — отдельной строкой не считаются
  const fixedMonth = p.rent + p.officeSalary + p.overhead;

  // База распределения накладных — последний месяц с фактической упаковкой (обычно текущий).
  const baseMonth = useMemo(() => {
    for (let i = monthFacts.length - 1; i >= 0; i--) {
      if (monthFacts[i].packed > 0) return monthFacts[i];
    }
    return null;
  }, [monthFacts]);

  // Модели, которые шились в базовом месяце.
  // qty_i — штук по модели, wage_i = qty_i × ставка (ФОТ швей по модели).
  const mixRows = useMemo(() => {
    if (!baseMonth) return [] as { id: string; qty: number; wage: number }[];
    return Object.entries(baseMonth.byProduct).map(([id, v]) => ({
      id,
      qty: v.qty,
      wage: v.amount,
    }));
  }, [baseMonth]);

  const mixQty = useMemo(() => mixRows.reduce((s, r) => s + r.qty, 0), [mixRows]);
  const mixWage = useMemo(() => mixRows.reduce((s, r) => s + r.wage, 0), [mixRows]);

  // План объёма: если задан — масштабируем и количество, и ФОТ швей по моделям.
  const factVolume = baseMonth?.packed ?? 0;
  const volume = p.monthlyVolume != null ? p.monthlyVolume : factVolume;
  const hasMix = !!baseMonth && mixQty > 0 && volume > 0;
  const mixScale = hasMix && factVolume > 0 ? volume / factVolume : 0;
  const plannedMixQty = mixQty * mixScale;
  const plannedMixWage = mixWage * mixScale;

  // Накладные на 1 шт: пропорционально расценке швей (ставке модели).
  // overhead_i = fixedMonth × (qty_i × rate_i) ÷ Σ(qty × rate) — на дешёвых моделях меньше,
  // на дорогих больше; Σ по всем моделям месяца = fixedMonth (ровно постоянные затраты).
  const overheadFor = (rate: number): number | null => {
    if (!hasMix || plannedMixWage <= 0) return null;
    return (fixedMonth * rate) / plannedMixWage;
  };

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? products.filter((m) => m.display.toLowerCase().includes(q)) : products;
    return [...list].sort((a, b) => a.display.localeCompare(b.display, "ru"));
  }, [products, query]);

  const modelName = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of products) map.set(m.id, m.display);
    return (id: string) => map.get(id) ?? `Модель ${id.slice(0, 8)}…`;
  }, [products]);

  const resetDefaults = () => {
    setDraft(defaultDraft());
    setQuery("");
  };

  // Пример распределения по моделям базового месяца (в масштабе плана)
  const allocRows = useMemo(() => {
    if (!hasMix) return [];
    const rows = mixRows
      .map((r) => ({
        id: r.id,
        name: modelName(r.id),
        qty: r.qty * mixScale,
        wage: r.wage * mixScale,
      }))
      .filter((r) => r.qty > 0);
    const totalQty = rows.reduce((s, r) => s + r.qty, 0);
    const totalWage = rows.reduce((s, r) => s + r.wage, 0);
    return rows
      .map((r) => {
        const rate = r.wage / r.qty;
        const share = totalWage > 0 ? r.wage / totalWage : 0;
        const overhead = fixedMonth * share;
        return {
          ...r,
          rate,
          share,
          overhead,
          perUnit: r.qty > 0 ? overhead / r.qty : 0,
        };
      })
      .sort((a, b) => b.rate - a.rate);
  }, [hasMix, mixRows, mixScale, fixedMonth, modelName]);

  // Средняя расценка швей — среднее арифметическое расценок (ФОТ ÷ шт по модели) ТОЛЬКО по моделям,
  // которые были в выпуске базового месяца; модели вне выпуска не учитываются.
  const monthModels = useMemo(
    () =>
      mixRows
        .filter((r) => r.qty > 0 && r.id !== "—")
        .map((r) => ({ id: r.id, rate: r.wage / r.qty })),
    [mixRows]
  );
  const monthAvgRate =
    monthModels.length > 0 ? monthModels.reduce((s, m) => s + m.rate, 0) / monthModels.length : null;

  // Блоки сворачиваются, по умолчанию свёрнуты; состояние хранится в браузере.
  const [open, setOpen] = useState<Record<SectionKey, boolean>>(defaultOpen);

  useEffect(() => {
    // Разворачиваем после гидрации (из localStorage), чтобы не было расхождения с разметкой сервера
    const id = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem(SECTIONS_KEY);
        if (!raw) return;
        const j = JSON.parse(raw) as Partial<Record<SectionKey, boolean>>;
        setOpen({
          cost: j.cost === true,
          alloc: j.alloc === true,
          fact: j.fact === true,
        });
      } catch {
        // некорректное содержимое — оставляем свёрнутым
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const toggleSection = (key: SectionKey) => {
    setOpen((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(SECTIONS_KEY, JSON.stringify(next));
      } catch {
        // storage недоступен — не критично
      }
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Карточки-итоги */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Постоянные затраты в месяц</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">{money0(fixedMonth)} ₽</div>
          <div className="text-[12px] text-muted-foreground">без расценок швей</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Объём выпуска в месяц</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">{num(volume)} шт</div>
          <div className="text-[12px] text-muted-foreground">
            {p.monthlyVolume != null
              ? "задан вручную"
              : baseMonth
                ? `факт за ${monthTitle(baseMonth.month)}`
                : "факт упаковки за текущий месяц"}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Накладные: доля от ФОТ швей</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">
            {hasMix && plannedMixWage > 0 ? `${((fixedMonth / plannedMixWage) * 100).toFixed(1)}%` : "—"}
          </div>
          <div className="text-[12px] text-muted-foreground">постоянные ÷ ФОТ швей за месяц</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Средняя расценка швей</div>
          <div className="mt-1 text-[20px] font-semibold tabular-nums">
            {monthAvgRate != null ? `${money(monthAvgRate)} ₽` : "—"}
          </div>
          <div className="text-[12px] text-muted-foreground">
            {monthAvgRate != null
              ? `среднее по ${monthModels.length} модел. в выпуске за ${monthTitle(baseMonth!.month)}`
              : "модели выпуска за месяц"}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Параметры */}
        <section className="border border-border rounded-xl bg-card shadow-soft p-4">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
            <div>
              <div className="font-semibold">Параметры затрат</div>
              <div className="text-xs text-muted">
                Сохраняются в базе. Меняйте — расчёт пересчитается сразу.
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
              label="Окладники (включая закройщиков), ₽/мес"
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
            <div className="sm:col-span-2">
              <NumField
                label="Объём выпуска в месяц (пусто — берём факт упаковки за последний месяц)"
                value={draft.monthlyVolume}
                onChange={set("monthlyVolume")}
                suffix="шт"
              />
              <div className="mt-1 text-xs text-muted">
                Факт за {baseMonth ? monthTitle(baseMonth.month) : "текущий месяц"}: {num(factVolume)} шт{" "}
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
              <span className="text-muted">Окладники (включая закройщиков)</span>
              <span className="tabular-nums">{money0(p.officeSalary)} ₽</span>
            </div>
            <div className="flex justify-between gap-3 py-2">
              <span className="text-muted">Хозрасходы</span>
              <span className="tabular-nums">{money0(p.overhead)} ₽</span>
            </div>
            <div className="flex justify-between gap-3 py-2 font-semibold">
              <span>Итого постоянные</span>
              <span className="tabular-nums">{money0(fixedMonth)} ₽</span>
            </div>
          </div>

          <div className="mt-4 rounded-lg bg-bg border border-border p-3 text-sm">
            <div className="font-semibold mb-1">Как распределяются накладные</div>
            <div className="text-muted">
              Накладные распределяются{" "}
              <b className="text-text">пропорционально расценке швей</b>: у дешёвых моделей (футболки)
              накладные на 1 шт меньше, у дорогих (жакеты, куртки) — больше. Все накладные на 1 шт по
              модели = постоянные затраты × (её расценка ÷ сумма расценок всех выпущенных за месяц
              штук).
              {hasMix && plannedMixWage > 0 ? (
                <>
                  {" "}
                  Сейчас: {money0(fixedMonth)} ₽ ÷ {money0(plannedMixWage)} ₽ (ФОТ швей за месяц) ={" "}
                  <b className="text-text">{((fixedMonth / plannedMixWage) * 100).toFixed(1)}%</b>{" "}
                  от расценки. В сумме по всем моделям месяца это ровно {money0(fixedMonth)} ₽.
                </>
              ) : (
                " Пока нет данных упаковки за месяц — распределение появится, когда будет выпуск."
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Таблица моделей */}
      <section className="border border-border rounded-xl bg-card shadow-soft overflow-hidden">
        <div className={`px-4 py-3 flex items-center justify-between gap-3 flex-wrap ${open.cost ? "border-b border-border" : ""}`}>
          <button
            type="button"
            onClick={() => toggleSection("cost")}
            aria-expanded={open.cost}
            className="flex items-start gap-2 text-left min-w-0 flex-1 group"
            title={open.cost ? "Свернуть" : "Развернуть"}
          >
            <span
              className={`mt-0.5 inline-flex h-5 w-5 items-center justify-center rounded-md border border-border text-[11px] text-muted transition-transform group-hover:bg-bg ${open.cost ? "rotate-90" : ""}`}
              aria-hidden
            >
              ▶
            </span>
            <span className="min-w-0">
              <span className="block font-semibold">Себестоимость пошива по моделям</span>
              <span className="block text-xs text-muted">
                Расценка швей — из справочника «Модели»; накладные — пропорционально расценке.
                {!open.cost ? ` Моделей: ${filteredModels.length}.` : null}
              </span>
            </span>
          </button>
          {open.cost ? (
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск модели…"
              className="h-9 w-56 max-w-full rounded-lg border border-border bg-card px-3 text-sm"
            />
          ) : null}
        </div>
        {open.cost ? (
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
                const oh = overheadFor(m.base_rate);
                const cost = m.base_rate + (oh ?? 0);
                const share = cost > 0 ? (m.base_rate / cost) * 100 : null;
                return (
                  <tr key={m.id} className="border-t border-border hover:bg-bg/50">
                    <td className="px-3 py-2">{m.display}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(m.base_rate)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {oh != null ? money(oh) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">
                      {oh != null ? money(cost) : "—"}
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
        ) : null}
      </section>

      {/* Распределение накладных по фактическому выпуску */}
      <section className="border border-border rounded-xl bg-card shadow-soft overflow-hidden">
        <div className={`px-4 py-3 ${open.alloc ? "border-b border-border" : ""}`}>
          <button
            type="button"
            onClick={() => toggleSection("alloc")}
            aria-expanded={open.alloc}
            className="flex items-start gap-2 text-left min-w-0 w-full group"
            title={open.alloc ? "Свернуть" : "Развернуть"}
          >
            <span
              className={`mt-0.5 inline-flex h-5 w-5 items-center justify-center rounded-md border border-border text-[11px] text-muted transition-transform group-hover:bg-bg ${open.alloc ? "rotate-90" : ""}`}
              aria-hidden
            >
              ▶
            </span>
            <span className="min-w-0">
              <span className="block font-semibold">Распределение накладных по выпуску</span>
              <span className="block text-xs text-muted">
                {baseMonth
                  ? `Структура выпуска за ${monthTitle(baseMonth.month)}${p.monthlyVolume != null ? " (пересчитана на план объёма)" : ""}. Сумма накладных = ${money0(fixedMonth)} ₽ — ровно постоянные затраты.`
                  : "Нет данных упаковки за последний месяц — распределение станет доступно после выпуска."}
                {!open.alloc && baseMonth ? ` Моделей: ${allocRows.length}.` : null}
              </span>
            </span>
          </button>
        </div>
        {open.alloc ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-[13px]">
            <thead className="bg-bg">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Модель</th>
                <th className="px-3 py-2 text-right font-semibold">Выпуск, шт</th>
                <th className="px-3 py-2 text-right font-semibold">Ср. расценка, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">ФОТ швей, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Доля в ФОТ</th>
                <th className="px-3 py-2 text-right font-semibold">Накладные, ₽</th>
                <th className="px-3 py-2 text-right font-semibold">Накладные на 1 шт, ₽</th>
              </tr>
            </thead>
            <tbody className="bg-card">
              {allocRows.map((r) => (
                <tr key={r.id} className="border-t border-border hover:bg-bg/50">
                  <td className="px-3 py-2">{r.name}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{num(Math.round(r.qty))}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{money(r.rate)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{money0(r.wage)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted">
                    {(r.share * 100).toFixed(1)}%
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{money0(r.overhead)}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold">
                    {money(r.perUnit)}
                  </td>
                </tr>
              ))}
              {allocRows.length > 0 && (
                <tr className="border-t border-border bg-bg/50 font-semibold">
                  <td className="px-3 py-2">Итого</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {num(Math.round(allocRows.reduce((s, r) => s + r.qty, 0)))}
                  </td>
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2 text-right tabular-nums">
                    {money0(allocRows.reduce((s, r) => s + r.wage, 0))}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">100%</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {money0(allocRows.reduce((s, r) => s + r.overhead, 0))}
                  </td>
                  <td className="px-3 py-2" />
                </tr>
              )}
              {allocRows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-muted">
                    Нет моделей в выпуске за базовый месяц.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        ) : null}
      </section>

      {/* Факт по месяцам */}
      <section className="border border-border rounded-xl bg-card shadow-soft overflow-hidden">
        <div className={`px-4 py-3 ${open.fact ? "border-b border-border" : ""}`}>
          <button
            type="button"
            onClick={() => toggleSection("fact")}
            aria-expanded={open.fact}
            className="flex items-start gap-2 text-left min-w-0 w-full group"
            title={open.fact ? "Свернуть" : "Развернуть"}
          >
            <span
              className={`mt-0.5 inline-flex h-5 w-5 items-center justify-center rounded-md border border-border text-[11px] text-muted transition-transform group-hover:bg-bg ${open.fact ? "rotate-90" : ""}`}
              aria-hidden
            >
              ▶
            </span>
            <span className="min-w-0">
              <span className="block font-semibold">Факт по месяцам</span>
              <span className="block text-xs text-muted">
                Упаковка за последние 6 месяцев. Постоянные затраты — по текущим параметрам; ФОТ швей =
                упаковано × ставка пачки/модели. Ср. расценка = ФОТ швей ÷ упаковано шт.
              </span>
            </span>
          </button>
        </div>
        {open.fact ? (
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
              {[...monthFacts].reverse().map((f, idx) => {
                const total = f.amount + fixedMonth;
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
                    <td className="px-3 py-2 text-right tabular-nums">{money0(fixedMonth)}</td>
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
        ) : null}
      </section>
    </div>
  );
}
