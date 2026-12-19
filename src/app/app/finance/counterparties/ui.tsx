"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

type Row = {
  counterparty_id: string;
  counterparty_name: string;
  invoice_count: number;
  total_invoiced: number;
  total_paid: number;
  balance: number;
  cuts_count: number;
  qty_cut: number;
  qty_assigned: number;
  qty_packed: number;
  qty_in_work: number;
};

function includesCI(h: string | null | undefined, n: string) {
  if (!n) return true;
  return (h ?? "").toLowerCase().includes(n.trim().toLowerCase());
}

export function CounterpartiesSummaryClient({
  rows,
  initialQ = "",
  initialCounterpartyId = "",
}: {
  rows: Row[];
  initialQ?: string;
  initialCounterpartyId?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [q, setQ] = useState(initialQ);
  const [sortBy, setSortBy] = useState<"name" | "balance" | "qty_cut" | "qty_in_work" | "qty_packed">("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const setFilter = (key: string, value: string) => {
    const p = new URLSearchParams(searchParams.toString());
    if (value) p.set(key, value);
    else p.delete(key);
    router.push(`/app/finance/counterparties?${p.toString()}`);
  };

  const filtered = useMemo(() => {
    return rows.filter((r) => includesCI(r.counterparty_name, q));
  }, [rows, q]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    const mult = sortDir === "asc" ? 1 : -1;
    arr.sort((a, b) => {
      let c = 0;
      if (sortBy === "name") c = (a.counterparty_name ?? "").localeCompare(b.counterparty_name ?? "");
      else if (sortBy === "balance") c = Number(a.balance ?? 0) - Number(b.balance ?? 0);
      else if (sortBy === "qty_cut") c = Number(a.qty_cut ?? 0) - Number(b.qty_cut ?? 0);
      else if (sortBy === "qty_in_work") c = Number(a.qty_in_work ?? 0) - Number(b.qty_in_work ?? 0);
      else if (sortBy === "qty_packed") c = Number(a.qty_packed ?? 0) - Number(b.qty_packed ?? 0);
      return c !== 0 ? mult * Math.sign(c) : (a.counterparty_name ?? "").localeCompare(b.counterparty_name ?? "");
    });
    return arr;
  }, [filtered, sortBy, sortDir]);

  const toggleSort = (key: typeof sortBy) => {
    if (sortBy === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(key);
      setSortDir("asc");
    }
  };

  return (
    <main className="p-6 space-y-4">
      <div>
        <h1 className="text-[20px] font-semibold">Сводка по контрагентам</h1>
        <div className="text-[13px] text-muted-foreground">
          Баланс, накроено, в работе, отгружено (упаковано). Клик — детализация.
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">Поиск по контрагенту</div>
          <input
            className="h-9 w-full rounded-md border border-border px-3 text-[13px]"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Название"
          />
        </label>
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">Сортировка</div>
          <select
            className="h-9 w-full rounded-md border border-border px-3 text-[13px] bg-white"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
          >
            <option value="name">по имени</option>
            <option value="balance">по балансу</option>
            <option value="qty_cut">по накроено</option>
            <option value="qty_in_work">по в работе</option>
            <option value="qty_packed">по отгружено</option>
          </select>
        </label>
        <div className="flex items-end gap-2">
          <select
            className="h-9 rounded-md border border-border px-3 text-[13px] bg-white"
            value={sortDir}
            onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}
          >
            <option value="asc">↑ по возрастанию</option>
            <option value="desc">↓ по убыванию</option>
          </select>
        </div>
        <div className="flex items-end text-[12px] text-muted-foreground">
          Контрагентов: <span className="text-foreground">{filtered.length}</span>
        </div>
      </div>

      <div className="border border-border rounded-xl overflow-x-auto bg-white">
        <table className="w-full min-w-[720px] text-[13px]">
          <thead className="bg-muted/40">
            <tr className="text-left">
              <th
                className="px-3 py-2 font-medium cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("name")}
              >
                Контрагент {sortBy === "name" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th
                className="px-3 py-2 font-medium w-[110px] text-right cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("balance")}
              >
                Долг (баланс) {sortBy === "balance" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th className="px-3 py-2 font-medium w-[110px] text-right">Выставлено</th>
              <th className="px-3 py-2 font-medium w-[110px] text-right">Оплачено</th>
              <th className="px-3 py-2 font-medium w-[60px] text-right">Счетов</th>
              <th
                className="px-3 py-2 font-medium w-[100px] text-right cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("qty_cut")}
              >
                Накроено (шт) {sortBy === "qty_cut" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th
                className="px-3 py-2 font-medium w-[100px] text-right cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("qty_in_work")}
              >
                В работе (шт) {sortBy === "qty_in_work" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th
                className="px-3 py-2 font-medium w-[100px] text-right cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("qty_packed")}
              >
                Отгружено (шт) {sortBy === "qty_packed" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th className="px-3 py-2 font-medium w-[80px]"></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr
                key={r.counterparty_id}
                className="hover:bg-muted/50 transition cursor-pointer"
                onClick={() => router.push(`/app/finance/counterparties/${r.counterparty_id}`)}
              >
                <td className="px-3 py-2 font-medium">{r.counterparty_name ?? "—"}</td>
                <td
                  className={`px-3 py-2 text-right tabular-nums ${
                    Number(r.balance ?? 0) > 0.005 ? "text-red-600 font-medium" : "text-muted-foreground"
                  }`}
                >
                  {Number(r.balance ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2 })}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {Number(r.total_invoiced ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2 })}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-green-700">
                  {Number(r.total_paid ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2 })}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{r.invoice_count ?? 0}</td>
                <td className="px-3 py-2 text-right tabular-nums">{Number(r.qty_cut ?? 0).toLocaleString("ru-RU")}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {Number(r.qty_in_work ?? 0).toLocaleString("ru-RU")}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {Number(r.qty_packed ?? 0).toLocaleString("ru-RU")}
                </td>
                <td className="px-3 py-2">
                  <span className="text-blue-600 text-[12px]">Детали →</span>
                </td>
              </tr>
            ))}
            {filtered.length === 0 ? (
              <tr>
                <td className="px-3 py-6 text-muted-foreground" colSpan={10}>
                  Нет контрагентов по текущим фильтрам.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </main>
  );
}
