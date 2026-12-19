import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import {
  cancelBrigadeAssignment,
  closeBrigadeAssignment,
  createBrigadeAssignment,
  getOrgId,
  getBundleAvailability,
  isMissingBrigadeTable,
  loadBrigadeAssignments,
  loadBundlesForBrigades,
  effectiveBaseRate,
} from "@/lib/brigades-server";

export const dynamic = "force-dynamic";

const CreateSchema = z.object({
  brigade_id: z.string().uuid(),
  bundle_id: z.string().uuid(),
  qty: z.coerce.number().int().positive(),
  rate_base: z.coerce.number().min(0).max(1000000).optional().nullable(),
});

const CloseSchema = z.object({
  assignment_id: z.string().uuid(),
  closed_qty: z.coerce.number().int().min(0),
  defect_qty: z.coerce.number().int().min(0).default(0),
});

const CancelSchema = z.object({ assignment_id: z.string().uuid() });

export async function GET(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const employeeId = url.searchParams.get("employee_id") || undefined;
  const limit = Number(url.searchParams.get("limit") || 200);
  const { assignments, error, missing } = await loadBrigadeAssignments(supabase, orgId, { limit: Math.min(Math.max(limit, 1), 1000), employeeId });
  if (missing) {
    return NextResponse.json({ ok: false, available: false, assignments: [], error: "Таблицы бригад не найдены. Примените миграцию 20251220_brigades.sql" }, { status: 200 });
  }
  if (error) return NextResponse.json({ error }, { status: 400 });
  return NextResponse.json({ ok: true, available: true, assignments });
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "create";
  const body = await req.json().catch(() => null);

  if (action === "create") {
    const parsed = CreateSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
    const res = await createBrigadeAssignment(supabase, orgId, {
      brigade_id: parsed.data.brigade_id,
      bundle_id: parsed.data.bundle_id,
      qty: parsed.data.qty,
      rate_base: parsed.data.rate_base ?? null,
    });
    if (res.error) return NextResponse.json({ error: res.error }, { status: 400 });
    return NextResponse.json({ ok: true, ...res });
  }

  if (action === "close") {
    const parsed = CloseSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
    const res = await closeBrigadeAssignment(supabase, orgId, parsed.data.assignment_id, parsed.data.closed_qty, parsed.data.defect_qty);
    if (res.error) return NextResponse.json({ error: res.error }, { status: 400 });
    return NextResponse.json({ ok: true, status: res.status });
  }

  if (action === "cancel") {
    const parsed = CancelSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "invalid payload" }, { status: 400 });
    const res = await cancelBrigadeAssignment(supabase, orgId, parsed.data.assignment_id);
    if (res.error) return NextResponse.json({ error: res.error }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
}

// Поиск пачки по номеру для выдачи бригаде
export async function PUT(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const bundle_no = String(body?.bundle_no ?? "").trim();
  if (!bundle_no) return NextResponse.json({ error: "Введите номер пачки" }, { status: 400 });

  const { data: b, error } = await supabase
    .from("cut_bundles")
    .select("id")
    .eq("org_id", orgId)
    .eq("bundle_no", bundle_no)
    .maybeSingle();
  if (error) {
    if (isMissingBrigadeTable(error)) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (!b) return NextResponse.json({ error: "Пачка не найдена" }, { status: 404 });

  const bundles = await loadBundlesForBrigades(supabase, orgId, [String(b.id)]);
  const bundle = bundles.get(String(b.id));
  if (!bundle) return NextResponse.json({ error: "Пачка не найдена" }, { status: 404 });
  const avail = await getBundleAvailability(supabase, orgId, bundle.id, bundle.qty_total);
  const auto = effectiveBaseRate(bundle);

  return NextResponse.json({
    ok: true,
    bundle: {
      id: bundle.id,
      bundle_no: bundle.bundle_no,
      cut_id: bundle.cut_id,
      cut_name: bundle.cut_name,
      product_display: bundle.product_display ?? null,
      color: bundle.color,
      size: bundle.size,
      qty_total: bundle.qty_total,
      rate_final: bundle.rate_final,
      base_rate: bundle.base_rate ?? null,
    },
    availability: avail,
    auto_rate: auto,
  });
}
