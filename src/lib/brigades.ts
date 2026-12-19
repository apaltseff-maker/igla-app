// Общие типы и расчёты пооперационного пошива (бригады).
// Используются и в API (валидация/снимки), и в UI (предпросмотр распределения).

export type BrigadeMode = "shares" | "operations";

export type BrigadeOperation = { name: string; rate: number };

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
  operations: BrigadeOperation[] | null;
};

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

export function money(v: number): string {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const BRIGADE_MODE_LABEL: Record<BrigadeMode, string> = {
  shares: "Долями (проценты)",
  operations: "По операциям",
};
