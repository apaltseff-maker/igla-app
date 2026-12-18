import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const Schema = z.object({
  event_id: z.string().uuid(),
  packed_qty: z.coerce.number().int().min(0).optional(),
  defect_qty: z.coerce.number().int().min(0).optional(),
});

export const runtime = "nodejs";

export async function POST(req: Request) {
  const supabase = await createClient();

  const { data: profile, error: eProf } = await supabase
    .from("profiles")
    .select("org_id")
    .single();

  if (eProf || !profile?.org_id) {
    return NextResponse.json({ error: "Не удалось определить org_id" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = Schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
  }

  const { event_id, packed_qty, defect_qty } = parsed.data;
  if (packed_qty === undefined && defect_qty === undefined) {
    return NextResponse.json({ error: "Укажите packed_qty и/или defect_qty" }, { status: 400 });
  }

  const { data: event, error: eEvent } = await supabase
    .from("packaging_events")
    .select("id, org_id, bundle_id, packed_qty, defect_qty")
    .eq("id", event_id)
    .single();

  if (eEvent || !event) {
    return NextResponse.json({ error: "Событие не найдено" }, { status: 404 });
  }
  if (event.org_id !== profile.org_id) {
    return NextResponse.json({ error: "Нет доступа" }, { status: 403 });
  }

  const update: Record<string, number> = {};
  if (packed_qty !== undefined) update.packed_qty = packed_qty;
  if (defect_qty !== undefined) update.defect_qty = defect_qty;

  // после обновления суммарно по пачке закрыто не больше чем накроили
  if (Object.keys(update).length > 0 && event.bundle_id) {
    const { data: bundleRow, error: bErr } = await supabase
      .from("cut_bundles")
      .select("qty_total")
      .eq("id", event.bundle_id)
      .single();
    if (bErr || !bundleRow) {
      return NextResponse.json({ error: "Пачка не найдена" }, { status: 400 });
    }

    const { data: allEvents, error: listErr } = await supabase
      .from("packaging_events")
      .select("id, packed_qty, defect_qty")
      .eq("bundle_id", event.bundle_id);

    if (listErr) return NextResponse.json({ error: listErr.message }, { status: 400 });

    const newPacked = packed_qty !== undefined ? packed_qty : Number(event.packed_qty ?? 0);
    const newDefect = defect_qty !== undefined ? defect_qty : Number(event.defect_qty ?? 0);
    const closedTotal = (allEvents ?? []).reduce(
      (s: number, r: any) => {
        if (r.id === event_id) return s + newPacked + newDefect;
        return s + Number(r.packed_qty ?? 0) + Number(r.defect_qty ?? 0);
      },
      0
    );
    const qtyTotal = Number(bundleRow.qty_total ?? 0);
    if (closedTotal > qtyTotal) {
      return NextResponse.json({
        error: `В пачке накроено ${qtyTotal} шт. Сумма упакованного и брака не может быть больше (получится ${closedTotal}).`,
      }, { status: 409 });
    }
  }

  const { error } = await supabase
    .from("packaging_events")
    .update(update)
    .eq("id", event_id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
