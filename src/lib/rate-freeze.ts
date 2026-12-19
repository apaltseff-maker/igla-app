import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Фиксирует старую расценку для пачек, по которым уже есть упаковка.
 *
 * Зачем: ЗП швей считается как COALESCE(cut_bundles.rate_final, products.base_rate).
 * Пока у пачки rate_final пустой, смена расценки модели (products.base_rate) пересчитывает
 * задним числом и уже закрытые пачки. Чтобы «старые» деньги остались старой суммой, перед
 * изменением base_rate проставляем таким пачкам rate_final = старой расценке модели.
 *
 * Трогаем только пачки с rate_final IS NULL (уже зафиксированные вручную не меняем)
 * и только те, что участвовали в упаковке (packaging_events).
 *
 * @param ratesByProduct product_id -> старая base_rate (её и замораживаем)
 */
export async function freezePackedBundles(
  supabase: SupabaseClient,
  orgId: string,
  ratesByProduct: Map<string, number>
): Promise<{ frozen: number; error?: string }> {
  const entries = [...ratesByProduct.entries()].filter(
    ([id, rate]) => !!id && Number.isFinite(rate) && rate > 0
  );
  if (entries.length === 0) return { frozen: 0 };

  const productIds = entries.map(([id]) => id);
  const rateOf = new Map(entries);
  let frozen = 0;

  // chunks: product_id IN (...) — 50 за раз, чтобы не упереться в лимит длины URL
  for (let i = 0; i < productIds.length; i += 50) {
    const part = productIds.slice(i, i + 50);
    const { data, error } = await supabase
      .from("cut_bundles")
      .select("id, product_id, packaging_events!inner(id)")
      .eq("org_id", orgId)
      .in("product_id", part)
      .is("rate_final", null);

    if (error) {
      return { frozen, error: error.message };
    }

    const byProduct = new Map<string, string[]>();
    for (const b of (data ?? []) as any[]) {
      const pid = String(b.product_id ?? "");
      if (!pid) continue;
      const list = byProduct.get(pid) ?? [];
      list.push(String(b.id));
      byProduct.set(pid, list);
    }

    for (const [pid, ids] of byProduct) {
      const oldRate = rateOf.get(pid) ?? 0;
      if (!(oldRate > 0)) continue;
      // обновляем чанками по 200 id
      for (let j = 0; j < ids.length; j += 200) {
        const chunk = ids.slice(j, j + 200);
        const { error: eUpd } = await supabase
          .from("cut_bundles")
          .update({ rate_final: oldRate })
          .eq("org_id", orgId)
          .in("id", chunk)
          .is("rate_final", null);
        if (eUpd) return { frozen, error: eUpd.message };
        frozen += chunk.length;
      }
    }
  }

  return { frozen };
}
