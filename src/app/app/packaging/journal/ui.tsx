"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

type Row = {
  event_id: string;
  ts: string;
  packed_qty: number;
  defect_qty: number;
  rate_override: number | null;

  bundle_no: string;
  color: string;

  cut_id: string;
  product_id: string;
  product_display: string;
  product_base_rate: number | null;

  sewer_employee_id: string | null;
  sewer_code: string | null;
  sewer_name: string | null;
};

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10);
}

export type ProductOption = { id: string; display: string };
export type SewerOption = { id: string; code: string; full_name: string };

/** Поиск модели при вводе: вхождение последнего слова запроса (в любом регистре). */
function matchModels(list: ProductOption[], raw: string): ProductOption[] {
  const q = raw.trim().toLowerCase();
  if (!q) return list;
  const words = q.split(/\s+/).filter(Boolean);
  const last = words[words.length - 1];
  const includesAll = (display: string, parts: string[]) => {
    const d = display.toLowerCase();
    return parts.every((p) => d.includes(p));
  };
  const starts = list.filter((m) => m.display.toLowerCase().startsWith(last) && includesAll(m.display, words));
  const mid = list.filter(
    (m) => !m.display.toLowerCase().startsWith(last) && includesAll(m.display, words)
  );
  return [...starts, ...mid];
}

export default function PackagingJournalClient({
  products = [],
  sewers = [],
}: {
  products?: ProductOption[];
  sewers?: SewerOption[];
}) {
  const router = useRouter();

  const [dateFrom, setDateFrom] = useState(() => isoDate(new Date(Date.now() - 7 * 864e5)));
  const [dateTo, setDateTo] = useState(() => isoDate(new Date(Date.now() + 1 * 864e5)));
  const [productId, setProductId] = useState("");
  const [productText, setProductText] = useState("");
  const [productOpen, setProductOpen] = useState(false);
  const [productActive, setProductActive] = useState(0);
  const productBoxRef = useRef<HTMLDivElement>(null);
  const [bundleNo, setBundleNo] = useState("");
  const [sewerEmployeeId, setSewerEmployeeId] = useState("");

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Список моделей из справочника + те модели, что встретились в загруженных строках
  // (на случай, если модель неактивна или её нет в справочнике).
  const modelOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of products) map.set(p.id, p.display);
    for (const r of rows) {
      if (r.product_id && r.product_display && !map.has(r.product_id)) {
        map.set(r.product_id, r.product_display);
      }
    }
    return [...map.entries()]
      .map(([id, display]) => ({ id, display }))
      .sort((a, b) => a.display.localeCompare(b.display, "ru"));
  }, [products, rows]);

  // Что показываем в выпадающем списке: если выбранная модель уже в поле — весь список,
  // иначе — только подходящие под введённый текст.
  const selectedModel = useMemo(
    () => modelOptions.find((m) => m.id === productId) ?? null,
    [modelOptions, productId]
  );
  const productList = useMemo(() => {
    const text = productText.trim();
    if (!text || (selectedModel && selectedModel.display === productText)) return modelOptions;
    return matchModels(modelOptions, text);
  }, [modelOptions, productText, selectedModel]);

  // Защита от устаревшего ответа, если пользователь быстро меняет фильтры
  const reqSeqRef = useRef(0);

  const query = useMemo(() => {
    const sp = new URLSearchParams();
    if (dateFrom) sp.set("date_from", dateFrom);
    if (dateTo) sp.set("date_to", dateTo);
    if (productId) sp.set("product_id", productId);
    if (bundleNo.trim()) sp.set("bundle_no", bundleNo.trim());
    if (sewerEmployeeId) sp.set("sewer_employee_id", sewerEmployeeId);
    sp.set("limit", "200");
    return sp.toString();
  }, [dateFrom, dateTo, productId, bundleNo, sewerEmployeeId]);

  async function load() {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch(`/api/packaging/journal?${query}`, { cache: "no-store" });
      const j = await res.json();
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) throw new Error(j?.error ?? "Не удалось загрузить журнал");
      setRows(j.rows ?? []);
    } catch (e: any) {
      if (seq !== reqSeqRef.current) return;
      setErr(e?.message ?? "Ошибка");
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  // Закрытие списка моделей по клику вне поля
  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (productBoxRef.current && !productBoxRef.current.contains(e.target as Node)) {
        setProductOpen(false);
      }
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  function pickProduct(m: ProductOption | null) {
    setProductId(m?.id ?? "");
    setProductText(m?.display ?? "");
    setProductOpen(false);
    setProductActive(0);
  }

  function onProductKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setProductOpen(true);
      setProductActive((i) => Math.min(productList.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setProductActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const m = productList[Math.min(productActive, productList.length - 1)];
      if (m) pickProduct(m);
    } else if (e.key === "Escape") {
      setProductOpen(false);
      setProductText(selectedModel?.display ?? "");
    }
  }

  async function deleteEvent(eventId: string) {
    if (!confirm("Удалить запись упаковки? Она исчезнет из факта и из расчёта ЗП.")) return;
    const res = await fetch("/api/packaging/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_id: eventId }),
    });
    const j = await res.json();
    if (!res.ok) {
      alert(j?.error ?? "Ошибка удаления");
      return;
    }
    await load();
    router.refresh();
  }

  async function updateQty(eventId: string, packed_qty: number, defect_qty: number) {
    const res = await fetch("/api/packaging/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_id: eventId, packed_qty, defect_qty }),
    });
    const j = await res.json();
    if (!res.ok) {
      alert(j?.error ?? "Ошибка сохранения");
      return;
    }
    setRows((prev) =>
      prev.map((r) =>
        r.event_id === eventId ? { ...r, packed_qty, defect_qty } : r
      )
    );
    router.refresh();
  }

  return (
    <div className="rounded-lg border border-border p-4">
      <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
        <label className="text-[12px]">
          <div className="text-muted-foreground mb-1">С</div>
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
            className="h-9 w-full rounded-md border border-border px-2 text-[13px]" />
        </label>
        <label className="text-[12px]">
          <div className="text-muted-foreground mb-1">По</div>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
            className="h-9 w-full rounded-md border border-border px-2 text-[13px]" />
        </label>
        <div className="text-[12px]" ref={productBoxRef}>
          <div className="text-muted-foreground mb-1">Модель</div>
          <div className="relative">
            <input
              value={productText}
              onChange={(e) => {
                const v = e.target.value;
                setProductText(v);
                setProductOpen(true);
                setProductActive(0);
                // стёрли текст или расходится с выбранной — сбрасываем фильтр по модели
                if (!v.trim() || (selectedModel && v !== selectedModel.display)) setProductId("");
              }}
              onFocus={() => setProductOpen(true)}
              onKeyDown={onProductKeyDown}
              placeholder="Начните вводить название"
              autoComplete="off"
              className="h-9 w-full rounded-md border border-border px-2 pr-7 text-[13px] bg-background"
            />
            {productText ? (
              <button
                type="button"
                aria-label="Сбросить модель"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickProduct(null)}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-6 w-6 rounded hover:bg-muted/50 text-muted-foreground text-[14px] leading-none"
              >
                ×
              </button>
            ) : null}
            {productOpen ? (
              <div className="absolute left-0 right-0 top-full mt-1 bg-card border border-border rounded-xl shadow-card z-20 max-h-56 overflow-auto">
                {productList.length === 0 ? (
                  <div className="px-3 py-2 text-[12px] text-muted-foreground">
                    Модель не найдена
                  </div>
                ) : (
                  productList.map((m, i) => (
                    <button
                      key={m.id}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setProductActive(i)}
                      onClick={() => pickProduct(m)}
                      className={`w-full text-left px-3 py-1.5 text-[13px] transition ${
                        i === productActive ? "bg-accent/10 text-accent" : "hover:bg-muted/50"
                      } ${m.id === productId ? "font-semibold" : ""}`}
                    >
                      {m.display}
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
        </div>
        <label className="text-[12px]">
          <div className="text-muted-foreground mb-1">Пачка (bundle_no)</div>
          <input value={bundleNo} onChange={(e) => setBundleNo(e.target.value)}
            placeholder="например 12345"
            className="h-9 w-full rounded-md border border-border px-2 text-[13px]" />
        </label>
        <label className="text-[12px]">
          <div className="text-muted-foreground mb-1">Швея</div>
          <select
            value={sewerEmployeeId}
            onChange={(e) => setSewerEmployeeId(e.target.value)}
            className="h-9 w-full rounded-md border border-border px-2 text-[13px] bg-background"
          >
            <option value="">Все швеи</option>
            {sewers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code ? `${s.code} — ` : ""}{s.full_name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {err ? <div className="mt-3 text-[12px] text-red-600">{err}</div> : null}

      <div className="mt-3 overflow-x-auto">
        <table className="min-w-full text-[12px]">
          <thead className="text-muted-foreground">
            <tr className="border-b border-border">
              <th className="text-left py-2 pr-3">Время</th>
              <th className="text-left py-2 pr-3">Пачка</th>
              <th className="text-left py-2 pr-3">Модель</th>
              <th className="text-left py-2 pr-3">Цвет</th>
              <th className="text-left py-2 pr-3">Швея</th>
              <th className="text-right py-2 pr-3">Упак.</th>
              <th className="text-right py-2 pr-3">Брак</th>
              <th className="text-right py-2 pr-3">Ставка</th>
              <th className="text-right py-2 pr-3">Сумма</th>
              <th className="text-right py-2">Действия</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={10} className="py-4 text-muted-foreground">Загрузка…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={10} className="py-4 text-muted-foreground">Нет записей</td></tr>
            ) : (
              rows.map((r) => {
                const rate = r.rate_override ?? r.product_base_rate ?? 0;
                const amount = (r.packed_qty ?? 0) * Number(rate || 0);
                const packed = r.packed_qty ?? 0;
                const defect = r.defect_qty ?? 0;
                return (
                  <tr key={r.event_id} className="border-b border-border hover:bg-muted/30">
                    <td className="py-2 pr-3 whitespace-nowrap">{new Date(r.ts).toLocaleString()}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {r.cut_id ? (
                        <Link
                          href={`/app/cuts/${r.cut_id}?bundle_no=${encodeURIComponent(r.bundle_no ?? "")}`}
                          className="text-accent hover:underline"
                          title="Открыть карту кроя"
                        >
                          {r.bundle_no}
                        </Link>
                      ) : (
                        r.bundle_no
                      )}
                    </td>
                    <td className="py-2 pr-3">{r.product_display}</td>
                    <td className="py-2 pr-3">{r.color}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {r.sewer_employee_id ? (
                        <Link
                          href={`/app/payroll/${r.sewer_employee_id}`}
                          className="text-accent hover:underline"
                          title="Открыть профиль швеи"
                        >
                          {r.sewer_name ? `${r.sewer_name}${r.sewer_code ? ` (${r.sewer_code})` : ""}` : r.sewer_code ?? "Профиль"}
                        </Link>
                      ) : r.sewer_name ? (
                        `${r.sewer_name}${r.sewer_code ? ` (${r.sewer_code})` : ""}`
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={packed}
                        className="w-14 h-7 text-right rounded border border-border px-1 text-[12px] bg-background"
                        onChange={(e) => {
                          const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
                          setRows((prev) =>
                            prev.map((row) =>
                              row.event_id === r.event_id ? { ...row, packed_qty: v } : row
                            )
                          );
                        }}
                        onBlur={() => updateQty(r.event_id, packed, defect)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                        }}
                      />
                    </td>
                    <td className="py-2 pr-3 text-right">
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={defect}
                        className="w-14 h-7 text-right rounded border border-border px-1 text-[12px] bg-background"
                        onChange={(e) => {
                          const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
                          setRows((prev) =>
                            prev.map((row) =>
                              row.event_id === r.event_id ? { ...row, defect_qty: v } : row
                            )
                          );
                        }}
                        onBlur={() => updateQty(r.event_id, packed, defect)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                        }}
                      />
                    </td>
                    <td className="py-2 pr-3 text-right">{rate ? String(rate) : "—"}</td>
                    <td className="py-2 pr-3 text-right">{amount ? amount.toFixed(0) : "0"}</td>
                    <td className="py-2 text-right">
                      <button
                        onClick={() => deleteEvent(r.event_id)}
                        className="h-7 px-2 rounded-md border border-border text-[12px] hover:bg-muted/50"
                      >
                        Удалить
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-2 text-[11px] text-muted-foreground">
        Удаление убирает запись из факта и из расчёта ЗП. Клик по номеру пачки открывает карту кроя, клик по швее — её профиль.
      </div>
    </div>
  );
}
