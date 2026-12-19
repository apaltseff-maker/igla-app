import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AnalyticsClient, type MonthFact, type ProductRate } from "./ui";

export const dynamic = "force-dynamic";

/** YYYY-MM для последних N месяцев (включая текущий), по UTC — как в дашборде. */
function lastMonths(n: number): string[] {
  const now = new Date();
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

export default async function AnalyticsPage() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();

  if (!profile?.org_id) {
    return (
      <main className="p-6">
        <div className="text-red-600">У вас нет организации. Обратитесь к администратору.</div>
      </main>
    );
  }
  const orgId = profile.org_id as string;

  const months = lastMonths(6);
  const sinceIso = `${months[0]}-01T00:00:00.000Z`;

  const [prodRes, events] = await Promise.all([
    supabase
      .from("products")
      .select("id, display, base_rate, active")
      .eq("org_id", orgId)
      .eq("active", true)
      .order("display"),
    // PostgREST режет ответ по max-rows, поэтому читаем события упаковки страницами
    (async () => {
      const PAGE = 1000;
      const all: any[] = [];
      for (let from = 0; from < 50000; from += PAGE) {
        const { data, error } = await supabase
          .from("packaging_events")
          .select("packed_qty, packaged_at, bundle_id")
          .eq("org_id", orgId)
          .gte("packaged_at", sinceIso)
          .order("packaged_at", { ascending: true })
          .range(from, from + PAGE - 1);
        if (error || !data || data.length === 0) break;
        all.push(...data);
        if (data.length < PAGE) break;
      }
      return all;
    })(),
  ]);

  const productRows = (prodRes.data ?? []) as any[];

  const products: ProductRate[] = productRows
    .filter((p) => p.base_rate != null && Number(p.base_rate) > 0)
    .map((p) => ({
      id: String(p.id),
      display: String(p.display ?? ""),
      base_rate: Number(p.base_rate),
    }));

  const baseRateByProduct = new Map<string, number | null>(
    productRows.map((p) => [String(p.id), p.base_rate != null ? Number(p.base_rate) : null])
  );

  // Пачки за период → product_id и индивидуальная ставка rate_final
  const bundleIds = [...new Set(events.map((e) => e.bundle_id).filter(Boolean))] as string[];
  const bundleMap = new Map<string, { product_id: string | null; rate_final: number | null }>();
  for (let i = 0; i < bundleIds.length; i += 200) {
    const chunk = bundleIds.slice(i, i + 200);
    const { data: bs } = await supabase
      .from("cut_bundles")
      .select("id, product_id, rate_final")
      .eq("org_id", orgId)
      .in("id", chunk);
    for (const b of (bs ?? []) as any[]) {
      bundleMap.set(String(b.id), {
        product_id: b.product_id ? String(b.product_id) : null,
        rate_final: b.rate_final != null ? Number(b.rate_final) : null,
      });
    }
  }

  // Факт по месяцам: упаковано шт и начислено швеям (кол-во × ставка пачки/модели)
  const factByMonth = new Map<string, { packed: number; amount: number }>();
  for (const e of events) {
    const m = String(e.packaged_at ?? "").slice(0, 7);
    if (!m) continue;
    const qty = Number(e.packed_qty ?? 0);
    if (!(qty > 0)) continue;
    const b = bundleMap.get(String(e.bundle_id ?? ""));
    if (!b) continue;
    const rate =
      b.rate_final ?? (b.product_id ? baseRateByProduct.get(b.product_id) ?? null : null) ?? 0;
    const cur = factByMonth.get(m) ?? { packed: 0, amount: 0 };
    cur.packed += qty;
    cur.amount += qty * rate;
    factByMonth.set(m, cur);
  }

  const monthFacts: MonthFact[] = months.map((m) => {
    const f = factByMonth.get(m);
    return {
      month: m,
      packed: f?.packed ?? 0,
      amount: Math.round((f?.amount ?? 0) * 100) / 100,
    };
  });

  return (
    <main className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Аналитика</h1>
          <div className="text-sm text-gray-600">Себестоимость пошива и структура затрат</div>
        </div>
      </div>

      <AnalyticsClient products={products} monthFacts={monthFacts} />
    </main>
  );
}
