import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getSessionOrgId } from '@/lib/auth';
import { BackButton } from '@/components/BackButton';
import ClientImpl from './table-client';
import CutHeaderClient from './cut-header-client';
import FabricUsageClient from './fabric-usage-client';

export const dynamic = 'force-dynamic';

export default async function CutDetailsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ product_id?: string; color?: string; bundle_no?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const cutId = id;

  const supabase = await createClient();

  // org_id из профиля (проверка входа + профиль кэшируются на время рендера)
  const orgId = await getSessionOrgId();
  if (!orgId) redirect('/login');

  // Всё независимое грузим параллельно: крой, справочники и позиции с пачками
  const [
    { data: cut, error: cutErr },
    { data: cutters },
    { data: counterparties },
    { data: products },
    { data: items, error: itemsErr },
    { data: bundlesOnly, error: bundlesOnlyErr },
  ] = await Promise.all([
    supabase
      .from('cuts')
      .select('id, cut_date, cut_name, note, cutter_employee_id, counterparty_id, org_id, counterparties(name)')
      .eq('id', cutId)
      .eq('org_id', orgId)
      .maybeSingle(),
    supabase
      .from('employees')
      .select('id, full_name')
      .eq('org_id', orgId)
      .eq('active', true)
      .eq('role', 'cutter')
      .order('full_name', { ascending: true }),
    supabase.from('counterparties').select('id, name').eq('org_id', orgId).eq('active', true).order('name'),
    supabase
      .from('products')
      .select('id, display')
      .eq('org_id', orgId)
      .eq('active', true)
      .order('display', { ascending: true }),
    // Позиции + пачки + агрегаты выдачи/упаковки по пачке (для нового кроя — пустой массив)
    supabase.rpc('cut_items_with_bundle_stats', { p_cut_id: cutId }),
    // Пачки кроя без позиции (RPC; если миграция не применена — fallback ниже)
    supabase.rpc('cut_bundles_only_for_cut', { p_cut_id: cutId }),
  ]);

  if (cutErr) {
    throw new Error(cutErr.message);
  }
  if (!cut) {
    redirect('/app/cuts?error=not_found');
  }

  const itemsList = itemsErr ? [] : (items ?? []);
  let bundlesOnlyList = bundlesOnlyErr ? [] : (bundlesOnly ?? []);

  // Fallback: если пачек в таблице нет, но они есть в cut_bundles (миграция не применена или только пачки без позиций)
  if (bundlesOnlyList.length === 0 && itemsList.length === 0) {
    const { data: rawBundles } = await supabase
      .from('cut_bundles')
      .select('id, bundle_no, cut_name, color, size, qty_total')
      .eq('cut_id', cutId)
      .eq('org_id', orgId)
      .order('bundle_no', { ascending: true });
    if (rawBundles?.length) {
      bundlesOnlyList = rawBundles.map((b: any) => ({
        id: null,
        bundle_id: b.id,
        bundle_no: b.bundle_no,
        product_display: b.cut_name ?? '',
        color: b.color ?? '',
        size: b.size ?? '',
        qty: b.qty_total ?? 0,
        waste_qty: 0,
        assigned_qty: 0,
        packed_qty: 0,
        defect_qty: 0,
        bundle_qty_total: b.qty_total ?? 0,
      }));
    }
  }

  // Сортировка: по названию модели, затем по размеру (XS, S, M, L, XL, потом числа)
  function sizeRank(s: string | null | undefined): number {
    const u = String(s ?? '').trim().toUpperCase();
    const letterOrder: Record<string, number> = {
      XXS: -2, XS: -1, S: 0, M: 1, L: 2, XL: 3, XXL: 4, XXXL: 5,
      '2XL': 4, '3XL': 5, '4XL': 6, '5XL': 7,
    };
    if (letterOrder[u] !== undefined) return letterOrder[u];
    const num = Number(String(s ?? '').replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(num) && String(s ?? '').trim() !== '' ? 100 + num : 50;
  }
  const merged = [...itemsList, ...bundlesOnlyList] as any[];
  // Обогащение движением по пачке (выдачи швеям, упаковка/брак, бригады) — считаем напрямую из таблиц
  // по правилам орг, чтобы цифры на карте кроя совпадали с «Достаточностью кроя» и упаковкой:
  //   накроено = cut_bundles.qty_total
  //   упаковано = Σ packaging_events.packed_qty
  //   брак = Σ packaging_events.defect_qty + Σ brigade_assignments.defect_qty (не отменённые)
  //   в работе = min(остаток, max(0, выдано швеям − упаковано − брак упаковки) + активные бригадные выдачи)
  //   остаток = max(0, накроено − упаковано − брак − закрыто бригадами)
  const bundleIds = [...new Set(merged.map((r: any) => r.bundle_id).filter(Boolean))] as string[];
  if (bundleIds.length > 0) {
    const [
      { data: assignments },
      { data: packaging },
      { data: bundleTotals },
      { data: brigades },
    ] = await Promise.all([
      supabase.from('sewing_assignments').select('bundle_id, qty').eq('org_id', orgId).in('bundle_id', bundleIds),
      supabase.from('packaging_events').select('bundle_id, packed_qty, defect_qty').eq('org_id', orgId).in('bundle_id', bundleIds),
      supabase.from('cut_bundles').select('id, qty_total').eq('org_id', orgId).eq('cut_id', cutId).in('id', bundleIds),
      supabase
        .from('brigade_assignments')
        .select('bundle_id, qty, closed_qty, defect_qty, status')
        .eq('org_id', orgId)
        .in('bundle_id', bundleIds)
        .neq('status', 'cancelled'),
    ]);
    const qtyTotalByBundle: Record<string, number> = {};
    for (const b of bundleTotals ?? []) {
      qtyTotalByBundle[b.id as string] = Number(b.qty_total ?? 0);
    }
    const assignedByBundle: Record<string, number> = {};
    const packedByBundle: Record<string, number> = {};
    const defectByBundle: Record<string, number> = {};
    for (const a of assignments ?? []) {
      const bid = a.bundle_id as string;
      assignedByBundle[bid] = (assignedByBundle[bid] ?? 0) + Number(a.qty ?? 0);
    }
    for (const p of packaging ?? []) {
      const bid = p.bundle_id as string;
      packedByBundle[bid] = (packedByBundle[bid] ?? 0) + Number(p.packed_qty ?? 0);
      defectByBundle[bid] = (defectByBundle[bid] ?? 0) + Number(p.defect_qty ?? 0);
    }
    const brigInWorkByBundle: Record<string, number> = {};
    const brigClosedByBundle: Record<string, number> = {};
    const brigDefectByBundle: Record<string, number> = {};
    for (const b of brigades ?? []) {
      const bid = b.bundle_id as string;
      const qty = Number(b.qty ?? 0);
      const closedQty = Number(b.closed_qty ?? 0);
      const defQty = Number(b.defect_qty ?? 0);
      brigDefectByBundle[bid] = (brigDefectByBundle[bid] ?? 0) + defQty;
      brigClosedByBundle[bid] = (brigClosedByBundle[bid] ?? 0) + closedQty + defQty;
      if (b.status === 'in_work') {
        brigInWorkByBundle[bid] = (brigInWorkByBundle[bid] ?? 0) + Math.max(0, qty - closedQty - defQty);
      }
    }
    for (const row of merged) {
      if (!row.bundle_id) continue;
      const bid = row.bundle_id as string;
      const total = qtyTotalByBundle[bid] ?? Number(row.bundle_qty_total ?? row.qty ?? 0);
      if (row.bundle_qty_total == null && qtyTotalByBundle[bid] != null) row.bundle_qty_total = total;
      const assigned = assignedByBundle[bid] ?? 0;
      const packed = packedByBundle[bid] ?? 0;
      const sealDefect = defectByBundle[bid] ?? 0;
      const brigDefect = brigDefectByBundle[bid] ?? 0;
      const brigClosed = brigClosedByBundle[bid] ?? 0;
      const closed = Math.min(total, Math.max(0, packed + sealDefect + brigClosed));
      const remaining = Math.max(0, total - closed);
      const inWorkRegularRaw = Math.max(0, assigned - packed - sealDefect);
      const inWorkRaw = inWorkRegularRaw + (brigInWorkByBundle[bid] ?? 0);
      row.assigned_qty = assigned;
      row.packed_qty = packed;
      row.defect_qty = sealDefect + brigDefect;
      row.in_work_qty = Math.min(remaining, inWorkRaw);
      row.in_work_regular = Math.min(remaining, inWorkRegularRaw);
      row.in_work_brig = brigInWorkByBundle[bid] ?? 0;
      row.closed_qty = closed;
      row.remaining_qty = remaining;
    }
  }
  const safeItems = merged.sort((a, b) => {
    const modelA = String(a.product_display ?? a.product_name ?? '').trim();
    const modelB = String(b.product_display ?? b.product_name ?? '').trim();
    const cmpModel = modelA.localeCompare(modelB, 'ru', { sensitivity: 'base' });
    if (cmpModel !== 0) return cmpModel;

    const colorA = String(a.color ?? '').trim();
    const colorB = String(b.color ?? '').trim();
    const cmpColor = colorA.localeCompare(colorB, 'ru', { sensitivity: 'base' });
    if (cmpColor !== 0) return cmpColor;

    const cmpSize = sizeRank(a.size) - sizeRank(b.size);
    if (cmpSize !== 0) return cmpSize;
    // при равенстве — по тексту размера, затем по номеру пачки (стабильность)
    const sizeText = String(a.size ?? '').localeCompare(String(b.size ?? ''), 'ru', { numeric: true });
    if (sizeText !== 0) return sizeText;
    return String(a.bundle_no ?? '').localeCompare(String(b.bundle_no ?? ''), 'ru', { numeric: true });
  });

  const lastProductId = sp.product_id ?? '';
  const lastColor = sp.color ?? '';

  async function quickAddProduct(formData: FormData) {
    'use server';
    const supabase = await createClient();

    const display = String(formData.get('display') || '').trim();
    const kind = String(formData.get('kind') || '').trim();

    if (!display || !kind) return;

    const { data: prof, error: pErr } = await supabase.from('profiles').select('org_id').single();
    if (pErr || !prof?.org_id) throw new Error(pErr?.message || 'Нет org_id');

    const { data, error } = await supabase
      .from('products')
      .insert({ org_id: prof.org_id, display, kind, active: true })
      .select('id')
      .single();

    if (error) throw new Error(error.message);

    const { redirect } = await import('next/navigation');
    redirect(`/app/cuts/${cutId}?product_id=${encodeURIComponent(data.id)}`);
  }

  return (
    <main className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Крой</h1>
        <div className="flex gap-3 items-center">
          <a className="text-sm underline" href="/app/cuts">Список кроя</a>
          <BackButton />
        </div>
      </div>

      {/* Шапка кроя с редактированием */}
      <CutHeaderClient
        cut_id={cut.id}
        cut_date={cut.cut_date != null ? String(cut.cut_date) : null}
        cut_name={cut.cut_name ?? ''}
        cutter_employee_id={cut.cutter_employee_id ?? ''}
        counterparty_id={cut.counterparty_id ?? ''}
        counterparty_name={(cut.counterparties as { name?: string } | null)?.name ?? ''}
        note={cut.note}
        employees={(cutters ?? []) as { id: string; full_name: string }[]}
        counterparties={(counterparties ?? []).map((c: { id: string; name: string }) => ({ id: c.id, name: c.name }))}
      />

      {/* Расход ткани */}
      <FabricUsageClient cutId={cutId} />

      {/* Быстро добавить модель (ОТДЕЛЬНО, не внутри другой формы) */}
      <details className="border rounded p-4 max-w-xl">
        <summary className="cursor-pointer text-sm underline">Нет модели? Добавить</summary>
        <form action={quickAddProduct} className="mt-3 grid gap-2">
          <input
            name="kind"
            className="border rounded px-3 py-2"
            placeholder="Тип (футболка, платье, куртка…)"
            required
            list="product-kind-suggestions"
          />
          <datalist id="product-kind-suggestions">
            {['платье','футболка','свитшот','лосины','брюки','бомбер','шорты','куртка','костюм','туника','сарафан','юбка','худи','капри','джинсы','топ','блузка','рубашка'].map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>

          <input
            name="display"
            className="border rounded px-3 py-2"
            placeholder="Название модели (Лекси)"
            required
          />

          <button className="rounded bg-black text-white py-2 w-fit px-4">
            Добавить модель
          </button>
        </form>
      </details>

      {/* Добавить позицию (client-табличка ниже будет править инлайном) */}
      <ClientImpl
        cutId={cutId}
        products={(products || []) as { id: string; display: string }[]}
        initialProductId={lastProductId}
        initialColor={lastColor}
        initialItems={safeItems as any[]}
        highlightBundleNo={sp.bundle_no ? String(sp.bundle_no).trim() : undefined}
      />
    </main>
  );
}
