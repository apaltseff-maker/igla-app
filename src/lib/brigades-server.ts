// Серверные хелперы пооперационного пошива (бригады).
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  computeShares,
  roundMoney,
  type AssignmentChargeView,
  type AssignmentMemberView,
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
  "brigade_charges",
] as const;

const MISSING_CODES = new Set(["PGRST205", "42P01", "42703", "PGRST204"]);

export function isMissingBrigadeTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code && MISSING_CODES.has(err.code)) return true;
  const msg = String(err.message ?? "");
  return /brigade|schema cache/i.test(msg) && /does not exist|not find|could not find/i.test(msg);
}

export async function getOrgId(supabase: SupabaseClient): Promise<string | null> {
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return null;
  const { data: profile } = await supabase
    .from("profiles")
    .select("org_id")
    .eq("id", userData.user.id)
    .single();
  return (profile?.org_id as string | undefined) ?? null;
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
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase
      .from("cut_bundles")
      .select("id, bundle_no, cut_id, cut_name, color, size, qty_total, product_id, rate_final")
      .eq("org_id", orgId)
      .in("id", ids.slice(i, i + 200));
    for (const b of (data ?? []) as any[]) {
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
  for (let i = 0; i < pids.length; i += 200) {
    const { data } = await supabase
      .from("products")
      .select("id, display, base_rate")
      .eq("org_id", orgId)
      .in("id", pids.slice(i, i + 200));
    for (const p of (data ?? []) as any[]) {
      for (const b of map.values()) {
        if (b.product_id === String(p.id)) {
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
    fetchAllPages<any>((f, t) =>
      supabase
        .from("brigade_members")
        .select("brigade_id, employee_id, share_pct, rate, sort_order")
        .eq("org_id", orgId)
        .order("brigade_id", { ascending: true })
        .order("sort_order", { ascending: true })
        .range(f, t)
    ),
    fetchAllPages<any>((f, t) =>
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
    fetchAllPages<any>((f, t) =>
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
 * Сохраняет состав бригады: участницы, доли/операции и эталонные расценки.
 * Возвращает ошибку строкой или null.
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
  } else {
    const sum = members.reduce((s, m) => s + (m.operations ?? []).reduce((o, x) => o + (Number(x.rate) > 0 ? Number(x.rate) : 0), 0), 0);
    if (sum <= 0) return { error: "Укажите расценки операций участниц (сумма должна быть больше 0)" };
  }

  // Эталонная расценка: если не задана — для операций берём сумму расценок как есть (без масштабирования),
  // для долей — 100 (расценки участниц в рублях условные, доли важнее).
  let ref = Number.isFinite(referenceRate) && referenceRate > 0 ? Number(referenceRate) : 0;
  if (ref <= 0) {
    ref = mode === "operations"
      ? members.reduce((s, m) => s + (m.operations ?? []).reduce((o, x) => o + (Number(x.rate) > 0 ? Number(x.rate) : 0), 0), 0)
      : 100;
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

/** Выдача пачки бригаде: снимок состава и расценок. */
export async function createBrigadeAssignment(
  supabase: SupabaseClient,
  orgId: string,
  input: { brigade_id: string; bundle_id: string; qty: number; rate_base?: number | null }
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
  const mode: BrigadeMode = brigade.mode === "operations" ? "operations" : "shares";

  const { data: mem, error: mErr } = await supabase
    .from("brigade_members")
    .select("employee_id, share_pct, rate, sort_order")
    .eq("org_id", orgId)
    .eq("brigade_id", input.brigade_id)
    .order("sort_order", { ascending: true });
  if (mErr) return { error: mErr.message };
  if (!mem || mem.length === 0) return { error: "В бригаде нет швей — сначала настройте состав" };

  const { data: ops } = await supabase
    .from("brigade_member_operations")
    .select("employee_id, name, rate, sort_order")
    .eq("org_id", orgId)
    .eq("brigade_id", input.brigade_id)
    .order("sort_order", { ascending: true });

  const membersInput: BrigadeMemberInput[] = ((mem ?? []) as any[]).map((m) => ({
    employee_id: String(m.employee_id),
    share_pct: Number(m.share_pct ?? 0),
    operations: ((ops ?? []) as any[])
      .filter((o) => String(o.employee_id) === String(m.employee_id))
      .map((o) => ({ name: String(o.name ?? ""), rate: Number(o.rate ?? 0) })),
  }));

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

  const shares = computeShares(mode, rateBase, membersInput);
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
  if (insErr) return { error: insErr.message };
  const assignmentId = String(ins.id);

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
    await supabase.from("brigade_assignments").delete().eq("org_id", orgId).eq("id", assignmentId);
    return { error: insMemErr.message };
  }

  return { error: null, assignment_id: assignmentId, rate_base: sumRate, rate_source: rateSource };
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

  // пересчёт начислений: qty × rate_per_unit по каждой участнице снимка
  const { data: mem } = await supabase
    .from("brigade_assignment_members")
    .select("employee_id, rate_per_unit")
    .eq("org_id", orgId)
    .eq("assignment_id", assignmentId);

  const { error: delErr } = await supabase.from("brigade_charges").delete().eq("org_id", orgId).eq("assignment_id", assignmentId);
  if (delErr) return { error: delErr.message };

  if (c > 0 && mem && mem.length > 0) {
    const rows = ((mem ?? []) as any[]).map((m) => {
      const rate = Number(m.rate_per_unit ?? 0);
      return {
        org_id: orgId,
        assignment_id: assignmentId,
        employee_id: String(m.employee_id),
        qty: c,
        rate_per_unit: rate,
        amount: roundMoney(c * rate),
      };
    });
    const { error: insErr } = await supabase.from("brigade_charges").insert(rows);
    if (insErr) return { error: insErr.message };
  }

  return { error: null, status };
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

/** Списки выдач бригадам с участниками и начислениями (для страницы и профиля швеи). */
export async function loadBrigadeAssignments(
  supabase: SupabaseClient,
  orgId: string,
  opts?: { limit?: number; employeeId?: string }
): Promise<{ assignments: AssignmentView[]; error: string | null; missing: boolean }> {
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

  // участники и начисления (чанками)
  const memAll: any[] = [];
  const chgAll: any[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const [{ data: mem }, { data: chg }] = await Promise.all([
      supabase
        .from("brigade_assignment_members")
        .select("assignment_id, employee_id, share_pct, rate_per_unit, operations")
        .eq("org_id", orgId)
        .in("assignment_id", chunk),
      supabase
        .from("brigade_charges")
        .select("assignment_id, employee_id, qty, rate_per_unit, amount")
        .eq("org_id", orgId)
        .in("assignment_id", chunk),
    ]);
    memAll.push(...((mem ?? []) as any[]));
    chgAll.push(...((chg ?? []) as any[]));
  }

  const empIds = [...new Set([...memAll, ...chgAll].map((x) => String(x.employee_id)))];
  const empMap = new Map<string, { code: string; full_name: string }>();
  for (let i = 0; i < empIds.length; i += 200) {
    const { data: emps } = await supabase
      .from("employees")
      .select("id, code, full_name")
      .eq("org_id", orgId)
      .in("id", empIds.slice(i, i + 200));
    for (const e of (emps ?? []) as any[]) {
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
        operations: Array.isArray(m.operations) ? (m.operations as BrigadeOperation[]) : null,
      }))
      .sort((a, b2) => a.full_name.localeCompare(b2.full_name, "ru"));
    const charges: AssignmentChargeView[] = chgAll
      .filter((c) => String(c.assignment_id) === id)
      .map((c) => ({
        employee_id: String(c.employee_id),
        qty: Number(c.qty ?? 0),
        rate_per_unit: Number(c.rate_per_unit ?? 0),
        amount: Number(c.amount ?? 0),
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
      charges,
    };
  });

  let filtered = assignments;
  if (opts?.employeeId) {
    filtered = assignments.filter(
      (a) => a.members.some((m) => m.employee_id === opts.employeeId) || a.charges.some((c) => c.employee_id === opts.employeeId)
    );
  }

  return { assignments: filtered, error: null, missing: false };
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
  const rows = await fetchAllPages<any>((f, t) => {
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
