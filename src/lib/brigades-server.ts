// Серверные хелперы пооперационного пошива (бригады).
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSessionOrgId } from "@/lib/auth";
import { chunk, mapLimit } from "@/lib/async";
import {
  computeOperationsShares,
  computeShares,
  roundMoney,
  type AssignmentChargeView,
  type AssignmentMemberView,
  type AssignmentOperationView,
  type AssignmentView,
  type BrigadeMemberInput,
  type BrigadeMode,
  type BrigadeOperation,
  type BrigadeView,
} from "./brigades";

export const BRIGADE_TABLES = [
  "brigades",
  "brigade_members",
  "brigade_member_operations",
  "brigade_assignments",
  "brigade_assignment_members",
  "brigade_assignment_operations",
  "brigade_charges",
] as const;

const MISSING_CODES = new Set(["PGRST205", "42P01", "42703", "PGRST204"]);

export function isMissingBrigadeTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code && MISSING_CODES.has(err.code)) return true;
  const msg = String(err.message ?? "");
  return /brigade|product_operations|schema cache/i.test(msg) && /does not exist|not find|could not find/i.test(msg);
}

export const MIGRATION_OPS_HINT = "Примените миграцию supabase/migrations/20251221_brigade_operations.sql";

export async function getOrgId(supabase: SupabaseClient): Promise<string | null> {
  // Кэшированный на время рендера org_id (см. src/lib/auth.ts): повторные вызовы
  // в layout/странице/API-хелперах не делают лишних запросов к Auth и profiles.
  return getSessionOrgId();
}

/**
 * Постраничная загрузка с параллельными страницами.
 *
 * Сначала запрашивается первая страница. Если она заполнена (данных может быть больше),
 * следующие страницы докачиваются параллельно с ограничением CONCURRENCY. Это важно для
 * больших таблиц (например, brigade_charges за всё время), но не создаёт лишних запросов,
 * когда всё помещается в одну страницу.
 */
export async function fetchAllPagesParallel<T = any>(
  make: (from: number, to: number) => PromiseLike<{ data: any; error: any }>,
  page = 1000,
  max = 100000,
  concurrency = 4
): Promise<T[]> {
  const first = await make(0, page - 1);
  if (first.error || !first.data || first.data.length === 0) return [];
  const firstRows = first.data as T[];
  if (firstRows.length < page) return firstRows;

  // Сколько страниц ещё может понадобиться (с запасом 4 сверх известных)
  const maxPages = Math.ceil(max / page);
  const chunksOut: T[][] = [firstRows];
  let from = page;
  let pageIdx = 1;
  while (from < max && pageIdx < maxPages) {
    const batch: number[] = [];
    const total = Math.min(concurrency, maxPages - pageIdx);
    for (let k = 0; k < total; k++) batch.push(from + k * page);
    const results = await Promise.all(batch.map((start) => make(start, start + page - 1)));
    let done = false;
    for (let k = 0; k < results.length; k++) {
      const r = results[k];
      if (r.error || !r.data || r.data.length === 0) {
        done = true;
        break;
      }
      chunksOut.push(r.data as T[]);
      pageIdx++;
      if (r.data.length < page) {
        done = true;
        break;
      }
    }
    if (done) break;
    from += total * page;
  }
  return ([] as T[]).concat(...chunksOut);
}

/** Постраничная загрузка (PostgREST режет ответ по max-rows). */
export async function fetchAllPages<T = any>(
  make: (from: number, to: number) => PromiseLike<{ data: any; error: any }>,
  page = 1000,
  max = 100000
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += page) {
    const { data, error } = await make(from, from + page - 1);
    if (error || !data || data.length === 0) break;
    out.push(...(data as T[]));
    if (data.length < page) break;
  }
  return out;
}

export type BundleLite = {
  id: string;
  bundle_no: string;
  cut_id: string | null;
  cut_name: string | null;
  color: string | null;
  size: string | null;
  qty_total: number;
  product_id: string | null;
  rate_final: number | null;
  product_display?: string | null;
  base_rate?: number | null;
};

export function effectiveBaseRate(b: { rate_final?: number | null; base_rate?: number | null }): { rate: number; source: "bundle" | "product" | "none" } {
  if (b.rate_final != null && Number(b.rate_final) > 0) return { rate: Number(b.rate_final), source: "bundle" };
  if (b.base_rate != null && Number(b.base_rate) > 0) return { rate: Number(b.base_rate), source: "product" };
  return { rate: 0, source: "none" };
}

export async function loadBundlesForBrigades(
  supabase: SupabaseClient,
  orgId: string,
  bundleIds: string[]
): Promise<Map<string, BundleLite>> {
  const map = new Map<string, BundleLite>();
  const ids = [...new Set(bundleIds.filter(Boolean))];
  const productIds = new Set<string>();
  // Пачки — чанками по 200, параллельно (не более 4 одновременно)
  const bundleChunks = await mapLimit(chunk(ids, 200), 4, async (part) => {
    const { data } = await supabase
      .from("cut_bundles")
      .select("id, bundle_no, cut_id, cut_name, color, size, qty_total, product_id, rate_final")
      .eq("org_id", orgId)
      .in("id", part);
    return (data ?? []) as any[];
  });
  for (const rows of bundleChunks) {
    for (const b of rows) {
      map.set(String(b.id), {
        id: String(b.id),
        bundle_no: String(b.bundle_no ?? ""),
        cut_id: b.cut_id ?? null,
        cut_name: b.cut_name ?? null,
        color: b.color ?? null,
        size: b.size ?? null,
        qty_total: Number(b.qty_total ?? 0),
        product_id: b.product_id ?? null,
        rate_final: b.rate_final != null ? Number(b.rate_final) : null,
      });
      if (b.product_id) productIds.add(String(b.product_id));
    }
  }
  const pids = [...productIds];
  const productChunks = await mapLimit(chunk(pids, 200), 4, async (part) => {
    const { data } = await supabase
      .from("products")
      .select("id, display, base_rate")
      .eq("org_id", orgId)
      .in("id", part);
    return (data ?? []) as any[];
  });
  for (const rows of productChunks) {
    for (const p of rows) {
      const pid = String(p.id);
      for (const b of map.values()) {
        if (b.product_id === pid) {
          b.product_display = p.display ?? null;
          b.base_rate = p.base_rate != null ? Number(p.base_rate) : null;
        }
      }
    }
  }
  return map;
}

/** Доступный остаток пачки для бригад (с учётом обычных выдач и активных/закрытых бригадных). */
export async function getBundleAvailability(
  supabase: SupabaseClient,
  orgId: string,
  bundleId: string,
  qtyTotal: number
): Promise<{ assigned_regular: number; assigned_brigade: number; available: number }> {
  const [{ data: reg }, { data: brig }] = await Promise.all([
    supabase.from("sewing_assignments").select("qty").eq("org_id", orgId).eq("bundle_id", bundleId),
    supabase
      .from("brigade_assignments")
      .select("qty")
      .eq("org_id", orgId)
      .eq("bundle_id", bundleId)
      .in("status", ["in_work", "closed"]),
  ]);
  const assigned_regular = ((reg ?? []) as any[]).reduce((s, r) => s + Number(r.qty ?? 0), 0);
  const assigned_brigade = ((brig ?? []) as any[]).reduce((s, r) => s + Number(r.qty ?? 0), 0);
  return { assigned_regular, assigned_brigade, available: qtyTotal - assigned_regular - assigned_brigade };
}

// ======================= Справочник операций по моделям =======================

export type ProductOperationRow = {
  name: string;
  rate: number;
  sort_order: number;
  /** Замер времени на операцию, минуты (NULL — не задан). */
  minutes: number | null;
  /** true — расценка задана вручную и не пересчитывается по минутам × ЗП швеи в час. */
  rate_manual: boolean;
};

export const MIGRATION_MINUTES_HINT = "Примените миграцию supabase/migrations/20251223_operation_minutes_wage.sql";

const FULL_OP_COLUMNS = "product_id, name, rate, sort_order, minutes, rate_manual";
const LEGACY_OP_COLUMNS = "product_id, name, rate, sort_order";

function isMinutesColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = err.code ?? "";
  const msg = String(err.message ?? "");
  return (code === "42703" || code === "PGRST204") && /minutes|rate_manual/i.test(msg);
}

function mapOpRow(r: any, legacy: boolean): ProductOperationRow {
  const minutesRaw = r.minutes;
  return {
    name: String(r.name ?? ""),
    rate: Number(r.rate ?? 0),
    sort_order: Number(r.sort_order ?? 0),
    minutes: minutesRaw !== null && minutesRaw !== undefined && Number(minutesRaw) >= 0 ? Number(minutesRaw) : null,
    // старые строки (до миграции 20251223) считаем заданными вручную, чтобы не менять расценки
    rate_manual: legacy ? true : r.rate_manual === true,
  };
}

/**
 * Операции моделей (product_operations).
 * Если таблица ещё не создана (миграция 20251221 не применена) — возвращает missing=true и пустую карту.
 * Если не применена 20251223 (нет колонок minutes/rate_manual) — читает без них (minutes=null, rate_manual=true).
 */
export async function loadProductOperations(
  supabase: SupabaseClient,
  orgId: string,
  productIds?: string[]
): Promise<{ map: Map<string, ProductOperationRow[]>; error: string | null; missing: boolean }> {
  const map = new Map<string, ProductOperationRow[]>();

  // Если список моделей не передан — грузим все операции организации (постранично)
  if (!productIds) {
    let legacy = false;
    let firstError: any = null;
    let all = await fetchAllPagesParallel<any>(async (from, to) => {
      const res = await supabase
        .from("product_operations")
        .select(FULL_OP_COLUMNS)
        .eq("org_id", orgId)
        .order("product_id", { ascending: true })
        .order("sort_order", { ascending: true })
        .range(from, to);
      if (res.error && !firstError) firstError = res.error;
      return res;
    });
    if (firstError && isMinutesColumnError(firstError)) {
      // миграция 20251223 ещё не применена — читаем без минут
      legacy = true;
      firstError = null;
      all = await fetchAllPagesParallel<any>(async (from, to) => {
        const res = await supabase
          .from("product_operations")
          .select(LEGACY_OP_COLUMNS)
          .eq("org_id", orgId)
          .order("product_id", { ascending: true })
          .order("sort_order", { ascending: true })
          .range(from, to);
        if (res.error && !firstError) firstError = res.error;
        return res;
      });
    }
    if (firstError) {
      return { map, error: firstError.message, missing: isMissingBrigadeTable(firstError) };
    }
    for (const r of all) {
      const k = String(r.product_id);
      const list = map.get(k) ?? [];
      list.push(mapOpRow(r, legacy));
      map.set(k, list);
    }
    return { map, error: null, missing: false };
  }

  const ids = [...new Set(productIds.filter(Boolean))];
  if (ids.length === 0) return { map, error: null, missing: false };
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    let legacy = false;
    let res: any = await supabase
      .from("product_operations")
      .select(FULL_OP_COLUMNS)
      .eq("org_id", orgId)
      .in("product_id", part)
      .order("sort_order", { ascending: true });
    if (res.error && isMinutesColumnError(res.error)) {
      legacy = true;
      res = await supabase
        .from("product_operations")
        .select(LEGACY_OP_COLUMNS)
        .eq("org_id", orgId)
        .in("product_id", part)
        .order("sort_order", { ascending: true });
    }
    const { data, error } = res;
    if (error) return { map, error: error.message, missing: isMissingBrigadeTable(error) };
    for (const r of (data ?? []) as any[]) {
      const k = String(r.product_id);
      const list = map.get(k) ?? [];
      list.push(mapOpRow(r, legacy));
      map.set(k, list);
    }
  }
  return { map, error: null, missing: false };
}

/** Полная замена операций модели (справочник). */
export async function saveProductOperations(
  supabase: SupabaseClient,
  orgId: string,
  productId: string,
  operations: { name: string; rate: number; minutes?: number | null; rate_manual?: boolean }[]
): Promise<{ error: string | null; missing?: boolean }> {
  const { data: product, error: pErr } = await supabase
    .from("products")
    .select("id")
    .eq("org_id", orgId)
    .eq("id", productId)
    .maybeSingle();
  if (pErr) return { error: pErr.message };
  if (!product) return { error: "Модель не найдена" };

  const clean = operations
    .map((o, i) => ({
      name: String(o.name ?? "").trim(),
      rate: roundMoney(Number(o.rate) > 0 ? Number(o.rate) : 0),
      minutes:
        o.minutes !== null && o.minutes !== undefined && Number.isFinite(Number(o.minutes)) && Number(o.minutes) >= 0
          ? Math.round(Number(o.minutes) * 100) / 100
          : null,
      rate_manual: o.rate_manual === true,
      sort_order: i,
    }))
    .filter((o) => o.name !== "" || o.rate > 0 || o.minutes !== null);
  for (const o of clean) {
    if (!o.name) return { error: "У каждой операции должно быть название" };
  }

  const { error: delErr } = await supabase.from("product_operations").delete().eq("org_id", orgId).eq("product_id", productId);
  if (delErr) return { error: delErr.message, missing: isMissingBrigadeTable(delErr) };

  if (clean.length > 0) {
    const fullRows = clean.map((o) => ({
      org_id: orgId,
      product_id: productId,
      name: o.name,
      rate: o.rate,
      minutes: o.minutes,
      rate_manual: o.rate_manual,
      sort_order: o.sort_order,
    }));
    let { error: insErr } = await supabase.from("product_operations").insert(fullRows);
    if (insErr && isMinutesColumnError(insErr)) {
      // колонок minutes/rate_manual ещё нет (миграция 20251223 не применена)
      const hasMinutes = clean.some((o) => o.minutes !== null);
      if (hasMinutes) {
        return { error: `Колонки минут ещё нет в базе. ${MIGRATION_MINUTES_HINT}`, missing: true };
      }
      const legacyRows = clean.map((o) => ({
        org_id: orgId,
        product_id: productId,
        name: o.name,
        rate: o.rate,
        sort_order: o.sort_order,
      }));
      insErr = (await supabase.from("product_operations").insert(legacyRows)).error;
    }
    if (insErr) return { error: insErr.message, missing: isMissingBrigadeTable(insErr) };
  }
  return { error: null };
}

// ======================= Настройки производства =======================

export type ProductionSettings = {
  sewer_hourly_rate: number;
  /** Запрет упаковки кроя, который не выдан швее (без авто-выдачи задним числом) */
  forbid_packaging_without_assignment: boolean;
  available: boolean;
};

export const MIGRATION_PACKAGING_FLAG_HINT =
  "Примените миграцию supabase/migrations/20251224_forbid_packaging_without_assignment.sql";

const DEFAULT_PROD_SETTINGS: ProductionSettings = {
  sewer_hourly_rate: 0,
  forbid_packaging_without_assignment: false,
  available: true,
};

/**
 * Настройки производства организации (production_settings): ЗП швеи в час и запрет упаковки без выдачи.
 * Если таблица ещё не создана (миграция 20251223 не применена) — available=false, значения по умолчанию.
 * Если колонки forbid_packaging_without_assignment ещё нет (миграция 20251224 не применена) —
 * ставим false и читаем только ЗП.
 */
export async function loadProductionSettings(
  supabase: SupabaseClient,
  orgId: string
): Promise<{ settings: ProductionSettings; error: string | null }> {
  const { data, error } = await supabase
    .from("production_settings")
    .select("sewer_hourly_rate, forbid_packaging_without_assignment")
    .eq("org_id", orgId)
    .maybeSingle();
  if (error) {
    if (isMissingBrigadeTable(error)) {
      // Колонка настройки могла ещё не появиться — пробуем прочитать только ЗП в час
      const fallback = await supabase
        .from("production_settings")
        .select("sewer_hourly_rate")
        .eq("org_id", orgId)
        .maybeSingle();
      if (fallback.error) {
        if (isMissingBrigadeTable(fallback.error)) {
          return { settings: { ...DEFAULT_PROD_SETTINGS, available: false }, error: null };
        }
        return { settings: { ...DEFAULT_PROD_SETTINGS }, error: fallback.error.message };
      }
      return {
        settings: {
          sewer_hourly_rate: Number((fallback.data as any)?.sewer_hourly_rate ?? 0) || 0,
          forbid_packaging_without_assignment: false,
          available: true,
        },
        error: null,
      };
    }
    return { settings: { ...DEFAULT_PROD_SETTINGS }, error: error.message };
  }
  return {
    settings: {
      sewer_hourly_rate: Number((data as any)?.sewer_hourly_rate ?? 0) || 0,
      forbid_packaging_without_assignment: Boolean((data as any)?.forbid_packaging_without_assignment),
      available: true,
    },
    error: null,
  };
}

/** Частичное сохранение настроек производства (ЗП швеи в час и/или запрет упаковки без выдачи). */
export async function saveProductionSettings(
  supabase: SupabaseClient,
  orgId: string,
  patch: { sewer_hourly_rate?: number; forbid_packaging_without_assignment?: boolean }
): Promise<{ error: string | null; missing?: boolean }> {
  const upsert: Record<string, unknown> = { org_id: orgId, updated_at: new Date().toISOString() };
  if (patch.sewer_hourly_rate !== undefined) {
    upsert.sewer_hourly_rate = Math.max(0, Math.round((Number(patch.sewer_hourly_rate) || 0) * 100) / 100);
  }
  if (patch.forbid_packaging_without_assignment !== undefined) {
    upsert.forbid_packaging_without_assignment = Boolean(patch.forbid_packaging_without_assignment);
  }
  const error = (
    await supabase.from("production_settings").upsert(upsert, { onConflict: "org_id" })
  ).error;
  if (error && isMissingBrigadeTable(error) && patch.forbid_packaging_without_assignment !== undefined) {
    // Колонки ещё нет (миграция 20251224 не применена) — отличаем отсутствие колонки от отсутствия таблицы
    if (error.code === "42703" || error.code === "PGRST204" || /forbid_packaging_without_assignment/i.test(error.message ?? "")) {
      return { error: `Колонка настройки ещё не создана в базе. ${MIGRATION_PACKAGING_FLAG_HINT}`, missing: true };
    }
    // Таблицы нет — если просили только ЗП, вернём прежнее сообщение про 20251223
    return { error: `Таблица настроек производства не найдена. ${MIGRATION_MINUTES_HINT}`, missing: true };
  }
  if (error) {
    if (isMissingBrigadeTable(error)) {
      return { error: `Таблица настроек производства не найдена. ${MIGRATION_MINUTES_HINT}`, missing: true };
    }
    return { error: error.message };
  }
  return { error: null };
}

/** Сохранение ЗП швеи в час (совместимость со старыми вызовами). */
export async function saveProductionHourlyRate(
  supabase: SupabaseClient,
  orgId: string,
  hourlyRate: number
): Promise<{ error: string | null; missing?: boolean }> {
  return saveProductionSettings(supabase, orgId, { sewer_hourly_rate: hourlyRate });
}

// ======================= Бригады =======================

type MemberRow = {
  brigade_id: string;
  employee_id: string;
  share_pct: number;
  rate: number;
  sort_order: number;
  operations: { name: string; rate: number; sort_order: number }[];
};

async function loadBrigadeMembers(supabase: SupabaseClient, orgId: string): Promise<Map<string, MemberRow[]>> {
  const [mem, ops] = await Promise.all([
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("brigade_members")
        .select("brigade_id, employee_id, share_pct, rate, sort_order")
        .eq("org_id", orgId)
        .order("brigade_id", { ascending: true })
        .order("sort_order", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("brigade_member_operations")
        .select("brigade_id, employee_id, name, rate, sort_order")
        .eq("org_id", orgId)
        .order("brigade_id", { ascending: true })
        .order("sort_order", { ascending: true })
        .range(f, t)
    ),
  ]);
  const map = new Map<string, MemberRow[]>();
  for (const m of mem) {
    const key = String(m.brigade_id);
    const list = map.get(key) ?? [];
    list.push({
      brigade_id: key,
      employee_id: String(m.employee_id),
      share_pct: Number(m.share_pct ?? 0),
      rate: Number(m.rate ?? 0),
      sort_order: Number(m.sort_order ?? 0),
      operations: [],
    });
    map.set(key, list);
  }
  for (const o of ops) {
    const list = map.get(String(o.brigade_id)) ?? [];
    const m = list.find((x) => x.employee_id === String(o.employee_id));
    if (m) m.operations.push({ name: String(o.name ?? ""), rate: Number(o.rate ?? 0), sort_order: Number(o.sort_order ?? 0) });
  }
  return map;
}

export async function loadBrigades(
  supabase: SupabaseClient,
  orgId: string
): Promise<{ brigades: BrigadeView[]; error: string | null; missing: boolean }> {
  const { data: rows, error } = await supabase
    .from("brigades")
    .select("id, name, mode, active, note, created_at")
    .eq("org_id", orgId)
    .order("active", { ascending: false })
    .order("name", { ascending: true });
  if (error) {
    return { brigades: [], error: error.message, missing: isMissingBrigadeTable(error) };
  }

  const [membersMap, assigns] = await Promise.all([
    loadBrigadeMembers(supabase, orgId),
    fetchAllPagesParallel<any>((f, t) =>
      supabase
        .from("brigade_assignments")
        .select("brigade_id, status")
        .eq("org_id", orgId)
        .range(f, t)
    ),
  ]);
  const countBy = new Map<string, number>();
  for (const a of assigns) {
    if (a.status === "cancelled") continue;
    const k = String(a.brigade_id);
    countBy.set(k, (countBy.get(k) ?? 0) + 1);
  }

  const brigades: BrigadeView[] = ((rows ?? []) as any[]).map((b) => {
    const mem = (membersMap.get(String(b.id)) ?? []).map((m) => ({
      employee_id: m.employee_id,
      share_pct: m.share_pct,
      rate: m.rate,
      sort_order: m.sort_order,
      operations: m.operations,
    }));
    return {
      id: String(b.id),
      name: String(b.name ?? ""),
      mode: (b.mode === "operations" ? "operations" : "shares") as BrigadeMode,
      active: b.active !== false,
      note: b.note ?? null,
      members: mem,
      assignments_count: countBy.get(String(b.id)) ?? 0,
    };
  });

  return { brigades, error: null, missing: false };
}

/**
 * Сохраняет состав бригады: участницы, доли и (для совместимости) операции.
 * Для режима «По операциям» операции задавать не обязательно — они подтягиваются
 * из справочника модели при выдаче пачки.
 */
export async function saveBrigadeMembers(
  supabase: SupabaseClient,
  orgId: string,
  brigadeId: string,
  mode: BrigadeMode,
  referenceRate: number,
  members: BrigadeMemberInput[]
): Promise<{ error: string | null }> {
  // уникальность участниц
  const ids = members.map((m) => String(m.employee_id));
  if (new Set(ids).size !== ids.length) return { error: "Одна и та же швея указана несколько раз" };
  if (members.length === 0) return { error: "Добавьте хотя бы одну швею в бригаду" };

  // все участницы — швеи этой организации
  const { data: emps, error: empErr } = await supabase
    .from("employees")
    .select("id, role")
    .eq("org_id", orgId)
    .in("id", ids);
  if (empErr) return { error: empErr.message };
  const valid = new Set(((emps ?? []) as any[]).filter((e) => e.role === "sewer").map((e) => String(e.id)));
  for (const id of ids) {
    if (!valid.has(id)) return { error: "В бригаду можно добавлять только швей из вашей организации" };
  }

  if (mode === "shares") {
    const sum = members.reduce((s, m) => s + (Number(m.share_pct) > 0 ? Number(m.share_pct) : 0), 0);
    if (sum <= 0) return { error: "Укажите доли участниц (сумма процентов должна быть больше 0)" };
  }

  // Для операций операции не обязательны: если их нет — сохраняем состав с нулевыми расценками.
  const opsSum = members.reduce(
    (s, m) => s + (m.operations ?? []).reduce((o, x) => o + (Number(x.rate) > 0 ? Number(x.rate) : 0), 0),
    0
  );

  let ref = Number.isFinite(referenceRate) && referenceRate > 0 ? Number(referenceRate) : 0;
  if (ref <= 0) {
    ref = mode === "operations" ? opsSum : 100;
  }
  const computed = computeShares(mode, ref, members);

  const { error: delMemErr } = await supabase.from("brigade_members").delete().eq("org_id", orgId).eq("brigade_id", brigadeId);
  if (delMemErr) return { error: delMemErr.message };
  const { error: delOpErr } = await supabase.from("brigade_member_operations").delete().eq("org_id", orgId).eq("brigade_id", brigadeId);
  if (delOpErr) return { error: delOpErr.message };

  const memberRows = computed.map((c, i) => ({
    org_id: orgId,
    brigade_id: brigadeId,
    employee_id: c.employee_id,
    share_pct: c.share_pct,
    rate: mode === "shares" ? roundMoney(c.rate_per_unit) : roundMoney((c.operations ?? []).reduce((s, o) => s + Number(o.rate ?? 0), 0)),
    sort_order: i,
  }));
  const { error: insMemErr } = await supabase.from("brigade_members").insert(memberRows);
  if (insMemErr) return { error: insMemErr.message };

  if (mode === "operations") {
    const opRows: any[] = [];
    for (const c of computed) {
      (c.operations ?? []).forEach((o, j) => {
        opRows.push({
          org_id: orgId,
          brigade_id: brigadeId,
          employee_id: c.employee_id,
          name: o.name,
          rate: roundMoney(o.rate),
          sort_order: j,
        });
      });
    }
    if (opRows.length > 0) {
      const { error: insOpErr } = await supabase.from("brigade_member_operations").insert(opRows);
      if (insOpErr) return { error: insOpErr.message };
    }
  }

  return { error: null };
}

// ======================= Выдача пачки бригаде =======================

export type CreateAssignmentOperation = { employee_id: string | null; name: string; rate: number };

/**
 * Выдача пачки бригаде: снимок состава, операций и расценок.
 *  shares_mode — способ расчёта для этой выдачи (по умолчанию режим бригады);
 *  operations  — операции пачки с исполнителями и итоговыми расценками (для режима «По операциям»).
 *                Если не переданы — берутся операции, сохранённые в бригаде (старый сценарий).
 */
export async function createBrigadeAssignment(
  supabase: SupabaseClient,
  orgId: string,
  input: {
    brigade_id: string;
    bundle_id: string;
    qty: number;
    rate_base?: number | null;
    shares_mode?: BrigadeMode | null;
    operations?: CreateAssignmentOperation[] | null;
  }
): Promise<{ error: string | null; assignment_id?: string; rate_base?: number; rate_source?: string }> {
  const { data: brigade, error: bErr } = await supabase
    .from("brigades")
    .select("id, mode, active, name")
    .eq("org_id", orgId)
    .eq("id", input.brigade_id)
    .maybeSingle();
  if (bErr) return { error: bErr.message };
  if (!brigade) return { error: "Бригада не найдена" };
  if (brigade.active === false) return { error: "Бригада неактивна" };
  const mode: BrigadeMode = (input.shares_mode ?? (brigade.mode === "operations" ? "operations" : "shares")) as BrigadeMode;

  const { data: mem, error: mErr } = await supabase
    .from("brigade_members")
    .select("employee_id, share_pct, rate, sort_order")
    .eq("org_id", orgId)
    .eq("brigade_id", input.brigade_id)
    .order("sort_order", { ascending: true });
  if (mErr) return { error: mErr.message };
  if (!mem || mem.length === 0) return { error: "В бригаде нет швей — сначала настройте состав" };
  const memberIds = ((mem ?? []) as any[]).map((m) => String(m.employee_id));
  const memberSet = new Set(memberIds);

  // пачка и базовая расценка
  const bundles = await loadBundlesForBrigades(supabase, orgId, [input.bundle_id]);
  const bundle = bundles.get(input.bundle_id);
  if (!bundle) return { error: "Пачка не найдена" };

  const auto = effectiveBaseRate(bundle);
  let rateBase: number;
  let rateSource: string;
  if (input.rate_base != null && Number.isFinite(Number(input.rate_base)) && Number(input.rate_base) >= 0) {
    rateBase = roundMoney(Number(input.rate_base));
    rateSource = "manual";
  } else {
    rateBase = roundMoney(auto.rate);
    rateSource = auto.source;
  }

  // доступный остаток
  const avail = await getBundleAvailability(supabase, orgId, bundle.id, bundle.qty_total);
  if (input.qty > avail.available) {
    return { error: `В пачке ${bundle.qty_total} шт., занято ${avail.assigned_regular + avail.assigned_brigade}. Доступно для бригады: ${avail.available}` };
  }

  let shares: { employee_id: string; share_pct: number; rate_per_unit: number; operations: BrigadeOperation[] | null }[];
  let opRows: { org_id: string; assignment_id: string; employee_id: string | null; name: string; rate: number; done_qty: number; sort_order: number }[] = [];

  if (mode === "operations") {
    let ops: CreateAssignmentOperation[];
    if (input.operations != null) {
      ops = input.operations
        .map((o, i) => ({
          employee_id: o.employee_id ? String(o.employee_id) : null,
          name: String(o.name ?? "").trim(),
          rate: roundMoney(Number(o.rate) > 0 ? Number(o.rate) : 0),
        }))
        .filter((o) => o.name !== "" || o.rate > 0);
      for (const o of ops) {
        if (!o.name) return { error: "У каждой операции должно быть название" };
        if (o.employee_id && !memberSet.has(o.employee_id)) {
          return { error: "Исполнитель операции должен быть швеёй этой бригады" };
        }
      }
    } else {
      // старый сценарий: операции заданы в бригаде
      const { data: brigadeOps } = await supabase
        .from("brigade_member_operations")
        .select("employee_id, name, rate, sort_order")
        .eq("org_id", orgId)
        .eq("brigade_id", input.brigade_id)
        .order("sort_order", { ascending: true });
      const legacyMembers: BrigadeMemberInput[] = ((mem ?? []) as any[]).map((m) => ({
        employee_id: String(m.employee_id),
        share_pct: Number(m.share_pct ?? 0),
        operations: ((brigadeOps ?? []) as any[])
          .filter((o) => String(o.employee_id) === String(m.employee_id))
          .map((o) => ({ name: String(o.name ?? ""), rate: Number(o.rate ?? 0) })),
      }));
      const computed = computeShares("operations", rateBase, legacyMembers);
      ops = [];
      for (const c of computed) {
        for (const o of c.operations ?? []) {
          ops.push({ employee_id: c.employee_id, name: o.name, rate: roundMoney(o.rate) });
        }
      }
    }
    if (ops.length === 0) return { error: "Добавьте хотя бы одну операцию с расценкой" };
    shares = computeOperationsShares(
      ops.map((o) => ({ employee_id: o.employee_id, name: o.name, rate: o.rate })),
      memberIds
    );
    opRows = ops.map((o, i) => ({
      org_id: orgId,
      assignment_id: "",
      employee_id: o.employee_id,
      name: o.name,
      rate: o.rate,
      done_qty: 0,
      sort_order: i,
    }));
  } else {
    const membersInput: BrigadeMemberInput[] = ((mem ?? []) as any[]).map((m) => ({
      employee_id: String(m.employee_id),
      share_pct: Number(m.share_pct ?? 0),
    }));
    shares = computeShares("shares", rateBase, membersInput);
  }
  const sumRate = roundMoney(shares.reduce((s, x) => s + x.rate_per_unit, 0));

  const { data: ins, error: insErr } = await supabase
    .from("brigade_assignments")
    .insert({
      org_id: orgId,
      brigade_id: input.brigade_id,
      bundle_id: bundle.id,
      qty: input.qty,
      rate_base: rateBase,
      rate_source: rateSource,
      shares_mode: mode,
      status: "in_work",
    })
    .select("id")
    .single();
  if (insErr) return { error: isMissingBrigadeTable(insErr) ? `${insErr.message}. ${MIGRATION_OPS_HINT}` : insErr.message };
  const assignmentId = String(ins.id);

  const cleanup = async () => {
    await supabase.from("brigade_assignment_operations").delete().eq("org_id", orgId).eq("assignment_id", assignmentId);
    await supabase.from("brigade_assignment_members").delete().eq("org_id", orgId).eq("assignment_id", assignmentId);
    await supabase.from("brigade_assignments").delete().eq("org_id", orgId).eq("id", assignmentId);
  };

  const memberRows = shares.map((s) => ({
    org_id: orgId,
    assignment_id: assignmentId,
    employee_id: s.employee_id,
    share_pct: s.share_pct,
    rate_per_unit: roundMoney(s.rate_per_unit),
    operations: s.operations,
  }));
  const { error: insMemErr } = await supabase.from("brigade_assignment_members").insert(memberRows);
  if (insMemErr) {
    await cleanup();
    return { error: isMissingBrigadeTable(insMemErr) ? `${insMemErr.message}. ${MIGRATION_OPS_HINT}` : insMemErr.message };
  }

  if (opRows.length > 0) {
    const { error: insOpErr } = await supabase
      .from("brigade_assignment_operations")
      .insert(opRows.map((r) => ({ ...r, assignment_id: assignmentId })));
    if (insOpErr) {
      await cleanup();
      return { error: isMissingBrigadeTable(insOpErr) ? `${insOpErr.message}. ${MIGRATION_OPS_HINT}` : insOpErr.message };
    }
  }

  return { error: null, assignment_id: assignmentId, rate_base: sumRate, rate_source: rateSource };
}

// ======================= Начисления (инкрементальный пересчёт) =======================

/**
 * Пересчёт начислений выдачи: brigade_charges ведётся как журнал — при увеличении
 * начисление добавляется дельтой (с текущей датой), при уменьшении — строки швеи
 * пересоздаются.
 *  mode = 'shares'     — qty = closed_qty (годных), amount = qty × rate_per_unit участницы;
 *  mode = 'operations' — по каждой операции берётся max(принято done_qty, закрыто closed_qty),
 *                        amount швеи = Σ (кол-во × расценка операции).
 */
export async function recomputeAssignmentCharges(
  supabase: SupabaseClient,
  orgId: string,
  assignmentId: string
): Promise<{ error: string | null }> {
  const { data: a, error: aErr } = await supabase
    .from("brigade_assignments")
    .select("id, qty, closed_qty, status, shares_mode")
    .eq("org_id", orgId)
    .eq("id", assignmentId)
    .maybeSingle();
  if (aErr) return { error: aErr.message };
  if (!a) return { error: "Выдача не найдена" };

  const closed = Number(a.closed_qty ?? 0);
  const mode: BrigadeMode = a.shares_mode === "operations" ? "operations" : "shares";

  // цель по каждой швее
  const target = new Map<string, { qty: number; amount: number; unitRate: number }>();

  if (mode === "operations") {
    const { data: ops, error: oErr } = await supabase
      .from("brigade_assignment_operations")
      .select("employee_id, rate, done_qty")
      .eq("org_id", orgId)
      .eq("assignment_id", assignmentId);
    if (oErr) return { error: isMissingBrigadeTable(oErr) ? `${oErr.message}. ${MIGRATION_OPS_HINT}` : oErr.message };
    for (const o of (ops ?? []) as any[]) {
      const eid = o.employee_id ? String(o.employee_id) : "";
      const rate = Number(o.rate ?? 0);
      if (!eid || rate <= 0) continue;
      const eff = Math.max(Number(o.done_qty ?? 0), closed);
      const cur = target.get(eid) ?? { qty: 0, amount: 0, unitRate: 0 };
      cur.qty = Math.max(cur.qty, eff);
      cur.amount = roundMoney(cur.amount + eff * rate);
      cur.unitRate = roundMoney(cur.unitRate + rate);
      target.set(eid, cur);
    }
  } else {
    // Режим долей: принятое количество хранится в brigade_assignment_members.done_qty.
    let memRes: any = await supabase
      .from("brigade_assignment_members")
      .select("employee_id, rate_per_unit, done_qty")
      .eq("org_id", orgId)
      .eq("assignment_id", assignmentId);
    if (memRes.error && isMissingBrigadeTable(memRes.error)) {
      // колонка done_qty ещё не добавлена (миграция 20251221 не применена) — работаем без приёмки
      memRes = await supabase
        .from("brigade_assignment_members")
        .select("employee_id, rate_per_unit")
        .eq("org_id", orgId)
        .eq("assignment_id", assignmentId);
    }
    if (memRes.error) return { error: memRes.error.message };
    for (const m of (memRes.data ?? []) as any[]) {
      const rate = Number(m.rate_per_unit ?? 0);
      if (rate <= 0) continue;
      const eff = Math.max(closed, Number(m.done_qty ?? 0));
      if (eff <= 0) continue;
      target.set(String(m.employee_id), { qty: eff, amount: roundMoney(eff * rate), unitRate: rate });
    }
  }

  // что уже начислено
  const { data: chg, error: cErr } = await supabase
    .from("brigade_charges")
    .select("id, employee_id, qty, amount")
    .eq("org_id", orgId)
    .eq("assignment_id", assignmentId);
  if (cErr) return { error: cErr.message };

  const existing = new Map<string, { qty: number; amount: number; ids: string[] }>();
  for (const c of (chg ?? []) as any[]) {
    const k = String(c.employee_id);
    const cur = existing.get(k) ?? { qty: 0, amount: 0, ids: [] };
    cur.qty += Number(c.qty ?? 0);
    cur.amount = roundMoney(cur.amount + Number(c.amount ?? 0));
    cur.ids.push(String(c.id));
    existing.set(k, cur);
  }

  const keys = new Set<string>([...target.keys(), ...existing.keys()]);
  const inserts: any[] = [];
  const deleteIds: string[] = [];

  for (const k of keys) {
    const t = target.get(k) ?? { qty: 0, amount: 0, unitRate: 0 };
    const e = existing.get(k) ?? { qty: 0, amount: 0, ids: [] };
    if (t.amount === e.amount && t.qty === e.qty) continue;

    if (t.amount > e.amount) {
      // доначисление дельтой
      const dQty = Math.max(0, t.qty - e.qty);
      const dAmt = roundMoney(t.amount - e.amount);
      inserts.push({
        org_id: orgId,
        assignment_id: assignmentId,
        employee_id: k,
        qty: dQty,
        rate_per_unit: dQty > 0 ? roundMoney(dAmt / dQty) : t.unitRate,
        amount: dAmt,
      });
    } else {
      // уменьшение (или изменилось только количество) — пересоздаём строки швеи
      deleteIds.push(...e.ids);
      if (t.amount > 0) {
        inserts.push({
          org_id: orgId,
          assignment_id: assignmentId,
          employee_id: k,
          qty: t.qty,
          rate_per_unit: t.qty > 0 ? roundMoney(t.amount / t.qty) : 0,
          amount: t.amount,
        });
      }
    }
  }

  if (deleteIds.length > 0) {
    const { error: delErr } = await supabase
      .from("brigade_charges")
      .delete()
      .eq("org_id", orgId)
      .in("id", deleteIds.slice(0, 200));
    if (delErr) return { error: delErr.message };
  }
  if (inserts.length > 0) {
    const { error: insErr } = await supabase.from("brigade_charges").insert(inserts);
    if (insErr) return { error: insErr.message };
  }
  return { error: null };
}

/** Закрытие (полное или частичное) выдачи бригаде + пересчёт начислений. */
export async function closeBrigadeAssignment(
  supabase: SupabaseClient,
  orgId: string,
  assignmentId: string,
  closedQty: number,
  defectQty: number
): Promise<{ error: string | null; status?: string }> {
  const { data: a, error: aErr } = await supabase
    .from("brigade_assignments")
    .select("id, qty, status")
    .eq("org_id", orgId)
    .eq("id", assignmentId)
    .maybeSingle();
  if (aErr) return { error: aErr.message };
  if (!a) return { error: "Выдача не найдена" };
  if (a.status === "cancelled") return { error: "Выдача отменена" };

  const c = Math.trunc(Number(closedQty) || 0);
  const d = Math.trunc(Number(defectQty) || 0);
  const total = Number(a.qty ?? 0);
  if (c < 0 || d < 0) return { error: "Количество не может быть отрицательным" };
  if (c + d > total) return { error: `Закрыто + брак (${c + d}) больше выданного (${total})` };

  const full = c + d >= total;
  const status = full ? "closed" : "in_work";

  const { error: updErr } = await supabase
    .from("brigade_assignments")
    .update({
      closed_qty: c,
      defect_qty: d,
      status,
      closed_at: full ? new Date().toISOString() : null,
    })
    .eq("org_id", orgId)
    .eq("id", assignmentId);
  if (updErr) return { error: updErr.message };

  const rec = await recomputeAssignmentCharges(supabase, orgId, assignmentId);
  if (rec.error) return { error: rec.error };

  return { error: null, status };
}

/**
 * Сохранение операций конкретной выдачи (пачки): названия, исполнители, расценки,
 * принятое количество («сдано»). Не затрагивает справочник модели и другие выдачи.
 * Пересчитывает расценки участниц и начисления.
 */
export async function saveAssignmentOperations(
  supabase: SupabaseClient,
  orgId: string,
  assignmentId: string,
  operations: { employee_id: string | null; name: string; rate: number; done_qty?: number }[]
): Promise<{ error: string | null }> {
  const { data: a, error: aErr } = await supabase
    .from("brigade_assignments")
    .select("id, qty, status")
    .eq("org_id", orgId)
    .eq("id", assignmentId)
    .maybeSingle();
  if (aErr) return { error: aErr.message };
  if (!a) return { error: "Выдача не найдена" };
  if (a.status === "cancelled") return { error: "Выдача отменена" };
  if (a.status === "closed") return { error: "Выдача закрыта — менять операции нельзя" };

  const qty = Number(a.qty ?? 0);
  const { data: mem, error: mErr } = await supabase
    .from("brigade_assignment_members")
    .select("employee_id")
    .eq("org_id", orgId)
    .eq("assignment_id", assignmentId);
  if (mErr) return { error: mErr.message };
  const memberIds = ((mem ?? []) as any[]).map((m) => String(m.employee_id));
  const allowed = new Set(memberIds);

  const clean: { employee_id: string | null; name: string; rate: number; done_qty: number }[] = [];
  for (let i = 0; i < operations.length; i++) {
    const o = operations[i];
    const name = String(o.name ?? "").trim();
    const rate = roundMoney(Number(o.rate) > 0 ? Number(o.rate) : 0);
    const done = Math.trunc(Number(o.done_qty ?? 0) || 0);
    if (name === "" && rate === 0 && done === 0) continue;
    if (!name) return { error: "У каждой операции должно быть название" };
    if (done < 0) return { error: `Сдано по операции «${name}» не может быть отрицательным` };
    if (done > qty) return { error: `Сдано по операции «${name}» (${done}) больше выданного (${qty})` };
    const emp = o.employee_id ? String(o.employee_id) : null;
    if (emp && !allowed.has(emp)) return { error: "Исполнитель операции должен быть участницей бригады в этой выдаче" };
    clean.push({ employee_id: emp, name, rate, done_qty: done });
  }

  const { error: delErr } = await supabase.from("brigade_assignment_operations").delete().eq("org_id", orgId).eq("assignment_id", assignmentId);
  if (delErr) return { error: isMissingBrigadeTable(delErr) ? `${delErr.message}. ${MIGRATION_OPS_HINT}` : delErr.message };

  if (clean.length > 0) {
    const { error: insErr } = await supabase.from("brigade_assignment_operations").insert(
      clean.map((o, i) => ({
        org_id: orgId,
        assignment_id: assignmentId,
        employee_id: o.employee_id,
        name: o.name,
        rate: o.rate,
        done_qty: o.done_qty,
        sort_order: i,
      }))
    );
    if (insErr) return { error: isMissingBrigadeTable(insErr) ? `${insErr.message}. ${MIGRATION_OPS_HINT}` : insErr.message };
  }

  // пересчёт снимка участниц по операциям
  const shares = computeOperationsShares(
    clean.map((o) => ({ employee_id: o.employee_id, name: o.name, rate: o.rate })),
    memberIds
  );
  for (const s of shares) {
    const { error: updErr } = await supabase
      .from("brigade_assignment_members")
      .update({
        share_pct: s.share_pct,
        rate_per_unit: roundMoney(s.rate_per_unit),
        operations: s.operations,
      })
      .eq("org_id", orgId)
      .eq("assignment_id", assignmentId)
      .eq("employee_id", s.employee_id);
    if (updErr) return { error: updErr.message };
  }

  const rec = await recomputeAssignmentCharges(supabase, orgId, assignmentId);
  if (rec.error) return { error: rec.error };

  return { error: null };
}

export async function cancelBrigadeAssignment(
  supabase: SupabaseClient,
  orgId: string,
  assignmentId: string
): Promise<{ error: string | null }> {
  const { data: a, error: aErr } = await supabase
    .from("brigade_assignments")
    .select("id")
    .eq("org_id", orgId)
    .eq("id", assignmentId)
    .maybeSingle();
  if (aErr) return { error: aErr.message };
  if (!a) return { error: "Выдача не найдена" };

  const { error: delErr } = await supabase.from("brigade_charges").delete().eq("org_id", orgId).eq("assignment_id", assignmentId);
  if (delErr) return { error: delErr.message };

  const { error: updErr } = await supabase
    .from("brigade_assignments")
    .update({ status: "cancelled", closed_qty: 0, defect_qty: 0, closed_at: null })
    .eq("org_id", orgId)
    .eq("id", assignmentId);
  if (updErr) return { error: updErr.message };
  return { error: null };
}

/** Списки выдач бригадам с участниками, операциями и начислениями (для страницы и профиля швеи). */
export async function loadBrigadeAssignments(
  supabase: SupabaseClient,
  orgId: string,
  opts?: { limit?: number; employeeId?: string }
): Promise<{ assignments: AssignmentView[]; error: string | null; missing: boolean; opsMissing?: boolean }> {
  const limit = opts?.limit ?? 200;
  const { data: rows, error } = await supabase
    .from("brigade_assignments")
    .select("id, brigade_id, bundle_id, qty, rate_base, rate_source, shares_mode, assigned_at, closed_qty, defect_qty, closed_at, status, note")
    .eq("org_id", orgId)
    .order("assigned_at", { ascending: false })
    .limit(limit);
  if (error) return { assignments: [], error: error.message, missing: isMissingBrigadeTable(error) };

  const list = (rows ?? []) as any[];
  const ids = list.map((r) => String(r.id));
  if (ids.length === 0) return { assignments: [], error: null, missing: false };

  // участники, операции и начисления (чанками по 100, параллельно — не более 4 чанков разом)
  const memAll: any[] = [];
  const chgAll: any[] = [];
  const opsAll: any[] = [];
  let opsMissing = false;
  let doneMissing = false;

  const idChunks = chunk(ids, 100);
  const chunkResults = await mapLimit(idChunks, 4, async (part) => {
    let memRes: any = await supabase
      .from("brigade_assignment_members")
      .select("assignment_id, employee_id, share_pct, rate_per_unit, operations, done_qty")
      .eq("org_id", orgId)
      .in("assignment_id", part);
    let localDoneMissing = false;
    if (memRes.error && isMissingBrigadeTable(memRes.error)) {
      // миграция 20251221 ещё не применена — читаем без done_qty
      localDoneMissing = true;
      memRes = await supabase
        .from("brigade_assignment_members")
        .select("assignment_id, employee_id, share_pct, rate_per_unit, operations")
        .eq("org_id", orgId)
        .in("assignment_id", part);
    }
    const [chgRes, opsRes] = await Promise.all([
      supabase
        .from("brigade_charges")
        .select("assignment_id, employee_id, qty, rate_per_unit, amount")
        .eq("org_id", orgId)
        .in("assignment_id", part),
      supabase
        .from("brigade_assignment_operations")
        .select("id, assignment_id, employee_id, name, rate, done_qty, sort_order")
        .eq("org_id", orgId)
        .in("assignment_id", part)
        .order("sort_order", { ascending: true }),
    ]);
    return {
      mem: (memRes.data ?? []) as any[],
      chg: (chgRes.data ?? []) as any[],
      ops: opsRes.error ? null : ((opsRes.data ?? []) as any[]),
      opsMissing: opsRes.error ? isMissingBrigadeTable(opsRes.error) : false,
      localDoneMissing,
    };
  });
  for (const r of chunkResults) {
    memAll.push(...r.mem);
    chgAll.push(...r.chg);
    if (r.ops) opsAll.push(...r.ops);
    if (r.opsMissing) opsMissing = true;
    if (r.localDoneMissing) doneMissing = true;
  }
  void doneMissing;

  const empIds = [...new Set([...memAll, ...chgAll, ...opsAll].map((x) => String(x.employee_id ?? "")).filter(Boolean))];
  const empMap = new Map<string, { code: string; full_name: string }>();
  const empChunks = await mapLimit(chunk(empIds, 200), 4, async (part) => {
    const { data: emps } = await supabase
      .from("employees")
      .select("id, code, full_name")
      .eq("org_id", orgId)
      .in("id", part);
    return (emps ?? []) as any[];
  });
  for (const emps of empChunks) {
    for (const e of emps) {
      empMap.set(String(e.id), { code: String(e.code ?? ""), full_name: String(e.full_name ?? "") });
    }
  }

  const bundles = await loadBundlesForBrigades(supabase, orgId, list.map((r) => String(r.bundle_id)));
  const { data: brigs } = await supabase.from("brigades").select("id, name").eq("org_id", orgId);
  const brigMap = new Map<string, string>(((brigs ?? []) as any[]).map((b) => [String(b.id), String(b.name ?? "")]));

  const assignments: AssignmentView[] = list.map((r) => {
    const id = String(r.id);
    const b = bundles.get(String(r.bundle_id));
    const members: AssignmentMemberView[] = memAll
      .filter((m) => String(m.assignment_id) === id)
      .map((m) => ({
        employee_id: String(m.employee_id),
        code: empMap.get(String(m.employee_id))?.code ?? "",
        full_name: empMap.get(String(m.employee_id))?.full_name ?? "",
        share_pct: Number(m.share_pct ?? 0),
        rate_per_unit: Number(m.rate_per_unit ?? 0),
        done_qty: Number(m.done_qty ?? 0),
        operations: Array.isArray(m.operations) ? (m.operations as BrigadeOperation[]) : null,
      }))
      .sort((a, b2) => a.full_name.localeCompare(b2.full_name, "ru"));

    const operations: AssignmentOperationView[] = opsAll
      .filter((o) => String(o.assignment_id) === id)
      .map((o) => ({
        id: String(o.id),
        employee_id: o.employee_id ? String(o.employee_id) : null,
        name: String(o.name ?? ""),
        rate: Number(o.rate ?? 0),
        raw_rate: Number(o.rate ?? 0),
        done_qty: Number(o.done_qty ?? 0),
        sort_order: Number(o.sort_order ?? 0),
      }))
      .sort((a, b2) => a.sort_order - b2.sort_order);

    // начисления агрегируем по швее (в журнале brigade_charges может быть несколько дельт)
    const chgByEmp = new Map<string, { qty: number; amount: number }>();
    for (const c of chgAll) {
      if (String(c.assignment_id) !== id) continue;
      const k = String(c.employee_id);
      const cur = chgByEmp.get(k) ?? { qty: 0, amount: 0 };
      cur.qty += Number(c.qty ?? 0);
      cur.amount = roundMoney(cur.amount + Number(c.amount ?? 0));
      chgByEmp.set(k, cur);
    }
    const charges: AssignmentChargeView[] = [...chgByEmp.entries()].map(([employee_id, v]) => ({
      employee_id,
      qty: v.qty,
      rate_per_unit: v.qty > 0 ? roundMoney(v.amount / v.qty) : 0,
      amount: v.amount,
    }));

    return {
      id,
      brigade_id: String(r.brigade_id),
      brigade_name: brigMap.get(String(r.brigade_id)) ?? "—",
      status: r.status === "closed" ? "closed" : r.status === "cancelled" ? "cancelled" : "in_work",
      bundle_id: String(r.bundle_id),
      bundle_no: b?.bundle_no ?? "—",
      cut_id: b?.cut_id ?? null,
      item_cut_name: b?.product_display || b?.cut_name || "—",
      product_id: b?.product_id ?? null,
      color: b?.color ?? null,
      size: b?.size ?? null,
      qty: Number(r.qty ?? 0),
      closed_qty: Number(r.closed_qty ?? 0),
      defect_qty: Number(r.defect_qty ?? 0),
      rate_base: Number(r.rate_base ?? 0),
      rate_source: String(r.rate_source ?? "bundle"),
      shares_mode: (r.shares_mode === "operations" ? "operations" : "shares") as BrigadeMode,
      assigned_at: String(r.assigned_at ?? ""),
      closed_at: r.closed_at ? String(r.closed_at) : null,
      note: r.note ?? null,
      members,
      operations,
      charges,
    };
  });

  let filtered = assignments;
  if (opts?.employeeId) {
    filtered = assignments.filter(
      (a) =>
        a.members.some((m) => m.employee_id === opts.employeeId) ||
        a.operations.some((o) => o.employee_id === opts.employeeId) ||
        a.charges.some((c) => c.employee_id === opts.employeeId)
    );
  }

  return { assignments: filtered, error: null, missing: false, opsMissing };
}

/**
 * Приёмка в режиме «Долями»: сколько изделий принято у каждой швеи (done_qty).
 * Начисления считаются как max(принято, закрыто) × расценка швеи.
 */
export async function saveMembersDone(
  supabase: SupabaseClient,
  orgId: string,
  assignmentId: string,
  items: { employee_id: string; done_qty: number }[]
): Promise<{ error: string | null }> {
  const { data: a, error: aErr } = await supabase
    .from("brigade_assignments")
    .select("id, qty, status")
    .eq("org_id", orgId)
    .eq("id", assignmentId)
    .maybeSingle();
  if (aErr) return { error: aErr.message };
  if (!a) return { error: "Выдача не найдена" };
  if (a.status === "cancelled") return { error: "Выдача отменена" };
  if (a.status === "closed") return { error: "Выдача закрыта — менять приёмку нельзя" };

  const qty = Number(a.qty ?? 0);
  const { data: mem, error: mErr } = await supabase
    .from("brigade_assignment_members")
    .select("employee_id")
    .eq("org_id", orgId)
    .eq("assignment_id", assignmentId);
  if (mErr) return { error: mErr.message };
  const allowed = new Set(((mem ?? []) as any[]).map((m) => String(m.employee_id)));

  for (const it of items) {
    const done = Math.trunc(Number(it.done_qty) || 0);
    if (!allowed.has(String(it.employee_id))) return { error: "Швея не участвует в этой выдаче" };
    if (done < 0) return { error: "Принятое количество не может быть отрицательным" };
    if (done > qty) return { error: `Принято (${done}) больше выданного (${qty})` };
    const { error: updErr } = await supabase
      .from("brigade_assignment_members")
      .update({ done_qty: done })
      .eq("org_id", orgId)
      .eq("assignment_id", assignmentId)
      .eq("employee_id", it.employee_id);
    if (updErr) return { error: isMissingBrigadeTable(updErr) ? `${updErr.message}. ${MIGRATION_OPS_HINT}` : updErr.message };
  }

  const rec = await recomputeAssignmentCharges(supabase, orgId, assignmentId);
  if (rec.error) return { error: rec.error };
  return { error: null };
}

/** Начисления по бригадам за период (для ЗП/дашборда): суммарно по швее. */
export async function fetchBrigadeChargesSummary(
  supabase: SupabaseClient,
  orgId: string,
  fromIso: string | null,
  toIso: string | null,
  employeeId?: string
): Promise<{ bySewer: Map<string, { qty: number; amount: number }>; error: string | null; missing: boolean }> {
  const bySewer = new Map<string, { qty: number; amount: number }>();
  const rows = await fetchAllPagesParallel<any>((f, t) => {
    let q: any = supabase.from("brigade_charges").select("employee_id, qty, amount, charged_at").eq("org_id", orgId);
    if (fromIso) q = q.gte("charged_at", `${fromIso}T00:00:00`);
    if (toIso) q = q.lte("charged_at", `${toIso}T23:59:59.999`);
    if (employeeId) q = q.eq("employee_id", employeeId);
    return q.order("charged_at", { ascending: true }).range(f, t);
  });
  for (const r of rows) {
    const k = String(r.employee_id);
    const cur = bySewer.get(k) ?? { qty: 0, amount: 0 };
    cur.qty += Number(r.qty ?? 0);
    cur.amount += Number(r.amount ?? 0);
    bySewer.set(k, cur);
  }
  return { bySewer, error: null, missing: false };
}
