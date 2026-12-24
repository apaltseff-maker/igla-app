import dynamic from "next/dynamic";
import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getSessionOrgId } from "@/lib/auth";
import { loadProductionSettings } from "@/lib/brigades-server";
import { TableSkeleton } from "../_components/table-skeleton";

const PackagingClient = dynamic(() => import("./ui"), {
  loading: () => <TableSkeleton rows={5} cols={5} />,
});

export const revalidate = 30;

export default async function PackagingPage() {
  const orgId = await getSessionOrgId();
  if (!orgId) redirect("/login");

  const supabase = await createClient();
  const { settings } = await loadProductionSettings(supabase, orgId);

  return (
    <main className="space-y-6">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Упаковка</h1>
          <p className="text-sm text-muted mt-1">
            {settings.forbid_packaging_without_assignment
              ? "Упаковка без выдачи швее запрещена: крой сначала выдаётся в разделе «Выдача швее»."
              : "Если кроя у швеи не хватает, выдача добавится автоматически (задним числом)."}
          </p>
        </div>
        <Link
          href="/app/settings"
          className="h-9 px-3 inline-flex items-center rounded-lg border border-border bg-card text-[13px] hover:bg-bg"
        >
          Настройка: {settings.forbid_packaging_without_assignment ? "запрет вкл." : "запрет выкл."}
        </Link>
      </div>

      <PackagingClient forbidWithoutAssignment={settings.forbid_packaging_without_assignment} />
    </main>
  );
}
