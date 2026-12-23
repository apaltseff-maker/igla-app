import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgId, loadProductOperations, loadProductionSettings } from "@/lib/brigades-server";
import { getAuthUser } from "@/lib/auth";
import OperationsClient from "./ui";

export const dynamic = "force-dynamic";

export default async function OperationsPage() {
  const supabase = await createClient();
  const user = await getAuthUser();
  if (!user) redirect("/login");

  const orgId = await getOrgId(supabase);
  if (!orgId) redirect("/app");

  // Модели, операции по моделям и настройки производства — параллельно
  const [{ data: productsRaw }, opsRes, settingsRes] = await Promise.all([
    supabase
      .from("products")
      .select("id, display, base_rate, active")
      .eq("org_id", orgId)
      .order("display", { ascending: true }),
    loadProductOperations(supabase, orgId),
    loadProductionSettings(supabase, orgId),
  ]);

  const products = ((productsRaw ?? []) as any[])
    .map((p) => ({
      id: String(p.id),
      display: String(p.display ?? ""),
      base_rate: Number(p.base_rate ?? 0) || 0,
      active: p.active !== false,
    }))
    .filter((p) => p.display.trim() !== "");

  const initialOps: Record<string, { name: string; rate: number; minutes: number | null; rate_manual: boolean }[]> = {};
  for (const [pid, ops] of opsRes.map.entries()) {
    initialOps[pid] = ops.map((o) => ({
      name: o.name,
      rate: o.rate,
      minutes: o.minutes ?? null,
      rate_manual: o.rate_manual,
    }));
  }

  return (
    <main className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Операции по моделям</h1>
        <div className="text-sm text-muted">
          Справочник операций для пооперационного пошива: для каждой модели — названия операций и расценка за изделие.
          При выдаче пачки бригаде в режиме «По операциям» список подтягивается отсюда и масштабируется к базовой расценке;
          дальше внутри конкретной пачки его можно менять, не затрагивая модель.
        </div>
      </div>

      {opsRes.missing ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Таблица операций по моделям ещё не создана в базе. Примените миграцию{" "}
          <b>supabase/migrations/20251221_brigade_operations.sql</b> в Supabase → SQL Editor — после этого справочник
          можно будет заполнять.
        </div>
      ) : null}

      {opsRes.error ? <div className="text-sm text-danger">{opsRes.error}</div> : null}

      <OperationsClient
        products={products}
        initialOps={initialOps}
        available={!opsRes.missing}
        initialHourlyRate={settingsRes.settings.sewer_hourly_rate}
        settingsAvailable={settingsRes.settings.available}
      />
    </main>
  );
}
