import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// POST /api/invoices/payments/delete — удалить оплату и пересчитать счёт
// body: { payment_id }
export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: "Не авторизован" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const payment_id = body?.payment_id as string | undefined;
  if (!payment_id) {
    return NextResponse.json({ error: "payment_id обязателен" }, { status: 400 });
  }

  const { data: profile, error: eProf } = await supabase.from("profiles").select("org_id").single();
  if (eProf || !profile?.org_id) {
    return NextResponse.json({ error: "Не удалось определить org_id" }, { status: 401 });
  }
  const org_id = profile.org_id as string;

  // RPC
  const { data: rpcData, error: rpcErr } = await supabase.rpc("invoice_remove_payment", {
    p_payment_id: payment_id,
  });

  if (!rpcErr) {
    return NextResponse.json({ ok: true, ...(rpcData as Record<string, unknown>) });
  }

  const missingFn =
    rpcErr.code === "PGRST202" ||
    /could not find the function|function .* does not exist|schema cache/i.test(rpcErr.message || "");
  if (!missingFn) {
    return NextResponse.json({ error: rpcErr.message }, { status: 400 });
  }

  // Fallback без RPC
  const { data: pay, error: ePay } = await supabase
    .from("payments")
    .select("id, invoice_id, amount")
    .eq("id", payment_id)
    .eq("org_id", org_id)
    .single();
  if (ePay || !pay) return NextResponse.json({ error: "Платёж не найден" }, { status: 404 });

  const { data: inv } = await supabase
    .from("invoices")
    .select("id, status, current_amount, final_amount, paid_amount")
    .eq("id", pay.invoice_id)
    .eq("org_id", org_id)
    .single();
  if (!inv) return NextResponse.json({ error: "Счёт не найден" }, { status: 404 });
  if (inv.status === "void") {
    return NextResponse.json({ error: "Нельзя удалить платёж по аннулированному счёту" }, { status: 400 });
  }

  const { error: eDel } = await supabase.from("payments").delete().eq("id", payment_id).eq("org_id", org_id);
  if (eDel) return NextResponse.json({ error: eDel.message }, { status: 500 });

  const newPaid = Math.max(0, Math.round((Number(inv.paid_amount ?? 0) - Number(pay.amount ?? 0)) * 100) / 100);
  const total = Number(inv.current_amount ?? inv.final_amount ?? 0);
  const newStatus = newPaid <= 0 ? "waiting_payment" : newPaid >= total - 0.005 ? "paid" : "part_paid";

  await supabase
    .from("invoices")
    .update({ paid_amount: newPaid, status: newStatus })
    .eq("id", pay.invoice_id)
    .eq("org_id", org_id);

  return NextResponse.json({ ok: true, paid_amount: newPaid, status: newStatus });
}
