import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { PayrollPdfButton } from "./pdf-button";
import { formatRUDate } from "@/lib/format";
import { loadBrigadeAssignments } from "@/lib/brigades-server";
import type { AssignmentView } from "@/lib/brigades";

export const dynamic = "force-dynamic";

function toISODate(d: Date) {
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

function monthLabel(ym: string) {
  const [y, m] = ym.split("-");
  const names = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const mi = Number(m) - 1;
  return `${names[mi] ?? m} ${y}`;
}

type BundleInfo = {
  id: string;
  bundle_no: string | null;
  cut_id: string | null;
  cut_name: string | null;
  color: string | null;
  size: string | null;
  product_id: string | null;
  rate_final: number | null;
};

async function fetchAllEvents(supabase: any, orgId: string, sewerId: string) {
  const PAGE = 1000;
  const all: any[] = [];
  for (let from = 0; from < 50000; from += PAGE) {
    const { data, error } = await supabase
      .from("packaging_events")
      .select("packed_qty, defect_qty, packaged_at, bundle_id")
      .eq("org_id", orgId)
      .eq("sewer_employee_id", sewerId)
      .order("packaged_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error || !data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
}

async function fetchBrigadeCharges(supabase: any, orgId: string, sewerId: string) {
  const PAGE = 1000;
  const all: any[] = [];
  for (let from = 0; from < 50000; from += PAGE) {
    let data: any[] | null = null;
    let error: any = null;
    try {
      const res = await supabase
        .from("brigade_charges")
        .select("assignment_id, qty, amount, charged_at")
        .eq("org_id", orgId)
        .eq("employee_id", sewerId)
        .order("charged_at", { ascending: true })
        .range(from, from + PAGE - 1);
      data = res.data;
      error = res.error;
    } catch {
      break;
    }
    if (error || !data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
}

async function fetchBundles(supabase: any, orgId: string, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  const map = new Map<string, BundleInfo>();
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const { data } = await supabase
      .from("cut_bundles")
      .select("id, bundle_no, cut_id, cut_name, color, size, product_id, rate_final")
      .eq("org_id", orgId)
      .in("id", chunk);
    for (const b of (data ?? []) as any[]) {
      map.set(String(b.id), {
        id: String(b.id),
        bundle_no: b.bundle_no ?? null,
        cut_id: b.cut_id ?? null,
        cut_name: b.cut_name ?? null,
        color: b.color ?? null,
        size: b.size ?? null,
        product_id: b.product_id ?? null,
        rate_final: b.rate_final != null ? Number(b.rate_final) : null,
      });
    }
  }
  return map;
}

function StatCard({ title, value, hint }: { title: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card px-4 py-3">
      <div className="text-[12px] text-muted-foreground">{title}</div>
      <div className="mt-1 text-[20px] font-semibold leading-none tabular-nums">{value}</div>
      {hint ? <div className="mt-1.5 text-[12px] text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

export default async function PayrollDetailsPage({
  params,
  searchParams,
}: {
  params: Promise<{ sewer_id: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { sewer_id } = await params;
  const sp = await searchParams;

  const now = new Date();
  const monthStart = toISODate(new Date(now.getFullYear(), now.getMonth(), 1));
  const todayIso = toISODate(now);
  const from = sp.from || monthStart;
  const to = sp.to || todayIso;
  const yearStart = `${now.getFullYear()}-01-01`;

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

  // швея
  const { data: sewer, error: sewerErr } = await supabase
    .from("employees")
    .select("id, code, full_name, active")
    .eq("id", sewer_id)
    .eq("org_id", orgId)
    .maybeSingle();

  if (sewerErr || !sewer) {
    return (
      <main className="space-y-4">
        <h1 className="text-2xl font-semibold">Профиль швеи</h1>
        <div className="text-sm text-muted">Швея не найдена.</div>
        <Link className="text-accent hover:underline text-sm" href="/app/payroll">← К списку швей</Link>
      </main>
    );
  }

  // детализация за выбранный период + выдачи в работе + события упаковки за всё время + бригадные начисления
  const [detailsRes, assignmentsRes, events, brigadeCharges, brigadeAssignsRes] = await Promise.all([
    supabase.rpc("payroll_details", { p_from: from, p_to: to, p_sewer_id: sewer_id }),
    supabase
      .from("sewing_assignments")
      .select("bundle_id, qty, assigned_at")
      .eq("org_id", orgId)
      .eq("sewer_employee_id", sewer_id)
      .order("assigned_at", { ascending: true }),
    fetchAllEvents(supabase, orgId, sewer_id),
    fetchBrigadeCharges(supabase, orgId, sewer_id),
    loadBrigadeAssignments(supabase, orgId, { limit: 500, employeeId: sewer_id }).catch(() => ({
      assignments: [] as AssignmentView[],
      error: null,
      missing: true,
    })),
  ]);

  const data = (detailsRes.data ?? []) as any[];
  const detailsError = detailsRes.error;
  const total = data.reduce((s, r) => s + Number(r.amount ?? 0), 0);
  const assignments = (assignmentsRes.data ?? []) as any[];

  // пачки: из событий упаковки + из выдач
  const bundleIds = [
    ...events.map((e) => String(e.bundle_id ?? "")),
    ...assignments.map((a) => String(a.bundle_id ?? "")),
  ];
  const bundleMap = await fetchBundles(supabase, orgId, bundleIds);

  // модели (базовая расценка + название)
  const { data: productsRaw } = await supabase
    .from("products")
    .select("id, display, base_rate")
    .eq("org_id", orgId);
  const productMap = new Map<string, { display: string; base_rate: number | null }>();
  for (const p of (productsRaw ?? []) as any[]) {
    productMap.set(String(p.id), {
      display: String(p.display ?? ""),
      base_rate: p.base_rate != null ? Number(p.base_rate) : null,
    });
  }

  function rateOf(b?: BundleInfo) {
    if (!b) return 0;
    if (b.rate_final != null) return b.rate_final;
    const base = b.product_id ? productMap.get(b.product_id)?.base_rate : null;
    return base ?? 0;
  }
  function modelOf(b?: BundleInfo) {
    if (!b) return "—";
    const p = b.product_id ? productMap.get(b.product_id) : null;
    return p?.display || b.cut_name || "—";
  }

  // --- Агрегаты за всё время ---
  type MonthAgg = { qty: number; defect: number; amount: number; bundles: Set<string> };
  const months = new Map<string, MonthAgg>();
  type ModelAgg = { qty: number; amount: number };
  const byModel = new Map<string, ModelAgg>();
  const closedByBundle = new Map<string, number>();

  let qtyAll = 0;
  let defectAll = 0;
  let amountAll = 0;
  let qtyMonth = 0;
  let defectMonth = 0;
  let amountMonth = 0;
  let qtyYear = 0;
  let amountYear = 0;

  const lastEvents: { at: string; bundle?: BundleInfo; packed: number; defect: number; amount: number }[] = [];

  for (const e of events) {
    const bid = String(e.bundle_id ?? "");
    const b = bundleMap.get(bid);
    const packed = Number(e.packed_qty ?? 0);
    const defect = Number(e.defect_qty ?? 0);
    const rate = rateOf(b);
    const amount = packed * rate;
    const at: string = String(e.packaged_at ?? "");
    const day = at.slice(0, 10);
    const ym = at.slice(0, 7);

    closedByBundle.set(bid, (closedByBundle.get(bid) ?? 0) + packed + defect);

    qtyAll += packed;
    defectAll += defect;
    amountAll += amount;
    if (day >= monthStart) {
      qtyMonth += packed;
      defectMonth += defect;
      amountMonth += amount;
    }
    if (day >= yearStart) {
      qtyYear += packed;
      amountYear += amount;
    }

    if (ym) {
      const ma = months.get(ym) ?? { qty: 0, defect: 0, amount: 0, bundles: new Set<string>() };
      ma.qty += packed;
      ma.defect += defect;
      ma.amount += amount;
      ma.bundles.add(bid);
      months.set(ym, ma);
    }

    const modelName = modelOf(b);
    const mm = byModel.get(modelName) ?? { qty: 0, amount: 0 };
    mm.qty += packed;
    mm.amount += amount;
    byModel.set(modelName, mm);

    lastEvents.push({ at, bundle: b, packed, defect, amount });
  }

  const topModels = [...byModel.entries()]
    .map(([name, v]) => ({ name, ...v }))
    .sort((a, b) => b.qty - a.qty || b.amount - a.amount)
    .slice(0, 10);

  // --- Бригадные начисления (пооперационный пошив) ---
  let brigadeQtyAll = 0;
  let brigadeAmountAll = 0;
  let brigadeAmountMonth = 0;
  let brigadeAmountYear = 0;
  let brigadeAmountPeriod = 0;
  for (const c of brigadeCharges) {
    const q = Number(c.qty ?? 0);
    const amt = Number(c.amount ?? 0);
    const day = String(c.charged_at ?? "").slice(0, 10);
    const ym = String(c.charged_at ?? "").slice(0, 7);
    brigadeQtyAll += q;
    brigadeAmountAll += amt;
    if (day >= monthStart) brigadeAmountMonth += amt;
    if (day >= yearStart) brigadeAmountYear += amt;
    if (day >= from && day <= to) brigadeAmountPeriod += amt;
    if (ym) {
      const ma = months.get(ym) ?? { qty: 0, defect: 0, amount: 0, bundles: new Set<string>() };
      ma.amount += amt;
      months.set(ym, ma);
    }
  }
  const brigadeAssigns: AssignmentView[] = brigadeAssignsRes.assignments;
  const brigadeInWork = brigadeAssigns.filter(
    (a) => a.status === "in_work" && a.members.some((m) => m.employee_id === sewer_id)
  );
  const brigadeChargedRows = brigadeAssigns
    .filter((a) => a.charges.some((c) => c.employee_id === sewer_id))
    .map((a) => {
      const ch = a.charges.find((c) => c.employee_id === sewer_id)!;
      const mem = a.members.find((m) => m.employee_id === sewer_id);
      return { a, ch, mem };
    })
    .sort((x, y) => (String(y.a.closed_at ?? y.a.assigned_at) < String(x.a.closed_at ?? x.a.assigned_at) ? -1 : 1));

  const totalWithBrigade = total + brigadeAmountPeriod;
  const amountMonthTotal = amountMonth + brigadeAmountMonth;
  const amountAllTotal = amountAll + brigadeAmountAll;
  const qtyAllTotal = qtyAll + brigadeQtyAll;

  // Средняя ЗП за всё время: в среднем за месяц, в которых была упаковка
  const workedMonths = [...months.values()].filter((m) => m.qty > 0 || m.amount > 0).length;
  const avgMonthAmount = workedMonths > 0 ? amountAllTotal / workedMonths : 0;
  const avgRate = qtyAllTotal > 0 ? amountAllTotal / qtyAllTotal : 0;
  const defectPct = qtyAll + defectAll > 0 ? (defectAll / (qtyAll + defectAll)) * 100 : 0;
  const monthRows = [...months.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));

  // --- Что шьёт сейчас: выданные пачки с остатком ---
  const assignedByBundle = new Map<string, { qty: number; assigned_at: string }>();
  for (const a of assignments) {
    const bid = String(a.bundle_id ?? "");
    const cur = assignedByBundle.get(bid) ?? { qty: 0, assigned_at: String(a.assigned_at ?? "") };
    cur.qty += Number(a.qty ?? 0);
    if (String(a.assigned_at ?? "") > cur.assigned_at) cur.assigned_at = String(a.assigned_at ?? "");
    assignedByBundle.set(bid, cur);
  }
  const inWork = [...assignedByBundle.entries()]
    .map(([bid, a]) => {
      const closed = closedByBundle.get(bid) ?? 0;
      return { bundle: bundleMap.get(bid), assigned: a.qty, closed, remaining: a.qty - closed, assigned_at: a.assigned_at };
    })
    .filter((r) => r.remaining > 0)
    .sort((a, b) => (a.assigned_at < b.assigned_at ? 1 : -1));
  const inWorkQty = inWork.reduce((s, r) => s + r.remaining, 0);

  // Последние упаковки
  const recent = [...lastEvents].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 12);

  const periodIsMonth = from === monthStart && to === todayIso;

  return (
    <main className="space-y-5">
      {/* Шапка */}
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs text-muted mb-1">
            <Link href="/app/sewers" className="text-accent hover:underline">Швеи</Link>
            <span className="mx-1">/</span>
            <span>Профиль</span>
          </div>
          <h1 className="text-2xl font-semibold">
            {sewer.code ? `${sewer.code} — ` : ""}{sewer.full_name ?? "Швея"}
            {sewer.active === false ? (
              <span className="ml-2 align-middle text-[11px] font-medium px-2 py-0.5 rounded-full border border-border text-muted">не активна</span>
            ) : null}
          </h1>
          <div className="text-sm text-muted">
            Профиль швеи · статистика за всё время · с {formatRUDate(months.size ? [...months.keys()].sort()[0] + "-01" : todayIso)}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Link className="text-accent hover:underline text-sm" href="/app/payroll">← К списку швей</Link>
        </div>
      </div>

      {/* KPI */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <StatCard
          title="Текущая ЗП (с начала месяца)"
          value={`${money(amountMonthTotal)} ₽`}
          hint={`${num(qtyMonth)} шт${brigadeAmountMonth > 0 ? ` · в т.ч. бригады ${money(brigadeAmountMonth)} ₽` : ""}`}
        />
        <StatCard
          title="Средняя ЗП за всё время"
          value={`${money(avgMonthAmount)} ₽/мес`}
          hint={`${workedMonths} мес. с работой · всего ${money(amountAllTotal)} ₽`}
        />
        <StatCard
          title="Сейчас в работе"
          value={`${num(inWorkQty)} шт`}
          hint={`${inWork.length} незакрытых пачек${brigadeInWork.length ? ` · бригадных выдач: ${brigadeInWork.length}` : ""}`}
        />
        <StatCard
          title="Закрыто всего"
          value={`${num(qtyAll)} шт`}
          hint={`за год ${num(qtyYear)} шт · ${money(amountYear + brigadeAmountYear)} ₽${brigadeQtyAll > 0 ? ` · в бригадах ${num(brigadeQtyAll)} шт` : ""}`}
        />
        <StatCard
          title="Брак за всё время"
          value={`${num(defectAll)} шт`}
          hint={`${defectPct.toFixed(2)}% от закрытого`}
        />
        <StatCard
          title="Средняя расценка"
          value={`${money(avgRate)} ₽/шт`}
          hint={`за месяц: ${qtyMonth > 0 ? money(amountMonth / qtyMonth) : "—"} ₽/шт`}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Что шьёт сейчас */}
        <section className="space-y-2">
          <div className="text-[15px] font-semibold">Что шьёт сейчас</div>
          <div className="border border-border rounded-xl overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <colgroup>
                <col className="w-[90px]" />
                <col />
                <col className="w-[80px]" />
                <col className="w-[80px]" />
                <col className="w-[80px]" />
              </colgroup>
              <thead className="bg-bg">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Пачка</th>
                  <th className="px-3 py-2 text-left font-semibold">Модель / цвет / размер</th>
                  <th className="px-3 py-2 text-right font-semibold">Выдано</th>
                  <th className="px-3 py-2 text-right font-semibold">Закрыто</th>
                  <th className="px-3 py-2 text-right font-semibold">Остаток</th>
                </tr>
              </thead>
              <tbody className="bg-card">
                {inWork.map((r) => (
                  <tr key={r.bundle?.id ?? r.assigned_at} className="border-t border-border hover:bg-bg/50">
                    <td className="px-3 py-2 tabular-nums">
                      {r.bundle?.cut_id ? (
                        <Link
                          href={`/app/cuts/${r.bundle.cut_id}?bundle_no=${encodeURIComponent(r.bundle.bundle_no ?? "")}`}
                          className="text-accent hover:underline"
                        >
                          {r.bundle.bundle_no ?? "—"}
                        </Link>
                      ) : (
                        r.bundle?.bundle_no ?? "—"
                      )}
                    </td>
                    <td className="px-3 py-2 truncate" title={`${modelOf(r.bundle)} / ${r.bundle?.color ?? ""} / ${r.bundle?.size ?? ""}`}>
                      {modelOf(r.bundle)} / {r.bundle?.color ?? ""} / {r.bundle?.size ?? ""}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(r.assigned)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(r.closed)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold text-accent">{num(r.remaining)}</td>
                  </tr>
                ))}
                {inWork.length === 0 && (
                  <tr>
                    <td className="px-3 py-3 text-muted" colSpan={5}>Сейчас незакрытых пачек нет</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Что шьёт больше всего */}
        <section className="space-y-2">
          <div className="text-[15px] font-semibold">Что шьёт больше всего <span className="font-normal text-xs text-muted">(по количеству, за всё время)</span></div>
          <div className="border border-border rounded-xl overflow-x-auto">
            <table className="w-full min-w-[420px] text-[13px]">
              <colgroup>
                <col />
                <col className="w-[90px]" />
                <col className="w-[70px]" />
                <col className="w-[120px]" />
              </colgroup>
              <thead className="bg-bg">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Модель</th>
                  <th className="px-3 py-2 text-right font-semibold">Закрыто (шт)</th>
                  <th className="px-3 py-2 text-right font-semibold">Доля</th>
                  <th className="px-3 py-2 text-right font-semibold">Сумма</th>
                </tr>
              </thead>
              <tbody className="bg-card">
                {topModels.map((m) => (
                  <tr key={m.name} className="border-t border-border hover:bg-bg/50">
                    <td className="px-3 py-2 truncate" title={m.name}>{m.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(m.qty)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted">{qtyAll > 0 ? ((m.qty / qtyAll) * 100).toFixed(1) : "0.0"}%</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(m.amount)}</td>
                  </tr>
                ))}
                {topModels.length === 0 && (
                  <tr>
                    <td className="px-3 py-3 text-muted" colSpan={4}>Нет данных</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Детализация за период */}
      <section className="space-y-2">
        <div className="flex items-end justify-between gap-3 flex-wrap">
          <div>
            <div className="text-[15px] font-semibold">Детализация {periodIsMonth ? "за текущий месяц" : "за период"}</div>
            <div className="text-sm text-muted">Период: {formatRUDate(from)} — {formatRUDate(to)}</div>
          </div>
          <div className="flex items-end gap-2 flex-wrap">
            <form className="flex gap-2 items-end flex-wrap" action={`/app/payroll/${sewer_id}`} method="GET">
              <label className="grid gap-1 text-[12px] text-muted">
                <span>С</span>
                <input className="h-9 rounded-lg border border-border bg-card px-2 text-sm text-text" type="date" name="from" defaultValue={from} />
              </label>
              <label className="grid gap-1 text-[12px] text-muted">
                <span>По</span>
                <input className="h-9 rounded-lg border border-border bg-card px-2 text-sm text-text" type="date" name="to" defaultValue={to} />
              </label>
              <button className="h-9 rounded-lg bg-primary text-primary-contrast px-3 text-sm font-medium" type="submit">
                Показать
              </button>
            </form>
            <PayrollPdfButton sewerId={sewer_id} from={from} to={to} />
          </div>
        </div>

        {detailsError && <div className="text-sm text-danger">{detailsError.message}</div>}

        <div className="border border-border rounded-xl overflow-x-auto">
          <table className="w-full min-w-[720px] text-[13px]">
            <colgroup>
              <col className="w-[90px]" />  {/* № пачки */}
              <col />                        {/* Артикул (резиновая) */}
              <col className="w-[100px]" />  {/* Расценка */}
              <col className="w-[100px]" />  {/* Закрыто */}
              <col className="w-[120px]" />  {/* Сумма */}
            </colgroup>
            <thead className="bg-bg">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">№ пачки</th>
                <th className="px-3 py-2 text-left font-semibold">Артикул / цвет / размер</th>
                <th className="px-3 py-2 text-right font-semibold">Расценка</th>
                <th className="px-3 py-2 text-right font-semibold">Закрыто (шт)</th>
                <th className="px-3 py-2 text-right font-semibold">Сумма</th>
              </tr>
            </thead>
            <tbody className="bg-card">
              {data.map((r: any, idx: number) => (
                <tr key={idx} className="border-t border-border hover:bg-bg/50">
                  <td className="px-3 py-2 tabular-nums">{r.bundle_no ?? "—"}</td>
                  <td className="px-3 py-2 truncate" title={`${r.item_cut_name} / ${r.color ?? ""} / ${r.size ?? ""}`}>
                    {r.item_cut_name} / {r.color ?? ""} / {r.size ?? ""}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{Number(r.rate ?? 0).toFixed(2)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.qty_closed}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Number(r.amount ?? 0).toFixed(2)}</td>
                </tr>
              ))}
              {data.length === 0 && (
                <tr>
                  <td className="px-3 py-3 text-muted" colSpan={5}>Нет данных за период</td>
                </tr>
              )}
            </tbody>
            <tfoot className="bg-bg border-t border-border">
              <tr>
                <td className="px-3 py-2 font-semibold" colSpan={4}>Итого {brigadeAmountPeriod > 0 ? "индивидуально" : ""}</td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold text-accent">{total.toFixed(2)}</td>
              </tr>
              {brigadeAmountPeriod > 0 && (
                <>
                  <tr className="border-t border-border">
                    <td className="px-3 py-2 font-semibold" colSpan={4}>Бригады (пооперационный пошив)</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold text-accent">{brigadeAmountPeriod.toFixed(2)}</td>
                  </tr>
                  <tr className="border-t border-border">
                    <td className="px-3 py-2 font-semibold" colSpan={4}>Всего за период</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold text-accent">{totalWithBrigade.toFixed(2)}</td>
                  </tr>
                </>
              )}
            </tfoot>
          </table>
        </div>
      </section>

      {/* Бригадные выдачи и начисления */}
      {(brigadeInWork.length > 0 || brigadeChargedRows.length > 0) && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <section className="space-y-2">
            <div className="text-[15px] font-semibold">Бригадная работа в работе</div>
            <div className="border border-border rounded-xl overflow-x-auto">
              <table className="w-full min-w-[520px] text-[13px]">
                <thead className="bg-bg">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">Пачка</th>
                    <th className="px-3 py-2 text-left font-semibold">Бригада / модель</th>
                    <th className="px-3 py-2 text-right font-semibold">Расценка</th>
                    <th className="px-3 py-2 text-right font-semibold">Принято</th>
                    <th className="px-3 py-2 text-right font-semibold">Остаток</th>
                  </tr>
                </thead>
                <tbody className="bg-card">
                  {brigadeInWork.map((a) => {
                    const m = a.members.find((x) => x.employee_id === sewer_id);
                    const remaining = a.qty - a.closed_qty - a.defect_qty;
                    const myOps = a.operations.filter((o) => o.employee_id === sewer_id);
                    const accepted = myOps.length > 0 ? Math.max(...myOps.map((o) => o.done_qty)) : Number(m?.done_qty ?? 0);
                    return (
                      <tr key={a.id} className="border-t border-border hover:bg-bg/50">
                        <td className="px-3 py-2 tabular-nums">
                          {a.cut_id ? (
                            <Link
                              href={`/app/cuts/${a.cut_id}?bundle_no=${encodeURIComponent(a.bundle_no)}`}
                              className="text-accent hover:underline"
                            >
                              {a.bundle_no}
                            </Link>
                          ) : (
                            a.bundle_no
                          )}
                        </td>
                        <td className="px-3 py-2 truncate" title={`${a.brigade_name} · ${a.item_cut_name ?? ""} / ${a.color ?? ""} / ${a.size ?? ""}`}>
                          {a.brigade_name} · {a.item_cut_name ?? "—"} / {a.color ?? ""} / {a.size ?? ""}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{money(m?.rate_per_unit ?? 0)} ₽/шт</td>
                        <td className="px-3 py-2 text-right tabular-nums">{accepted > 0 ? `${accepted} шт` : "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold text-accent">{num(remaining)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-2">
            <div className="text-[15px] font-semibold">Бригадные начисления</div>
            <div className="border border-border rounded-xl overflow-x-auto">
              <table className="w-full min-w-[520px] text-[13px]">
                <thead className="bg-bg">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">Дата</th>
                    <th className="px-3 py-2 text-left font-semibold">Пачка</th>
                    <th className="px-3 py-2 text-left font-semibold">Бригада / модель</th>
                    <th className="px-3 py-2 text-right font-semibold">Шт</th>
                    <th className="px-3 py-2 text-right font-semibold">Сумма</th>
                  </tr>
                </thead>
                <tbody className="bg-card">
                  {brigadeChargedRows.slice(0, 15).map(({ a, ch, mem }) => (
                    <tr key={`${a.id}-${ch.employee_id}`} className="border-t border-border hover:bg-bg/50">
                      <td className="px-3 py-2 whitespace-nowrap">{formatRUDate(a.closed_at ?? a.assigned_at)}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {a.cut_id ? (
                          <Link
                            href={`/app/cuts/${a.cut_id}?bundle_no=${encodeURIComponent(a.bundle_no)}`}
                            className="text-accent hover:underline"
                          >
                            {a.bundle_no}
                          </Link>
                        ) : (
                          a.bundle_no
                        )}
                      </td>
                      <td className="px-3 py-2 truncate" title={`${a.brigade_name} · ${a.item_cut_name ?? ""} / ${a.color ?? ""} / ${a.size ?? ""}`}>
                        {a.brigade_name} · {a.item_cut_name ?? "—"} / {a.color ?? ""} / {a.size ?? ""}
                        {mem ? <span className="text-muted"> · {money(ch.rate_per_unit)} ₽/шт</span> : null}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{num(ch.qty)}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-semibold">{money(ch.amount)}</td>
                    </tr>
                  ))}
                  {brigadeChargedRows.length === 0 && (
                    <tr>
                      <td className="px-3 py-3 text-muted" colSpan={5}>Бригадных начислений пока нет</td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="bg-bg border-t border-border">
                  <tr>
                    <td className="px-3 py-2 font-semibold" colSpan={4}>Всего бригадных начислений (за всё время)</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold text-accent">{money(brigadeAmountAll)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* ЗП по месяцам */}
        <section className="space-y-2">
          <div className="text-[15px] font-semibold">ЗП по месяцам</div>
          <div className="border border-border rounded-xl overflow-x-auto">
            <table className="w-full min-w-[420px] text-[13px]">
              <colgroup>
                <col />
                <col className="w-[90px]" />
                <col className="w-[70px]" />
                <col className="w-[120px]" />
              </colgroup>
              <thead className="bg-bg">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Месяц</th>
                  <th className="px-3 py-2 text-right font-semibold">Закрыто (шт)</th>
                  <th className="px-3 py-2 text-right font-semibold">Брак</th>
                  <th className="px-3 py-2 text-right font-semibold">Сумма</th>
                </tr>
              </thead>
              <tbody className="bg-card">
                {monthRows.map(([ym, m]) => (
                  <tr key={ym} className="border-t border-border hover:bg-bg/50">
                    <td className="px-3 py-2">{monthLabel(ym)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(m.qty)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{m.defect > 0 ? num(m.defect) : "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">{money(m.amount)}</td>
                  </tr>
                ))}
                {monthRows.length === 0 && (
                  <tr>
                    <td className="px-3 py-3 text-muted" colSpan={4}>Нет данных</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Последние упаковки */}
        <section className="space-y-2">
          <div className="text-[15px] font-semibold">Последние упаковки</div>
          <div className="border border-border rounded-xl overflow-x-auto">
            <table className="w-full min-w-[460px] text-[13px]">
              <colgroup>
                <col className="w-[90px]" />
                <col className="w-[90px]" />
                <col />
                <col className="w-[70px]" />
                <col className="w-[100px]" />
              </colgroup>
              <thead className="bg-bg">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Дата</th>
                  <th className="px-3 py-2 text-left font-semibold">Пачка</th>
                  <th className="px-3 py-2 text-left font-semibold">Модель / цвет / размер</th>
                  <th className="px-3 py-2 text-right font-semibold">Шт</th>
                  <th className="px-3 py-2 text-right font-semibold">Сумма</th>
                </tr>
              </thead>
              <tbody className="bg-card">
                {recent.map((e, idx) => (
                  <tr key={`${e.at}-${idx}`} className="border-t border-border hover:bg-bg/50">
                    <td className="px-3 py-2 whitespace-nowrap">{formatRUDate(e.at)}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {e.bundle?.cut_id ? (
                        <Link
                          href={`/app/cuts/${e.bundle.cut_id}?bundle_no=${encodeURIComponent(e.bundle.bundle_no ?? "")}`}
                          className="text-accent hover:underline"
                        >
                          {e.bundle.bundle_no ?? "—"}
                        </Link>
                      ) : (
                        e.bundle?.bundle_no ?? "—"
                      )}
                    </td>
                    <td className="px-3 py-2 truncate" title={`${modelOf(e.bundle)} / ${e.bundle?.color ?? ""} / ${e.bundle?.size ?? ""}`}>
                      {modelOf(e.bundle)} / {e.bundle?.color ?? ""} / {e.bundle?.size ?? ""}
                      {e.defect > 0 ? <span className="text-danger"> · брак {e.defect}</span> : null}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(e.packed)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(e.amount)}</td>
                  </tr>
                ))}
                {recent.length === 0 && (
                  <tr>
                    <td className="px-3 py-3 text-muted" colSpan={5}>Нет данных</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
