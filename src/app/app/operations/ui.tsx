"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { money } from "@/lib/brigades";

type ProductRow = { id: string; display: string; base_rate: number; active: boolean };
type InitialOp = { name: string; rate: number; minutes: number | null; rate_manual: boolean };
type OpRow = { key: string; name: string; rate: string; minutes: string; manual: boolean };

function newKey() {
  return Math.random().toString(36).slice(2);
}

function num(v: string | number | null | undefined) {
  return Number(String(v ?? "").replace(",", ".")) || 0;
}

/** Расценка по замеру: минуты / 60 × ЗП швеи в час, с округлением до копеек. */
function autoRate(minutes: number, hourly: number): number {
  if (!(minutes > 0) || !(hourly > 0)) return 0;
  return Math.round(((minutes / 60) * hourly) * 100) / 100;
}

function fmtNum(v: number): string {
  return String(Math.round(v * 100) / 100);
}

export default function OperationsClient({
  products,
  initialOps,
  available,
  initialHourlyRate,
  settingsAvailable,
}: {
  products: ProductRow[];
  initialOps: Record<string, InitialOp[]>;
  available: boolean;
  initialHourlyRate: number;
  settingsAvailable: boolean;
}) {
  const router = useRouter();

  // ЗП швеи в час (настройка производства)
  const initialHourlyStr = initialHourlyRate > 0 ? fmtNum(initialHourlyRate) : "";
  const [hourly, setHourly] = useState<string>(initialHourlyStr);
  const [savedHourly, setSavedHourly] = useState<string>(initialHourlyStr);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);
  const [settingsSaved, setSettingsSaved] = useState<boolean>(settingsAvailable);
  const hourlyNum = Math.max(0, num(hourly));

  // начальные операции по моделям (в строковом виде для инпутов), ключи — стабильные
  const [opsByProduct, setOpsByProduct] = useState<Record<string, OpRow[]>>(() => {
    const out: Record<string, OpRow[]> = {};
    for (const p of products) {
      out[p.id] = (initialOps[p.id] ?? []).map((o) => ({
        key: newKey(),
        name: o.name,
        rate: o.rate > 0 ? String(o.rate) : "",
        minutes: o.minutes != null && o.minutes > 0 ? String(o.minutes) : "",
        manual: o.rate_manual,
      }));
    }
    return out;
  });

  const [selectedId, setSelectedId] = useState<string>("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return products.filter((p) => !q || p.display.toLowerCase().includes(q));
  }, [products, filter]);

  const current = products.find((p) => p.id === selectedId) ?? null;
  const currentOps = selectedId ? opsByProduct[selectedId] ?? [] : [];

  function selectProduct(id: string) {
    setSelectedId(id);
    setErr(null);
    setMsg(null);
  }

  function addOp(productId: string) {
    setOpsByProduct((m) => ({
      ...m,
      [productId]: [...(m[productId] ?? []), { key: newKey(), name: "", rate: "", minutes: "", manual: false }],
    }));
    setDirty((d) => ({ ...d, [productId]: true }));
    setMsg(null);
  }

  function updateOp(productId: string, key: string, patch: Partial<OpRow>) {
    setOpsByProduct((m) => ({
      ...m,
      [productId]: (m[productId] ?? []).map((o) => (o.key === key ? { ...o, ...patch } : o)),
    }));
    setDirty((d) => ({ ...d, [productId]: true }));
    setMsg(null);
  }

  /** Ввод минут: если расценка не переопределена вручную — пересчитываем её автоматически. */
  function changeMinutes(productId: string, o: OpRow, value: string) {
    const m = num(value);
    if (o.manual) {
      updateOp(productId, o.key, { minutes: value });
      return;
    }
    const r = m > 0 && hourlyNum > 0 ? fmtNum(autoRate(m, hourlyNum)) : "";
    updateOp(productId, o.key, { minutes: value, rate: r });
  }

  /** Ручное изменение расценки — фиксируем как переопределение. */
  function changeRate(productId: string, o: OpRow, value: string) {
    updateOp(productId, o.key, { rate: value, manual: true });
  }

  /** Вернуть расценку к расчёту по минутам. */
  function resetAuto(productId: string, o: OpRow) {
    const m = num(o.minutes);
    const r = m > 0 && hourlyNum > 0 ? fmtNum(autoRate(m, hourlyNum)) : "";
    updateOp(productId, o.key, { rate: r, manual: false });
  }

  function removeOp(productId: string, key: string) {
    setOpsByProduct((m) => ({
      ...m,
      [productId]: (m[productId] ?? []).filter((o) => o.key !== key),
    }));
    setDirty((d) => ({ ...d, [productId]: true }));
    setMsg(null);
  }

  function removeAll(productId: string) {
    if (!confirm("Удалить все операции этой модели?")) return;
    setOpsByProduct((m) => ({ ...m, [productId]: [] }));
    setDirty((d) => ({ ...d, [productId]: true }));
    setMsg(null);
  }

  /**
   * Сохранить ЗП швеи в час и пересчитать расценки всех операций, у которых
   * расценка не переопределена вручную (и задан замер времени).
   */
  async function saveHourly() {
    setSettingsErr(null);
    setSettingsMsg(null);
    const h = Math.max(0, Math.round(num(hourly) * 100) / 100);
    setSettingsBusy(true);
    try {
      const res = await fetch("/api/production-settings", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sewer_hourly_rate: h }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body?.ok === false) {
        if (body?.available === false) {
          setSettingsSaved(false);
          setSettingsErr(
            body?.error ||
              "Не удалось сохранить: в базе ещё нет таблицы production_settings. Примените миграцию supabase/migrations/20251223_operation_minutes_wage.sql."
          );
        } else {
          setSettingsErr(body?.error || `Ошибка (${res.status})`);
        }
        return;
      }
      setSettingsSaved(true);
      const newStr = h > 0 ? fmtNum(h) : "";
      setHourly(newStr);
      setSavedHourly(newStr);

      // Пересчёт авторасценок по новому значению ЗП в час
      let changed = 0;
      setOpsByProduct((m) => {
        const out: Record<string, OpRow[]> = { ...m };
        for (const pid of Object.keys(m)) {
          let localChanged = false;
          const rows = m[pid].map((o) => {
            if (o.manual) return o;
            const mins = num(o.minutes);
            if (!(mins > 0)) return o;
            const next = h > 0 ? fmtNum(autoRate(mins, h)) : "";
            if (next !== o.rate) {
              localChanged = true;
              return { ...o, rate: next };
            }
            return o;
          });
          if (localChanged) {
            out[pid] = rows;
            changed++;
          }
        }
        if (changed > 0) {
          setDirty((d) => {
            const nd = { ...d };
            for (const pid of Object.keys(out)) {
              if (out[pid] !== m[pid]) nd[pid] = true;
            }
            return nd;
          });
        }
        return out;
      });

      setSettingsMsg(
        changed > 0
          ? `ЗП швеи в час сохранена. Расценки по времени пересчитаны в ${changed} модел. — сохраните изменённые модели (•).`
          : "ЗП швеи в час сохранена."
      );
      router.refresh();
    } finally {
      setSettingsBusy(false);
    }
  }

  async function save(productId: string) {
    setErr(null);
    setMsg(null);
    const rows = (opsByProduct[productId] ?? [])
      .map((o) => {
        const mins = o.minutes.trim() === "" ? null : num(o.minutes);
        return {
          name: o.name.trim(),
          rate: num(o.rate),
          minutes: mins,
          rate_manual: o.manual,
        };
      })
      .filter((o) => o.name !== "" || o.rate > 0 || (o.minutes != null && o.minutes > 0));
    for (const o of rows) {
      if (!o.name) return setErr("У каждой операции должно быть название");
      if (o.rate < 0) return setErr(`Расценка операции «${o.name}» не может быть отрицательной`);
      if (o.minutes != null && o.minutes < 0) return setErr(`Замер времени операции «${o.name}» не может быть отрицательным`);
    }
    setBusy(true);
    try {
      const res = await fetch("/api/products/operations", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product_id: productId, operations: rows }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(body?.error || `Ошибка (${res.status})`);
        return;
      }
      setDirty((d) => ({ ...d, [productId]: false }));
      setMsg(`Сохранено: операций ${rows.length}`);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const sum = currentOps.reduce((s, o) => s + num(o.rate), 0);
  const sumMinutes = currentOps.reduce((s, o) => s + num(o.minutes), 0);
  const hourlyDirty = hourly.trim() !== savedHourly;

  return (
    <div className="space-y-4">
      {/* Настройки — сверху */}
      <div className="rounded-xl border border-border bg-card p-4 shadow-soft">
        <div className="flex items-end gap-3 flex-wrap">
          <div>
            <div className="text-[13px] font-semibold mb-1">Настройки</div>
            <label className="grid gap-1">
              <span className="text-xs text-muted">ЗП швеи в час, ₽/ч</span>
              <input
                className="h-9 w-36 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                inputMode="decimal"
                placeholder="например, 450"
                value={hourly}
                onChange={(e) => {
                  setHourly(e.target.value);
                  setSettingsMsg(null);
                  setSettingsErr(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !settingsBusy) saveHourly();
                }}
              />
            </label>
          </div>
          <button
            type="button"
            disabled={settingsBusy || !hourlyDirty}
            onClick={saveHourly}
            className="h-9 px-4 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50 hover:opacity-90"
          >
            {settingsBusy ? "Сохранение…" : "Сохранить настройку"}
          </button>
          {hourlyDirty ? <span className="text-xs text-amber-700 pb-2">есть несохранённое значение</span> : null}
          {settingsMsg ? <span className="text-sm text-emerald-700 pb-2">{settingsMsg}</span> : null}
        </div>
        <div className="mt-2 text-[12px] text-muted">
          Расценка по замеру считается автоматически: <b>минуты ÷ 60 × ЗП швеи в час</b>. Впишите минуты рядом с
          расценкой — она подставится сама. Если расценку нужно задать иначе, просто измените её руками (строка
          станет «вручную»); кнопка «↺» вернёт расчёт по времени.
        </div>
        {!settingsSaved && !settingsErr ? (
          <div className="mt-2 text-[12px] text-amber-700">
            Таблица настроек производства ещё не создана в базе (нужна миграция 20251223_operation_minutes_wage.sql) —
            ЗП в час можно использовать для расчёта, но сохранение настройки пока недоступно.
          </div>
        ) : null}
        {settingsErr ? <div className="mt-2 text-sm text-danger">{settingsErr}</div> : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-[320px_1fr] items-start">
        {/* Список моделей */}
        <div className="rounded-xl border border-border bg-card p-3 space-y-2 shadow-soft">
          <input
            className="h-9 w-full rounded-lg border border-border bg-background px-2 text-[13px] text-text"
            placeholder="Поиск модели…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="max-h-[65vh] overflow-y-auto divide-y divide-border">
            {shown.map((p) => {
              const cnt = (opsByProduct[p.id] ?? []).length;
              const s = (opsByProduct[p.id] ?? []).reduce((acc, o) => acc + num(o.rate), 0);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => selectProduct(p.id)}
                  className={`w-full text-left px-2 py-2 rounded-lg text-[13px] transition ${
                    p.id === selectedId ? "bg-muted/60 font-semibold text-text" : "hover:bg-muted/40"
                  } ${p.active ? "text-text" : "text-muted"}`}
                >
                  <div className="flex items-center gap-2">
                    <span className="truncate flex-1">{p.display}</span>
                    {dirty[p.id] ? <span className="text-[10px] text-amber-700">•</span> : null}
                    <span className="text-[11px] text-muted shrink-0">
                      {cnt > 0 ? `${cnt} оп. · ${money(s)} ₽` : "нет операций"}
                    </span>
                  </div>
                  {p.base_rate > 0 ? (
                    <div className="text-[11px] text-muted">Базовая расценка модели: {money(p.base_rate)} ₽</div>
                  ) : null}
                </button>
              );
            })}
            {shown.length === 0 && <div className="px-2 py-4 text-sm text-muted">Модели не найдены</div>}
          </div>
        </div>

        {/* Редактор операций выбранной модели */}
        <div className="rounded-xl border border-border bg-card p-4 space-y-3 shadow-soft min-h-[200px]">
          {!current ? (
            <div className="text-sm text-muted">Выберите модель слева, чтобы задать или отредактировать её операции.</div>
          ) : (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="text-[15px] font-semibold">{current.display}</div>
                {current.base_rate > 0 ? (
                  <span className="text-xs text-muted">базовая расценка модели: {money(current.base_rate)} ₽</span>
                ) : null}
                {!available ? (
                  <span className="text-xs text-danger">миграция 20251221_brigade_operations.sql не применена — сохранение недоступно</span>
                ) : null}
              </div>

              <div className="text-[12px] text-muted">
                Эталон для выдачи пачки — базовая расценка модели или ставка пачки (можно задать при выдаче). Сумма операций
                ниже — «справочная»: при выдаче она масштабируется пропорционально к эталону. Если сумма равна эталону,
                расценки совпадают один в один.
              </div>

              <div className="border border-border rounded-lg overflow-x-auto">
                <table className="w-full min-w-[640px] text-[13px]">
                  <thead className="bg-bg">
                    <tr>
                      <th className="px-2 py-1.5 text-left font-semibold w-10">№</th>
                      <th className="px-2 py-1.5 text-left font-semibold">Название операции</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Замер, мин</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Расценка, ₽/изделие</th>
                      <th className="px-2 py-1.5 text-center font-semibold w-24">Расчёт</th>
                      <th className="px-2 py-1.5"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {currentOps.map((o, i) => {
                      const mins = num(o.minutes);
                      const canAuto = !o.manual && mins > 0 && hourlyNum > 0;
                      return (
                        <tr key={o.key} className="border-t border-border">
                          <td className="px-2 py-1.5 text-muted tabular-nums">{i + 1}</td>
                          <td className="px-2 py-1.5">
                            <input
                              className="h-8 w-full rounded-lg border border-border bg-background px-2 text-[13px] text-text"
                              placeholder="Например: стачать плечи"
                              value={o.name}
                              onChange={(e) => updateOp(current.id, o.key, { name: e.target.value })}
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              className="h-8 w-24 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                              inputMode="decimal"
                              placeholder="мин"
                              value={o.minutes}
                              onChange={(e) => changeMinutes(current.id, o, e.target.value)}
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              className="h-8 w-28 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                              inputMode="decimal"
                              placeholder="₽"
                              value={o.rate}
                              onChange={(e) => changeRate(current.id, o, e.target.value)}
                            />
                          </td>
                          <td className="px-2 py-1.5 text-center">
                            {o.manual ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 whitespace-nowrap">
                                вручную
                                {mins > 0 ? (
                                  <button
                                    type="button"
                                    className="text-accent hover:underline"
                                    title="Вернуть расценку по замеру времени"
                                    onClick={() => resetAuto(current.id, o)}
                                  >
                                    ↺
                                  </button>
                                ) : null}
                              </span>
                            ) : canAuto ? (
                              <span className="text-[11px] text-emerald-700 whitespace-nowrap" title="Рассчитано по минутам и ЗП швеи в час">
                                авто
                              </span>
                            ) : (
                              <span className="text-[11px] text-muted whitespace-nowrap" title="Впишите минуты и ЗП швеи в час — расценка посчитается сама">
                                —
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right">
                            <button
                              type="button"
                              className="text-danger text-xs px-1"
                              title="Удалить операцию"
                              onClick={() => removeOp(current.id, o.key)}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {currentOps.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-3 py-3 text-muted">
                          Операций пока нет. Нажмите «+ Операция» и укажите название, замер времени и/или расценку.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {currentOps.length > 0 && (
                    <tfoot>
                      <tr className="border-t border-border bg-bg/50">
                        <td colSpan={2} className="px-3 py-1.5 font-semibold">
                          Сумма операций
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums font-semibold">
                          {sumMinutes > 0 ? `${fmtNum(sumMinutes)} мин` : "—"}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums font-semibold text-accent">{money(sum)} ₽</td>
                        <td colSpan={2}></td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {currentOps.length > 0 && sumMinutes > 0 && hourlyNum > 0 ? (
                <div className="text-[12px] text-muted">
                  Трудозатраты по замеру: {fmtNum(sumMinutes)} мин = {fmtNum(sumMinutes / 60)} ч.· при ЗП {fmtNum(hourlyNum)} ₽/ч это{" "}
                  {money(autoRate(sumMinutes, hourlyNum))} ₽ (в расценках сейчас {money(sum)} ₽).
                </div>
              ) : null}

              <div className="flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={() => addOp(current.id)}
                  className="h-8 px-3 rounded-lg border border-border text-sm hover:bg-muted/50"
                >
                  + Операция
                </button>
                {currentOps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => removeAll(current.id)}
                    className="h-8 px-3 rounded-lg border border-red-200 text-danger text-sm hover:bg-red-50"
                  >
                    Удалить все
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !available}
                  onClick={() => save(current.id)}
                  className="h-8 px-4 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50 hover:opacity-90"
                >
                  {busy ? "Сохранение…" : "Сохранить операции модели"}
                </button>
                {dirty[current.id] ? <span className="text-xs text-amber-700">есть несохранённые изменения</span> : null}
                {msg ? <span className="text-sm text-emerald-700">{msg}</span> : null}
              </div>
              {err ? <div className="text-sm text-danger">{err}</div> : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
