import nextDynamic from "next/dynamic";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getSessionOrgId } from "@/lib/auth";
import { getModelsWithoutRates } from "@/lib/rates-missing";
import { TableSkeleton } from "../../_components/table-skeleton";

const MissingRatesClient = nextDynamic(() => import("./ui"), {
  loading: () => <TableSkeleton rows={6} cols={6} />,
});

export const dynamic = "force-dynamic";

export default async function MissingRatesPage() {
  const orgId = await getSessionOrgId();
  if (!orgId) redirect("/login");

  const supabase = await createClient();
  const { models, error } = await getModelsWithoutRates(supabase, orgId);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Модели без расценок</h1>
          <p className="text-sm text-muted mt-1">
            Только модели, по которым уже есть движение (выдавали швее/бригаде, упаковывали, списывали в брак),
            но расценка не заполнена. Внесите расценку — модель пропадёт из списка и баннер исчезнет.
          </p>
        </div>
        <Link
          href="/app/products"
          className="h-9 px-3 inline-flex items-center rounded-lg border border-border bg-card text-[13px] hover:bg-bg"
        >
          Все модели
        </Link>
      </div>

      {error && (
        <div className="rounded-lg border border-danger/40 bg-danger/10 text-danger px-3 py-2 text-sm">
          Не удалось загрузить список: {error}
        </div>
      )}

      <MissingRatesClient initialModels={models} />
    </div>
  );
}
