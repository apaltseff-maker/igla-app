import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Корректировка пачки кроя (карта кроя): изменить количество в пачке или списать остаток в брак.
 * Работает и для пачек, по которым уже есть движение (выдача швее, упаковка, бригада),
 * — такие пачки нельзя удалить, но можно уменьшить до фактического остатка.
 *
 * Тело запроса:
 *   { id: string, qty_total?: number }     — новое количество в пачке (шт)
 *   { id: string, write_off_qty?: number } — списать ещё столько шт (в брак / утеряно)
 *
 * Правила:
 *   накроено (qty_total) не может стать меньше уже закрытого:
 *   упаковано + брак упаковки/бригад + закрыто бригадами.
 *   Меняется только cut_bundles.qty_total и (если у пачки одна позиция) cut_items.qty / bundle_items.qty —
 *   события упаковки не создаются, поэтому ЗП, темп и «швеи за 30 дней» не искажаются.
 */

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function isMissingTable(error: { code?: string | null } | null | undefined) {
  return !!error && ["42P01", "PGRST205", "PGRST204", "42703"].includes(error.code ?? "");
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as
    | { id?: string; qty_total?: unknown; write_off_qty?: unknown }
    | null;
  if (!body || !body.id) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const bundleId = String(body.id);

  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  const orgId = profile?.org_id as string | null | undefined;
  if (!orgId) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const { data: bundle, error: bErr } = await supabase
    .from("cut_bundles")
    .select("id, org_id, qty_total, bundle_no")
    .eq("id", bundleId)
    .eq("org_id", orgId)
    .maybeSingle();
  if (bErr) return NextResponse.json({ error: bErr.message }, { status: 400 });
  if (!bundle) return NextResponse.json({ error: "Пачка не найдена" }, { status: 404 });

  const currentTotal = Number(bundle.qty_total ?? 0) || 0;

  // Движения: упаковка (packed/defect), бригады (закрыто, брак)
  const [pkgRes, brigRes] = await Promise.all([
    supabase.from("packaging_events").select("packed_qty, defect_qty").eq("org_id", orgId).eq("bundle_id", bundleId),
    supabase
      .from("brigade_assignments")
      .select("qty, closed_qty, defect_qty, status")
      .eq("org_id", orgId)
      .eq("bundle_id", bundleId)
      .neq("status", "cancelled"),
  ]);
  if (pkgRes.error) return NextResponse.json({ error: pkgRes.error.message }, { status: 400 });
  if (brigRes.error && !isMissingTable(brigRes.error)) {
    return NextResponse.json({ error: brigRes.error.message }, { status: 400 });
  }

  let packed = 0;
  let defect = 0;
  for (const p of pkgRes.data ?? []) {
    packed += Number(p.packed_qty ?? 0) || 0;
    defect += Number(p.defect_qty ?? 0) || 0;
  }
  let brigClosed = 0;
  for (const b of brigRes.error ? [] : brigRes.data ?? []) {
    brigClosed += (Number(b.closed_qty ?? 0) || 0) + (Number(b.defect_qty ?? 0) || 0);
  }

  const closed = Math.min(currentTotal, Math.max(0, packed + defect + brigClosed));
  const remaining = Math.max(0, currentTotal - closed);

  const hasNew = body.qty_total !== undefined && body.qty_total !== null && body.qty_total !== "";
  const hasWriteOff = body.write_off_qty !== undefined && body.write_off_qty !== null && body.write_off_qty !== "";
  if (hasNew === hasWriteOff) {
    return NextResponse.json({ error: "Укажите либо новое количество, либо сколько списать" }, { status: 400 });
  }

  // Исходное «Раскроили» пачки — чтобы можно было вернуть количество, если списали лишнее
  const { data: itemRows } = await supabase
    .from("cut_items")
    .select("id, qty, waste_qty")
    .eq("org_id", orgId)
    .eq("bundle_id", bundleId);
  let originalCut = currentTotal;
  let hasLinkedItems = false;
  for (const it of itemRows ?? []) {
    hasLinkedItems = true;
    const qty = Number(it.qty ?? 0) || 0;
    const waste = Math.max(0, Number(it.waste_qty ?? 0) || 0);
    originalCut = Math.max(originalCut, qty - waste);
  }
  // Итог не меньше закрытого и не больше исходного «Раскроили» (можно вернуть ошибочно списанное)
  const maxAllowed = Math.max(currentTotal, originalCut);

  let newTotal: number;
  if (hasNew) {
    const q = Number(body.qty_total);
    if (!Number.isFinite(q) || !Number.isInteger(q) || q <= 0) {
      return NextResponse.json({ error: "Количество должно быть целым числом больше 0" }, { status: 400 });
    }
    newTotal = q;
  } else {
    const w = Number(body.write_off_qty);
    if (!Number.isFinite(w) || !Number.isInteger(w) || w <= 0) {
      return NextResponse.json({ error: "Списать можно целое число больше 0" }, { status: 400 });
    }
    newTotal = currentTotal - w;
  }

  if (newTotal < closed) {
    return NextResponse.json(
      {
        error:
          `Нельзя уменьшить пачку до ${newTotal} шт: уже закрыто ${closed} шт ` +
          `(упаковано ${packed}, брак ${defect}, закрыто бригадами ${brigClosed}). Остаток к списанию — не больше ${remaining} шт.`,
      },
      { status: 400 }
    );
  }
  if (newTotal > maxAllowed) {
    return NextResponse.json(
      {
        error: hasLinkedItems
          ? `Нельзя увеличить пачку до ${newTotal} шт: раскроено ${maxAllowed} шт.`
          : `Нельзя увеличить пачку до ${newTotal} шт: сейчас ${currentTotal} шт.`,
      },
      { status: 400 }
    );
  }

  const { error: updErr } = await supabase
    .from("cut_bundles")
    .update({ qty_total: newTotal })
    .eq("id", bundleId)
    .eq("org_id", orgId);
  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 400 });

  // Синхронизация позиций пачки. cut_items.qty = «Раскроили», «в пачке» = qty − waste_qty,
  // поэтому qty позиции = новое количество в пачке + брак ткани.
  let syncedItems = 0;
  for (const it of itemRows ?? []) {
    const waste = Math.max(0, Number(it.waste_qty ?? 0) || 0);
    const { error: itErr } = await supabase
      .from("cut_items")
      .update({ qty: newTotal + waste })
      .eq("id", (it as { id: string }).id)
      .eq("org_id", orgId);
    if (itErr) return NextResponse.json({ error: itErr.message }, { status: 400 });
    syncedItems++;
  }
  const { data: bitems, error: biReadErr } = await supabase
    .from("bundle_items")
    .select("id")
    .in("bundle_id", chunk([bundleId], 50)[0]);
  if (biReadErr && !isMissingTable(biReadErr)) {
    return NextResponse.json({ error: biReadErr.message }, { status: 400 });
  }
  for (const bi of biReadErr ? [] : bitems ?? []) {
    const { error: biErr } = await supabase
      .from("bundle_items")
      .update({ qty: newTotal })
      .eq("id", bi.id);
    if (biErr && !isMissingTable(biErr)) return NextResponse.json({ error: biErr.message }, { status: 400 });
  }

  return NextResponse.json({
    ok: true,
    previous_qty: currentTotal,
    qty_total: newTotal,
    packed,
    defect,
    brig_closed: brigClosed,
    closed,
    written_off: Math.max(0, currentTotal - newTotal),
    synced_cut_items: syncedItems,
  });
}
