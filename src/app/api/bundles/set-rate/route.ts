import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const Schema = z.object({
  bundle_id: z.string().uuid(),
  rate_final: z.coerce.number().nonnegative(),
});

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // org_id текущего пользователя — чтобы нельзя было менять пачки чужой организации
  const { data: profile, error: eProf } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  if (eProf || !profile?.org_id) {
    return NextResponse.json({ error: "profile/org not found" }, { status: 400 });
  }
  const org_id = profile.org_id as string;

  const body = await req.json().catch(() => null);
  const parsed = Schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
  }

  const { bundle_id, rate_final } = parsed.data;

  const { data: bundle, error: bErr } = await supabase
    .from("cut_bundles")
    .select("id")
    .eq("id", bundle_id)
    .eq("org_id", org_id)
    .maybeSingle();

  if (bErr) return NextResponse.json({ error: bErr.message }, { status: 400 });
  if (!bundle) return NextResponse.json({ error: "Пачка не найдена" }, { status: 404 });

  const { error } = await supabase
    .from("cut_bundles")
    .update({ rate_final })
    .eq("id", bundle_id)
    .eq("org_id", org_id);

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  return NextResponse.json({ ok: true });
}
