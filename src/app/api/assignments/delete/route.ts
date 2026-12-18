import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';

const Schema = z.object({
  assignment_id: z.string().uuid(),
});

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = Schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'invalid payload' }, { status: 400 });

  const { assignment_id } = parsed.data;

  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();
  if (!profile?.org_id) return NextResponse.json({ error: 'no_org' }, { status: 400 });

  const { data: asg, error: asgErr } = await supabase
    .from('sewing_assignments')
    .select('id, org_id, bundle_id, sewer_employee_id')
    .eq('id', assignment_id)
    .single();

  if (asgErr) return NextResponse.json({ error: asgErr.message }, { status: 400 });
  if (asg.org_id !== profile.org_id) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const { count, error: pkgErr } = await supabase
    .from('packaging_events')
    .select('id', { count: 'exact', head: true })
    .eq('bundle_id', asg.bundle_id)
    .eq('sewer_employee_id', asg.sewer_employee_id);

  if (pkgErr) return NextResponse.json({ error: pkgErr.message }, { status: 400 });
  if ((count ?? 0) > 0) {
    return NextResponse.json({ error: 'Удалить нельзя: по этой выдаче уже есть упаковка (номер партии на упаковке)' }, { status: 409 });
  }

  const { error: delErr } = await supabase.from('sewing_assignments').delete().eq('id', assignment_id);
  if (delErr) return NextResponse.json({ error: delErr.message }, { status: 400 });

  return NextResponse.json({ ok: true });
}
