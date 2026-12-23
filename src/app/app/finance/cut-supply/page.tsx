import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAuthUser, getSessionOrgId } from "@/lib/auth";
import { fetchAllPagesParallel } from "@/lib/brigades-server";
import CutSupplyClient, { type ModelRow, type Totals } from "./ui";

export const dynamic = "force-dynamic";

const DAY_MS = 86400000;

/**
 * Достаточность кроя: на сколько времени хватит уже накроенного при текущем темпе пошива.
 *
 * Остаток пачки = qty_total − (упаковано + брак по packaging_events) − (закрыто + брак по brigade_assignments).
 * В работе      = выдано швее (sewing_assignments), но ещё не упаковано + активные бригадные выдачи.
 * Темп пошива   = (упаковано + брак) за последние 7 / 14 / 30 суток, шт/день.
 */
export default async function CutSupplyPage() {
  const supabase = await createClient();
  const user = await getAuthUser();
  if (!user) redirect("/login");

  const orgId = await getSessionOrgId();
  if (!orgId) {
    return (
      <main className="p-6">
        <div className="text-red-600">У вас нет организации. Обратитесь к администратору.</div>
      </main>
    );
  }

  const nowMs = Date.now();
  const start30Iso = new Date(nowMs - 30 * DAY_MS).toISOString();
  const t7 = nowMs - 7 * DAY_MS;
  const t14 = nowMs - 14 * DAY_MS;
  const t30 = nowMs - 30 * DAY_MS;

  const [bundles, pkgAll, pkgPeriod, assigns, brigades, prodRes] = await Promise.all([
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("cut_bundles")
        .select("id, qty_total, product_id, rate_final")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("packaging_events")
        .select("bundle_id, packed_qty, defect_qty")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("packaging_events")
        .select("bundle_id, packed_qty, defect_qty, packaged_at")
        .eq("org_id", orgId)
        .gte("packaged_at", start30Iso)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("sewing_assignments")
        .select("bundle_id, qty")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("brigade_assignments")
        .select("bundle_id, qty, closed_qty, defect_qty, status")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    supabase.from("products").select("id, display, base_rate").eq("org_id", orgId),
  ]);

  const productDisplay = new Map<string, string>();
  const productBaseRate = new Map<string, number>();
  for (const p of ((prodRes.data ?? []) as any[])) {
    productDisplay.set(String(p.id), String(p.display ?? ""));
    productBaseRate.set(String(p.id), Number(p.base_rate ?? 0) || 0);
  }

  // Пачки: всего накроено, модель и ставка (rate_final пачки или базовая расценка модели)
  const bundleTotal = new Map<string, number>();
  const bundleProduct = new Map<string, string | null>();
  const bundleRate = new Map<string, number>();
  for (const b of bundles) {
    const id = String(b.id);
    const pid = b.product_id ? String(b.product_id) : null;
    bundleTotal.set(id, Number(b.qty_total ?? 0));
    bundleProduct.set(id, pid);
    const rf = b.rate_final != null ? Number(b.rate_final) : 0;
    bundleRate.set(id, rf > 0 ? rf : pid ? productBaseRate.get(pid) ?? 0 : 0);
  }

  // Закрыто упаковкой (упаковано + брак) по пачке
  const closedPkgByBundle = new Map<string, number>();
  for (const e of pkgAll) {
    const id = String(e.bundle_id ?? "");
    if (!id) continue;
    closedPkgByBundle.set(
      id,
      (closedPkgByBundle.get(id) ?? 0) + Number(e.packed_qty ?? 0) + Number(e.defect_qty ?? 0)
    );
  }

  // Выдано швеям (в работе)
  const assignedByBundle = new Map<string, number>();
  for (const a of assigns) {
    const id = String(a.bundle_id ?? "");
    if (!id) continue;
    assignedByBundle.set(id, (assignedByBundle.get(id) ?? 0) + Number(a.qty ?? 0));
  }

  // Бригадные выдачи: закрыто и в работе
  const closedBrigByBundle = new Map<string, number>();
  const inWorkBrigByBundle = new Map<string, number>();
  for (const a of brigades) {
    if (a.status === "cancelled") continue;
    const id = String(a.bundle_id ?? "");
    if (!id) continue;
    const qty = Number(a.qty ?? 0);
    const closed = Number(a.closed_qty ?? 0) + Number(a.defect_qty ?? 0);
    closedBrigByBundle.set(id, (closedBrigByBundle.get(id) ?? 0) + closed);
    if (a.status === "in_work") {
      inWorkBrigByBundle.set(id, (inWorkBrigByBundle.get(id) ?? 0) + Math.max(0, qty - closed));
    }
  }

  // Темп пошива за окна 7 / 14 / 30 суток (по упаковке + браку) — по моделям
  const pace7ByModel = new Map<string, number>();
  const pace14ByModel = new Map<string, number>();
  const pace30ByModel = new Map<string, number>();
  for (const e of pkgPeriod) {
    const qty = Number(e.packed_qty ?? 0) + Number(e.defect_qty ?? 0);
    if (!(qty > 0)) continue;
    const ts = new Date(e.packaged_at).getTime();
    if (!Number.isFinite(ts) || ts < t30) continue;
    const key = bundleProduct.get(String(e.bundle_id ?? "")) ?? "__none__";
    pace30ByModel.set(key, (pace30ByModel.get(key) ?? 0) + qty);
    if (ts >= t14) pace14ByModel.set(key, (pace14ByModel.get(key) ?? 0) + qty);
    if (ts >= t7) pace7ByModel.set(key, (pace7ByModel.get(key) ?? 0) + qty);
  }

  // Агрегаты по модели
  type Acc = { total: number; closed: number; remaining: number; inWork: number; free: number; fotRemain: number };
  const byModel = new Map<string, Acc>();
  const getAcc = (key: string): Acc => {
    let a = byModel.get(key);
    if (!a) {
      a = { total: 0, closed: 0, remaining: 0, inWork: 0, free: 0, fotRemain: 0 };
      byModel.set(key, a);
    }
    return a;
  };

  for (const [bid, total] of bundleTotal) {
    if (!(total > 0)) continue;
    const key = bundleProduct.get(bid) ?? "__none__";
    const closedPkg = closedPkgByBundle.get(bid) ?? 0;
    const closedBrig = closedBrigByBundle.get(bid) ?? 0;
    const closed = Math.min(total, closedPkg + closedBrig);
    const remaining = Math.max(0, total - closed);
    if (remaining <= 0) continue;

    const assigned = assignedByBundle.get(bid) ?? 0;
    const inWorkRegular = Math.max(0, Math.min(remaining, assigned - closedPkg));
    const inWorkBrig = Math.max(0, Math.min(remaining, inWorkBrigByBundle.get(bid) ?? 0));
    const inWork = Math.min(remaining, inWorkRegular + inWorkBrig);
    const free = Math.max(0, remaining - inWork);

    const a = getAcc(key);
    a.total += total;
    a.closed += closed;
    a.remaining += remaining;
    a.inWork += inWork;
    a.free += free;
    a.fotRemain += remaining * (bundleRate.get(bid) ?? 0);
  }

  const rows: ModelRow[] = [];
  for (const [key, a] of byModel) {
    if (a.remaining <= 0) continue;
    const display =
      key === "__none__"
        ? "Без модели"
        : productDisplay.get(key) ?? "Модель не найдена";
    rows.push({
      product_id: key === "__none__" ? null : key,
      display: display || "Без названия",
      total: Math.round(a.total),
      closed: Math.round(a.closed),
      remaining: Math.round(a.remaining),
      inWork: Math.round(a.inWork),
      free: Math.round(a.free),
      fotRemain: Math.round(a.fotRemain),
      pace7: (pace7ByModel.get(key) ?? 0) / 7,
      pace14: (pace14ByModel.get(key) ?? 0) / 14,
      pace30: (pace30ByModel.get(key) ?? 0) / 30,
      pace7Qty: Math.round(pace7ByModel.get(key) ?? 0),
      pace14Qty: Math.round(pace14ByModel.get(key) ?? 0),
      pace30Qty: Math.round(pace30ByModel.get(key) ?? 0),
    });
  }

  const totals: Totals = rows.reduce<Totals>(
    (t, r) => ({
      total: t.total + r.total,
      closed: t.closed + r.closed,
      remaining: t.remaining + r.remaining,
      inWork: t.inWork + r.inWork,
      free: t.free + r.free,
      fotRemain: t.fotRemain + r.fotRemain,
      pace7Qty: t.pace7Qty + r.pace7Qty,
      pace14Qty: t.pace14Qty + r.pace14Qty,
      pace30Qty: t.pace30Qty + r.pace30Qty,
    }),
    { total: 0, closed: 0, remaining: 0, inWork: 0, free: 0, fotRemain: 0, pace7Qty: 0, pace14Qty: 0, pace30Qty: 0 }
  );

  const asOf = new Date().toISOString().slice(0, 10);

  return (
    <main className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Достаточность кроя</h1>
        <div className="text-sm text-muted">
          На сколько времени хватит уже накроенного при текущем темпе пошива — для планирования загрузки швей.
        </div>
      </div>

      <CutSupplyClient rows={rows} totals={totals} asOf={asOf} />
    </main>
  );
}
