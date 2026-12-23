import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import {
  getOrgId,
  isMissingBrigadeTable,
  loadProductOperations,
  MIGRATION_OPS_HINT,
  saveProductOperations,
} from "@/lib/brigades-server";

export const dynamic = "force-dynamic";

const OpSchema = z.object({
  name: z.string().trim().max(200).default(""),
  rate: z.coerce.number().min(0).max(1000000).default(0),
  minutes: z.union([z.coerce.number().min(0).max(100000), z.null()]).optional(),
  rate_manual: z.boolean().optional(),
});

const SaveSchema = z.object({
  product_id: z.string().uuid(),
  operations: z.array(OpSchema).max(200),
});

function opDto(o: { name: string; rate: number; minutes: number | null; rate_manual: boolean }) {
  return { name: o.name, rate: o.rate, minutes: o.minutes, rate_manual: o.rate_manual };
}

/** GET ?product_id=... — операции модели из справочника. Без product_id — все операции (карта по моделям). */
export async function GET(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const productId = url.searchParams.get("product_id") || undefined;

  if (productId) {
    const res = await loadProductOperations(supabase, orgId, [productId]);
    if (res.missing) {
      return NextResponse.json({ ok: false, available: false, operations: [], error: `Таблица операций моделей не найдена. ${MIGRATION_OPS_HINT}` }, { status: 200 });
    }
    if (res.error) return NextResponse.json({ error: res.error }, { status: 400 });
    return NextResponse.json({
      ok: true,
      available: true,
      operations: (res.map.get(productId) ?? []).map(opDto),
    });
  }

  const { data: products, error: pErr } = await supabase
    .from("products")
    .select("id")
    .eq("org_id", orgId);
  if (pErr) return NextResponse.json({ error: pErr.message }, { status: 400 });
  const ids = ((products ?? []) as any[]).map((p) => String(p.id));
  const res = await loadProductOperations(supabase, orgId, ids);
  if (res.missing) {
    return NextResponse.json({ ok: false, available: false, byProduct: {}, error: `Таблица операций моделей не найдена. ${MIGRATION_OPS_HINT}` }, { status: 200 });
  }
  if (res.error) return NextResponse.json({ error: res.error }, { status: 400 });
  const byProduct: Record<string, ReturnType<typeof opDto>[]> = {};
  for (const [pid, ops] of res.map.entries()) {
    byProduct[pid] = ops.map(opDto);
  }
  return NextResponse.json({ ok: true, available: true, byProduct });
}

/** POST — полная замена операций модели (название, расценка, минуты, признак ручной расценки). */
export async function POST(req: Request) {
  const supabase = await createClient();
  const orgId = await getOrgId(supabase);
  if (!orgId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = SaveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid payload" }, { status: 400 });
  }
  const res = await saveProductOperations(supabase, orgId, parsed.data.product_id, parsed.data.operations);
  if (res.error) {
    if (res.missing || isMissingBrigadeTable({ message: res.error })) {
      return NextResponse.json({ error: `${res.error}. ${MIGRATION_OPS_HINT}` }, { status: 409 });
    }
    return NextResponse.json({ error: res.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
