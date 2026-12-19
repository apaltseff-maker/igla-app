"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

type ProductLite = {
  id: string;
  display: string;
  base_rate: number | null;
};

function round2(v: number) {
  return Math.round(v * 100) / 100;
}

export function BumpRatesButton({ products }: { products: ProductLite[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [percent, setPercent] = useState("10");
  const [includeBundles, setIncludeBundles] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pct = Number(percent.replace(",", "."));
  const valid = Number.isFinite(pct) && pct !== 0;

  const activeWithRate = useMemo(
    () => products.filter((p) => p.base_rate != null && p.base_rate > 0),
    [products]
  );

  const preview = useMemo(() => {
    if (!valid) return [];
    const m = 1 + pct / 100;
    return activeWithRate.map((p) => ({
      ...p,
      newRate: Math.max(0.01, round2((p.base_rate as number) * m)),
    }));
  }, [activeWithRate, pct, valid]);

  function close() {
    if (saving) return;
    setOpen(false);
    setError(null);
    setResult(null);
  }

  async function apply() {
    if (!valid) {
      setError("Введите процент (например 10 для повышения на 10%)");
      return;
    }
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/products/bump-rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ percent: pct, include_bundle_rates: includeBundles }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error ?? `Ошибка (status ${res.status})`);
      const parts = [`Обновлено моделей: ${j.updated_products ?? 0}`];
      if (includeBundles) parts.push(`пачек с индивидуальной расценкой: ${j.updated_bundles ?? 0}`);
      setResult(parts.join(", "));
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded border border-border px-3 py-2 text-sm hover:bg-muted/50"
      >
        Повысить расценки на %
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-border bg-card p-6 shadow-card max-h-[90vh] overflow-auto">
            <h2 className="text-lg font-semibold mb-1">Массовое изменение расценок</h2>
            <p className="text-sm text-muted-foreground mb-4">
              Изменяет расценки всех активных моделей в справочнике на указанный процент.
              Отрицательное значение — понижение.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-[180px_1fr] gap-3 items-end mb-4">
              <label className="grid gap-1 min-w-0">
                <span className="text-sm">Процент изменения</span>
                <input
                  className="w-full min-w-0 border rounded px-3 py-2 text-right tabular-nums"
                  inputMode="decimal"
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                  autoFocus
                />
              </label>
              <div className="text-sm text-muted-foreground pb-2">
                {valid ? (
                  pct > 0 ? `Повышение на ${pct}%` : `Понижение на ${Math.abs(pct)}%`
                ) : (
                  "Введите число, например 10 или -5"
                )}
              </div>
            </div>

            <label className="flex items-start gap-2 mb-4 text-sm">
              <input
                type="checkbox"
                checked={includeBundles}
                onChange={(e) => setIncludeBundles(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Также изменить индивидуальные расценки пачек (если для пачки была вручную задана своя расценка)
              </span>
            </label>

            {valid && (
              <div className="border rounded-lg overflow-auto max-h-[320px] mb-4">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className="text-left p-2">Модель</th>
                      <th className="text-right p-2">Было</th>
                      <th className="text-right p-2">Станет</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((p) => (
                      <tr key={p.id} className="border-t">
                        <td className="p-2">{p.display}</td>
                        <td className="p-2 text-right tabular-nums text-muted-foreground">
                          {Number(p.base_rate).toFixed(2)}
                        </td>
                        <td className="p-2 text-right tabular-nums font-medium">
                          {p.newRate.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                    {preview.length === 0 && (
                      <tr>
                        <td className="p-3 text-muted-foreground" colSpan={3}>
                          Нет активных моделей с расценкой.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {error && (
              <div className="text-sm text-red-600 mb-3">{error}</div>
            )}
            {result && (
              <div className="text-sm text-green-700 mb-3">✓ {result}</div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                disabled={saving}
                className="h-9 px-4 rounded-md border border-border text-sm hover:bg-muted/50 disabled:opacity-50"
              >
                Закрыть
              </button>
              <button
                type="button"
                onClick={apply}
                disabled={saving || !valid || preview.length === 0}
                className="h-9 px-4 rounded-md bg-black text-white text-sm hover:bg-black/80 disabled:opacity-50"
              >
                {saving ? "Применяю…" : `Применить ${valid ? (pct > 0 ? "+" : "") + pct + "%" : ""}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
