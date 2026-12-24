import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAuthUser, getSessionOrgId } from "@/lib/auth";
import CutSupplyClient, {
  type DayPoint,
  type FreeBundle,
  type ModelBundle,
  type ModelSeat,
  type ModelRow,
  type Totals,
} from "./ui";

export const dynamic = "force-dynamic";

const DAY_MS = 86400000;

/** Минимальное количество в пачке: пачки меньше этого в расчёт не берутся. */
const MIN_BUNDLE_QTY = 5;

/** Названия служебных кроев, которые не участвуют в расчёте (образцы, ФБС). */
const EXCLUDED_NAME_RE = /(^|[^а-яa-z])(образц|фбс)/i;

/** Постраничная загрузка с проверкой ошибок: ошибка не должна молча «терять» данные. */
async function fetchAllPagesStrict<T>(
  make: (from: number, to: number) => PromiseLike<{ data: any; error: any }>,
  page = 1000,
  max = 200000
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += page) {
    const { data, error } = await make(from, from + page - 1);
    if (error) throw new Error(error.message || String(error));
    if (!data || data.length === 0) break;
    out.push(...(data as T[]));
    if (data.length < page) break;
  }
  return out;
}

function isExcludedName(name: string): boolean {
  return EXCLUDED_NAME_RE.test(name);
}

/**
 * Достаточность кроя: на сколько времени хватит уже накроенного при текущем темпе пошива.
 *
 * Остаток пачки = qty_total − (упаковано + брак по packaging_events) − (закрыто + брак по brigade_assignments).
 * В работе      = выдано швее (sewing_assignments), но ещё не упаковано + активные бригадные выдачи.
 * Темп модели   = число швей, которые шили модель за последние 30 дней × темп одной швеи
 *                 (упаковано за выбранный период ÷ число швей за период).
 * В расчёт не идут крои «образцы» и «фбс», а также пачки меньше 5 шт.
 */
export default async function CutSupplyPage() {
  const supabase = await createClient();
  const user = await getAuthUser();
  if (!user) redirect("/login");

  const orgId = await getSessionOrgId();
  if (!orgId) {
    return (
      <main className="p-6">
        <div className="text-red-600">У вас нет организации. Обратитесь к администратору.</div>
      </main>
    );
  }

  const nowMs = Date.now();
  const t7 = nowMs - 7 * DAY_MS;
  const t14 = nowMs - 14 * DAY_MS;
  const t30 = nowMs - 30 * DAY_MS;

  const fetches = await Promise.allSettled([
    fetchAllPagesStrict<any>((f, t) =>
      supabase
        .from("cut_bundles")
        .select("id, bundle_no, cut_date, cut_name, qty_total, product_id, rate_final, cut_id")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesStrict<any>((f, t) =>
      supabase
        .from("packaging_events")
        .select("bundle_id, packed_qty, defect_qty, sewer_employee_id, packaged_at, created_at")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesStrict<any>((f, t) =>
      supabase
        .from("sewing_assignments")
        .select("bundle_id, qty, sewer_employee_id, assigned_at, created_at")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    fetchAllPagesStrict<any>((f, t) =>
      supabase
        .from("brigade_assignments")
        .select("bundle_id, qty, closed_qty, defect_qty, status")
        .eq("org_id", orgId)
        .order("id", { ascending: true })
        .range(f, t)
    ),
    supabase.from("products").select("id, display, base_rate").eq("org_id", orgId),
    supabase.from("employees").select("id, code, full_name").eq("org_id", orgId),
  ]);

  const errs: string[] = [];
  const unwrap = <T,>(r: PromiseSettledResult<T>, label: string): T | null => {
    if (r.status === "rejected") {
      errs.push(`${label}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
      return null;
    }
    const v = r.value as any;
    if (v && v.error) {
      errs.push(`${label}: ${v.error.message ?? String(v.error)}`);
      return null;
    }
    return v as T;
  };

  const bundles = unwrap(fetches[0], "Пачки кроя") ?? [];
  const pkgAll = unwrap(fetches[1], "Упаковка") ?? [];
  const assigns = unwrap(fetches[2], "Выдачи швеям") ?? [];
  const brigades = unwrap(fetches[3], "Выдачи бригадам") ?? [];
  const prodRes = unwrap(fetches[4], "Модели") ?? { data: [] };
  const empRes = unwrap(fetches[5], "Швеи") ?? { data: [] };

  // Справочники
  const productDisplay = new Map<string, string>();
  const productBaseRate = new Map<string, number>();
  for (const p of ((prodRes.data ?? []) as any[])) {
    productDisplay.set(String(p.id), String(p.display ?? ""));
    productBaseRate.set(String(p.id), Number(p.base_rate ?? 0) || 0);
  }
  const sewerName = new Map<string, string>();
  const sewerCode = new Map<string, string>();
  for (const e of ((empRes.data ?? []) as any[])) {
    sewerName.set(String(e.id), String(e.full_name ?? "").trim());
    sewerCode.set(String(e.id), String(e.code ?? "").trim());
  }
  const sewerLabel = (id: string) => sewerName.get(id) || `Швея ${sewerCode.get(id) || id.slice(0, 8)}…`;

  // Пачки, участвующие в расчёте (остальные считаем только для справки)
  const bundleTotal = new Map<string, number>();
  const bundleProduct = new Map<string, string | null>();
  const bundleRate = new Map<string, number>();
  const bundleInfo = new Map<
    string,
    {
      bundle_no: string | null;
      cut_name: string | null;
      cut_date: string | null;
      product_id: string | null;
      cut_id: string | null;
    }
  >();
  let excludedCount = 0;
  let excludedQty = 0;
  const excludedNames: string[] = [];
  for (const b of bundles) {
    const id = String(b.id);
    const total = Number(b.qty_total ?? 0);
    const pid = b.product_id ? String(b.product_id) : null;
    const cutName = String(b.cut_name ?? "");
    const prodName = pid ? productDisplay.get(pid) ?? "" : "";
    const isService = isExcludedName(cutName) || (prodName !== "" && isExcludedName(prodName));
    if (!(total >= MIN_BUNDLE_QTY) || isService) {
      excludedCount++;
      excludedQty += Math.max(0, total);
      const label = [cutName, prodName].filter(Boolean).join(" / ") || "без названия";
      if (isService && !excludedNames.includes(label)) excludedNames.push(label);
      continue;
    }
    bundleTotal.set(id, total);
    bundleProduct.set(id, pid);
    const rf = b.rate_final != null ? Number(b.rate_final) : 0;
    bundleRate.set(id, rf > 0 ? rf : pid ? productBaseRate.get(pid) ?? 0 : 0);
    bundleInfo.set(id, {
      bundle_no: b.bundle_no != null ? String(b.bundle_no) : null,
      cut_name: cutName || null,
      cut_date: b.cut_date ? String(b.cut_date).slice(0, 10) : null,
      product_id: pid,
      cut_id: b.cut_id ? String(b.cut_id) : null,
    });
  }

  // Упаковка: закрыто по пачке, темп и швеи за 30 / 14 / 7 дней
  const closedPkgByBundle = new Map<string, number>();
  type WinAcc = { qty: number; sewers: Set<string>; bySewer: Map<string, number> };
  const newWin = (): WinAcc => ({ qty: 0, sewers: new Set(), bySewer: new Map() });
  const win7ByModel = new Map<string | null, WinAcc>();
  const win14ByModel = new Map<string | null, WinAcc>();
  const win30ByModel = new Map<string | null, WinAcc>();
  const winByName = (m: Map<string | null, WinAcc>, key: string | null) => {
    let a = m.get(key);
    if (!a) {
      a = newWin();
      m.set(key, a);
    }
    return a;
  };
  const model30Sewers = new Map<string | null, Set<string>>();
  const dayQty = new Map<number, number>(); // день (UTC) → упаковано, шт
  for (const e of pkgAll) {
    const bid = String(e.bundle_id ?? "");
    if (!bid) continue;
    const qty = Number(e.packed_qty ?? 0) + Number(e.defect_qty ?? 0);
    closedPkgByBundle.set(bid, (closedPkgByBundle.get(bid) ?? 0) + qty);

    const key = bundleProduct.get(bid) ?? null;
    if (!bundleTotal.has(bid) || !(qty > 0)) continue; // пачка вне расчёта или пустая запись
    const rawTs = e.packaged_at ?? e.created_at;
    const ts = rawTs ? new Date(rawTs).getTime() : NaN;
    if (!Number.isFinite(ts)) continue;
    dayQty.set(Math.floor(ts / DAY_MS), (dayQty.get(Math.floor(ts / DAY_MS)) ?? 0) + qty);
    const sewer = e.sewer_employee_id ? String(e.sewer_employee_id) : "";
    // «Шила модель за последний месяц» — по любой упаковке за 30 дней (без привязки к окну темпа)
    if (ts >= t30 && sewer) {
      let s = model30Sewers.get(key);
      if (!s) {
        s = new Set();
        model30Sewers.set(key, s);
      }
      s.add(sewer);
    }
    for (const [t, m] of [
      [t30, win30ByModel],
      [t14, win14ByModel],
      [t7, win7ByModel],
    ] as const) {
      if (ts < t) continue;
      const acc = winByName(m, key);
      acc.qty += qty;
      if (sewer) {
        acc.sewers.add(sewer);
        acc.bySewer.set(sewer, (acc.bySewer.get(sewer) ?? 0) + qty);
      }
    }
  }

  // Выдано швеям (в работе) и кто на какой пачке сейчас
  const assignedByBundle = new Map<string, number>();
  const assignInfoByBundle = new Map<string, Map<string, number>>();
  const pkgByBundleAll = new Set<string>();
  const assignByBundleAll = new Set<string>();
  const brigByBundleAll = new Set<string>();
  for (const e of pkgAll) {
    const bid = String(e.bundle_id ?? "");
    if (bid) pkgByBundleAll.add(bid);
  }
  for (const a of brigades) {
    const bid = String(a.bundle_id ?? "");
    if (bid) brigByBundleAll.add(bid);
  }
  for (const a of assigns) {
    const bid = String(a.bundle_id ?? "");
    if (!bid) continue;
    assignByBundleAll.add(bid);
    const qty = Number(a.qty ?? 0);
    assignedByBundle.set(bid, (assignedByBundle.get(bid) ?? 0) + qty);
    const sewer = a.sewer_employee_id ? String(a.sewer_employee_id) : "";
    if (sewer) {
      let m = assignInfoByBundle.get(bid);
      if (!m) {
        m = new Map();
        assignInfoByBundle.set(bid, m);
      }
      m.set(sewer, (m.get(sewer) ?? 0) + qty);
    }
  }

  // Бригадные выдачи: закрыто и в работе
  const closedBrigByBundle = new Map<string, number>();
  const inWorkBrigByBundle = new Map<string, number>();
  for (const a of brigades) {
    if (a.status === "cancelled") continue;
    const bid = String(a.bundle_id ?? "");
    if (!bid) continue;
    const qty = Number(a.qty ?? 0);
    const closed = Number(a.closed_qty ?? 0) + Number(a.defect_qty ?? 0);
    closedBrigByBundle.set(bid, (closedBrigByBundle.get(bid) ?? 0) + closed);
    if (a.status === "in_work") {
      inWorkBrigByBundle.set(bid, (inWorkBrigByBundle.get(bid) ?? 0) + Math.max(0, qty - closed));
    }
  }

  // Собираем модели и списки пачек (для раскрытия строки и «Свободного кроя»)
  type BundleRow = ModelBundle & {
    inWorkRegular: number;
    inWorkBrig: number;
    product_key: string;
    deletable: boolean;
    blockReason: string;
  };
  const freeCandidates: BundleRow[] = [];
  const modelBundles = new Map<string, BundleRow[]>();
  const totAcc = { total: 0, closed: 0, remaining: 0, inWork: 0, free: 0 };

  for (const [bid, total] of bundleTotal) {
    const key = bundleProduct.get(bid) ?? "__none__";
    const closedPkg = closedPkgByBundle.get(bid) ?? 0;
    const closedBrig = closedBrigByBundle.get(bid) ?? 0;
    const closed = Math.min(total, closedPkg + closedBrig);
    const remaining = Math.max(0, total - closed);
    totAcc.total += total;
    totAcc.closed += closed;

    // Есть ли движения по пачке: если да, массовое удаление её не тронет (как в API bulk-delete)
    const hasPkg = closedPkg > 0;
    const hasAssign = (assignedByBundle.get(bid) ?? 0) > 0;
    const hasBrig = (closedBrigByBundle.get(bid) ?? 0) > 0 || (inWorkBrigByBundle.get(bid) ?? 0) > 0;
    // Дополнительно проверяем сырые списки (на случай нулевых записей — сам факт записи тоже движение)
    const rawHasPkg = pkgByBundleAll.has(bid);
    const rawHasAssign = assignByBundleAll.has(bid);
    const rawHasBrig = brigByBundleAll.has(bid);
    const reasons: string[] = [];
    if (hasAssign || rawHasAssign) reasons.push("есть выдача швее");
    if (hasPkg || rawHasPkg) reasons.push("есть упаковка");
    if (hasBrig || rawHasBrig) reasons.push("есть выдача бригаде");
    const deletable = reasons.length === 0;
    const blockReason = reasons.join(", ");

    if (remaining <= 0) continue;

    const assigned = assignedByBundle.get(bid) ?? 0;
    const inWorkRegular = Math.max(0, Math.min(remaining, assigned - closedPkg));
    const inWorkBrig = Math.max(0, Math.min(remaining, inWorkBrigByBundle.get(bid) ?? 0));
    const inWork = Math.min(remaining, inWorkRegular + inWorkBrig);
    const free = Math.max(0, remaining - inWork);

    const info = bundleInfo.get(bid);
    const rate = bundleRate.get(bid) ?? 0;
    const currentSewers = inWorkRegular > 0 && assignInfoByBundle.get(bid)
      ? Array.from(assignInfoByBundle.get(bid)!.entries()).map(([sid, q]) => ({ name: sewerLabel(sid), qty: Math.round(q) }))
      : [];
    let list = modelBundles.get(key);
    if (!list) {
      list = [];
      modelBundles.set(key, list);
    }
    const bundleRow: BundleRow = {
      bundle_id: bid,
      bundle_no: info?.bundle_no ?? null,
      cut_name: info?.cut_name ?? null,
      cut_date: info?.cut_date ?? null,
      product_id: info?.product_id ?? null,
      cut_id: info?.cut_id ?? null,
      product_key: key,
      total: Math.round(total),
      closed: Math.round(closed),
      remaining: Math.round(remaining),
      inWork: Math.round(inWork),
      free: Math.round(free),
      rate,
      fotRemain: remaining * rate,
      currentSewers,
      inWorkRegular: Math.round(inWorkRegular),
      inWorkBrig: Math.round(inWorkBrig),
      deletable,
      blockReason,
    };
    list.push(bundleRow);
    if (free > 0) freeCandidates.push(bundleRow);
  }

  const round1 = (v: number) => Math.round(v * 10) / 10;

  const rows: ModelRow[] = [];
  const freeBundles: FreeBundle[] = [];
  for (const [key, list] of modelBundles) {
    const display =
      key === "__none__"
        ? "Без модели"
        : productDisplay.get(key) ?? "Модель не найдена";
    const w7 = win7ByModel.get(key);
    const w14 = win14ByModel.get(key);
    const w30 = win30ByModel.get(key);
    const sewers30Ids = model30Sewers.get(key) ?? new Set<string>();

    // Темп одной швеи за последние 30 дней: упаковано за 30 дней ÷ число швей, которые шили модель за 30 дней
    const seats: ModelSeat[] = Array.from(w30?.bySewer.entries() ?? [])
      .map(([sid, q]) => ({
        name: sewerLabel(sid),
        qty: Math.round(q),
        perDay: sewers30Ids.size > 0 ? round1(q / 30) : 0,
      }))
      .sort((a, b) => b.qty - a.qty);
    const sewers30 = seats.map((s) => s.name);

    const total = Math.round(list.reduce((s, b) => s + b.total, 0));
    const closed = Math.round(list.reduce((s, b) => s + b.closed, 0));
    const remaining = Math.round(list.reduce((s, b) => s + b.remaining, 0));
    const inWork = Math.round(list.reduce((s, b) => s + b.inWork, 0));
    const free = Math.round(list.reduce((s, b) => s + b.free, 0));
    const fotRemain = Math.round(list.reduce((s, b) => s + b.fotRemain, 0));
    totAcc.remaining += remaining;
    totAcc.inWork += inWork;
    totAcc.free += free;

    const q7 = w7?.qty ?? 0;
    const q14 = w14?.qty ?? 0;
    const q30 = w30?.qty ?? 0;
    const n7 = w7?.sewers.size ?? 0;
    const n14 = w14?.sewers.size ?? 0;
    const n30 = w30?.sewers.size ?? 0;
    // Темп модели (шт/календ. день) = швеи за 30 дней × темп одной швеи за окно
    const rowPace7 = sewers30Ids.size > 0 && n7 > 0 ? sewers30Ids.size * (q7 / n7 / 7) : 0;
    const rowPace14 = sewers30Ids.size > 0 && n14 > 0 ? sewers30Ids.size * (q14 / n14 / 14) : 0;
    const rowPace30 = sewers30Ids.size > 0 && n30 > 0 ? sewers30Ids.size * (q30 / n30 / 30) : 0;

    rows.push({
      product_id: key === "__none__" ? null : key,
      display: display || "Без названия",
      total,
      closed,
      remaining,
      inWork,
      free,
      fotRemain,
      sewers30Count: sewers30Ids.size,
      sewers30,
      seats,
      win7Qty: Math.round(q7),
      win14Qty: Math.round(q14),
      win30Qty: Math.round(q30),
      win7Sewers: n7,
      win14Sewers: n14,
      win30Sewers: n30,
      // Темп одной швеи за период (шт/день); темп модели = швеи за 30 дней × темп швеи (считается в UI)
      perSewer7: n7 > 0 ? q7 / n7 / 7 : 0,
      perSewer14: n14 > 0 ? q14 / n14 / 14 : 0,
      perSewer30: n30 > 0 ? q30 / n30 / 30 : 0,
      bundles: list
        .map(({ inWorkRegular, inWorkBrig, ...rest }) => (void inWorkRegular, void inWorkBrig, rest))
        .sort((a, b) => b.free - a.free || b.remaining - a.remaining || (a.bundle_no ?? "").localeCompare(b.bundle_no ?? "")),
    });
    for (const b of list) {
      if (b.free <= 0) continue;
      freeBundles.push({
        bundle_id: b.bundle_id,
        bundle_no: b.bundle_no,
        cut_name: b.cut_name,
        cut_date: b.cut_date,
        product_id: b.product_id,
        cut_id: b.cut_id,
        display: display || "Без названия",
        remaining: b.remaining,
        inWork: b.inWork,
        free: b.free,
        total: b.total,
        closed: b.closed,
        fotRemain: Math.round(b.free * b.rate),
        deletable: b.deletable,
        blockReason: b.blockReason,
        modelPace7: rowPace7,
        modelPace14: rowPace14,
        modelPace30: rowPace30,
      });
    }
  }

  const totals: Totals = {
    total: Math.round(totAcc.total),
    closed: Math.round(totAcc.closed),
    remaining: Math.round(totAcc.remaining),
    inWork: Math.round(totAcc.inWork),
    free: Math.round(totAcc.free),
    fotRemain: rows.reduce((s, r) => s + r.fotRemain, 0),
    win7Qty: rows.reduce((s, r) => s + r.win7Qty, 0),
    win14Qty: rows.reduce((s, r) => s + r.win14Qty, 0),
    win30Qty: rows.reduce((s, r) => s + r.win30Qty, 0),
    // Темп модели = швеи за 30 дней × темп одной швеи за окно; темп цеха = сумма по моделям
    pace7: rows.reduce((s, r) => s + r.sewers30Count * r.perSewer7, 0),
    pace14: rows.reduce((s, r) => s + r.sewers30Count * r.perSewer14, 0),
    pace30: rows.reduce((s, r) => s + r.sewers30Count * r.perSewer30, 0),
  };

  // Динамика упаковки: последние 30 дней (для графика в карточке модели и информера)
  const days30: DayPoint[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(nowMs - i * DAY_MS);
    const dayKey = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / DAY_MS);
    days30.push({ date: new Date(dayKey * DAY_MS).toISOString().slice(0, 10), qty: Math.round(dayQty.get(dayKey) ?? 0) });
  }
  const lastPkg = new Map<string, string>();
  for (const e of pkgAll) {
    const bid = String(e.bundle_id ?? "");
    if (!bundleTotal.has(bid)) continue;
    const key = bundleProduct.get(bid) ?? "__none__";
    const raw = e.packaged_at ?? e.created_at;
    if (!raw) continue;
    const ts = new Date(raw).getTime();
    if (!Number.isFinite(ts)) continue;
    const prev = lastPkg.get(key);
    if (!prev || ts > new Date(prev).getTime()) lastPkg.set(key, new Date(ts).toISOString().slice(0, 10));
  }
  const days30Total = days30.reduce((s, d) => s + d.qty, 0);

  // Порядок: сначала модели с остатком, по частоте пошива за 30 дней
  rows.sort((a, b) => b.win30Qty - a.win30Qty || b.remaining - a.remaining);
  freeBundles.sort((a, b) => b.free - a.free || (a.bundle_no ?? "").localeCompare(b.bundle_no ?? ""));

  const asOf = new Date().toISOString().slice(0, 10);

  return (
    <main className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Достаточность кроя</h1>
        <div className="text-sm text-muted">
          На сколько времени хватит уже накроенного при текущем темпе пошива — для планирования загрузки швей.
        </div>
      </div>

      {errs.length > 0 && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <div className="font-medium">Не все данные загрузились — расчёт неполный.</div>
          <ul className="list-disc pl-5 mt-1 space-y-0.5">
            {errs.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      <CutSupplyClient
        rows={rows}
        totals={totals}
        freeBundles={freeBundles}
        days30={days30}
        days30Total={Math.round(days30Total)}
        lastPkg={Object.fromEntries(lastPkg)}
        excludedCount={excludedCount}
        excludedQty={Math.round(excludedQty)}
        excludedNames={excludedNames}
        asOf={asOf}
      />
    </main>
  );
}
