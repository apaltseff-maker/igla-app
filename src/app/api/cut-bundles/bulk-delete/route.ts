import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Массовое удаление пачек кроя (строк таблицы «пачки» внутри кроя).
 *
 * Тело запроса: { bundle_ids: string[] }
 *
 * Удаляется пачка целиком: bundle_items → cut_items (этой пачки) → cut_bundles.
 * Если по пачке уже было движение (выдача швее, упаковка, выдача бригаде) —
 * пачка не удаляется и попадает в skipped с причиной. Остальные удаляются.
 */

type SkipReason = "sewing_assignments" | "packaging_events" | "brigade_assignments" | "not_found";

type Skipped = { id: string; reason: SkipReason; error: string };

const REASON_TEXT: Record<SkipReason, string> = {
  sewing_assignments: "есть выдача швее",
  packaging_events: "есть упаковка",
  brigade_assignments: "есть выдача бригаде",
  not_found: "пачка не найдена",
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

  const body = (await req.json().catch(() => null)) as { bundle_ids?: string[] } | null;
  if (!body) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const ids = Array.from(
    new Set(
      (Array.isArray(body.bundle_ids) ? body.bundle_ids : [])
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim())
    )
  );
  if (ids.length === 0) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  if (ids.length > MAX) {
    return NextResponse.json({ error: `За один раз можно удалить не более ${MAX} пачек` }, { status: 400 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  const orgId = profile?.org_id as string | null | undefined;
  if (!orgId) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  // 1) Какие пачки принадлежат организации
  const owned = new Set<string>();
  for (const part of chunk(ids, 100)) {
    const { data, error } = await supabase
      .from("cut_bundles")
      .select("id")
      .eq("org_id", orgId)
      .in("id", part);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    for (const r of data ?? []) owned.add(r.id as string);
  }

  const skipped: Skipped[] = [];
  const candidates: string[] = [];
  for (const id of ids) {
    if (!owned.has(id)) skipped.push({ id, reason: "not_found", error: REASON_TEXT.not_found });
    else candidates.push(id);
  }

  // 2) Движения: выдача швее, упаковка, бригада
  const reasonsById: Record<string, Set<SkipReason>> = {};
  const addReason = (id: string, reason: SkipReason) => {
    (reasonsById[id] ??= new Set()).add(reason);
  };

  try {
    for (const part of chunk(candidates, 80)) {
      const checks = await Promise.all([
        supabase.from("sewing_assignments").select("bundle_id").in("bundle_id", part),
        supabase.from("packaging_events").select("bundle_id").in("bundle_id", part),
        supabase.from("brigade_assignments").select("bundle_id").in("bundle_id", part),
      ]);
      const [aRes, pRes, bRes] = checks;
      if (aRes.error) throw aRes.error;
      if (pRes.error) throw pRes.error;
      // Таблица бригад может отсутствовать (миграция не применена) — тогда проверку пропускаем
      if (bRes.error && !["42P01", "PGRST205", "PGRST204"].includes(bRes.error.code ?? "")) throw bRes.error;
      for (const r of aRes.data ?? []) addReason(r.bundle_id as string, "sewing_assignments");
      for (const r of pRes.data ?? []) addReason(r.bundle_id as string, "packaging_events");
      for (const r of bRes.data ?? []) addReason(r.bundle_id as string, "brigade_assignments");
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Ошибка проверки движений";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  const toDelete: string[] = [];
  for (const id of candidates) {
    const reasons = reasonsById[id];
    if (reasons && reasons.size > 0) {
      const ordered = (["sewing_assignments", "packaging_events", "brigade_assignments"] as SkipReason[]).filter(
        (r) => reasons.has(r)
      );
      skipped.push({
        id,
        reason: ordered[0],
        error: `Нельзя удалить: ${ordered.map((r) => REASON_TEXT[r]).join(", ")}`,
      });
    } else {
      toDelete.push(id);
    }
  }

  // 3) Удаляем только разрешённые пачки, в порядке, безопасном для внешних ключей
  const deleted: string[] = [];
  for (const bundleId of toDelete) {
    try {
      const { error: biErr } = await supabase.from("bundle_items").delete().eq("bundle_id", bundleId);
      if (biErr) throw biErr;
      const { error: ciErr } = await supabase.from("cut_items").delete().eq("bundle_id", bundleId).eq("org_id", orgId);
      if (ciErr) throw ciErr;
      const { error: cbErr } = await supabase.from("cut_bundles").delete().eq("id", bundleId).eq("org_id", orgId);
      if (cbErr) throw cbErr;
      deleted.push(bundleId);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Ошибка удаления";
      skipped.push({ id: bundleId, reason: "not_found", error: `Ошибка удаления: ${msg}` });
    }
  }

  return NextResponse.json({
    ok: deleted.length > 0 || skipped.length === 0,
    deleted,
    skipped,
    deleted_count: deleted.length,
  });
}
