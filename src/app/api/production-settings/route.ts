import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getOrgId, loadProductionSettings, saveProductionSettings } from "@/lib/brigades-server";

export const dynamic = "force-dynamic";

// Оба поля необязательны: старый клиент «Операций» шлёт только sewer_hourly_rate,
// настройки шлют только forbid_packaging_without_assignment (или оба сразу).
const SaveSchema = z
  .object({
    sewer_hourly_rate: z.coerce.number().min(0).max(1000000).optional(),
    forbid_packaging_without_assignment: z.boolean().optional(),
  })
  .refine((v) => v.sewer_hourly_rate !== undefined || v.forbid_packaging_without_assignment !== undefined, {
    message: "Нет ни одного поля для сохранения",
  });

/** GET — настройки производства (ЗП швеи в час, запрет упаковки без выдачи). */
export async function GET() {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { settings, error } = await loadProductionSettings(supabase, orgId);
  if (error) return NextResponse.json({ ok: false, error }, { status: 500 });
  return NextResponse.json({ ok: true, ...settings });
}

/** POST — сохранить настройки производства (частично). */
export async function POST(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = SaveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
  }
  const res = await saveProductionSettings(supabase, orgId, parsed.data);
  if (res.error) {
    if (res.missing) return NextResponse.json({ ok: false, available: false, error: res.error }, { status: 409 });
    return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
  }
  // Возвращаем актуальные значения (часть может остаться прежней)
  const { settings } = await loadProductionSettings(supabase, orgId);
  return NextResponse.json({ ok: true, ...settings });
}
