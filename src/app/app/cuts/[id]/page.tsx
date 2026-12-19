import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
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

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) redirect('/login');

  // Получаем org_id для проверки доступа
  const { data: profile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();

  if (!profile?.org_id) {
    redirect('/app');
  }

  const { data: cut, error: cutErr } = await supabase
    .from('cuts')
    .select('id, cut_date, cut_name, note, cutter_employee_id, counterparty_id, org_id, counterparties(name)')
    .eq('id', cutId)
    .eq('org_id', profile.org_id)
    .maybeSingle();

  if (cutErr) {
    throw new Error(cutErr.message);
  }
  if (!cut) {
    redirect('/app/cuts?error=not_found');
  }

  // Список закройщиков и контрагентов для шапки
  const [{ data: cutters }, { data: counterparties }] = await Promise.all([
    supabase
      .from('employees')
      .select('id, full_name')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .eq('role', 'cutter')
      .order('full_name', { ascending: true }),
    supabase.from('counterparties').select('id, name').eq('org_id', profile.org_id).eq('active', true).order('name'),
  ]);

  const { data: products } = await supabase
    .from('products')
    .select('id, display')
    .eq('org_id', profile.org_id)
    .eq('active', true)
    .order('display', { ascending: true });

  // Позиции + пачки + агрегаты выдачи/упаковки по пачке (для нового кроя — пустой массив)
  const { data: items, error: itemsErr } = await supabase.rpc('cut_items_with_bundle_stats', { p_cut_id: cutId });
  const itemsList = itemsErr ? [] : (items ?? []);

  // Пачки кроя без позиции (RPC; если миграция не применена — fallback ниже)
  const { data: bundlesOnly, error: bundlesOnlyErr } = await supabase.rpc('cut_bundles_only_for_cut', { p_cut_id: cutId });
  let bundlesOnlyList = bundlesOnlyErr ? [] : (bundlesOnly ?? []);

  // Fallback: если пачек в таблице нет, но они есть в cut_bundles (миграция не применена или только пачки без позиций)
  if (bundlesOnlyList.length === 0 && itemsList.length === 0) {
    const { data: rawBundles } = await supabase
      .from('cut_bundles')
      .select('id, bundle_no, cut_name, color, size, qty_total')
      .eq('cut_id', cutId)
      .eq('org_id', profile.org_id)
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
  // Обогащение assigned_qty/packed_qty из таблиц (если RPC вернул нули — миграция не применена или RLS)
  const bundleIds = [...new Set(merged.map((r: any) => r.bundle_id).filter(Boolean))] as string[];
  if (bundleIds.length > 0) {
    const [
      { data: assignments },
      { data: packaging },
      { data: bundleTotals },
    ] = await Promise.all([
      supabase.from('sewing_assignments').select('bundle_id, sewer_employee_id, qty').in('bundle_id', bundleIds),
      supabase.from('packaging_events').select('bundle_id, sewer_employee_id, packed_qty').in('bundle_id', bundleIds),
      supabase.from('cut_bundles').select('id, qty_total').eq('cut_id', cutId).in('id', bundleIds),
    ]);
    const qtyTotalByBundle: Record<string, number> = {};
    for (const b of bundleTotals ?? []) {
      qtyTotalByBundle[b.id as string] = Number(b.qty_total ?? 0);
    }
    const assignmentSet = new Set((assignments ?? []).map((a: any) => `${a.bundle_id}:${a.sewer_employee_id}`));
    const assignedByBundle: Record<string, number> = {};
    const packedByBundle: Record<string, number> = {};
    for (const a of assignments ?? []) {
      const bid = a.bundle_id as string;
      assignedByBundle[bid] = (assignedByBundle[bid] ?? 0) + Number(a.qty ?? 0);
    }
    for (const p of packaging ?? []) {
      if (!assignmentSet.has(`${p.bundle_id}:${p.sewer_employee_id}`)) continue;
      const bid = p.bundle_id as string;
      packedByBundle[bid] = (packedByBundle[bid] ?? 0) + Number(p.packed_qty ?? 0);
    }
    for (const row of merged) {
      if (!row.bundle_id) continue;
      const bid = row.bundle_id as string;
      if (row.bundle_qty_total == null && qtyTotalByBundle[bid] != null) row.bundle_qty_total = qtyTotalByBundle[bid];
      if (assignedByBundle[bid] !== undefined) row.assigned_qty = assignedByBundle[bid];
      if (packedByBundle[bid] !== undefined) row.packed_qty = packedByBundle[bid];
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
        <h1 className="text-2xl font-semibold">Крои</h1>
        <div className="flex gap-3 items-center">
          <a className="text-sm underline" href="/app/cuts">Список кроёв</a>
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
