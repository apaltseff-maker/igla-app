import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Удаление кроя (одного или сразу нескольких).
 *
 * Тело запроса:
 *   { cut_ids: string[] }  — массовое удаление
 *   { cut_id: string }     — одиночное (совместимость со старым клиентом)
 *
 * Крой, по которому уже есть движение (выдачи швеям, упаковка, выдачи бригадам,
 * счета), не удаляется и попадает в skipped с причиной. Остальные удаляются.
 * Для одиночного запроса при отказе возвращается 409, как и раньше.
 */

type SkipReason = "sewing_assignments" | "packaging_events" | "brigade_assignments" | "invoices" | "not_found";

type Skipped = { cut_id: string; reason: SkipReason; error: string };

const REASON_TEXT: Record<SkipReason, string> = {
  sewing_assignments: "есть выдачи швеям",
  packaging_events: "есть записи упаковки",
  brigade_assignments: "есть выдачи бригадам",
  invoices: "есть счета",
  not_found: "крой не найден",
};

const MAX_CUTS = 500;

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { cut_id?: string; cut_ids?: string[] } | null;
  if (!body) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const isSingle = !Array.isArray(body.cut_ids) && typeof body.cut_id === "string";
  const rawIds = Array.isArray(body.cut_ids) ? body.cut_ids : body.cut_id ? [body.cut_id] : [];
  const cutIds = Array.from(
    new Set(rawIds.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim()))
  );

  if (cutIds.length === 0) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  if (cutIds.length > MAX_CUTS) {
    return NextResponse.json({ error: `За один раз можно удалить не более ${MAX_CUTS} записей` }, { status: 400 });
  }

  // Организация пользователя — всё скоупим по org_id
  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  const orgId = profile?.org_id as string | null | undefined;
  if (!orgId) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  // 1) Какие из переданных записей о крое принадлежат организации
  const { data: ownedCuts, error: cutsErr } = await supabase
    .from("cuts")
    .select("id")
    .eq("org_id", orgId)
    .in("id", cutIds);
  if (cutsErr) return NextResponse.json({ error: cutsErr.message }, { status: 400 });

  const ownedIds = new Set((ownedCuts ?? []).map((c) => c.id as string));
  const skipped: Skipped[] = [];
  for (const id of cutIds) {
    if (!ownedIds.has(id)) skipped.push({ cut_id: id, reason: "not_found", error: REASON_TEXT.not_found });
  }

  const candidates = cutIds.filter((id) => ownedIds.has(id));

  // 2) Пачки по кроям-кандидатам (чанками)
  const bundlesByCut: Record<string, string[]> = {};
  const bundleToCut: Record<string, string> = {};
  for (const part of chunk(candidates, 60)) {
    const { data: bundles, error: bErr } = await supabase
      .from("cut_bundles")
      .select("id, cut_id")
      .eq("org_id", orgId)
      .in("cut_id", part);
    if (bErr) return NextResponse.json({ error: bErr.message }, { status: 400 });
    for (const b of bundles ?? []) {
      const cid = b.cut_id as string;
      (bundlesByCut[cid] ??= []).push(b.id as string);
      bundleToCut[b.id as string] = cid;
    }
  }

  const allBundleIds = Object.keys(bundleToCut);

  // 3) Собираем причины запрета по каждому крою
  const reasonsByCut: Record<string, Set<SkipReason>> = {};
  const addReason = (cutId: string | undefined, reason: SkipReason) => {
    if (!cutId) return;
    (reasonsByCut[cutId] ??= new Set()).add(reason);
  };

  const checks: PromiseLike<void>[] = [];

  // 3a) Выдачи швеям, упаковка, выдачи бригадам — по пачкам
  for (const part of chunk(allBundleIds, 80)) {
    checks.push(
      Promise.resolve(
        supabase
          .from("sewing_assignments")
          .select("bundle_id")
          .in("bundle_id", part)
      ).then(({ data, error }) => {
        if (error) throw error;
        for (const r of data ?? []) addReason(bundleToCut[r.bundle_id as string], "sewing_assignments");
      })
    );
    checks.push(
      Promise.resolve(
        supabase
          .from("packaging_events")
          .select("bundle_id")
          .in("bundle_id", part)
      ).then(({ data, error }) => {
        if (error) throw error;
        for (const r of data ?? []) addReason(bundleToCut[r.bundle_id as string], "packaging_events");
      })
    );
    checks.push(
      Promise.resolve(
        supabase
          .from("brigade_assignments")
          .select("bundle_id")
          .in("bundle_id", part)
      ).then(({ data, error }) => {
        // Таблица бригад может отсутствовать (миграция не применена) — тогда проверку пропускаем
        if (error) {
          if (error.code === "42P01" || error.code === "PGRST205") return;
          throw error;
        }
        for (const r of data ?? []) addReason(bundleToCut[r.bundle_id as string], "brigade_assignments");
      })
    );
  }

  // 3b) Счета по крою (в т.ч. аннулированные: cut_id у них сохраняется, NOT NULL)
  for (const part of chunk(candidates, 80)) {
    checks.push(
      Promise.resolve(
        supabase
          .from("invoices")
          .select("cut_id")
          .eq("org_id", orgId)
          .in("cut_id", part)
      ).then(({ data, error }) => {
        if (error) throw error;
        for (const r of data ?? []) addReason(r.cut_id as string, "invoices");
      })
    );
  }

  try {
    await Promise.all(checks);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : "Ошибка проверки движений";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  const toDelete: string[] = [];
  for (const id of candidates) {
    const reasons = reasonsByCut[id];
    if (reasons && reasons.size > 0) {
      const ordered = (["sewing_assignments", "packaging_events", "brigade_assignments", "invoices"] as SkipReason[]).filter(
        (r) => reasons.has(r)
      );
      skipped.push({
        cut_id: id,
        reason: ordered[0],
        error: `Нельзя удалить крой: ${ordered.map((r) => REASON_TEXT[r]).join(", ")}`,
      });
    } else {
      toDelete.push(id);
    }
  }

  // 4) Удаляем только разрешённые записи о крое, в порядке, безопасном для внешних ключей:
  //    bundle_items -> cut_items -> cut_bundles -> cuts
  const deleted: string[] = [];
  const failed: Skipped[] = [];

  for (const cutId of toDelete) {
    const bundleIds = bundlesByCut[cutId] ?? [];
    try {
      for (const part of chunk(bundleIds, 80)) {
        const { error } = await supabase.from("bundle_items").delete().in("bundle_id", part);
        if (error) throw error;
      }

      const { error: ciErr } = await supabase.from("cut_items").delete().eq("cut_id", cutId);
      if (ciErr) throw ciErr;

      const { error: cbErr } = await supabase.from("cut_bundles").delete().eq("cut_id", cutId).eq("org_id", orgId);
      if (cbErr) throw cbErr;

      const { error: cutErr } = await supabase.from("cuts").delete().eq("id", cutId).eq("org_id", orgId);
      if (cutErr) throw cutErr;

      deleted.push(cutId);
    } catch (e: unknown) {
      const msg =
        e instanceof Error
          ? e.message
          : typeof e === "object" && e && "message" in e
            ? String((e as { message: unknown }).message)
            : "Ошибка удаления";
      failed.push({ cut_id: cutId, reason: "not_found", error: `Ошибка удаления: ${msg}` });
    }
  }

  const allSkipped = [...skipped, ...failed];

  if (isSingle) {
    if (deleted.length === 0) {
      const first = allSkipped[0];
      return NextResponse.json(
        { error: first?.error ?? "Не удалось удалить крой", skipped: allSkipped },
        { status: first?.reason === "not_found" ? 404 : 409 }
      );
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({
    ok: deleted.length > 0 || allSkipped.length === 0,
    deleted,
    skipped: allSkipped,
    deleted_count: deleted.length,
  });
}
