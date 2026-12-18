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
    .select('id, org_id')
    .eq('id', bundle_id)
    .single();
  if (fetchErr || !bundle) return NextResponse.json({ error: 'bundle_not_found' }, { status: 404 });

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();
  if (!profile || profile.org_id !== bundle.org_id) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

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

  return NextResponse.json({ ok: true });
}
