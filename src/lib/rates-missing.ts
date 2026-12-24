import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Модели без расценок, но с движением за последние 2 месяца: по ним за этот срок уже брали крой
 * в работу (выдали швее / бригаде или уже что-то упаковали / списали в брак), а base_rate
 * не заполнена (null или 0). Более старое движение не считается — оно уже неактуально.
 */
export const MISSING_RATES_WINDOW_DAYS = 60;

/** Дата, раньше которой движение уже не считается актуальным (последние 60 дней). */
export function missingRatesCutoff(now: Date = new Date()): string {
  return new Date(now.getTime() - MISSING_RATES_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export type MissingRateModel = {
  id: string;
  display: string;
  kind: string | null;
  active: boolean;
  /** всего выдано швеям (шт) */
  assigned: number;
  /** упаковано (шт) */
  packed: number;
  /** брак (шт): упаковка + бригады */
  defect: number;
  /** выдано бригадам (шт, не отменённые) */
  brigade: number;
  /** последняя активность по пачке: выдача/упаковка/выдача бригаде */
  last_activity: string | null;
  /** число пачек с движением */
  bundles: number;
};

type BundleRef = { id: string; product_id: string | null };

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function maxDate(a: string | null, b: string | null | undefined): string | null {
  if (!b) return a;
  if (!a) return b;
  return new Date(b).getTime() > new Date(a).getTime() ? b : a;
}

/**
 * Возвращает список моделей без расценок с движением, отсортированный по названию.
 * Все ошибки Supabase глотаются: баннер/страница просто не покажут данные, layout не упадёт.
 */
export async function getModelsWithoutRates(
  supabase: SupabaseClient,
  orgId: string
): Promise<{ models: MissingRateModel[]; error: string | null }> {
  try {
    // 1) Модели без расценки (base_rate null или 0)
    const { data: products, error: pErr } = await supabase
      .from("products")
      .select("id, display, kind, base_rate, active")
      .eq("org_id", orgId)
      .order("display", { ascending: true });
    if (pErr) return { models: [], error: pErr.message };

    const missing = (products ?? []).filter((p: any) => !(Number(p.base_rate ?? 0) > 0));
    if (missing.length === 0) return { models: [], error: null };
    const missingIds = new Set(missing.map((p: any) => p.id as string));

    // 2) Пачки этих моделей
    const { data: bundles, error: bErr } = await supabase
      .from("cut_bundles")
      .select("id, product_id")
      .eq("org_id", orgId)
      .in("product_id", Array.from(missingIds));
    if (bErr) return { models: [], error: bErr.message };
    const bundleList = (bundles ?? []) as BundleRef[];
    if (bundleList.length === 0) return { models: [], error: null };
    const bundleToProduct = new Map<string, string>();
    for (const b of bundleList) if (b.product_id) bundleToProduct.set(b.id, b.product_id);
    const bundleIds = Array.from(bundleToProduct.keys());

    // 3) Движение по пачкам: выдачи швеям, упаковка, выдачи бригадам
    const agg = new Map<string, MissingRateModel>();
    const touched = new Set<string>();
    const ensure = (productId: string): MissingRateModel => {
      let m = agg.get(productId);
      if (!m) {
        const p = missing.find((x: any) => x.id === productId);
        m = {
          id: productId,
          display: String(p?.display ?? ""),
          kind: p?.kind ?? null,
          active: Boolean(p?.active),
          assigned: 0,
          packed: 0,
          defect: 0,
          brigade: 0,
          last_activity: null,
          bundles: 0,
        };
        agg.set(productId, m);
      }
      return m;
    };

    // Движение старше 2 месяцев не учитываем: такие модели уже неактуальны
    const cutoff = missingRatesCutoff();

    for (const part of chunk(bundleIds, 100)) {
      const [asgRes, pkgRes, brigRes] = await Promise.all([
        supabase
          .from("sewing_assignments")
          .select("bundle_id, qty, assigned_at")
          .eq("org_id", orgId)
          .in("bundle_id", part)
          .gte("assigned_at", cutoff),
        supabase
          .from("packaging_events")
          .select("bundle_id, packed_qty, defect_qty, packaged_at")
          .eq("org_id", orgId)
          .in("bundle_id", part)
          .gte("packaged_at", cutoff),
        supabase
          .from("brigade_assignments")
          .select("bundle_id, qty, defect_qty, assigned_at, status")
          .eq("org_id", orgId)
          .in("bundle_id", part)
          .gte("assigned_at", cutoff)
          .neq("status", "cancelled"),
      ]);
      // Таблица бригад может отсутствовать (миграция 20251220 не применена) — не считаем ошибкой
      // Остальные ошибки — тоже не роняем layout, просто пропускаем блок
      if (asgRes.error || pkgRes.error) continue;

      for (const a of asgRes.data ?? []) {
        const pid = bundleToProduct.get(a.bundle_id as string);
        if (!pid) continue;
        const m = ensure(pid);
        m.assigned += Number(a.qty ?? 0);
        m.last_activity = maxDate(m.last_activity, a.assigned_at as string | null);
        touched.add(`${pid}|${a.bundle_id}`);
      }
      for (const p of pkgRes.data ?? []) {
        const pid = bundleToProduct.get(p.bundle_id as string);
        if (!pid) continue;
        const packed = Number(p.packed_qty ?? 0);
        const defect = Number(p.defect_qty ?? 0);
        if (packed + defect <= 0) continue;
        const m = ensure(pid);
        m.packed += packed;
        m.defect += defect;
        m.last_activity = maxDate(m.last_activity, p.packaged_at as string | null);
        touched.add(`${pid}|${p.bundle_id}`);
      }
      for (const b of (brigRes.error ? [] : brigRes.data) ?? []) {
        const pid = bundleToProduct.get(b.bundle_id as string);
        if (!pid) continue;
        const m = ensure(pid);
        m.brigade += Number(b.qty ?? 0);
        m.defect += Number(b.defect_qty ?? 0);
        m.last_activity = maxDate(m.last_activity, b.assigned_at as string | null);
        touched.add(`${pid}|${b.bundle_id}`);
      }
    }

    // число пачек с движением по модели
    for (const key of touched) {
      const pid = key.split("|")[0];
      const m = agg.get(pid);
      if (m) m.bundles += 1;
    }

    const models = Array.from(agg.values())
      .filter((m) => m.assigned > 0 || m.packed > 0 || m.defect > 0 || m.brigade > 0)
      .sort((a, b) => a.display.localeCompare(b.display, "ru", { sensitivity: "base" }));
    return { models, error: null };
  } catch (e: any) {
    return { models: [], error: e?.message ?? String(e) };
  }
}
