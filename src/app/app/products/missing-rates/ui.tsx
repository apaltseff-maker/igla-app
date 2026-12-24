"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatRUDate } from "@/lib/format";
import type { MissingRateModel } from "@/lib/rates-missing";

function MoveBadges({ m }: { m: MissingRateModel }) {
  const items: { label: string; value: number; cls: string }[] = [
    { label: "Выдано швеям", value: m.assigned, cls: "bg-bg text-text border-border" },
    { label: "В бригадах", value: m.brigade, cls: "bg-bg text-text border-border" },
    { label: "Упаковано", value: m.packed, cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
    { label: "Брак", value: m.defect, cls: "bg-danger/10 text-danger border-danger/30" },
  ].filter((x) => x.value > 0);
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((x) => (
        <span
          key={x.label}
          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] whitespace-nowrap ${x.cls}`}
        >
          {x.label} <b className="tabular-nums">{x.value}</b>
        </span>
      ))}
    </div>
  );
}

export default function MissingRatesClient({ initialModels }: { initialModels: MissingRateModel[] }) {
  const router = useRouter();
  const [models, setModels] = useState<MissingRateModel[]>(initialModels);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [states, setStates] = useState<Record<string, { saving: boolean; error: string | null }>>({});

  async function saveRate(m: MissingRateModel) {
    const raw = (drafts[m.id] ?? "").trim().replace(",", ".");
    const num = Number(raw);
    if (!raw || !Number.isFinite(num) || num <= 0) {
      setStates((p) => ({ ...p, [m.id]: { saving: false, error: "Введите расценку больше 0" } }));
      return;
    }
    setStates((p) => ({ ...p, [m.id]: { saving: true, error: null } }));
    try {
      const res = await fetch("/api/products/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product_id: m.id, base_rate: num }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `Ошибка (status ${res.status})`);
      // Модель с расценкой больше не «без расценки» — убираем из списка
      setModels((prev) => prev.filter((x) => x.id !== m.id));
      router.refresh();
    } catch (e: any) {
      setStates((p) => ({ ...p, [m.id]: { saving: false, error: e?.message ?? String(e) } }));
    }
  }

  if (models.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 px-4 py-3 text-sm">
        <span className="text-lg" aria-hidden>✓</span>
        Такого нет — у всех моделей с движением расценки внесены.
      </div>
    );
  }

  return (
    <div className="border border-border rounded-xl bg-card shadow-soft overflow-x-auto">
      <table className="w-full min-w-[980px] text-[13px]">
        <colgroup>
          <col className="w-[140px]" />
          <col />
          <col className="w-[300px]" />
          <col className="w-[100px]" />
          <col className="w-[200px]" />
          <col className="w-[180px]" />
        </colgroup>
        <thead className="bg-bg/70 text-muted">
          <tr>
            <th className="px-3 py-2 text-left font-medium">Тип</th>
            <th className="px-3 py-2 text-left font-medium">Модель</th>
            <th className="px-3 py-2 text-left font-medium">Движение</th>
            <th className="px-3 py-2 text-left font-medium" title="Последнее движение за последние 2 месяца">Последнее</th>
            <th className="px-3 py-2 text-right font-medium">Расценка, ₽/шт</th>
            <th className="px-3 py-2 text-left font-medium"></th>
          </tr>
        </thead>
        <tbody>
          {models.map((m) => {
            const st = states[m.id] || { saving: false, error: null };
            return (
              <tr key={m.id} className={`border-t border-border align-top ${st.saving ? "opacity-60" : ""}`}>
                <td className="px-3 py-2 text-muted">{m.kind ?? "—"}</td>
                <td className="px-3 py-2">
                  <div className="font-medium">{m.display}</div>
                  <div className="text-[11px] text-muted">
                    пачек с движением: <span className="tabular-nums">{m.bundles}</span>
                    {!m.active && " · модель неактивна"}
                  </div>
                </td>
                <td className="px-3 py-2">
                  <MoveBadges m={m} />
                </td>
                <td className="px-3 py-2 whitespace-nowrap text-muted">{formatRUDate(m.last_activity) || "—"}</td>
                <td className="px-3 py-2">
                  <input
                    className="h-9 w-full rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums focus:border-accent focus:outline-none"
                    inputMode="decimal"
                    value={drafts[m.id] ?? ""}
                    disabled={st.saving}
                    onChange={(e) => setDrafts((p) => ({ ...p, [m.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveRate(m);
                    }}
                  />
                  {st.error && <div className="text-[11px] text-danger mt-1">{st.error}</div>}
                </td>
                <td className="px-3 py-2">
                  <button
                    type="button"
                    disabled={st.saving}
                    onClick={() => saveRate(m)}
                    className="h-9 px-3 rounded-lg bg-primary text-primary-contrast text-[13px] font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                  >
                    {st.saving ? "Сохранение…" : "Сохранить"}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
