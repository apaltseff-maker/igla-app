import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const Schema = z.object({
  bundle_no: z.string().trim().optional().nullable(),
});

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = Schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid payload" }, { status: 400 });

  const { bundle_no } = parsed.data;

  const { data, error } = await supabase.rpc("assignments_list", {
    p_bundle_no: bundle_no ?? null,
  });

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  const rows = (data ?? []) as { bundle_id: string; sewer_employee_id: string }[];
  if (rows.length === 0) return NextResponse.json({ ok: true, rows: [] });

  const pairs = [...new Set(rows.map((r) => `${r.bundle_id}:${r.sewer_employee_id}`))];
  const bundleIds = [...new Set(rows.map((r) => r.bundle_id))];
  const { data: pkg } = await supabase
    .from("packaging_events")
    .select("bundle_id, sewer_employee_id")
    .in("bundle_id", bundleIds);

  const packagingSet = new Set((pkg ?? []).map((p: any) => `${p.bundle_id}:${p.sewer_employee_id}`));
  const rowsWithFlag = rows.map((r: any) => ({
    ...r,
    has_packaging: packagingSet.has(`${r.bundle_id}:${r.sewer_employee_id}`),
  }));

  return NextResponse.json({ ok: true, rows: rowsWithFlag });
}
