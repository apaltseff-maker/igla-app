import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Параметры калькулятора себестоимости.
 * Хранятся в public.analytics_settings (одна строка на организацию).
 * Пока миграция не применена — отвечаем available:false, клиент держит значения в localStorage.
 */

type Settings = {
  rent: number;
  cutters_count: number;
  cutter_rate_per_day: number;
  office_salary_month: number;
  overhead_month: number;
  working_days_month: number | null;
  monthly_volume: number | null;
};

const TABLE_MISSING_CODES = new Set(["PGRST205", "42P01", "42703", "PGRST204"]);

function isMissingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code && TABLE_MISSING_CODES.has(err.code)) return true;
  const msg = String(err.message ?? "");
  return /analytics_settings|schema cache/i.test(msg) && /does not exist|not find|could not find/i.test(msg);
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function nonNeg(v: unknown, fallback = 0): number {
  const n = toNum(v);
  return n != null && n >= 0 ? n : fallback;
}

async function getOrgId(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return null;
  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  return (profile?.org_id as string | undefined) ?? null;
}

export async function GET() {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("analytics_settings")
    .select("rent, cutters_count, cutter_rate_per_day, office_salary_month, overhead_month, working_days_month, monthly_volume")
    .eq("org_id", orgId)
    .maybeSingle();

  if (error) {
    if (isMissingTable(error)) {
      return NextResponse.json({ available: false, settings: null });
    }
    return NextResponse.json({ available: true, settings: null, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ available: true, settings: data ?? null });
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Некорректные данные" }, { status: 400 });
  }

  const payload: Settings & { org_id: string; updated_at: string } = {
    org_id: orgId,
    rent: nonNeg(body.rent, 0),
    cutters_count: nonNeg(body.cutters_count, 0),
    cutter_rate_per_day: nonNeg(body.cutter_rate_per_day, 0),
    office_salary_month: nonNeg(body.office_salary_month, 0),
    overhead_month: nonNeg(body.overhead_month, 0),
    working_days_month: toNum(body.working_days_month),
    monthly_volume: toNum(body.monthly_volume),
    updated_at: new Date().toISOString(),
  };

  const { error } = await supabase.from("analytics_settings").upsert(payload, { onConflict: "org_id" });

  if (error) {
    if (isMissingTable(error)) {
      return NextResponse.json({ ok: false, available: false });
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, available: true });
}
