import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import {
  getOrgId,
  isMissingBrigadeTable,
  loadBrigades,
  saveBrigadeMembers,
} from "@/lib/brigades-server";

export const dynamic = "force-dynamic";

const OpSchema = z.object({
  name: z.string().trim().max(200).default(""),
  rate: z.coerce.number().min(0).max(1000000).default(0),
});

const MemberSchema = z.object({
  employee_id: z.string().uuid(),
  share_pct: z.coerce.number().min(0).max(100).optional(),
  operations: z.array(OpSchema).optional(),
});

const CreateSchema = z.object({
  name: z.string().trim().min(1, "Укажите название бригады").max(200),
  mode: z.enum(["shares", "operations"]).default("shares"),
  note: z.string().trim().max(1000).optional().nullable(),
  reference_rate: z.coerce.number().min(0).max(1000000).optional(),
  members: z.array(MemberSchema).min(1, "Добавьте хотя бы одну швею").max(100),
});

const UpdateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(200).optional(),
  mode: z.enum(["shares", "operations"]).optional(),
  active: z.boolean().optional(),
  note: z.string().trim().max(1000).optional().nullable(),
  reference_rate: z.coerce.number().min(0).max(1000000).optional(),
  members: z.array(MemberSchema).max(100).optional(),
});

const DeleteSchema = z.object({ id: z.string().uuid() });

export async function GET() {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { brigades, error, missing } = await loadBrigades(supabase, orgId);
  if (missing) {
    return NextResponse.json({ ok: false, available: false, brigades: [], error: "Таблицы бригад не найдены. Примените миграцию 20251220_brigades.sql" }, { status: 200 });
  }
  if (error) return NextResponse.json({ error }, { status: 400 });

  return NextResponse.json({ ok: true, available: true, brigades });
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = CreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
  }
  const { name, mode, note, reference_rate, members } = parsed.data;

  const { data: ins, error: insErr } = await supabase
    .from("brigades")
    .insert({ org_id: orgId, name, mode, note: note || null, active: true })
    .select("id")
    .single();

  if (insErr) {
    if (isMissingBrigadeTable(insErr)) {
      return NextResponse.json({ error: "Таблицы бригад не найдены. Примените миграцию 20251220_brigades.sql" }, { status: 409 });
    }
    return NextResponse.json({ error: insErr.message }, { status: 400 });
  }
  const brigadeId = String(ins.id);

  const saved = await saveBrigadeMembers(supabase, orgId, brigadeId, mode, reference_rate ?? 0, members);
  if (saved.error) {
    await supabase.from("brigades").delete().eq("org_id", orgId).eq("id", brigadeId);
    return NextResponse.json({ error: saved.error }, { status: 400 });
  }

  return NextResponse.json({ ok: true, id: brigadeId });
}

export async function PUT(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = UpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
  }
  const { id, name, mode, active, note, reference_rate, members } = parsed.data;

  const { data: cur, error: curErr } = await supabase
    .from("brigades")
    .select("id, mode")
    .eq("org_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (curErr) return NextResponse.json({ error: curErr.message }, { status: 400 });
  if (!cur) return NextResponse.json({ error: "Бригада не найдена" }, { status: 404 });

  const patch: Record<string, unknown> = {};
  if (name !== undefined) patch.name = name;
  if (mode !== undefined) patch.mode = mode;
  if (active !== undefined) patch.active = active;
  if (note !== undefined) patch.note = note || null;

  if (Object.keys(patch).length > 0) {
    const { error: updErr } = await supabase.from("brigades").update(patch).eq("org_id", orgId).eq("id", id);
    if (updErr) return NextResponse.json({ error: updErr.message }, { status: 400 });
  }

  if (members !== undefined) {
    const finalMode = (mode ?? cur.mode ?? "shares") as "shares" | "operations";
    const saved = await saveBrigadeMembers(supabase, orgId, id, finalMode, reference_rate ?? 0, members);
    if (saved.error) return NextResponse.json({ error: saved.error }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = DeleteSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid payload" }, { status: 400 });

  const { data: used } = await supabase
    .from("brigade_assignments")
    .select("id")
    .eq("org_id", orgId)
    .eq("brigade_id", parsed.data.id)
    .neq("status", "cancelled")
    .limit(1);
  if (used && used.length > 0) {
    return NextResponse.json({ error: "По бригаде уже есть выдачи пачек — удалить нельзя. Можно сделать её неактивной." }, { status: 409 });
  }

  const { error } = await supabase.from("brigades").delete().eq("org_id", orgId).eq("id", parsed.data.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
