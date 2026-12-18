import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const display = typeof body?.display === 'string' ? body.display.trim() : '';
  const kind = typeof body?.kind === 'string' ? body.kind.trim() : 'платье';

  if (!display) return NextResponse.json({ error: 'display обязателен' }, { status: 400 });

  const { data: profile, error: eProf } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();

  if (eProf || !profile?.org_id) return NextResponse.json({ error: 'no_org' }, { status: 400 });

  const { data, error } = await supabase
    .from('products')
    .insert({ org_id: profile.org_id, display, kind, active: true })
    .select('id')
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ id: data.id });
}
