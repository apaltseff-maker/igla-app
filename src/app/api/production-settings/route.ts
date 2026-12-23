import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getOrgId, loadProductionSettings, saveProductionHourlyRate } from "@/lib/brigades-server";

export const dynamic = "force-dynamic";

const SaveSchema = z.object({
  sewer_hourly_rate: z.coerce.number().min(0).max(1000000),
});

/** GET — настройки производства (ЗП швеи в час). */
export async function GET() {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { settings, error } = await loadProductionSettings(supabase, orgId);
  if (error) return NextResponse.json({ ok: false, error }, { status: 500 });
  return NextResponse.json({ ok: true, ...settings });
}

/** POST — сохранить ЗП швеи в час. */
export async function POST(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = SaveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
  }
  const res = await saveProductionHourlyRate(supabase, orgId, parsed.data.sewer_hourly_rate);
  if (res.error) {
    if (res.missing) return NextResponse.json({ ok: false, available: false, error: res.error }, { status: 409 });
    return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, available: true, sewer_hourly_rate: parsed.data.sewer_hourly_rate });
}
