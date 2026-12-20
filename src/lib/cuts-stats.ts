import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk, mapLimit } from "@/lib/async";

export type CutStatsRow = {
  id: string;
  cut_date: string | null;
  cut_name: string | null;
  note: string | null;
  cutter_employee_id: string | null;
  cutter_name: string | null;
  org_id: string;
  cut_status: string;
  bundles_count: number;
  items_count: number;
  total_qty: number;
  assigned_qty: number;
  packed_qty: number;
};

type RpcRow = Partial<CutStatsRow> & { id: string };

/** Параллельность запросов к БД (PostgREST хорошо держит несколько одновременных чанков). */
const CONCURRENCY = 4;

/**
 * Список кроёв со статистикой.
 *
 * RPC cuts_list_with_stats в старой версии (до миграции 20250224) из-за fan-out джойнов
 * завышал total_qty / assigned_qty / packed_qty (например 386 вместо 100 шт).
 * Поэтому здесь агрегаты ВСЕГДА пересчитываются по таблицам-источникам:
 *   total_qty    = SUM(cut_bundles.qty_total) по крою
 *   assigned_qty = SUM(sewing_assignments.qty) по пачкам кроя
 *   packed_qty   = SUM(packaging_events.packed_qty) по пачкам кроя
 * Фильтр по модели (p_product_id), поиск и статус считаются на стороне кода, чтобы
 * не зависеть от того, применена ли миграция с новым параметром p_product_id.
 *
 * Чанковые запросы (шаг 1 и шаг 2) выполняются параллельно с ограничением CONCURRENCY.
 */
export async function fetchCutsWithStats(
  supabase: SupabaseClient,
  opts: { orgId: string; q?: string | null; productId?: string | null }
): Promise<{ rows: CutStatsRow[]; error: string | null }> {
  const { orgId, q, productId } = opts;

  // Последняя версия RPC (20250224) принимает p_product_id и уже фильтрует по модели в SQL;
  // если функция ещё старая (без третьего параметра) — откатываемся на вызов из двух аргументов.
  let rpcRaw: unknown = null;
  let rpcErr: { message: string; code?: string } | null = null;
  if (productId) {
    const full = await supabase.rpc("cuts_list_with_stats", {
      p_cutter_employee_id: null,
      p_q: q || null,
      p_product_id: productId,
    });
    if (!full.error) {
      rpcRaw = full.data;
    } else if (full.error.code === "PGRST202" || /p_product_id/i.test(full.error.message)) {
      const legacy = await supabase.rpc("cuts_list_with_stats", {
        p_cutter_employee_id: null,
        p_q: q || null,
      });
      rpcRaw = legacy.data;
      rpcErr = legacy.error;
    } else {
      rpcErr = full.error;
    }
  } else {
    const res = await supabase.rpc("cuts_list_with_stats", {
      p_cutter_employee_id: null,
      p_q: q || null,
    });
    rpcRaw = res.data;
    rpcErr = res.error;
  }

  if (rpcErr) {
    return { rows: [], error: rpcErr.message };
  }

  let rows: CutStatsRow[] = ((rpcRaw as RpcRow[]) ?? []).map((r) => ({
    id: r.id,
    cut_date: r.cut_date ?? null,
    cut_name: r.cut_name ?? null,
    note: r.note ?? null,
    cutter_employee_id: r.cutter_employee_id ?? null,
    cutter_name: r.cutter_name ?? null,
    org_id: r.org_id ?? orgId,
    cut_status: r.cut_status ?? "Пустой",
    bundles_count: Number(r.bundles_count ?? 0),
    items_count: Number(r.items_count ?? 0),
    total_qty: Number(r.total_qty ?? 0),
    assigned_qty: Number(r.assigned_qty ?? 0),
    packed_qty: Number(r.packed_qty ?? 0),
  }));

  if (rows.length === 0) return { rows: [], error: null };

  const cutIds = rows.map((r) => r.id);
  const productIdsByCut: Record<string, Set<string>> = {};
  const totalByCut: Record<string, number> = {};
  const bundlesByCut: Record<string, number> = {};
  const bundleIdsByCut: Record<string, string[]> = {};
  const allBundleIds: string[] = [];

  // 1) Все пачки по этим кроям (пересчёт total_qty и фильтр по модели) — чанками параллельно
  const bundleChunks = await mapLimit(chunk(cutIds, 60), CONCURRENCY, async (idsPart) => {
    const { data, error } = await supabase
      .from("cut_bundles")
      .select("id, cut_id, qty_total, product_id")
      .eq("org_id", orgId)
      .in("cut_id", idsPart);
    if (error) throw new Error(error.message);
    return (data ?? []) as { id: string; cut_id: string; qty_total: number | null; product_id: string | null }[];
  }).catch((e: Error) => e);

  if (bundleChunks instanceof Error) return { rows: [], error: bundleChunks.message };

  for (const bundles of bundleChunks) {
    for (const b of bundles) {
      const cid = b.cut_id;
      const bid = b.id;
      totalByCut[cid] = (totalByCut[cid] ?? 0) + Number(b.qty_total ?? 0);
      bundlesByCut[cid] = (bundlesByCut[cid] ?? 0) + 1;
      (bundleIdsByCut[cid] ??= []).push(bid);
      allBundleIds.push(bid);
      if (b.product_id) {
        (productIdsByCut[cid] ??= new Set()).add(b.product_id);
      }
    }
  }

  // 2) Выдачи и упаковка по этим пачкам (чанками, параллельно; с фильтром по org_id)
  const assignedByBundle: Record<string, number> = {};
  const packedByBundle: Record<string, number> = {};

  const bundleParts = chunk(allBundleIds, 60);
  const partResults = await mapLimit(bundleParts, CONCURRENCY, async (bundleIdsPart) => {
    const [{ data: assigns, error: aErr }, { data: packs, error: pErr }] = await Promise.all([
      supabase
        .from("sewing_assignments")
        .select("bundle_id, qty")
        .eq("org_id", orgId)
        .in("bundle_id", bundleIdsPart),
      supabase
        .from("packaging_events")
        .select("bundle_id, packed_qty")
        .eq("org_id", orgId)
        .in("bundle_id", bundleIdsPart),
    ]);
    if (aErr) throw new Error(aErr.message);
    if (pErr) throw new Error(pErr.message);
    return { assigns: assigns ?? [], packs: packs ?? [] };
  }).catch((e: Error) => e);

  if (partResults instanceof Error) return { rows: [], error: partResults.message };

  for (const { assigns, packs } of partResults) {
    for (const a of assigns) {
      const bid = a.bundle_id as string;
      assignedByBundle[bid] = (assignedByBundle[bid] ?? 0) + Number(a.qty ?? 0);
    }
    for (const p of packs) {
      const bid = p.bundle_id as string;
      packedByBundle[bid] = (packedByBundle[bid] ?? 0) + Number(p.packed_qty ?? 0);
    }
  }

  for (const row of rows) {
    const bids = bundleIdsByCut[row.id] ?? [];
    row.bundles_count = bundlesByCut[row.id] ?? 0;
    row.total_qty = totalByCut[row.id] ?? 0;
    row.assigned_qty = bids.reduce((s, bid) => s + (assignedByBundle[bid] ?? 0), 0);
    row.packed_qty = bids.reduce((s, bid) => s + (packedByBundle[bid] ?? 0), 0);
    row.cut_status = row.bundles_count === 0 ? "Пустой" : row.assigned_qty > 0 ? "В работе" : "Не выдан";
  }

  // 3) Фильтр по модели: оставить крои, где есть пачка с product_id
  if (productId) {
    rows = rows.filter((r) => productIdsByCut[r.id]?.has(productId));
  }

  return { rows, error: null };
}
