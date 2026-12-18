import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import { CounterpartiesSummaryClient } from "./ui";

export const dynamic = "force-dynamic";

export default async function CounterpartiesSummaryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; counterparty_id?: string }>;
}) {
  const supabase = await createClient();
  const params = await searchParams;
  const { data: profile } = await supabase.from("profiles").select("org_id").single();
  const org_id = profile?.org_id ?? null;
  if (!org_id) return <div className="p-6 text-muted-foreground">Нет организации.</div>;

  const { data: rows, error } = await supabase.rpc("counterparty_summary", {
    p_counterparty_id: params.counterparty_id || null,
  });
  if (error) throw new Error(error.message);

  return (
    <Suspense fallback={<div className="p-6 text-muted-foreground">Загрузка…</div>}>
      <CounterpartiesSummaryClient
        rows={rows ?? []}
        initialQ={params.q ?? ""}
        initialCounterpartyId={params.counterparty_id ?? ""}
      />
    </Suspense>
  );
}
