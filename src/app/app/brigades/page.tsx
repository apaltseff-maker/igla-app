import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgId, loadBrigadeAssignments, loadBrigades } from "@/lib/brigades-server";
import { getAuthUser } from "@/lib/auth";
import BrigadesClient from "./ui";

export const dynamic = "force-dynamic";

export default async function BrigadesPage() {
  const supabase = await createClient();
  const user = await getAuthUser();
  if (!user) redirect("/login");

  const orgId = await getOrgId(supabase);
  if (!orgId) redirect("/app");

  const [{ data: sewersRaw }, { data: productsRaw }, brigadesRes, assignsRes] = await Promise.all([
    supabase
      .from("employees")
      .select("id, code, full_name, active")
      .eq("org_id", orgId)
      .eq("role", "sewer")
      .order("code", { ascending: true }),
    supabase.from("products").select("id, display").eq("org_id", orgId).order("display", { ascending: true }),
    loadBrigades(supabase, orgId),
    loadBrigadeAssignments(supabase, orgId, { limit: 200 }),
  ]);

  const sewers = ((sewersRaw ?? []) as any[])
    .map((s) => ({
      id: String(s.id),
      code: String(s.code ?? ""),
      full_name: String(s.full_name ?? ""),
      active: s.active !== false,
    }))
    .sort((a, b) => a.code.localeCompare(b.code, "ru", { numeric: true }) || a.full_name.localeCompare(b.full_name, "ru"));

  const products = ((productsRaw ?? []) as any[])
    .map((p) => ({ id: String(p.id), display: String(p.display ?? "") }))
    .filter((p) => p.display.trim() !== "");

  const missing = brigadesRes.missing || assignsRes.missing;
  const opsMissing = !missing && assignsRes.opsMissing;

  return (
    <main className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Пооперационный пошив</h1>
          <div className="text-sm text-muted">
            Бригады швей: базовая расценка пачки делится между участницами — долями (процентами) или по операциям
          </div>
        </div>
      </div>

      {missing ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Таблицы бригад ещё не созданы в базе. Примените миграцию <b>supabase/migrations/20251220_brigades.sql</b> в Supabase → SQL Editor.
        </div>
      ) : null}

      {opsMissing ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Таблицы операций по моделям и операций выдачи ещё не созданы в базе. Примените миграцию{" "}
          <b>supabase/migrations/20251221_brigade_operations.sql</b> в Supabase → SQL Editor. Расчёт «По операциям» и
          межоперационный учёт станут доступны после этого.
        </div>
      ) : null}

      {brigadesRes.error || assignsRes.error ? (
        <div className="text-sm text-danger">{brigadesRes.error || assignsRes.error}</div>
      ) : null}

      <BrigadesClient
        initialBrigades={brigadesRes.brigades}
        initialAssignments={assignsRes.assignments}
        sewers={sewers}
        products={products}
      />
    </main>
  );
}
