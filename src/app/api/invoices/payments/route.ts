import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// GET /api/invoices/payments?invoice_id=... — список оплат по счёту
export async function GET(req: Request) {
  const supabase = await createClient();
  const { searchParams } = new URL(req.url);
  const invoice_id = searchParams.get("invoice_id");

  if (!invoice_id) {
    return NextResponse.json({ error: "invoice_id обязателен" }, { status: 400 });
  }

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "Не авторизован" }, { status: 401 });

  const { data: profile, error: eProf } = await supabase.from("profiles").select("org_id").single();
  if (eProf || !profile?.org_id) {
    return NextResponse.json({ error: "Не удалось определить org_id" }, { status: 401 });
  }

  const { data: payments, error } = await supabase
    .from("payments")
    .select("id, invoice_id, counterparty_id, amount, payment_date, note, created_at")
    .eq("invoice_id", invoice_id)
    .eq("org_id", profile.org_id)
    .order("payment_date", { ascending: false })
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ payments: payments ?? [] });
}

// POST /api/invoices/payments — добавить оплату (полную или частичную)
// body: { invoice_id, amount, payment_date?, note? }
export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "Не авторизован" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const invoice_id = body?.invoice_id as string | undefined;
  const amount = Number(body?.amount);
  const payment_date = (body?.payment_date as string | undefined) || null;
  const note = (body?.note as string | undefined) || null;

  if (!invoice_id) {
    return NextResponse.json({ error: "invoice_id обязателен" }, { status: 400 });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "Сумма оплаты должна быть больше нуля" }, { status: 400 });
  }
  if (payment_date && !/^\d{4}-\d{2}-\d{2}$/.test(payment_date)) {
    return NextResponse.json({ error: "Дата платежа в формате ГГГГ-ММ-ДД" }, { status: 400 });
  }

  const { data: profile, error: eProf } = await supabase.from("profiles").select("org_id").single();
  if (eProf || !profile?.org_id) {
    return NextResponse.json({ error: "Не удалось определить org_id" }, { status: 401 });
  }

  // Сначала пробуем RPC (атомарно: вставка + пересчёт paid_amount/status)
  const { data: rpcData, error: rpcErr } = await supabase.rpc("invoice_add_payment", {
    p_invoice_id: invoice_id,
    p_amount: amount,
    p_payment_date: payment_date,
    p_note: note,
  });

  if (!rpcErr) {
    return NextResponse.json({ ok: true, ...(rpcData as Record<string, unknown>) });
  }

  // Если RPC ещё не применена (миграция 20250225 не выполнена) — fallback: прямая вставка + пересчёт на сервере под RLS
  const missingFn =
    rpcErr.code === "PGRST202" ||
    /could not find the function|function .* does not exist|schema cache/i.test(rpcErr.message || "");
  const missingTable = /payments.*not found|таблица payments/i.test(rpcErr.message || "");
  if (!missingFn && !missingTable) {
    return NextResponse.json({ error: rpcErr.message }, { status: 400 });
  }

  const org_id = profile.org_id as string;
  const { data: inv, error: eInv } = await supabase
    .from("invoices")
    .select("id, org_id, status, counterparty_id, current_amount, final_amount, paid_amount")
    .eq("id", invoice_id)
    .eq("org_id", org_id)
    .single();
  if (eInv || !inv) return NextResponse.json({ error: "Счёт не найден" }, { status: 404 });
  if (inv.status === "void") {
    return NextResponse.json({ error: "Нельзя добавить оплату по аннулированному счёту" }, { status: 400 });
  }

  const total = Number(inv.current_amount ?? inv.final_amount ?? 0);
  const paidNow = Number(inv.paid_amount ?? 0);
  if (total <= 0) {
    return NextResponse.json({ error: "В счёте нулевая сумма к оплате. Сначала заполните строки счёта" }, { status: 400 });
  }
  if (paidNow + amount > total + 0.005) {
    return NextResponse.json(
      { error: `Сумма превышает остаток к оплате. Остаток: ${(total - paidNow).toFixed(2)}` },
      { status: 400 }
    );
  }

  const { data: inserted, error: eIns } = await supabase
    .from("payments")
    .insert({
      org_id,
      invoice_id,
      counterparty_id: inv.counterparty_id,
      amount,
      payment_date: payment_date ?? new Date().toISOString().slice(0, 10),
      note,
    })
    .select("id")
    .single();

  if (eIns) {
    return NextResponse.json({ error: eIns.message }, { status: 500 });
  }

  const newPaid = Math.round((paidNow + amount) * 100) / 100;
  const newStatus = newPaid >= total - 0.005 ? "paid" : "part_paid";

  const { error: eUpd } = await supabase
    .from("invoices")
    .update({ paid_amount: newPaid, status: newStatus })
    .eq("id", invoice_id)
    .eq("org_id", org_id);

  if (eUpd) {
    return NextResponse.json({ error: eUpd.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, payment_id: inserted?.id, paid_amount: newPaid, status: newStatus });
}
