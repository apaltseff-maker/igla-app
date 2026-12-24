import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await req.json();
  const { id, patch } = body as { id: string; patch: Record<string, any> };

  if (!id || !patch) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  // разрешаем менять только эти поля
  const allowed = ['color', 'size', 'qty', 'waste_qty', 'waste_reason', 'product_id'] as const;
  const safePatch: Record<string, any> = {};
  for (const k of allowed) if (k in patch) safePatch[k] = patch[k];

  // валидации
  if ('qty' in safePatch) {
    const q = Number(safePatch.qty);
    if (!Number.isFinite(q) || q <= 0) return NextResponse.json({ error: 'qty_invalid' }, { status: 400 });
    safePatch.qty = q;
  }
  if ('waste_qty' in safePatch) {
    const w = Number(safePatch.waste_qty);
    if (!Number.isFinite(w) || w < 0) return NextResponse.json({ error: 'waste_invalid' }, { status: 400 });
    safePatch.waste_qty = w;
  }

  const { data: item, error: fetchErr } = await supabase
    .from('cut_items')
    .select('bundle_id, qty, waste_qty, org_id')
    .eq('id', id)
    .single();
  if (fetchErr || !item) return NextResponse.json({ error: 'item_not_found' }, { status: 404 });

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();
  if (!profile?.org_id || (item.org_id && item.org_id !== profile.org_id)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  // Синхронизация пачки: «в пачке» = qty − waste_qty. Если меняется qty или waste_qty —
  // проверяем, что в пачке не меньше уже закрытого (упаковано + брак + закрыто бригадами).
  const newQty = 'qty' in safePatch ? Number(safePatch.qty) : Number(item.qty ?? 0);
  const newWaste = 'waste_qty' in safePatch ? Number(safePatch.waste_qty) : Number(item.waste_qty ?? 0);
  const newInBundle = Math.max(0, newQty - newWaste);
  const qtyChanged = ('qty' in safePatch && newQty !== Number(item.qty ?? 0)) || ('waste_qty' in safePatch && newWaste !== Number(item.waste_qty ?? 0));
  if (qtyChanged && item.bundle_id) {
    const [pkgRes, brigRes] = await Promise.all([
      supabase.from('packaging_events').select('packed_qty, defect_qty').eq('bundle_id', item.bundle_id),
      supabase.from('brigade_assignments').select('closed_qty, defect_qty, status').eq('bundle_id', item.bundle_id),
    ]);
    let closed = 0;
    for (const p of pkgRes.data ?? []) closed += Number(p.packed_qty ?? 0) + Number(p.defect_qty ?? 0);
    if (!brigRes.error) {
      for (const b of brigRes.data ?? []) {
        if (b.status === 'cancelled') continue;
        closed += Number(b.closed_qty ?? 0) + Number(b.defect_qty ?? 0);
      }
    }
    if (newInBundle < closed) {
      return NextResponse.json(
        { error: `Нельзя уменьшить: в пачке уже закрыто ${closed} шт (упаковано + брак). В пачке должно остаться не меньше ${closed} шт.` },
        { status: 400 }
      );
    }
  }

  const { error } = await supabase.from('cut_items').update(safePatch).eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  if (qtyChanged && item.bundle_id) {
    const { error: bErr } = await supabase
      .from('cut_bundles')
      .update({ qty_total: newInBundle })
      .eq('id', item.bundle_id);
    if (bErr) return NextResponse.json({ error: `Позиция сохранена, но пачка не обновилась: ${bErr.message}` }, { status: 400 });
  }

  // при смене модели — синхронизировать пачку (product_id, cut_name)
  if ('product_id' in safePatch && safePatch.product_id && item.bundle_id) {
    const { data: product } = await supabase
      .from('products')
      .select('display')
      .eq('id', safePatch.product_id)
      .single();
    await supabase
      .from('cut_bundles')
      .update({ product_id: safePatch.product_id, cut_name: product?.display ?? null })
      .eq('id', item.bundle_id);
  }

  return NextResponse.json({ ok: true });
}
