import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function PATCH(req: Request) {
  const supabase = await createClient();

  const body = await req.json().catch(() => null);
  const invoice_id = body?.invoice_id as string | undefined;
  const counterparty_id = body?.counterparty_id as string | null | undefined;

  if (!invoice_id) {
    return NextResponse.json({ error: "invoice_id обязателен" }, { status: 400 });
  }

  const { data: profile, error: eProf } = await supabase
    .from("profiles")
    .select("org_id")
    .single();

  if (eProf || !profile?.org_id) {
    return NextResponse.json({ error: "Не удалось определить org_id" }, { status: 401 });
  }
  const org_id = profile.org_id as string;

  const { data: invoice, error: eInv } = await supabase
    .from("invoices")
    .select("id, org_id, status")
    .eq("id", invoice_id)
    .single();

  if (eInv || !invoice) {
    return NextResponse.json({ error: "Счёт не найден" }, { status: 404 });
  }
  if (invoice.org_id !== org_id) {
    return NextResponse.json({ error: "Нет доступа" }, { status: 403 });
  }

  if (invoice.status === "void") {
    return NextResponse.json({ error: "Нельзя менять аннулированный счёт" }, { status: 400 });
  }

  const updateData: { counterparty_id?: string | null } = {};
  if (counterparty_id !== undefined) {
    updateData.counterparty_id = counterparty_id || null;
  }

  if (Object.keys(updateData).length === 0) {
    return NextResponse.json({ ok: true });
  }

  if (updateData.counterparty_id) {
    const { data: cp } = await supabase
      .from("counterparties")
      .select("id")
      .eq("id", updateData.counterparty_id)
      .eq("org_id", org_id)
      .single();
    if (!cp) {
      return NextResponse.json({ error: "Контрагент не найден" }, { status: 400 });
    }
  }

  const { error: updErr } = await supabase
    .from("invoices")
    .update(updateData)
    .eq("id", invoice_id)
    .eq("org_id", org_id);

  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
