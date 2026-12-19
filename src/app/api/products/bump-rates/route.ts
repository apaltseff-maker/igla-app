import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { freezePackedBundles } from "@/lib/rate-freeze";

function round2(v: number) {
  return Math.round(v * 100) / 100;
}

/**
 * Массовое изменение расценок в процентах.
 * body: { percent: number, include_bundle_rates?: boolean }
 *  - products.base_rate (активные модели с расценкой > 0)
 *  - cut_bundles.rate_final (индивидуальные расценки пачек), если include_bundle_rates=true
 */
export async function POST(req: Request) {
  const supabase = await createClient();

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) {
    return NextResponse.json({ error: "Не авторизован" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const rawPercent = Number(body?.percent);
  const includeBundleRates = body?.include_bundle_rates === true;

  if (!Number.isFinite(rawPercent) || rawPercent === 0) {
    return NextResponse.json({ error: "Укажите процент изменения (например 10 или -5)" }, { status: 400 });
  }
  if (rawPercent < -90 || rawPercent > 500) {
    return NextResponse.json({ error: "Процент должен быть от -90 до 500" }, { status: 400 });
  }

  const { data: profile, error: eProf } = await supabase
    .from("profiles")
    .select("org_id")
    .single();

  if (eProf || !profile?.org_id) {
    return NextResponse.json({ error: "Не удалось определить org_id" }, { status: 401 });
  }
  const org_id = profile.org_id as string;

  const multiplier = 1 + rawPercent / 100;

  // 1) Базовые расценки моделей (активные, с расценкой)
  const { data: products, error: eProd } = await supabase
    .from("products")
    .select("id, display, base_rate")
    .eq("org_id", org_id)
    .eq("active", true)
    .not("base_rate", "is", null);

  if (eProd) {
    return NextResponse.json({ error: eProd.message }, { status: 500 });
  }

  let updatedProducts = 0;
  const changes: { id: string; display: string; old_rate: number; new_rate: number }[] = [];
  const failed: string[] = [];

  // 0) Фиксируем старые расценки у пачек, которые уже упакованы:
  //    их ЗП останется по старой ставке, новая применится только к новым пачкам.
  const freezeMap = new Map<string, number>();
  for (const p of products ?? []) {
    const oldRate = Number(p.base_rate ?? 0);
    if (Number.isFinite(oldRate) && oldRate > 0) freezeMap.set(String(p.id), oldRate);
  }
  const freezeRes = await freezePackedBundles(supabase, org_id, freezeMap);
  if (freezeRes.error) {
    return NextResponse.json(
      { error: `Не удалось зафиксировать старые расценки по упакованным пачкам: ${freezeRes.error}` },
      { status: 500 }
    );
  }

  for (const p of products ?? []) {
    const oldRate = Number(p.base_rate ?? 0);
    if (!Number.isFinite(oldRate) || oldRate <= 0) continue;
    const newRate = Math.max(0.01, round2(oldRate * multiplier));
    if (newRate === oldRate) continue;

    const { error } = await supabase
      .from("products")
      .update({ base_rate: newRate })
      .eq("id", p.id)
      .eq("org_id", org_id);

    if (error) {
      failed.push(`${p.display}: ${error.message}`);
      continue;
    }
    updatedProducts++;
    changes.push({ id: p.id, display: p.display, old_rate: oldRate, new_rate: newRate });
  }

  // 2) Индивидуальные расценки пачек (rate_final), если попросили.
  //    Упакованные пачки (с событиями упаковки) не трогаем: по ним ЗП уже начислена.
  //    Ставка у таких пачек теперь зафиксирована в rate_final (старая) — она должна остаться.
  let updatedBundles = 0;
  if (includeBundleRates) {
    const { data: bundles, error: eBundles } = await supabase
      .from("cut_bundles")
      .select("id, rate_final")
      .eq("org_id", org_id)
      .not("rate_final", "is", null);

    if (eBundles) {
      return NextResponse.json(
        { error: `Модели обновлены (${updatedProducts}), но пачки не удалось загрузить: ${eBundles.message}` },
        { status: 500 }
      );
    }

    // ID упакованных пачек — их ставку не меняем
    const packedIds = await getPackedBundleIds(supabase, org_id);

    for (const b of bundles ?? []) {
      const oldRate = Number(b.rate_final ?? 0);
      if (!Number.isFinite(oldRate) || oldRate <= 0) continue;
      if (packedIds.has(String(b.id))) continue;
      const newRate = Math.max(0.01, round2(oldRate * multiplier));
      if (newRate === oldRate) continue;

      const { error } = await supabase
        .from("cut_bundles")
        .update({ rate_final: newRate })
        .eq("id", b.id)
        .eq("org_id", org_id);

      if (!error) updatedBundles++;
    }
  }

  if (updatedProducts === 0 && updatedBundles === 0 && failed.length > 0) {
    return NextResponse.json({ error: `Не удалось обновить: ${failed.slice(0, 3).join("; ")}` }, { status: 500 });
  }

  revalidatePath("/app/products");
  revalidatePath("/app/payroll");

  return NextResponse.json({
    ok: true,
    percent: rawPercent,
    updated_products: updatedProducts,
    updated_bundles: updatedBundles,
    frozen_bundles: freezeRes.frozen,
    failed,
    changes,
  });
}

/** Множество id пачек, по которым уже есть упаковка (события packaging_events). */
async function getPackedBundleIds(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from("cut_bundles")
    .select("id, packaging_events!inner(id)")
    .eq("org_id", orgId);
  if (error) return new Set();
  return new Set(((data ?? []) as any[]).map((b) => String(b.id)));
}
