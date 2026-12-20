import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getAuthUser, getSessionOrgId } from "@/lib/auth";
import { chunk, mapLimit } from "@/lib/async";
import { KpiCard } from "./_components/kpi-card";
import { StaleCutsTable } from "./_components/stale-cuts-table";
import { fetchCutsWithStats } from "@/lib/cuts-stats";
import { formatRUDate } from "@/lib/format";

function daysAgoISO(days: number) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

function isoDate(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function money(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function num(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU");
}

export const revalidate = 30;

type SewerRow = {
  sewer_employee_id: string;
  sewer_code: string | null;
  sewer_full_name: string | null;
  qty_closed: number | string;
  amount: number | string;
};

export default async function AppHomePage() {
  const supabase = await createClient();

  const user = await getAuthUser();
  if (!user) redirect("/login");

  // org_id из профиля (кэшируется на время рендера)
  const orgId = await getSessionOrgId();

  if (!orgId) {
    return (
      <main className="p-6">
        <div className="text-red-600">
          У вас нет организации. Обратитесь к администратору.
        </div>
      </main>
    );
  }
  const now = new Date();
  const today = isoDate(now);
  const monthStart = `${today.slice(0, 7)}-01`;
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const last14Start = daysAgoISO(13);

  // 1) Все независимые запросы дашборда — параллельно (включая «упаковано сегодня»)
  const [
    { rows: list, error: cutsErrMsg },
    payrollMonth,
    payrollYear,
    cpSummary,
    packMonth,
    pack14,
    { data: packRowsToday },
  ] = await Promise.all([
    fetchCutsWithStats(supabase, { orgId, q: null, productId: null }),
    supabase.rpc("payroll_summary", { p_from: monthStart, p_to: today }),
    supabase.rpc("payroll_summary", { p_from: yearStart, p_to: today }),
    supabase.rpc("counterparty_summary", { p_counterparty_id: null }),
    supabase
      .from("packaging_events")
      .select("packed_qty, defect_qty, bundle_id")
      .eq("org_id", orgId)
      .gte("packaged_at", `${monthStart}T00:00:00.000Z`)
      .lt("packaged_at", `${today}T23:59:59.999Z`)
      .limit(5000),
    supabase
      .from("packaging_events")
      .select("packed_qty, packaged_at")
      .eq("org_id", orgId)
      .gte("packaged_at", `${last14Start}T00:00:00.000Z`)
      .limit(5000),
    supabase
      .from("packaging_events")
      .select("packed_qty, defect_qty")
      .eq("org_id", orgId)
      .gte("packaged_at", `${today}T00:00:00.000Z`)
      .lt("packaged_at", `${today}T23:59:59.999Z`),
  ]);

  const list2 = list || [];

  // Виджет: давно накроили, но не выдали
  const staleDays = 2;
  const staleDate = daysAgoISO(staleDays);

  const staleNotAssigned = list2
    .filter((c) => c.cut_status === "Не выдан")
    .filter((c) => (c.cut_date ?? "9999-12-31") <= staleDate)
    .slice(0, 10);

  const staleCount = list2
    .filter((c) => c.cut_status === "Не выдан")
    .filter((c) => (c.cut_date ?? "9999-12-31") <= staleDate).length;

  // --- Метрики по кроям ---
  const last7 = daysAgoISO(7);
  const cuts7d = list2.filter((c) => (c.cut_date ?? "0000-01-01") >= last7).length;
  const inWorkCuts = list2.filter((c) => c.cut_status === "В работе").length;
  const inWorkQty = list2.reduce((s, c) => s + Math.max(0, c.assigned_qty - c.packed_qty), 0);
  const notAssignedQty = list2
    .filter((c) => c.cut_status === "Не выдан")
    .reduce((s, c) => s + c.total_qty, 0);
  const monthCuts = list2.filter((c) => (c.cut_date ?? "0000-01-01") >= monthStart);
  const monthCutQty = monthCuts.reduce((s, c) => s + c.total_qty, 0);

  // --- Упаковано за сегодня / за месяц ---
  const packedToday = (packRowsToday ?? []).reduce((s: number, r: any) => s + Number(r.packed_qty ?? 0), 0);
  const defectToday = (packRowsToday ?? []).reduce((s: number, r: any) => s + Number(r.defect_qty ?? 0), 0);

  const monthPack = (packMonth.data ?? []) as any[];
  const packedMonth = monthPack.reduce((s, r) => s + Number(r.packed_qty ?? 0), 0);
  const defectMonth = monthPack.reduce((s, r) => s + Number(r.defect_qty ?? 0), 0);

  // --- Топ швей (месяц / год) ---
  function topSewers(rows: SewerRow[] | null | undefined) {
    return [...((rows ?? []) as SewerRow[])]
      .sort((a, b) => Number(b.amount ?? 0) - Number(a.amount ?? 0))
      .slice(0, 10);
  }
  const sewersMonth = topSewers(payrollMonth.data as SewerRow[] | null);
  const sewersYear = topSewers(payrollYear.data as SewerRow[] | null);
  const payrollMonthTotal = ((payrollMonth.data ?? []) as SewerRow[]).reduce((s, r) => s + Number(r.amount ?? 0), 0);
  const payrollYearTotal = ((payrollYear.data ?? []) as SewerRow[]).reduce((s, r) => s + Number(r.amount ?? 0), 0);

  // --- Закройщики за месяц ---
  const cuttersMap = new Map<string, { name: string; cuts: number; qty: number; bundles: number }>();
  for (const c of monthCuts) {
    const key = c.cutter_employee_id ?? "—";
    const cur = cuttersMap.get(key) ?? {
      name: c.cutter_name ?? "Не указан",
      cuts: 0,
      qty: 0,
      bundles: 0,
    };
    cur.cuts += 1;
    cur.qty += c.total_qty;
    cur.bundles += c.bundles_count;
    cuttersMap.set(key, cur);
  }
  const cuttersMonth = [...cuttersMap.values()].sort((a, b) => b.qty - a.qty);

  // --- Топ моделей за месяц (по упаковке) ---
  const bundleIdsMonth = [...new Set(monthPack.map((r) => r.bundle_id).filter(Boolean))] as string[];
  const bundleInfo = new Map<string, { name: string }>();
  // Названия пачек (модель/цвет) для топ-моделей — чанками по 200, параллельно
  const bundleChunks = await mapLimit(chunk(bundleIdsMonth, 200), 4, async (part) => {
    const { data: bs } = await supabase
      .from("cut_bundles")
      .select("id, cut_name")
      .eq("org_id", orgId)
      .in("id", part);
    return (bs ?? []) as { id: string; cut_name: string | null }[];
  });
  for (const bs of bundleChunks) {
    for (const b of bs) {
      bundleInfo.set(String(b.id), { name: b.cut_name ?? "—" });
    }
  }
  const packedByBundle = new Map<string, number>();
  for (const r of monthPack) {
    const id = String(r.bundle_id ?? "");
    packedByBundle.set(id, (packedByBundle.get(id) ?? 0) + Number(r.packed_qty ?? 0));
  }
  const modelMap = new Map<string, { name: string; qty: number }>();
  for (const [id, qty] of packedByBundle) {
    const name = bundleInfo.get(id)?.name ?? "—";
    const cur = modelMap.get(name) ?? { name, qty: 0 };
    cur.qty += qty;
    modelMap.set(name, cur);
  }
  const topModels = [...modelMap.values()].sort((a, b) => b.qty - a.qty).slice(0, 10);

  // --- Финансы: долг контрагентов ---
  const cpRows = (cpSummary.data ?? []) as any[];
  const totalInvoiced = cpRows.reduce((s, r) => s + Number(r.total_invoiced ?? 0), 0);
  const totalPaid = cpRows.reduce((s, r) => s + Number(r.total_paid ?? 0), 0);
  const totalDebt = cpRows.reduce((s, r) => s + Number(r.balance ?? 0), 0);

  // --- Динамика за 14 дней ---
  const dayKeys: string[] = [];
  for (let i = 13; i >= 0; i--) dayKeys.push(daysAgoISO(i));
  const cutByDay = new Map<string, number>();
  for (const c of list2) {
    const d = c.cut_date ?? "";
    if (d >= last14Start) cutByDay.set(d, (cutByDay.get(d) ?? 0) + c.total_qty);
  }
  const packByDay = new Map<string, number>();
  for (const r of (pack14.data ?? []) as any[]) {
    const d = String(r.packaged_at ?? "").slice(0, 10);
    packByDay.set(d, (packByDay.get(d) ?? 0) + Number(r.packed_qty ?? 0));
  }
  const dynamics = dayKeys.map((d) => ({
    date: d,
    cut: cutByDay.get(d) ?? 0,
    packed: packByDay.get(d) ?? 0,
  }));
  const maxDay = Math.max(1, ...dynamics.map((d) => Math.max(d.cut, d.packed)));

  const cutsErr = cutsErrMsg ? { message: cutsErrMsg } : null;

  return (
    <main className="p-6 space-y-6">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Портал</h1>
          <div className="text-sm text-gray-600">Дашборд по цеху · {formatRUDate(today)}</div>
        </div>

        <div className="flex gap-2 flex-wrap">
          <Link className="rounded bg-black text-white px-4 py-2 text-sm" href="/app/cuts/new">
            Создать ID кроёв
          </Link>
          <Link className="rounded border px-4 py-2 text-sm" href="/app/assignments">
            Выдача швее
          </Link>
          <Link className="rounded border px-4 py-2 text-sm" href="/app/packaging">
            Упаковка
          </Link>
        </div>
      </div>

      {cutsErr && (
        <div className="text-sm text-red-600">Ошибка загрузки кроёв: {cutsErr.message}</div>
      )}

      {/* Метрики (кликабельные виджеты) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <KpiCard
          title="Крои в работе"
          value={inWorkCuts}
          hint={`${num(inWorkQty)} шт в работе`}
          href="/app/cuts?status=in_work"
        />
        <KpiCard
          title="Накроено за месяц"
          value={num(monthCutQty)}
          hint={`кроёв: ${monthCuts.length}`}
          href="/app/cuts"
        />
        <KpiCard
          title="Упаковано за месяц"
          value={num(packedMonth)}
          hint={`брак: ${num(defectMonth)}`}
          href="/app/packaging"
        />
        <KpiCard
          title="Упаковано сегодня"
          value={packedToday}
          hint={`брак: ${defectToday}`}
          href="/app/packaging?date=today"
        />
        <KpiCard
          title="Давно накроили, не выдали"
          value={staleCount}
          hint={`${num(notAssignedQty)} шт · >${staleDays} дн.`}
          href="/app/cuts?status=not_assigned&older_than_days=2"
        />
        <KpiCard
          title="Долг контрагентов"
          value={`${money(totalDebt)} ₽`}
          hint={`оплачено: ${money(totalPaid)} ₽`}
          href="/app/finance/counterparties"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-[13px]">
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Кроёв за 7 дней</div>
          <div className="mt-1 text-[18px] font-semibold">{cuts7d}</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Выставлено счетов (всего)</div>
          <div className="mt-1 text-[18px] font-semibold tabular-nums">{money(totalInvoiced)} ₽</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Оплачено по счетам</div>
          <div className="mt-1 text-[18px] font-semibold tabular-nums text-green-700">{money(totalPaid)} ₽</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">ЗП швей: месяц / год</div>
          <div className="mt-1 text-[18px] font-semibold tabular-nums">
            {money(payrollMonthTotal)} ₽ <span className="text-[13px] font-normal text-muted-foreground">/ {money(payrollYearTotal)} ₽</span>
          </div>
        </div>
      </div>

      {/* Топ швей */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="border border-border rounded-xl bg-white overflow-x-auto">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <div className="font-semibold">Топ швей за месяц</div>
            <Link className="text-[12px] text-amber-700 hover:underline" href="/app/payroll">
              Вся зарплата →
            </Link>
          </div>
          <table className="w-full text-[13px]">
            <thead className="bg-muted/40">
              <tr className="text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium w-[40px]">#</th>
                <th className="px-3 py-2 font-medium">Швея</th>
                <th className="px-3 py-2 font-medium w-[90px] text-right">Закрыто (шт)</th>
                <th className="px-3 py-2 font-medium w-[110px] text-right">Сумма, ₽</th>
              </tr>
            </thead>
            <tbody>
              {sewersMonth.map((r, i) => (
                <tr key={r.sewer_employee_id} className="border-t border-border">
                  <td className="px-3 py-1.5 text-muted-foreground">{i + 1}</td>
                  <td className="px-3 py-1.5">
                    <Link className="hover:underline" href={`/app/payroll/${r.sewer_employee_id}?from=${monthStart}&to=${today}`}>
                      {r.sewer_code ? `${r.sewer_code} — ` : ""}
                      {r.sewer_full_name ?? "—"}
                    </Link>
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{num(Number(r.qty_closed ?? 0))}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums font-medium">{money(Number(r.amount ?? 0))}</td>
                </tr>
              ))}
              {sewersMonth.length === 0 && (
                <tr>
                  <td className="px-3 py-4 text-muted-foreground" colSpan={4}>
                    Нет упаковок за месяц
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        <section className="border border-border rounded-xl bg-white overflow-x-auto">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <div className="font-semibold">Топ швей за год</div>
            <span className="text-[12px] text-muted-foreground">с {formatRUDate(yearStart)}</span>
          </div>
          <table className="w-full text-[13px]">
            <thead className="bg-muted/40">
              <tr className="text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium w-[40px]">#</th>
                <th className="px-3 py-2 font-medium">Швея</th>
                <th className="px-3 py-2 font-medium w-[90px] text-right">Закрыто (шт)</th>
                <th className="px-3 py-2 font-medium w-[110px] text-right">Сумма, ₽</th>
              </tr>
            </thead>
            <tbody>
              {sewersYear.map((r, i) => (
                <tr key={r.sewer_employee_id} className="border-t border-border">
                  <td className="px-3 py-1.5 text-muted-foreground">{i + 1}</td>
                  <td className="px-3 py-1.5">
                    <Link className="hover:underline" href={`/app/payroll/${r.sewer_employee_id}?from=${yearStart}&to=${today}`}>
                      {r.sewer_code ? `${r.sewer_code} — ` : ""}
                      {r.sewer_full_name ?? "—"}
                    </Link>
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{num(Number(r.qty_closed ?? 0))}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums font-medium">{money(Number(r.amount ?? 0))}</td>
                </tr>
              ))}
              {sewersYear.length === 0 && (
                <tr>
                  <td className="px-3 py-4 text-muted-foreground" colSpan={4}>
                    Нет упаковок за год
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>

      {/* Закройщики и модели */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="border border-border rounded-xl bg-white overflow-x-auto">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <div className="font-semibold">Закройщики за месяц</div>
            <span className="text-[12px] text-muted-foreground">с {formatRUDate(monthStart)}</span>
          </div>
          <table className="w-full text-[13px]">
            <thead className="bg-muted/40">
              <tr className="text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium w-[40px]">#</th>
                <th className="px-3 py-2 font-medium">Закройщик</th>
                <th className="px-3 py-2 font-medium w-[80px] text-right">Кроёв</th>
                <th className="px-3 py-2 font-medium w-[90px] text-right">Пачек</th>
                <th className="px-3 py-2 font-medium w-[110px] text-right">Накроено (шт)</th>
              </tr>
            </thead>
            <tbody>
              {cuttersMonth.map((r, i) => (
                <tr key={r.name + i} className="border-t border-border">
                  <td className="px-3 py-1.5 text-muted-foreground">{i + 1}</td>
                  <td className="px-3 py-1.5">{r.name}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{r.cuts}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{r.bundles}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums font-medium">{num(r.qty)}</td>
                </tr>
              ))}
              {cuttersMonth.length === 0 && (
                <tr>
                  <td className="px-3 py-4 text-muted-foreground" colSpan={5}>
                    Нет кроёв за месяц
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        <section className="border border-border rounded-xl bg-white overflow-x-auto">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <div className="font-semibold">Топ моделей за месяц</div>
            <span className="text-[12px] text-muted-foreground">по упаковке</span>
          </div>
          <table className="w-full text-[13px]">
            <thead className="bg-muted/40">
              <tr className="text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium w-[40px]">#</th>
                <th className="px-3 py-2 font-medium">Модель</th>
                <th className="px-3 py-2 font-medium w-[130px] text-right">Упаковано (шт)</th>
              </tr>
            </thead>
            <tbody>
              {topModels.map((r, i) => (
                <tr key={r.name + i} className="border-t border-border">
                  <td className="px-3 py-1.5 text-muted-foreground">{i + 1}</td>
                  <td className="px-3 py-1.5">{r.name}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums font-medium">{num(r.qty)}</td>
                </tr>
              ))}
              {topModels.length === 0 && (
                <tr>
                  <td className="px-3 py-4 text-muted-foreground" colSpan={3}>
                    Нет упаковок за месяц
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>

      {/* Динамика за 14 дней */}
      <section className="border border-border rounded-xl bg-white overflow-x-auto">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between flex-wrap gap-2">
          <div className="font-semibold">Динамика за 14 дней</div>
          <div className="flex items-center gap-4 text-[12px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="inline-block w-3 h-3 rounded-sm bg-amber-500" /> накроено, шт
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-3 h-3 rounded-sm bg-emerald-600" /> упаковано, шт
            </span>
          </div>
        </div>
        <div className="p-4 overflow-x-auto">
          <div
            className="min-w-[720px] grid gap-2 items-end h-[180px]"
            style={{ gridTemplateColumns: "repeat(14, minmax(0, 1fr))" }}
          >
            {dynamics.map((d) => (
              <div key={d.date} className="flex flex-col justify-end h-full">
                <div className="flex items-end justify-center gap-0.5 h-[140px]">
                  <div
                    className="w-3 rounded-t bg-amber-500/90"
                    style={{ height: `${Math.round((d.cut / maxDay) * 100)}%` }}
                    title={`Накроено ${num(d.cut)} шт`}
                  />
                  <div
                    className="w-3 rounded-t bg-emerald-600/90"
                    style={{ height: `${Math.round((d.packed / maxDay) * 100)}%` }}
                    title={`Упаковано ${num(d.packed)} шт`}
                  />
                </div>
                <div className="mt-1 text-center text-[11px] text-muted-foreground whitespace-nowrap">
                  {d.date.slice(8, 10)}.{d.date.slice(5, 7)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Главный виджет */}
      <StaleCutsTable
        cuts={staleNotAssigned.map((c) => ({
          cut_id: c.id,
          cut_date: c.cut_date,
          cutter_name: c.cutter_name,
          cut_name: c.cut_name,
          qty_in_cut: c.total_qty,
          cut_status: c.cut_status,
        }))}
        staleDays={staleDays}
      />
    </main>
  );
}
