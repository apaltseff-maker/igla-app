"use client";

import { useRouter } from "next/navigation";
import { useState, useEffect } from "react";
import { InvoiceLinesEditor } from "../../_components/InvoiceLinesEditor";

type Invoice = {
  id: string;
  issue_date: string;
  status: string;
  basis: string;
  current_amount: number;
  planned_amount: number;
  final_amount: number;
  paid_amount: number;
  cut_id: string | null;
  counterparty_id: string;
  cut_name: string | null;
  cut_date: string | null;
  counterparty_name: string;
};

function fmtDate(iso: string | null) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}.${m}.${y}`;
}

function statusLabel(s: string) {
  if (s === "draft") return "Черновик";
  if (s === "waiting_payment") return "Ждёт оплаты";
  if (s === "part_paid") return "Частично оплачен";
  if (s === "paid") return "Оплачен";
  if (s === "void") return "Аннулирован";
  return s;
}

type Counterparty = { id: string; name: string };

type Payment = {
  id: string;
  amount: number;
  payment_date: string | null;
  note: string | null;
};

function money(v: number) {
  return Number(v ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function InvoiceEditClient({
  invoice,
  payments = [],
  paymentsError = null,
  invoiceId,
  orgId,
  counterparties = [],
}: {
  invoice: Invoice;
  payments?: Payment[];
  paymentsError?: string | null;
  invoiceId: string;
  orgId: string;
  counterparties?: Counterparty[];
}) {
  const router = useRouter();
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [counterpartyId, setCounterpartyId] = useState(invoice.counterparty_id);
  const [savingCp, setSavingCp] = useState(false);

  // --- Оплата ---
  const payable = Math.max(Number(invoice.current_amount ?? 0), Number(invoice.final_amount ?? 0));
  const paid = Number(invoice.paid_amount ?? 0);
  const remaining = Math.max(0, Math.round((payable - paid) * 100) / 100);
  const isVoid = invoice.status === "void";
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payNote, setPayNote] = useState("");
  const [paySaving, setPaySaving] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  async function addPayment(amount: number, note?: string | null) {
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayError("Введите сумму оплаты больше нуля");
      return;
    }
    if (amount > remaining + 0.005) {
      setPayError(`Сумма больше остатка к оплате (${money(remaining)})`);
      return;
    }
    setPaySaving(true);
    setPayError(null);
    try {
      const res = await fetch("/api/invoices/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoice_id: invoiceId,
          amount,
          payment_date: payDate || null,
          note: note ?? (payNote.trim() || null),
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error ?? `Ошибка (status ${res.status})`);
      setPayAmount("");
      setPayNote("");
      router.refresh();
    } catch (e) {
      setPayError(e instanceof Error ? e.message : String(e));
    } finally {
      setPaySaving(false);
    }
  }

  async function removePayment(paymentId: string) {
    if (!confirm("Удалить эту оплату? Счёт будет пересчитан.")) return;
    setPaySaving(true);
    setPayError(null);
    try {
      const res = await fetch("/api/invoices/payments/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payment_id: paymentId }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error ?? `Ошибка (status ${res.status})`);
      router.refresh();
    } catch (e) {
      setPayError(e instanceof Error ? e.message : String(e));
    } finally {
      setPaySaving(false);
    }
  }

  const canVoid = invoice.status !== "void" && invoice.paid_amount === 0;
  const canEditCounterparty = invoice.status !== "void";
  const canPay = !isVoid && payable > 0 && remaining > 0;

  useEffect(() => {
    setCounterpartyId(invoice.counterparty_id);
  }, [invoice.counterparty_id]);

  async function saveCounterparty() {
    if (!canEditCounterparty || counterpartyId === invoice.counterparty_id) return;
    setSavingCp(true);
    try {
      const res = await fetch("/api/invoices/update", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoice_id: invoiceId, counterparty_id: counterpartyId || null }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? "Ошибка");
      router.refresh();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Ошибка");
    } finally {
      setSavingCp(false);
    }
  }

  async function handleVoid() {
    if (!canVoid) return;

    setVoiding(true);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch("/api/invoices/void", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoice_id: invoiceId }),
        signal: controller.signal,
      });

      const body = await res.json().catch(() => ({}));

      if (!res.ok) {
        alert(body?.error || `Ошибка (status ${res.status})`);
        return;
      }

      setShowVoidModal(false);
      router.refresh();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        alert("Превышено время ожидания. Проверьте сеть или попробуйте позже.");
      } else {
        alert(`Ошибка: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      clearTimeout(timeoutId);
      setVoiding(false);
    }
  }

  return (
    <main className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[12px] text-muted-foreground">
            Счёт · {statusLabel(invoice.status)}
          </div>
          <h1 className="text-[20px] font-semibold">
            {invoice.cut_name ?? "Без кроёв"}{" "}
            <span className="text-muted-foreground font-normal">
              ({fmtDate(invoice.cut_date)})
            </span>
          </h1>
          <div className="text-[13px] text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Контрагент:</span>
            {canEditCounterparty ? (
              <>
                <select
                  value={counterpartyId}
                  onChange={(e) => setCounterpartyId(e.target.value)}
                  onBlur={saveCounterparty}
                  disabled={savingCp}
                  className="rounded border border-border px-2 py-1 text-[13px] bg-white text-foreground min-w-[180px] disabled:opacity-60"
                >
                  <option value="">— не выбран —</option>
                  {counterparties.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {savingCp && <span className="text-[12px] text-muted-foreground">сохранение…</span>}
              </>
            ) : (
              <span className="text-foreground">{invoice.counterparty_name || "—"}</span>
            )}
            <span>· Дата выставления: <span className="text-foreground">{fmtDate(invoice.issue_date)}</span></span>
          </div>
        </div>

        <div className="flex gap-2">
          {canVoid && (
            <button
              onClick={() => setShowVoidModal(true)}
              className="h-9 px-3 rounded-md border border-red-300 text-red-600 text-[13px] hover:bg-red-50"
            >
              Аннулировать
            </button>
          )}
          <a
            href={`/api/invoices/pdf?invoice_id=${invoice.id}`}
            target="_blank"
            rel="noreferrer"
            className="h-9 px-3 rounded-md border border-border text-[13px] hover:bg-muted/50 inline-flex items-center"
          >
            PDF
          </a>
          <button
            onClick={() => router.back()}
            className="h-9 px-3 rounded-md border border-border text-[13px] hover:bg-muted/50"
          >
            Назад
          </button>
        </div>
      </div>

      {/* Void Confirmation Modal */}
      {showVoidModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-card border border-border rounded-xl p-6 max-w-md w-full mx-4 shadow-card">
            <h2 className="text-lg font-semibold mb-2">Аннулировать счёт?</h2>
            <p className="text-sm text-muted-foreground mb-4">
              Это действие нельзя отменить. Счёт будет помечен как аннулированный, все строки будут удалены,
              а крои вернутся в список "невыставленных".
            </p>
            {invoice.paid_amount > 0 && (
              <p className="text-sm text-red-600 mb-4">
                ⚠️ Внимание: у счёта есть оплата ({invoice.paid_amount} руб.). Аннулирование невозможно.
              </p>
            )}
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setShowVoidModal(false)}
                disabled={voiding}
                className="h-9 px-4 rounded-md border border-border text-[13px] hover:bg-muted/50 disabled:opacity-50"
              >
                Отмена
              </button>
              <button
                onClick={handleVoid}
                disabled={voiding || invoice.paid_amount > 0}
                className="h-9 px-4 rounded-md bg-red-600 text-white text-[13px] hover:bg-red-700 disabled:opacity-50"
              >
                {voiding ? "..." : "Аннулировать"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Оплата */}
      {!isVoid && (
        <section className="border border-border rounded-xl p-4 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="font-medium">Оплата</div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
              <span>
                К оплате: <span className="font-medium">{money(payable)} ₽</span>
              </span>
              <span>
                Оплачено: <span className="font-medium text-green-700">{money(paid)} ₽</span>
              </span>
              <span>
                Остаток:{" "}
                <span className={remaining > 0.005 ? "font-medium text-red-600" : "font-medium text-green-700"}>
                  {money(remaining)} ₽
                </span>
              </span>
            </div>
          </div>

          {paymentsError && (
            <div className="text-[13px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              Не удалось загрузить список оплат: {paymentsError}. {canPay ? "Добавление оплат всё равно доступно." : ""}
            </div>
          )}

          {canPay && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1">
                <span className="text-[12px] text-muted-foreground">Сумма оплаты, ₽</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  placeholder={remaining.toFixed(2)}
                  className="w-36 h-9 rounded border border-border px-2 text-[13px] bg-white"
                />
              </label>
              <label className="grid gap-1">
                <span className="text-[12px] text-muted-foreground">Дата платежа</span>
                <input
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="h-9 rounded border border-border px-2 text-[13px] bg-white"
                />
              </label>
              <label className="grid gap-1 flex-1 min-w-[180px]">
                <span className="text-[12px] text-muted-foreground">Комментарий</span>
                <input
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="Например: п/п №123"
                  className="h-9 rounded border border-border px-2 text-[13px] bg-white w-full"
                />
              </label>
              <button
                onClick={() => addPayment(Number(payAmount.replace(",", ".")))}
                disabled={paySaving}
                className="h-9 px-4 rounded-md bg-black text-white text-[13px] hover:bg-black/80 disabled:opacity-50"
              >
                {paySaving ? "…" : "Добавить оплату"}
              </button>
              <button
                onClick={() => addPayment(remaining)}
                disabled={paySaving || remaining <= 0.005}
                className="h-9 px-4 rounded-md border border-border text-[13px] hover:bg-muted/50 disabled:opacity-50"
              >
                Оплатить полностью
              </button>
            </div>
          )}
          {payError && <div className="text-[13px] text-red-600">{payError}</div>}

          {payments.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px] border-collapse">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th className="py-1 pr-3 font-medium">Дата</th>
                    <th className="py-1 pr-3 font-medium">Сумма, ₽</th>
                    <th className="py-1 pr-3 font-medium">Комментарий</th>
                    <th className="py-1 font-medium"></th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="border-t border-border">
                      <td className="py-1.5 pr-3 whitespace-nowrap">{fmtDate(p.payment_date) || "—"}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{money(p.amount)}</td>
                      <td className="py-1.5 pr-3">{p.note || "—"}</td>
                      <td className="py-1.5 text-right">
                        <button
                          onClick={() => removePayment(p.id)}
                          disabled={paySaving}
                          className="text-red-600 hover:underline disabled:opacity-50"
                        >
                          Удалить
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-[13px] text-muted-foreground">Оплат пока нет.</div>
          )}
        </section>
      )}

      {/* Lines Editor */}
      <InvoiceLinesEditor invoiceId={invoiceId} orgId={orgId} mode="full" />
    </main>
  );
}
