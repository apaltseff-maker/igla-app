"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

type Row = {
  invoice_id: string;
  issue_date: string;
  status: string;
  basis: string;
  current_amount: number;
  final_amount?: number;
  paid_amount: number;
  cut_id: string;
  cut_date: string | null;
  cut_name: string | null;
  counterparty_id: string;
  counterparty_name: string;
  planned_qty: number;
  final_qty: number;
};

type Counterparty = { id: string; name: string };

function fmtDate(iso: string | null) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}.${m}.${y}`;
}

function money(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function includesCI(h: string | null | undefined, n: string) {
  if (!n) return true;
  return (h ?? "").toLowerCase().includes(n.trim().toLowerCase());
}

function statusLabel(s: string) {
  if (s === "draft") return "Черновик";
  if (s === "waiting_payment") return "Ждёт оплаты";
  if (s === "part_paid") return "Частично";
  if (s === "paid") return "Оплачено";
  if (s === "void") return "Аннулирован";
  return s;
}

/** Сумма счёта к оплате: если есть факт — он, иначе текущая (план). */
function invoiceTotal(r: Row) {
  return Number(r.final_amount && Number(r.final_amount) > 0 ? r.final_amount : r.current_amount ?? 0);
}
function invoicePaid(r: Row) {
  return Number(r.paid_amount ?? 0);
}
function invoiceDue(r: Row) {
  return Math.max(0, Math.round((invoiceTotal(r) - invoicePaid(r)) * 100) / 100);
}

type SortKey = "counterparty" | "date" | "amount";
type TableRow =
  | { type: "row"; row: Row }
  | { type: "subtotal"; counterparty_name: string; total: number; paid: number; due: number };

export function InvoicesClient({ rows, counterparties = [] }: { rows: Row[]; counterparties?: Counterparty[] }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const counterpartyIdFromUrl = searchParams.get("counterparty_id") ?? "";
  const statusFromUrl = searchParams.get("status") ?? "";

  const [q, setQ] = useState("");
  const [status, setStatus] = useState(statusFromUrl);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("counterparty");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const setFilter = (key: "counterparty_id" | "status", value: string) => {
    if (key === "status") setStatus(value);
    const p = new URLSearchParams(searchParams.toString());
    if (value) p.set(key, value); else p.delete(key);
    router.push(`/app/finance/invoices?${p.toString()}`);
  };

  const counterpartyId = counterpartyIdFromUrl;
  const setCounterpartyFilter = (value: string) => setFilter("counterparty_id", value);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      const okQ = includesCI(r.cut_name, q) || includesCI(r.counterparty_name, q);
      const okS =
        !status ||
        (status === "unpaid"
          ? r.status !== "void" && invoiceDue(r) > 0.005
          : r.status === status);
      const issue = r.issue_date ?? "";
      const okFrom = !dateFrom || issue >= dateFrom;
      const okTo = !dateTo || issue <= dateTo;
      return okQ && okS && okFrom && okTo;
    });
  }, [rows, q, status, dateFrom, dateTo]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    const mult = sortDir === "asc" ? 1 : -1;
    arr.sort((a, b) => {
      if (sortBy === "counterparty") {
        const c = (a.counterparty_name ?? "").localeCompare(b.counterparty_name ?? "");
        return c !== 0 ? mult * c : (a.issue_date ?? "").localeCompare(b.issue_date ?? "");
      }
      if (sortBy === "date") {
        const c = (a.issue_date ?? "").localeCompare(b.issue_date ?? "");
        return c !== 0 ? mult * c : (a.counterparty_name ?? "").localeCompare(b.counterparty_name ?? "");
      }
      // amount
      const c = invoiceTotal(a) - invoiceTotal(b);
      return c !== 0 ? mult * Math.sign(c) : (a.issue_date ?? "").localeCompare(b.issue_date ?? "");
    });
    return arr;
  }, [filtered, sortBy, sortDir]);

  const totals = useMemo(() => {
    let invoiced = 0;
    let paid = 0;
    let due = 0;
    for (const r of filtered) {
      invoiced += invoiceTotal(r);
      paid += invoicePaid(r);
      due += invoiceDue(r);
    }
    return { invoiced, paid, due };
  }, [filtered]);

  const tableRows: TableRow[] = useMemo(() => {
    const out: TableRow[] = [];
    let prevId: string | null = null;
    let prevName = "";
    let running = 0;
    let runningPaid = 0;
    let runningDue = 0;
    for (const r of sorted) {
      if (prevId !== null && r.counterparty_id !== prevId) {
        out.push({ type: "subtotal", counterparty_name: prevName, total: running, paid: runningPaid, due: runningDue });
        running = 0;
        runningPaid = 0;
        runningDue = 0;
      }
      prevId = r.counterparty_id;
      prevName = r.counterparty_name ?? "";
      running += invoiceTotal(r);
      runningPaid += invoicePaid(r);
      runningDue += invoiceDue(r);
      out.push({ type: "row", row: r });
    }
    if (sorted.length > 0) {
      out.push({ type: "subtotal", counterparty_name: prevName, total: running, paid: runningPaid, due: runningDue });
    }
    return out;
  }, [sorted]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(key);
      setSortDir("asc");
    }
  };

  const COLS = 10;

  return (
    <main className="p-6 space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold">Счета</h1>
          <div className="text-[13px] text-muted-foreground">Список счетов по кроям.</div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Выставлено (по фильтру)</div>
          <div className="text-[20px] font-semibold tabular-nums">{money(totals.invoiced)} ₽</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Оплачено</div>
          <div className="text-[20px] font-semibold tabular-nums text-green-700">{money(totals.paid)} ₽</div>
        </div>
        <div className="rounded-xl border border-border bg-white px-4 py-3">
          <div className="text-[12px] text-muted-foreground">Остаток к оплате (долг)</div>
          <div className="text-[20px] font-semibold tabular-nums text-red-600">{money(totals.due)} ₽</div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">Контрагент</div>
          <select
            className="h-9 w-full rounded-md border border-border px-3 text-[13px] bg-white"
            value={counterpartyId}
            onChange={(e) => setCounterpartyFilter(e.target.value)}
          >
            <option value="">все</option>
            {counterparties.map((cp) => (
              <option key={cp.id} value={cp.id}>
                {cp.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">Период от</div>
          <input
            type="date"
            className="h-9 w-full rounded-md border border-border px-3 text-[13px]"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">до</div>
          <input
            type="date"
            className="h-9 w-full rounded-md border border-border px-3 text-[13px]"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">Поиск (крои/контрагент)</div>
          <input
            className="h-9 w-full rounded-md border border-border px-3 text-[13px]"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="рарав / WB"
          />
        </label>
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">Статус</div>
          <select
            className="h-9 w-full rounded-md border border-border px-3 text-[13px] bg-white"
            value={status}
            onChange={(e) => setFilter("status", e.target.value)}
          >
            <option value="">любой</option>
            <option value="unpaid">не оплачено (есть долг)</option>
            <option value="waiting_payment">ждёт оплаты</option>
            <option value="part_paid">частично</option>
            <option value="paid">оплачено</option>
            <option value="draft">черновик</option>
            <option value="void">аннулирован</option>
          </select>
        </label>
        <label className="space-y-1">
          <div className="text-[12px] text-muted-foreground">Сортировка</div>
          <select
            className="h-9 w-full rounded-md border border-border px-3 text-[13px] bg-white"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
          >
            <option value="counterparty">по контрагенту</option>
            <option value="date">по дате</option>
            <option value="amount">по сумме</option>
          </select>
        </label>
        <div className="flex items-end gap-2 flex-wrap">
          <select
            className="h-9 rounded-md border border-border px-3 text-[13px] bg-white"
            value={sortDir}
            onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}
          >
            <option value="asc">по возрастанию</option>
            <option value="desc">по убыванию</option>
          </select>
          <div className="text-[12px] text-muted-foreground">
            Строк: <span className="text-foreground">{filtered.length}</span>
          </div>
        </div>
      </div>

      <div className="border border-border rounded-xl overflow-x-auto bg-white">
        <table className="w-full text-[13px]">
          <thead className="bg-muted/40">
            <tr className="text-left">
              <th
                className="px-3 py-2 font-medium w-[110px] cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("date")}
              >
                Дата кроёв {sortBy === "date" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th className="px-3 py-2 font-medium">Название кроёв</th>
              <th
                className="px-3 py-2 font-medium w-[200px] cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("counterparty")}
              >
                Контрагент {sortBy === "counterparty" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th className="px-3 py-2 font-medium w-[80px] text-right">План (шт)</th>
              <th className="px-3 py-2 font-medium w-[80px] text-right">Факт (шт)</th>
              <th
                className="px-3 py-2 font-medium w-[110px] text-right cursor-pointer select-none hover:bg-muted/60"
                onClick={() => toggleSort("amount")}
              >
                Сумма {sortBy === "amount" ? (sortDir === "asc" ? "↑" : "↓") : ""}
              </th>
              <th className="px-3 py-2 font-medium w-[110px] text-right">Оплачено</th>
              <th className="px-3 py-2 font-medium w-[110px] text-right">Остаток</th>
              <th className="px-3 py-2 font-medium w-[110px]">Статус</th>
              <th className="px-3 py-2 font-medium w-[60px]"></th>
            </tr>
          </thead>
          <tbody>
            {tableRows.map((item, idx) =>
              item.type === "row" ? (
                <tr
                  key={item.row.invoice_id}
                  className="hover:bg-muted/50 transition cursor-pointer"
                  onClick={() => router.push(`/app/finance/invoices/${item.row.invoice_id}`)}
                >
                  <td className="px-3 py-2 tabular-nums">{fmtDate(item.row.cut_date)}</td>
                  <td className="px-3 py-2">{item.row.cut_name ?? ""}</td>
                  <td className="px-3 py-2">{item.row.counterparty_name}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{item.row.planned_qty ?? 0}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{item.row.final_qty ?? 0}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{money(invoiceTotal(item.row))}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-green-700">
                    {invoicePaid(item.row) > 0 ? money(invoicePaid(item.row)) : "—"}
                  </td>
                  <td
                    className={`px-3 py-2 text-right tabular-nums ${
                      item.row.status === "void"
                        ? "text-muted-foreground"
                        : invoiceDue(item.row) > 0.005
                        ? "text-red-600 font-medium"
                        : "text-muted-foreground"
                    }`}
                  >
                    {item.row.status === "void" ? "—" : money(invoiceDue(item.row))}
                  </td>
                  <td className="px-3 py-2">{statusLabel(item.row.status)}</td>
                  <td className="px-3 py-2">
                    <a
                      className="text-[12px] text-blue-600 hover:underline"
                      href={`/api/invoices/pdf?invoice_id=${item.row.invoice_id}`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      PDF
                    </a>
                  </td>
                </tr>
              ) : (
                <tr key={`sub-${idx}`} className="bg-muted/50 font-medium">
                  <td className="px-3 py-1.5" colSpan={5}>
                    Итого: {item.counterparty_name || "—"}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{money(item.total)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-green-700">{money(item.paid)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-red-600">{money(item.due)}</td>
                  <td className="px-3 py-1.5" colSpan={2} />
                </tr>
              )
            )}
            {filtered.length === 0 ? (
              <tr>
                <td className="px-3 py-6 text-muted-foreground" colSpan={COLS}>
                  Нет счетов по текущим фильтрам.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </main>
  );
}
