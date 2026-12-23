import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Массовое удаление позиций кроя (строк внутри кроя) — как одиночная кнопка × у строки с позицией:
 * удаляется позиция cut_items и её пачка cut_bundles.
 *
 * Тело запроса: { rows: [{ id: string; row_key?: string }] }
 *   row_key — произвольный ключ строки таблицы, возвращается в deleted/skipped.
 *
 * Если по пачке уже было движение (выдача швее, упаковка, выдача бригаде) —
 * позиция не удаляется и попадает в skipped с причиной. Остальные удаляются.
 */

type SkipReason = "sewing_assignments" | "packaging_events" | "brigade_assignments" | "not_found";

type Skipped = { id: string; reason: SkipReason; error: string };

const REASON_TEXT: Record<SkipReason, string> = {
  sewing_assignments: "есть выдача швее",
  packaging_events: "есть упаковка",
  brigade_assignments: "есть выдача бригаде",
  not_found: "позиция не найдена",
};

const MAX = 500;

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { rows?: { id?: string; row_key?: string }[] } | null;
  if (!body) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const rowKeyById = new Map<string, string>();
  for (const r of Array.isArray(body.rows) ? body.rows : []) {
    const id = typeof r?.id === "string" ? r.id.trim() : "";
    if (!id) continue;
    rowKeyById.set(id, typeof r.row_key === "string" && r.row_key ? r.row_key : id);
  }
  const ids = Array.from(rowKeyById.keys());
  if (ids.length === 0) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  if (ids.length > MAX) {
    return NextResponse.json({ error: `За один раз можно удалить не более ${MAX} позиций` }, { status: 400 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  const orgId = profile?.org_id as string | null | undefined;
  if (!orgId) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  // 1) Позиции организации → их пачки
  const itemBundle = new Map<string, string | null>();
  for (const part of chunk(ids, 100)) {
    const { data, error } = await supabase
      .from("cut_items")
      .select("id, bundle_id")
      .eq("org_id", orgId)
      .in("id", part);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    for (const r of data ?? []) itemBundle.set(r.id as string, (r.bundle_id as string | null) ?? null);
  }

  const skipped: Skipped[] = [];
  const candidates: { id: string; bundleId: string | null }[] = [];
  for (const id of ids) {
    if (!itemBundle.has(id)) skipped.push({ id: rowKeyById.get(id) ?? id, reason: "not_found", error: REASON_TEXT.not_found });
    else candidates.push({ id, bundleId: itemBundle.get(id) ?? null });
  }

  // 2) Движения по пачкам кандидатов
  const reasonsByBundle: Record<string, Set<SkipReason>> = {};
  const bundleIds = Array.from(new Set(candidates.map((c) => c.bundleId).filter((v): v is string => !!v)));
  const addReason = (bundleId: string, reason: SkipReason) => {
    (reasonsByBundle[bundleId] ??= new Set()).add(reason);
  };

  try {
    for (const part of chunk(bundleIds, 80)) {
      const [aRes, pRes, bRes] = await Promise.all([
        supabase.from("sewing_assignments").select("bundle_id").in("bundle_id", part),
        supabase.from("packaging_events").select("bundle_id").in("bundle_id", part),
        supabase.from("brigade_assignments").select("bundle_id").in("bundle_id", part),
      ]);
      if (aRes.error) throw aRes.error;
      if (pRes.error) throw pRes.error;
      if (bRes.error && !["42P01", "PGRST205", "PGRST204"].includes(bRes.error.code ?? "")) throw bRes.error;
      for (const r of aRes.data ?? []) addReason(r.bundle_id as string, "sewing_assignments");
      for (const r of pRes.data ?? []) addReason(r.bundle_id as string, "packaging_events");
      for (const r of bRes.data ?? []) addReason(r.bundle_id as string, "brigade_assignments");
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Ошибка проверки движений";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  const toDelete: { id: string; bundleId: string | null }[] = [];
  for (const c of candidates) {
    const reasons = c.bundleId ? reasonsByBundle[c.bundleId] : undefined;
    if (reasons && reasons.size > 0) {
      const ordered = (["sewing_assignments", "packaging_events", "brigade_assignments"] as SkipReason[]).filter(
        (r) => reasons.has(r)
      );
      skipped.push({
        id: rowKeyById.get(c.id) ?? c.id,
        reason: ordered[0],
        error: `Нельзя удалить: ${ordered.map((r) => REASON_TEXT[r]).join(", ")}`,
      });
    } else {
      toDelete.push(c);
    }
  }

  // 3) Удаляем позиции, затем их пачки (bundle_items — каскадом пачки)
  const deleted: string[] = [];
  for (const c of toDelete) {
    try {
      const { data: delRows, error: delErr } = await supabase
        .from("cut_items")
        .delete()
        .eq("id", c.id)
        .eq("org_id", orgId)
        .select("id");
      if (delErr) throw delErr;
      if (!delRows || delRows.length === 0) throw new Error("позиция не удалена (не найдена или нет доступа)");
      if (c.bundleId) {
        const { error: biErr } = await supabase.from("bundle_items").delete().eq("bundle_id", c.bundleId);
        if (biErr) throw biErr;
        const { error: bErr } = await supabase.from("cut_bundles").delete().eq("id", c.bundleId).eq("org_id", orgId);
        if (bErr) throw bErr;
      }
      deleted.push(rowKeyById.get(c.id) ?? c.id);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Ошибка удаления";
      skipped.push({ id: rowKeyById.get(c.id) ?? c.id, reason: "not_found", error: `Ошибка удаления: ${msg}` });
    }
  }

  return NextResponse.json({
    ok: deleted.length > 0 || skipped.length === 0,
    deleted,
    skipped,
    deleted_count: deleted.length,
  });
}
