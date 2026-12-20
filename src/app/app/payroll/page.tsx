import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getAuthUser } from "@/lib/auth";
import { formatRUDate } from "@/lib/format";
import { fetchBrigadeChargesSummary, getOrgId } from "@/lib/brigades-server";

function toISODate(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function money(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const revalidate = 30;

export default async function PayrollPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const sp = await searchParams;

  const today = new Date();
  const defaultFrom = new Date(today.getFullYear(), today.getMonth(), 1);
  const defaultTo = today;

  const from = sp.from ?? toISODate(defaultFrom);
  const to = sp.to ?? toISODate(defaultTo);

  const supabase = await createClient();
  const user = await getAuthUser();
  if (!user) redirect("/login");

  // ЗП за период и org_id (профиль) — параллельно; бригадные начисления — следом, зная org_id
  const [{ data, error }, orgId] = await Promise.all([
    supabase.rpc("payroll_summary", {
      p_from: from,
      p_to: to,
    }),
    getOrgId(supabase),
  ]);

  const brig = orgId
    ? await fetchBrigadeChargesSummary(supabase, orgId, from, to).catch(() => ({
        bySewer: new Map<string, { qty: number; amount: number }>(),
      }))
    : { bySewer: new Map<string, { qty: number; amount: number }>() };

  type Row = {
    id: string;
    label: string;
    qty: number;
    amount: number;
    brigadeQty: number;
    brigadeAmount: number;
  };
  const rows = new Map<string, Row>();
  for (const r of (data ?? []) as any[]) {
    const id = String(r.sewer_employee_id);
    rows.set(id, {
      id,
      label: `${r.sewer_code} — ${r.sewer_full_name}`,
      qty: Number(r.qty_closed ?? 0),
      amount: Number(r.amount ?? 0),
      brigadeQty: 0,
      brigadeAmount: 0,
    });
  }
  for (const [id, v] of brig.bySewer.entries()) {
    if (v.amount === 0 && v.qty === 0) continue;
    const cur = rows.get(id);
    if (cur) {
      cur.brigadeQty = v.qty;
      cur.brigadeAmount = v.amount;
    } else {
      rows.set(id, {
        id,
        label: `Швея ${id.slice(0, 8)}…`,
        qty: 0,
        amount: 0,
        brigadeQty: v.qty,
        brigadeAmount: v.amount,
      });
    }
  }
  const list = [...rows.values()].sort((a, b) => b.amount + b.brigadeAmount - (a.amount + a.brigadeAmount));
  const totalAll = list.reduce((s, r) => s + r.amount + r.brigadeAmount, 0);

  return (
    <main className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Зарплата швей</h1>
          <div className="text-sm text-gray-600">Период: {formatRUDate(from)} — {formatRUDate(to)}</div>
        </div>
        <Link className="text-accent hover:underline text-sm" href="/app/sewers">Профили швей →</Link>
      </div>

      <form className="flex gap-2 items-end flex-wrap" action="/app/payroll" method="GET">
        <label className="grid gap-1 text-sm">
          <span>С</span>
          <input className="h-10 rounded-xl border border-border bg-card px-3 text-sm" type="date" name="from" defaultValue={from} />
        </label>
        <label className="grid gap-1 text-sm">
          <span>По</span>
          <input className="h-10 rounded-xl border border-border bg-card px-3 text-sm" type="date" name="to" defaultValue={to} />
        </label>
        <button className="h-10 rounded-xl bg-primary text-primary-contrast px-4 text-sm font-medium" type="submit">
          Показать
        </button>
      </form>

      {error && <div className="text-sm text-danger">{error.message}</div>}

      <div className="border border-border rounded-xl overflow-x-auto">
        <table className="w-full min-w-[760px] text-[13px]">
          <colgroup>
            <col />                        {/* Швея (резиновая) */}
            <col className="w-[100px]" />  {/* Закрыто */}
            <col className="w-[120px]" />  {/* Сумма */}
            <col className="w-[120px]" />  {/* Бригады */}
            <col className="w-[120px]" />  {/* Итого */}
            <col className="w-[100px]" />  {/* Открыть */}
          </colgroup>
          <thead className="bg-bg">
            <tr>
              <th className="px-3 py-2 text-left font-semibold">Швея</th>
              <th className="px-3 py-2 text-right font-semibold">Закрыто (шт)</th>
              <th className="px-3 py-2 text-right font-semibold">Индивидуально</th>
              <th className="px-3 py-2 text-right font-semibold">Бригады</th>
              <th className="px-3 py-2 text-right font-semibold">Итого</th>
              <th className="px-3 py-2 text-left font-semibold"></th>
            </tr>
          </thead>
          <tbody className="bg-card">
            {list.map((r) => (
              <tr key={r.id} className="border-t border-border hover:bg-bg/50">
                <td className="px-3 py-2">
                  <Link href={`/app/payroll/${r.id}`} className="text-accent hover:underline">
                    {r.label}
                  </Link>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{r.qty}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(r.amount)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {r.brigadeAmount !== 0 ? (
                    <span title={`${r.brigadeQty} шт (с учётом брака не оплачивается)`}>{money(r.brigadeAmount)}</span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold">{money(r.amount + r.brigadeAmount)}</td>
                <td className="px-3 py-2">
                  <Link className="text-accent hover:underline text-xs" href={`/app/payroll/${r.id}?from=${from}&to=${to}`}>
                    Детализация
                  </Link>
                </td>
              </tr>
            ))}
            {list.length === 0 && (
              <tr>
                <td className="px-3 py-3 text-muted" colSpan={6}>Нет данных за период</td>
              </tr>
            )}
          </tbody>
          {list.length > 0 && (
            <tfoot className="bg-bg border-t border-border">
              <tr>
                <td className="px-3 py-2 font-semibold" colSpan={4}>Итого</td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold text-accent">{money(totalAll)}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="text-xs text-muted">
        «Индивидуально» — обычный пошив (упаковка), «Бригады» — начисления пооперационного пошива за дату закрытия пачки.
      </div>
    </main>
  );
}
