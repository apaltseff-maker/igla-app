"use client";

import { useMemo, useState } from "react";

type Product = {
  id: string;
  display: string;
  kind: string;
  base_rate: number | null;
  active: boolean;
  created_at: string;
};

type RowState = {
  saving: boolean;
  saved: boolean;
  error: string | null;
};

type FieldValues = {
  display: string;
  base_rate: string;
};

type FilterMode = "all" | "active" | "inactive" | "no_rate";

export function ProductsTableClient({ products: initialProducts }: { products: Product[] }) {
  const [products, setProducts] = useState<Product[]>(initialProducts);
  const [rowStates, setRowStates] = useState<Record<string, RowState>>({});
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");
  const [fieldValues, setFieldValues] = useState<Record<string, FieldValues>>(() => {
    const initial: Record<string, FieldValues> = {};
    initialProducts.forEach((p) => {
      initial[p.id] = {
        display: p.display,
        base_rate: p.base_rate?.toString() ?? "",
      };
    });
    return initial;
  });

  const counts = useMemo(
    () => ({
      all: products.length,
      active: products.filter((p) => p.active).length,
      inactive: products.filter((p) => !p.active).length,
      no_rate: products.filter((p) => !(Number(p.base_rate ?? 0) > 0)).length,
    }),
    [products]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/ё/g, "е");
    return products.filter((p) => {
      if (filter === "active" && !p.active) return false;
      if (filter === "inactive" && p.active) return false;
      if (filter === "no_rate" && Number(p.base_rate ?? 0) > 0) return false;
      if (!q) return true;
      const name = String(p.display ?? "").toLowerCase().replace(/ё/g, "е");
      const kind = String(p.kind ?? "").toLowerCase().replace(/ё/g, "е");
      // ищем по названию модели (и по типу — удобно, не мешает)
      return name.includes(q) || kind.includes(q);
    });
  }, [products, query, filter]);

  async function updateProduct(productId: string, field: "display" | "base_rate", value: string | number) {
    // Validate and prepare value for API
    let apiValue: string | number | null;

    if (field === "display") {
      const trimmed = String(value).trim();
      if (!trimmed) {
        setRowStates((prev) => ({
          ...prev,
          [productId]: { saving: false, saved: false, error: "Название не может быть пустым" },
        }));
        return;
      }
      apiValue = trimmed;
    } else if (field === "base_rate") {
      const num = typeof value === "string" ? Number(value.replace(",", ".")) : value;
      if (!Number.isFinite(num) || num < 0) {
        setRowStates((prev) => ({
          ...prev,
          [productId]: { saving: false, saved: false, error: "Расценка должна быть >= 0" },
        }));
        return;
      }
      apiValue = num === 0 ? null : num;
    } else {
      apiValue = value;
    }

    // Set saving state
    setRowStates((prev) => ({
      ...prev,
      [productId]: { saving: true, saved: false, error: null },
    }));

    try {
      const res = await fetch("/api/products/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product_id: productId,
          [field]: apiValue,
        }),
      });

      const body = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(body?.error || `Ошибка (status ${res.status})`);
      }

      // Update local state
      const updatedProduct = products.find((p) => p.id === productId);
      if (updatedProduct) {
        setProducts((prev) =>
          prev.map((p) => (p.id === productId ? { ...p, [field]: apiValue } : p))
        );
        // Update field values
        setFieldValues((prev) => ({
          ...prev,
          [productId]: {
            ...prev[productId],
            [field]: field === "base_rate" ? (apiValue === null ? "" : String(apiValue)) : String(apiValue),
          },
        }));
      }

      // Show saved state
      setRowStates((prev) => ({
        ...prev,
        [productId]: { saving: false, saved: true, error: null },
      }));

      // Clear saved state after 2 seconds
      setTimeout(() => {
        setRowStates((prev) => {
          const next = { ...prev };
          if (next[productId]?.saved) {
            next[productId] = { saving: false, saved: false, error: null };
          }
          return next;
        });
      }, 2000);
    } catch (err) {
      setRowStates((prev) => ({
        ...prev,
        [productId]: {
          saving: false,
          saved: false,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  }

  const filterTabs: { key: FilterMode; label: string; count: number }[] = [
    { key: "all", label: "Все", count: counts.all },
    { key: "active", label: "Активные", count: counts.active },
    { key: "inactive", label: "Неактивные", count: counts.inactive },
    { key: "no_rate", label: "Без расценки", count: counts.no_rate },
  ];

  return (
    <div className="space-y-3">
      {/* Поиск и фильтры */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[220px] max-w-[420px]">
          <input
            className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-8 text-[13px] focus:border-accent focus:outline-none"
            placeholder="Поиск по названию модели…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Поиск по названию модели"
          />
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-sm" aria-hidden>
            🔍
          </span>
          {query && (
            <button
              type="button"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-text text-sm"
              onClick={() => setQuery("")}
              aria-label="Очистить поиск"
            >
              ×
            </button>
          )}
        </div>
        <div className="flex items-center gap-1 flex-wrap">
          {filterTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setFilter(t.key)}
              className={`h-9 px-3 rounded-lg border text-[13px] whitespace-nowrap transition-colors ${
                filter === t.key
                  ? "border-primary bg-primary text-primary-contrast font-medium"
                  : "border-border bg-card hover:bg-bg"
              }`}
            >
              {t.label} <span className="tabular-nums opacity-70">{t.count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto border border-border rounded-xl bg-card shadow-soft">
        <table className="min-w-[920px] w-full text-[13px]">
          <colgroup>
            <col className="w-[140px]" />
            <col />
            <col className="w-[140px]" />
            <col className="w-[110px]" />
            <col className="w-[170px]" />
          </colgroup>
          <thead className="bg-bg/70 text-muted">
            <tr>
              <th className="text-left px-3 py-2 font-medium">Тип</th>
              <th className="text-left px-3 py-2 font-medium">Модель</th>
              <th className="text-right px-3 py-2 font-medium">Расценка, ₽/шт</th>
              <th className="text-left px-3 py-2 font-medium">Активно</th>
              <th className="text-left px-3 py-2 font-medium">Действия</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((p) => {
              const state = rowStates[p.id] || { saving: false, saved: false, error: null };
              const values = fieldValues[p.id] || { display: p.display, base_rate: p.base_rate?.toString() ?? "" };
              const noRate = !(Number(p.base_rate ?? 0) > 0);

              return (
                <tr
                  key={p.id}
                  className={`border-t border-border align-top hover:bg-bg/50 ${state.saving ? "opacity-60" : ""} ${
                    state.saved ? "bg-emerald-50/60" : ""
                  }`}
                >
                  <td className="px-3 py-2 text-muted">{p.kind ?? ""}</td>

                  {/* Inline editable display */}
                  <td className="px-3 py-2">
                    <input
                      className={`w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 hover:border-border focus:border-accent focus:bg-card focus:outline-none ${
                        p.active ? "" : "text-muted line-through"
                      }`}
                      value={values.display}
                      aria-label="Название модели"
                      onChange={(e) => {
                        setFieldValues((prev) => ({
                          ...prev,
                          [p.id]: { ...prev[p.id], display: e.target.value },
                        }));
                      }}
                      onBlur={(e) => {
                        if (e.target.value !== p.display) {
                          updateProduct(p.id, "display", e.target.value);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.currentTarget.blur();
                        }
                        if (e.key === "Escape") {
                          setFieldValues((prev) => ({
                            ...prev,
                            [p.id]: { ...prev[p.id], display: p.display },
                          }));
                          e.currentTarget.blur();
                        }
                      }}
                      disabled={state.saving}
                    />
                  </td>

                  {/* Inline editable base_rate */}
                  <td className="px-3 py-2">
                    <input
                      className={`w-full rounded-md border px-1.5 py-1 text-right tabular-nums focus:border-accent focus:bg-card focus:outline-none ${
                        noRate ? "border-amber-400 bg-amber-50" : "border-transparent bg-transparent hover:border-border"
                      }`}
                      type="text"
                      inputMode="decimal"
                      aria-label="Расценка"
                      value={values.base_rate}
                      onChange={(e) => {
                        setFieldValues((prev) => ({
                          ...prev,
                          [p.id]: { ...prev[p.id], base_rate: e.target.value },
                        }));
                      }}
                      onBlur={(e) => {
                        const newValue = e.target.value.trim();
                        const oldValue = p.base_rate?.toString() ?? "";
                        if (newValue !== oldValue) {
                          updateProduct(p.id, "base_rate", newValue);
                        } else {
                          setFieldValues((prev) => ({
                            ...prev,
                            [p.id]: { ...prev[p.id], base_rate: oldValue },
                          }));
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.currentTarget.blur();
                        }
                        if (e.key === "Escape") {
                          const oldValue = p.base_rate?.toString() ?? "";
                          setFieldValues((prev) => ({
                            ...prev,
                            [p.id]: { ...prev[p.id], base_rate: oldValue },
                          }));
                          e.currentTarget.blur();
                        }
                      }}
                      disabled={state.saving}
                      placeholder="нет"
                    />
                  </td>

                  <td className="px-3 py-2">
                    <span
                      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] ${
                        p.active
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-border bg-bg text-muted"
                      }`}
                    >
                      {p.active ? "Да" : "Нет"}
                    </span>
                  </td>

                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      {state.saving && <span className="text-xs text-muted">Сохранение…</span>}
                      {state.saved && <span className="text-xs text-emerald-700">✓ Сохранено</span>}
                      {state.error && (
                        <span className="text-xs text-danger" title={state.error}>
                          ⚠ {state.error}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}

            {visible.length === 0 && (
              <tr>
                <td className="px-3 py-6 text-muted" colSpan={5}>
                  {products.length === 0
                    ? "Пока пусто — добавьте первую модель выше."
                    : "Ничего не найдено — измените запрос или фильтр."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {visible.length !== products.length && (
        <div className="text-[12px] text-muted">
          Показано <span className="tabular-nums">{visible.length}</span> из <span className="tabular-nums">{products.length}</span>
        </div>
      )}
    </div>
  );
}
