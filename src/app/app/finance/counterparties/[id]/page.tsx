import Link from "next/link";
import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import { CounterpartyDetailClient } from "./ui";
import { BackButton } from "@/components/BackButton";

export const dynamic = "force-dynamic";

export default async function CounterpartyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q_inv?: string; q_cuts?: string }>;
}) {
  const { id: counterpartyId } = await params;
  const sp = await searchParams;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!counterpartyId || !uuidRegex.test(counterpartyId)) {
    return (
      <main className="p-6">
        <BackButton />
        <p className="text-muted-foreground mt-2">Неверный ID контрагента.</p>
      </main>
    );
  }

  const supabase = await createClient();
  const { data: profile } = await supabase.from("profiles").select("org_id").single();
  const org_id = profile?.org_id ?? null;
  if (!org_id) return <div className="p-6">Нет организации.</div>;

  const [
    { data: summaryRows, error: summaryError },
    { data: invoiceRows, error: invoicesError },
    { data: cuts, error: cutsError },
  ] = await Promise.all([
    supabase.rpc("counterparty_summary", { p_counterparty_id: counterpartyId }),
    supabase.rpc("invoices_list", {
      p_q: sp.q_inv?.trim() || null,
      p_status: null,
      p_counterparty_id: counterpartyId,
    }),
    supabase
      .from("cuts")
      .select("id, cut_date, cut_name, note")
      .eq("org_id", org_id)
      .eq("counterparty_id", counterpartyId)
      .order("cut_date", { ascending: false }),
  ]);

  if (summaryError) {
    return (
      <main className="p-6">
        <BackButton />
        <p className="text-destructive mt-2">Ошибка загрузки сводки: {summaryError.message}</p>
      </main>
    );
  }
  if (invoicesError) {
    return (
      <main className="p-6">
        <BackButton />
        <p className="text-destructive mt-2">Ошибка загрузки счетов: {invoicesError.message}</p>
      </main>
    );
  }

  const summary = Array.isArray(summaryRows) && summaryRows.length > 0 ? summaryRows[0] : null;
  let counterpartyName = summary?.counterparty_name ?? "";
  if (!counterpartyName && counterpartyId) {
    const { data: cp } = await supabase
      .from("counterparties")
      .select("name")
      .eq("id", counterpartyId)
      .single();
    counterpartyName = (cp as { name?: string } | null)?.name ?? "Контрагент";
  }
  const invoices = Array.isArray(invoiceRows) ? invoiceRows : [];
  const cutsList = cuts ?? [];

  return (
    <main className="p-6 space-y-6">
      <div className="flex items-center gap-3">
        <BackButton />
        <div>
          <h1 className="text-[20px] font-semibold">{counterpartyName}</h1>
          <div className="text-[13px] text-muted-foreground">Баланс, счета и крой по контрагенту</div>
        </div>
        <Link
          className="ml-auto rounded bg-black text-white px-4 py-2 text-sm"
          href={`/app/finance/invoices?counterparty_id=${counterpartyId}`}
        >
          Счета контрагента
        </Link>
      </div>

      {summary ? (
        <div className="grid grid-cols-2 md:grid-cols-8 gap-3 p-4 rounded-xl border border-border bg-muted/30">
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">Долг (баланс)</div>
            <div
              className={`text-[16px] font-semibold tabular-nums ${
                Number(summary.balance ?? 0) > 0.005 ? "text-red-600" : ""
              }`}
            >
              {Number(summary.balance ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2 })}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">Выставлено</div>
            <div className="text-[16px] font-semibold tabular-nums">
              {Number(summary.total_invoiced ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2 })}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">Оплачено</div>
            <div className="text-[16px] font-semibold tabular-nums text-green-700">
              {Number(summary.total_paid ?? 0).toLocaleString("ru-RU", { minimumFractionDigits: 2 })}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">Счетов</div>
            <div className="text-[16px] font-semibold tabular-nums">{summary.invoice_count ?? 0}</div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">Накроено (шт)</div>
            <div className="text-[16px] font-semibold tabular-nums">
              {Number(summary.qty_cut ?? 0).toLocaleString("ru-RU")}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">В работе (шт)</div>
            <div className="text-[16px] font-semibold tabular-nums">
              {Number(summary.qty_in_work ?? 0).toLocaleString("ru-RU")}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">Отгружено (шт)</div>
            <div className="text-[16px] font-semibold tabular-nums">
              {Number(summary.qty_packed ?? 0).toLocaleString("ru-RU")}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground uppercase">Кроев</div>
            <div className="text-[16px] font-semibold tabular-nums">{cutsList.length}</div>
          </div>
        </div>
      ) : null}

      <Suspense fallback={<div className="p-4 text-muted-foreground">Загрузка…</div>}>
        <CounterpartyDetailClient
          counterpartyId={counterpartyId}
          counterpartyName={counterpartyName}
          invoices={invoices.map((i: Record<string, unknown>) => ({
          invoice_id: i.invoice_id as string,
          issue_date: i.issue_date as string | null,
          status: (i.status as string) ?? "",
          cut_name: (i.cut_name as string | null) ?? null,
          cut_date: i.cut_date as string | null,
          current_amount: Number(i.current_amount ?? 0),
          final_amount: i.final_amount != null ? Number(i.final_amount) : undefined,
          paid_amount: Number(i.paid_amount ?? 0),
          planned_qty: Number(i.planned_qty ?? 0),
          final_qty: Number(i.final_qty ?? 0),
        }))}
        cuts={cutsList.map((c: any) => ({
          id: c.id,
          cut_date: c.cut_date,
          cut_name: c.cut_name,
          note: c.note,
        }))}
        initialQInv={sp.q_inv ?? ""}
        initialQCuts={sp.q_cuts ?? ""}
        />
      </Suspense>
    </main>
  );
}
