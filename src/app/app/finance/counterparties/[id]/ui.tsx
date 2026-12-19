"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

type InvoiceRow = {
  invoice_id: string;
  issue_date: string | null;
  status: string;
  cut_name: string | null;
  cut_date: string | null;
  current_amount: number;
  final_amount?: number;
  paid_amount: number;
  planned_qty: number;
  final_qty: number;
};

type CutRow = {
  id: string;
  cut_date: string | null;
  cut_name: string | null;
  note: string | null;
};

function fmtDate(iso: string | null) {
  if (!iso) return "";
  const [y, m, d] = (iso ?? "").split("-");
  if (!y || !m || !d) return iso ?? "";
  return `${d}.${m}.${y}`;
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

function money(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function invoiceTotal(r: InvoiceRow) {
  return Number(r.final_amount && Number(r.final_amount) > 0 ? r.final_amount : r.current_amount ?? 0);
}
function invoiceDue(r: InvoiceRow) {
  return Math.max(0, Math.round((invoiceTotal(r) - Number(r.paid_amount ?? 0)) * 100) / 100);
}

export function CounterpartyDetailClient({
  counterpartyId,
  counterpartyName,
  invoices,
  cuts,
  initialQInv = "",
  initialQCuts = "",
}: {
  counterpartyId: string;
  counterpartyName: string;
  invoices: InvoiceRow[];
  cuts: CutRow[];
  initialQInv: string;
  initialQCuts: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [qInv, setQInv] = useState(initialQInv);
  const [qCuts, setQCuts] = useState(initialQCuts);

  const setFilter = (key: string, value: string) => {
    const p = new URLSearchParams(searchParams.toString());
    if (value) p.set(key, value);
    else p.delete(key);
    router.replace(`/app/finance/counterparties/${counterpartyId}?${p.toString()}`, { scroll: false });
  };

  const filteredInvoices = useMemo(() => {
    return invoices.filter((r) => includesCI(r.cut_name, qInv));
  }, [invoices, qInv]);

  const filteredCuts = useMemo(() => {
    return cuts.filter((r) => includesCI(r.cut_name, qCuts) || includesCI(r.note, qCuts));
  }, [cuts, qCuts]);

  return (
    <div className="space-y-6">
      {/* Счета */}
      <section>
        <div className="flex items-end justify-between gap-4 mb-3">
          <h2 className="text-[16px] font-semibold">Счета ({filteredInvoices.length})</h2>
          <label className="flex items-center gap-2">
            <span className="text-[12px] text-muted-foreground">Поиск по кроям</span>
            <input
              type="text"
              className="h-8 w-48 rounded-md border border-border px-2 text-[13px]"
              value={qInv}
              onChange={(e) => setQInv(e.target.value)}
              placeholder="Название кроёв"
            />
          </label>
        </div>
        <div className="border border-border rounded-xl overflow-x-auto bg-white">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead className="bg-muted/40">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium w-[90px]">Дата</th>
                <th className="px-3 py-2 font-medium">Крои</th>
                <th className="px-3 py-2 font-medium w-[80px] text-right">План (шт)</th>
                <th className="px-3 py-2 font-medium w-[80px] text-right">Факт (шт)</th>
                <th className="px-3 py-2 font-medium w-[100px] text-right">Сумма</th>
                <th className="px-3 py-2 font-medium w-[100px] text-right">Оплачено</th>
                <th className="px-3 py-2 font-medium w-[100px] text-right">Остаток</th>
                <th className="px-3 py-2 font-medium w-[90px]">Статус</th>
                <th className="px-3 py-2 font-medium w-[60px]"></th>
              </tr>
            </thead>
            <tbody>
              {filteredInvoices.map((r) => (
                <tr
                  key={r.invoice_id}
                  className="hover:bg-muted/50 cursor-pointer"
                  onClick={() => router.push(`/app/finance/invoices/${r.invoice_id}`)}
                >
                  <td className="px-3 py-2 tabular-nums">{fmtDate(r.issue_date)}</td>
                  <td className="px-3 py-2">{r.cut_name ?? "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Number(r.planned_qty ?? 0).toLocaleString("ru-RU")}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Number(r.final_qty ?? 0).toLocaleString("ru-RU")}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {money(invoiceTotal(r))}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-green-700">
                    {Number(r.paid_amount ?? 0) > 0 ? money(r.paid_amount) : "—"}
                  </td>
                  <td
                    className={`px-3 py-2 text-right tabular-nums ${
                      invoiceDue(r) > 0.005 ? "text-red-600 font-medium" : "text-muted-foreground"
                    }`}
                  >
                    {money(invoiceDue(r))}
                  </td>
                  <td className="px-3 py-2">{statusLabel(r.status)}</td>
                  <td className="px-3 py-2">
                    <a
                      className="text-blue-600 text-[12px] hover:underline"
                      href={`/api/invoices/pdf?invoice_id=${r.invoice_id}`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      PDF
                    </a>
                  </td>
                </tr>
              ))}
              {filteredInvoices.length === 0 ? (
                <tr>
                  <td className="px-3 py-4 text-muted-foreground" colSpan={9}>
                    Нет счетов по контрагенту
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {/* Крои */}
      <section>
        <div className="flex items-end justify-between gap-4 mb-3">
          <h2 className="text-[16px] font-semibold">Крои ({filteredCuts.length})</h2>
          <label className="flex items-center gap-2">
            <span className="text-[12px] text-muted-foreground">Поиск</span>
            <input
              type="text"
              className="h-8 w-48 rounded-md border border-border px-2 text-[13px]"
              value={qCuts}
              onChange={(e) => setQCuts(e.target.value)}
              placeholder="Название / примечание"
            />
          </label>
        </div>
        <div className="border border-border rounded-xl overflow-x-auto bg-white">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead className="bg-muted/40">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium w-[90px]">Дата</th>
                <th className="px-3 py-2 font-medium">Название</th>
                <th className="px-3 py-2 font-medium">Примечание</th>
                <th className="px-3 py-2 font-medium w-[70px]"></th>
              </tr>
            </thead>
            <tbody>
              {filteredCuts.map((c) => (
                <tr
                  key={c.id}
                  className="hover:bg-muted/50 cursor-pointer"
                  onClick={() => router.push(`/app/cuts/${c.id}`)}
                >
                  <td className="px-3 py-2 tabular-nums">{fmtDate(c.cut_date)}</td>
                  <td className="px-3 py-2">{c.cut_name ?? "—"}</td>
                  <td className="px-3 py-2 text-muted-foreground">{c.note ?? "—"}</td>
                  <td className="px-3 py-2">
                    <span className="text-blue-600 text-[12px]">Открыть</span>
                  </td>
                </tr>
              ))}
              {filteredCuts.length === 0 ? (
                <tr>
                  <td className="px-3 py-4 text-muted-foreground" colSpan={4}>
                    Нет кроёв по контрагенту
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
