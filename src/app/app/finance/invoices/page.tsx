import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import { InvoicesClient } from "./ui";

export const dynamic = "force-dynamic";

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; counterparty_id?: string }>;
}) {
  const supabase = await createClient();
  const params = await searchParams;
  const { data: profile } = await supabase.from("profiles").select("org_id").single();
  const org_id = profile?.org_id ?? null;

  // "unpaid" — виртуальный фильтр (есть долг), его считаем в клиенте; в RPC не передаём
  const statusForRpc = params.status && params.status !== "unpaid" ? params.status : null;

  const [{ data: rows, error }, { data: counterparties }] = await Promise.all([
    supabase.rpc("invoices_list", {
      p_q: params.q?.trim() || null,
      p_status: statusForRpc,
      p_counterparty_id: params.counterparty_id || null,
    }),
    org_id
      ? supabase.from("counterparties").select("id, name").eq("org_id", org_id).eq("active", true).order("name")
      : { data: [] as { id: string; name: string }[] },
  ]);
  if (error) throw new Error(error.message);

  return (
    <Suspense fallback={<div className="p-6 text-muted-foreground">Загрузка…</div>}>
      <InvoicesClient rows={rows ?? []} counterparties={counterparties ?? []} />
    </Suspense>
  );
}
