import dynamic from "next/dynamic";
import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { BackButton } from "@/components/BackButton";
import { TableSkeleton } from "../_components/table-skeleton";
import { fetchCutsWithStats } from "@/lib/cuts-stats";

const CutsTableClient = dynamic(() => import("./table-client"), {
  loading: () => <TableSkeleton rows={8} cols={8} />,
});

export const revalidate = 30;

const PAGE_SIZE = 30;

type SearchParams = {
  q?: string;
  bundle?: string;
  page?: string;
  error?: string;
  product_id?: string;
  status?: string;
  range?: string;
  older_than_days?: string;
  cutter?: string;
};

function daysAgoISO(days: number) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

export default async function CutsListPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const q = (sp.q || "").trim();
  const bundle = (sp.bundle || "").trim();
  const productId = (sp.product_id || "").trim();
  const statusFilter = (sp.status || "").trim(); // in_work | not_assigned
  const range = (sp.range || "").trim(); // 7d | 30d
  const olderThanDays = Math.max(0, parseInt(sp.older_than_days || "0", 10) || 0);
  const cutter = (sp.cutter || "").trim();
  const page = Math.max(1, parseInt(sp.page || "1", 10) || 1);
  const errorParam = sp.error;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect("/login");

  // Получаем org_id для фильтрации
  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();

  if (!profile?.org_id) {
    redirect('/app');
  }

  // поиск по № пачки -> редирект в крой
  if (bundle) {
    const { data: b, error } = await supabase
      .from("cut_bundles")
      .select("cut_id")
      .eq("org_id", profile.org_id)
      .eq("bundle_no", bundle)
      .maybeSingle();

    if (!error && b?.cut_id) {
      redirect(`/app/cuts/${b.cut_id}`);
    }
  }

  const [{ rows: allRaw, error: cutsErrMsg }, { data: productsData }] = await Promise.all([
    fetchCutsWithStats(supabase, {
      orgId: profile.org_id,
      q: q || null,
      productId: productId || null,
    }),
    supabase
      .from("products")
      .select("id, display")
      .eq("org_id", profile.org_id)
      .order("display", { ascending: true }),
  ]);

  const products = (productsData ?? []) as { id: string; display: string }[];

  let allCuts = allRaw;
  if (statusFilter === "in_work") {
    allCuts = allCuts.filter((c) => c.cut_status === "В работе");
  } else if (statusFilter === "not_assigned") {
    allCuts = allCuts.filter((c) => c.cut_status === "Не выдан");
  }
  if (range === "7d" || range === "30d") {
    const from = daysAgoISO(range === "7d" ? 7 : 30);
    allCuts = allCuts.filter((c) => (c.cut_date ?? "0000-01-01") >= from);
  }
  if (olderThanDays > 0) {
    const cutoff = daysAgoISO(olderThanDays);
    allCuts = allCuts.filter((c) => (c.cut_date ?? "9999-12-31") <= cutoff);
  }
  if (cutter) {
    allCuts = allCuts.filter((c) => c.cutter_employee_id === cutter);
  }

  const cutsErr = cutsErrMsg ? { message: cutsErrMsg } : null;
  const totalCount = allCuts.length;
  const cuts = allCuts.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const totalPages = Math.ceil(totalCount / PAGE_SIZE) || 1;

  // Что показать в фильтрах (сохраняем при пагинации)
  const preserved = {
    q,
    bundle,
    product_id: productId,
    status: statusFilter,
    range,
    older_than_days: sp.older_than_days || "",
    cutter,
  };

  return (
    <main className="p-6 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-2xl font-semibold">Крои</h1>

        <div className="flex items-center gap-3">
          <Link
            className="rounded bg-black text-white px-4 py-2 text-sm"
            href="/app/cuts/new"
          >
            Создать крои
          </Link>
          <BackButton />
        </div>
      </div>

      {bundle && (
        <div className="text-sm text-gray-600">
          Если пачка не найдена — проверь номер или убедись, что пачка уже создана.
        </div>
      )}

      {errorParam === 'not_found' && (
        <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
          Крои не найдены или нет доступа. Если только что создали крои — обновите страницу.
        </div>
      )}
      {cutsErr && <div className="text-sm text-red-600">{cutsErr.message}</div>}

      {/* Фильтры + кнопка "Искать" справа */}
      <form className="grid gap-2 max-w-5xl" action="/app/cuts" method="GET">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_180px_200px_auto] gap-2 items-end">
          <label className="grid gap-1">
            <span className="text-sm">Поиск по названию/примечанию</span>
            <input
              name="q"
              defaultValue={q}
              className="w-full min-w-0 border rounded px-3 py-2 h-[42px]"
              placeholder="например: лекси / ткань / 22.01"
            />
          </label>

          <label className="grid gap-1">
            <span className="text-sm">Модель</span>
            <select
              name="product_id"
              defaultValue={productId}
              className="w-full min-w-0 border rounded px-3 py-2 bg-white h-[42px]"
            >
              <option value="">Все модели</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.display}
                </option>
              ))}
            </select>
          </label>

          <label className="grid gap-1">
            <span className="text-sm">Найти крои по № пачки</span>
            <input
              name="bundle"
              defaultValue={bundle}
              className="w-full min-w-0 border rounded px-3 py-2 h-[42px]"
              placeholder="например: 12345"
              inputMode="numeric"
            />
          </label>

          <button className="rounded bg-black text-white py-2 px-4 h-[42px]" type="submit">
            Искать
          </button>
        </div>

        {statusFilter === "in_work" && (
          <input type="hidden" name="status" value="in_work" />
        )}
        {statusFilter === "not_assigned" && (
          <input type="hidden" name="status" value="not_assigned" />
        )}
        {range && <input type="hidden" name="range" value={range} />}
        {olderThanDays > 0 && (
          <input type="hidden" name="older_than_days" value={String(olderThanDays)} />
        )}
        {cutter && <input type="hidden" name="cutter" value={cutter} />}

        {(statusFilter || range || olderThanDays > 0 || productId || cutter) && (
          <div className="flex items-center gap-2 flex-wrap text-[12px]">
            {productId && (
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5">
                Модель: {products.find((p) => p.id === productId)?.display ?? "—"}
              </span>
            )}
            {statusFilter === "in_work" && (
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5">Статус: В работе</span>
            )}
            {statusFilter === "not_assigned" && (
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5">Статус: Не выдан</span>
            )}
            {range === "7d" && (
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5">За 7 дней</span>
            )}
            {range === "30d" && (
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5">За 30 дней</span>
            )}
            {olderThanDays > 0 && (
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5">
                Старше {olderThanDays} дн.
              </span>
            )}
            <Link href="/app/cuts" className="text-accent hover:underline">
              Сбросить фильтры
            </Link>
          </div>
        )}
      </form>

      <CutsTableClient
        cuts={cuts.map((c) => ({
          cut_id: c.id,
          cut_date: c.cut_date,
          cutter_name: c.cutter_name,
          cut_name: c.cut_name,
          qty_in_cut: c.total_qty,
          assigned_qty: c.assigned_qty,
          packed_qty: c.packed_qty,
          cut_status: c.cut_status,
          note: c.note,
        }))}
        totalCount={totalCount}
        currentPage={page}
        totalPages={totalPages}
        pageSize={PAGE_SIZE}
        searchParams={preserved}
      />
    </main>
  );
}
