import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await req.json();
  const { id: bundle_id, patch } = body as { id: string; patch: Record<string, any> };

  if (!bundle_id || !patch) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const allowed = ['color', 'size', 'qty_total', 'cut_name', 'product_id'] as const;
  const safePatch: Record<string, any> = {};
  for (const k of allowed) if (k in patch) safePatch[k] = patch[k];

  if ('qty_total' in safePatch) {
    const q = Number(safePatch.qty_total);
    if (!Number.isFinite(q) || q <= 0) return NextResponse.json({ error: 'qty_invalid' }, { status: 400 });
    safePatch.qty_total = q;
  }

  const { data: bundle, error: fetchErr } = await supabase
    .from('cut_bundles')
    .select('id, org_id, qty_total')
    .eq('id', bundle_id)
    .single();
  if (fetchErr || !bundle) return NextResponse.json({ error: 'bundle_not_found' }, { status: 404 });

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();
  if (!profile || profile.org_id !== bundle.org_id) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  // Если меняется количество — не даём уйти ниже уже закрытого (упаковано + брак + закрыто бригадами)
  const qtyChanged = 'qty_total' in safePatch && Number(safePatch.qty_total) !== Number(bundle.qty_total ?? 0);
  if (qtyChanged && 'qty_total' in safePatch) {
    const [pkgRes, brigRes] = await Promise.all([
      supabase.from('packaging_events').select('packed_qty, defect_qty').eq('bundle_id', bundle_id),
      supabase.from('brigade_assignments').select('closed_qty, defect_qty, status').eq('bundle_id', bundle_id),
    ]);
    let closed = 0;
    for (const p of pkgRes.data ?? []) closed += Number(p.packed_qty ?? 0) + Number(p.defect_qty ?? 0);
    if (!brigRes.error) {
      for (const b of brigRes.data ?? []) {
        if (b.status === 'cancelled') continue;
        closed += Number(b.closed_qty ?? 0) + Number(b.defect_qty ?? 0);
      }
    }
    if (Number(safePatch.qty_total) < closed) {
      return NextResponse.json(
        { error: `Нельзя уменьшить пачку: уже закрыто ${closed} шт (упаковано + брак). Минимум — ${closed} шт.` },
        { status: 400 }
      );
    }
  }

  if ('product_id' in safePatch && safePatch.product_id) {
    const { data: product } = await supabase
      .from('products')
      .select('display')
      .eq('id', safePatch.product_id)
      .single();
    safePatch.cut_name = product?.display ?? safePatch.cut_name;
  }

  const { error } = await supabase.from('cut_bundles').update(safePatch).eq('id', bundle_id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  // Количество пачки изменилось — синхронизируем позицию (qty = в пачке + брак ткани) и bundle_items
  if (qtyChanged && 'qty_total' in safePatch) {
    const newTotal = Number(safePatch.qty_total);
    const [{ data: items }, { data: bitems }] = await Promise.all([
      supabase.from('cut_items').select('id, waste_qty').eq('bundle_id', bundle_id),
      supabase.from('bundle_items').select('id').eq('bundle_id', bundle_id),
    ]);
    for (const it of items ?? []) {
      const waste = Math.max(0, Number(it.waste_qty ?? 0) || 0);
      await supabase.from('cut_items').update({ qty: newTotal + waste }).eq('id', it.id);
    }
    for (const bi of bitems ?? []) {
      await supabase.from('bundle_items').update({ qty: newTotal }).eq('id', bi.id);
    }
  }

  return NextResponse.json({ ok: true });
}
