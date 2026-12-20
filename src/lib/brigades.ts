// Общие типы и расчёты пооперационного пошива (бригады).
// Используются и в API (валидация/снимки), и в UI (предпросмотр распределения).

export type BrigadeMode = "shares" | "operations";

/**
 * Операция швеи.
 *  name — название операции;
 *  rate — итоговая расценка за операцию (₽/изделие) после распределения базовой расценки;
 *  raw  — исходная («справочная») расценка операции, из которой считался rate (для правки расценок);
 *  done — сколько изделий по этой операции уже принято (межоперационный учёт).
 */
export type BrigadeOperation = { name: string; rate: number; raw?: number; done?: number };

export type BrigadeMemberInput = {
  employee_id: string;
  share_pct?: number;
  operations?: BrigadeOperation[];
};

export type BrigadeMemberSnapshot = {
  employee_id: string;
  share_pct: number;
  rate_per_unit: number;
  operations: BrigadeOperation[] | null;
};

export type SewerLite = {
  id: string;
  code: string;
  full_name: string;
  active?: boolean;
};

export type BrigadeView = {
  id: string;
  name: string;
  mode: BrigadeMode;
  active: boolean;
  note: string | null;
  members: {
    employee_id: string;
    share_pct: number;
    rate: number;
    sort_order: number;
    operations: { name: string; rate: number; sort_order: number }[];
  }[];
  assignments_count: number;
};

export type AssignmentMemberView = {
  employee_id: string;
  code: string;
  full_name: string;
  share_pct: number;
  rate_per_unit: number;
  /** Принято изделий (режим долей; в режиме операций — по операциям в operations выдачи) */
  done_qty: number;
  operations: BrigadeOperation[] | null;
};

/** Операция конкретной выдачи (пачки) — снимок из справочника модели или добавленная вручную. */
export type AssignmentOperationView = {
  id: string;
  employee_id: string | null;
  name: string;
  rate: number;
  raw_rate: number;
  done_qty: number;
  sort_order: number;
};

/** Операция справочника модели (product_operations). */
export type ProductOperation = { name: string; rate: number };

export type AssignmentChargeView = {
  employee_id: string;
  qty: number;
  rate_per_unit: number;
  amount: number;
};

export type AssignmentView = {
  id: string;
  brigade_id: string;
  brigade_name: string;
  status: "in_work" | "closed" | "cancelled";
  bundle_id: string;
  bundle_no: string;
  cut_id: string | null;
  item_cut_name: string | null;
  product_id: string | null;
  color: string | null;
  size: string | null;
  qty: number;
  closed_qty: number;
  defect_qty: number;
  rate_base: number;
  rate_source: string;
  shares_mode: BrigadeMode;
  assigned_at: string;
  closed_at: string | null;
  note: string | null;
  members: AssignmentMemberView[];
  /** Операции пачки (только для режима «По операциям») */
  operations: AssignmentOperationView[];
  charges: AssignmentChargeView[];
};

/**
 * Делит сумму `total` пропорционально весам `weights` с точностью до копейки.
 * Остаток от округления раздаётся по наибольшим дробным частям — сумма результатов
 * всегда ровно равна total (в копейках).
 */
export function distributeAmount(total: number, weights: number[]): number[] {
  const totalK = Math.round((Number.isFinite(total) ? total : 0) * 100);
  const w = weights.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  const sumW = w.reduce((s, x) => s + x, 0);
  if (sumW <= 0 || totalK === 0) return w.map(() => 0);
  const raw = w.map((x) => (totalK * x) / sumW);
  const floors = raw.map((x) => Math.floor(x));
  let rest = totalK - floors.reduce((s, x) => s + x, 0);
  const order = raw
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac);
  const out = [...floors];
  for (let k = 0; k < order.length && rest > 0; k++) {
    out[order[k].i] += 1;
    rest -= 1;
  }
  return out.map((x) => x / 100);
}

export function operationsTotal(ops: BrigadeOperation[] | { rate: number }[] | null | undefined): number {
  return (ops ?? []).reduce((s, o) => s + (Number(o.rate) > 0 ? Number(o.rate) : 0), 0);
}

/**
 * Распределяет базовую расценку за изделие между участницами бригады.
 *  mode = 'shares'     — по процентам (share_pct);
 *  mode = 'operations' — по сумме расценок операций каждой швеи (пропорционально,
 *                        с подгонкой суммы операций под базовую расценку).
 */
export function computeShares(mode: BrigadeMode, baseRate: number, members: BrigadeMemberInput[]): BrigadeMemberSnapshot[] {
  const base = Number.isFinite(baseRate) && baseRate > 0 ? baseRate : 0;

  if (mode === "operations") {
    const opSums = members.map((m) => operationsTotal(m.operations));
    const rates = distributeAmount(base, opSums);
    const totalWeight = opSums.reduce((s, x) => s + x, 0);
    return members.map((m, i) => {
      const rate = rates[i];
      const list = (m.operations ?? []).filter((o) => String(o.name ?? "").trim() !== "" || Number(o.rate) > 0);
      let ops: BrigadeOperation[] | null = null;
      if (list.length > 0) {
        const scaled = opSums[i] > 0 && rate > 0 ? distributeAmount(rate, list.map((o) => Number(o.rate))) : list.map(() => 0);
        ops = list.map((o, j) => ({ name: String(o.name ?? "").trim() || `Операция ${j + 1}`, rate: scaled[j] }));
      }
      const share = totalWeight > 0 ? (opSums[i] / totalWeight) * 100 : 0;
      return {
        employee_id: m.employee_id,
        share_pct: Math.round(share * 100) / 100,
        rate_per_unit: rate,
        operations: ops,
      };
    });
  }

  const pcts = members.map((m) => (Number(m.share_pct) > 0 ? Number(m.share_pct) : 0));
  const totalPct = pcts.reduce((s, x) => s + x, 0);
  const rates = distributeAmount(base, pcts);
  return members.map((m, i) => ({
    employee_id: m.employee_id,
    share_pct: totalPct > 0 ? Math.round((pcts[i] / totalPct) * 10000) / 100 : 0,
    rate_per_unit: rates[i],
    operations: null,
  }));
}

export function roundMoney(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

/** Операция с исполнителем (для выдачи и для операций конкретной пачки). */
export type OperationAssignment = {
  employee_id: string | null;
  name: string;
  rate: number;
  done_qty?: number;
};

/**
 * Пропорционально масштабирует расценки операций так, чтобы их сумма равнялась
 * `targetTotal` (с точностью до копейки, остаток раздаётся по наибольшим дробным частям).
 */
export function scaleOperations<T extends { rate: number }>(ops: T[], targetTotal: number): T[] {
  const scaled = distributeAmount(targetTotal, ops.map((o) => Number(o.rate) || 0));
  return ops.map((o, i) => ({ ...o, rate: scaled[i] }));
}

/**
 * Собирает снимок участниц для режима «По операциям»: расценка швеи — сумма расценок
 * её операций, доля — пропорционально.
 */
export function computeOperationsShares(operations: OperationAssignment[], memberIds: string[]): BrigadeMemberSnapshot[] {
  const clean = operations
    .map((o, i) => ({
      employee_id: o.employee_id || null,
      name: String(o.name ?? "").trim() || `Операция ${i + 1}`,
      rate: roundMoney(Number(o.rate) > 0 ? Number(o.rate) : 0),
    }))
    .filter((o) => o.name !== "" || o.rate > 0);
  const total = clean.reduce((s, o) => s + (o.employee_id ? o.rate : 0), 0);
  return memberIds.map((id) => {
    const own = clean.filter((o) => o.employee_id === id);
    const rate = roundMoney(own.reduce((s, o) => s + o.rate, 0));
    return {
      employee_id: id,
      share_pct: total > 0 ? Math.round((rate / total) * 10000) / 100 : 0,
      rate_per_unit: rate,
      operations: own.length ? own.map((o) => ({ name: o.name, rate: o.rate })) : null,
    };
  });
}

/** Сумма расценок операций, назначенных конкретной швее. */
export function memberOperationsTotal(
  operations: { employee_id?: string | null; rate: number }[] | null | undefined,
  employeeId: string
): number {
  return roundMoney((operations ?? []).reduce((s, o) => s + (o.employee_id === employeeId && Number(o.rate) > 0 ? Number(o.rate) : 0), 0));
}

export function money(v: number): string {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const BRIGADE_MODE_LABEL: Record<BrigadeMode, string> = {
  shares: "Долями (проценты)",
  operations: "По операциям",
};
