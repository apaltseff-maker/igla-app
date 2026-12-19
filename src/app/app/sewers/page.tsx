import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { formatRUDate } from "@/lib/format";
import { fetchBrigadeChargesSummary } from "@/lib/brigades-server";

export const dynamic = "force-dynamic";

function money(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function num(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU");
}

export default async function SewersListPage() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  if (!profile?.org_id) redirect("/app");
  const orgId = profile.org_id as string;

  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, "0");
  const d = String(today.getDate()).padStart(2, "0");
  const monthStart = `${y}-${m}-01`;
  const todayIso = `${y}-${m}-${d}`;

  const [{ data: sewersRaw }, payAll, payMonth, brigAll, brigMonth] = await Promise.all([
    supabase
      .from("employees")
      .select("id, code, full_name, active")
      .eq("org_id", orgId)
      .eq("role", "sewer"),
    supabase.rpc("payroll_summary", { p_from: "2000-01-01", p_to: todayIso }),
    supabase.rpc("payroll_summary", { p_from: monthStart, p_to: todayIso }),
    fetchBrigadeChargesSummary(supabase, orgId, "2000-01-01", todayIso).catch(() => ({ bySewer: new Map<string, { qty: number; amount: number }>() })),
    fetchBrigadeChargesSummary(supabase, orgId, monthStart, todayIso).catch(() => ({ bySewer: new Map<string, { qty: number; amount: number }>() })),
  ]);

  const allMap = new Map<string, { qty: number; amount: number }>();
  for (const r of (payAll.data ?? []) as any[]) {
    allMap.set(String(r.sewer_employee_id), { qty: Number(r.qty_closed ?? 0), amount: Number(r.amount ?? 0) });
  }
  const monthMap = new Map<string, { qty: number; amount: number }>();
  for (const r of (payMonth.data ?? []) as any[]) {
    monthMap.set(String(r.sewer_employee_id), { qty: Number(r.qty_closed ?? 0), amount: Number(r.amount ?? 0) });
  }

  const sewers = ((sewersRaw ?? []) as any[])
    .map((s) => {
      const id = String(s.id);
      const a = allMap.get(id) ?? { qty: 0, amount: 0 };
      const mm = monthMap.get(id) ?? { qty: 0, amount: 0 };
      const ba = brigAll.bySewer.get(id) ?? { qty: 0, amount: 0 };
      const bm = brigMonth.bySewer.get(id) ?? { qty: 0, amount: 0 };
      return {
        id,
        code: String(s.code ?? ""),
        full_name: String(s.full_name ?? ""),
        active: s.active !== false,
        all: { qty: a.qty + ba.qty, amount: a.amount + ba.amount },
        month: { qty: mm.qty + bm.qty, amount: mm.amount + bm.amount },
      };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || b.month.amount - a.month.amount || a.code.localeCompare(b.code, "ru", { numeric: true }));

  return (
    <main className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Швеи</h1>
          <div className="text-sm text-muted">Нажмите на швею, чтобы открыть её профиль и статистику</div>
        </div>
        <Link className="text-accent hover:underline text-sm" href="/app/payroll">ЗП швей за период →</Link>
      </div>

      <div className="border border-border rounded-xl overflow-x-auto">
        <table className="w-full min-w-[760px] text-[13px]">
          <colgroup>
            <col className="w-[70px]" />
            <col />
            <col className="w-[120px]" />
            <col className="w-[90px]" />
            <col className="w-[120px]" />
            <col className="w-[90px]" />
            <col className="w-[120px]" />
          </colgroup>
          <thead className="bg-bg">
            <tr>
              <th className="px-3 py-2 text-left font-semibold">Код</th>
              <th className="px-3 py-2 text-left font-semibold">Швея</th>
              <th className="px-3 py-2 text-right font-semibold">ЗП за месяц</th>
              <th className="px-3 py-2 text-right font-semibold">Закрыто (мес.)</th>
              <th className="px-3 py-2 text-right font-semibold">ЗП за всё время</th>
              <th className="px-3 py-2 text-right font-semibold">Закрыто (всего)</th>
              <th className="px-3 py-2 text-left font-semibold"></th>
            </tr>
          </thead>
          <tbody className="bg-card">
            {sewers.map((s) => (
              <tr key={s.id} className={`border-t border-border hover:bg-bg/50 ${s.active ? "" : "text-muted"}`}>
                <td className="px-3 py-2 font-semibold tabular-nums">{s.code || "—"}</td>
                <td className="px-3 py-2">
                  <Link href={`/app/payroll/${s.id}`} className="text-accent hover:underline">
                    {s.full_name || "—"}
                  </Link>
                  {!s.active && <span className="ml-2 text-[11px] text-muted">не активна</span>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold">{money(s.month.amount)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{num(s.month.qty)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(s.all.amount)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{num(s.all.qty)}</td>
                <td className="px-3 py-2">
                  <Link href={`/app/payroll/${s.id}`} className="text-accent hover:underline text-xs">
                    Профиль →
                  </Link>
                </td>
              </tr>
            ))}
            {sewers.length === 0 && (
              <tr>
                <td className="px-3 py-3 text-muted" colSpan={7}>Швеи не найдены</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="text-xs text-muted">Показатели «за месяц» — с {formatRUDate(monthStart)} по {formatRUDate(todayIso)}. В суммы включены и бригадные начисления (пооперационный пошив).</div>
    </main>
  );
}
