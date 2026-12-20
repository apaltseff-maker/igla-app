import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { id: bundle_id } = (await req.json()) as { id: string };
  if (!bundle_id) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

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

  const { data: a } = await supabase.from('sewing_assignments').select('id').eq('bundle_id', bundle_id).limit(1);
  if (a?.length) return NextResponse.json({ error: 'По пачке уже была выдача швее, удалить нельзя' }, { status: 400 });

  const { data: p } = await supabase.from('packaging_events').select('id').eq('bundle_id', bundle_id).limit(1);
  if (p?.length) return NextResponse.json({ error: 'По пачке уже была упаковка, удалить нельзя' }, { status: 400 });

  // Пачка, выданная бригаде (пооперационный пошив), удалению не подлежит
  const { data: br, error: brErr } = await supabase
    .from('brigade_assignments')
    .select('id')
    .eq('bundle_id', bundle_id)
    .limit(1);
  if (!brErr && br?.length) {
    return NextResponse.json({ error: 'По пачке уже была выдача бригаде, удалить нельзя' }, { status: 400 });
  }

  await supabase.from('cut_items').delete().eq('bundle_id', bundle_id);
  await supabase.from('bundle_items').delete().eq('bundle_id', bundle_id);
  const { error: delErr } = await supabase.from('cut_bundles').delete().eq('id', bundle_id);
  if (delErr) return NextResponse.json({ error: delErr.message }, { status: 400 });

  return NextResponse.json({ ok: true });
}
