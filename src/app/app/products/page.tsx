import dynamic from 'next/dynamic';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getAuthUser, getSessionProfile } from '@/lib/auth';
import { TableSkeleton } from '../_components/table-skeleton';
import { BumpRatesButton } from './bump-rates';

const ExcelUploadClient = dynamic(() => import('./excel-upload-client'), {
  loading: () => <span className="text-sm text-muted">…</span>,
});

const EnsureProfileBlock = dynamic(() => import('../_components/ensure-profile-block').then((m) => ({ default: m.EnsureProfileBlock })), {
  loading: () => <div className="rounded-lg border p-6 animate-pulse bg-border/20 h-32" />,
});

const ProductsTableClient = dynamic(
  () => import('./ui').then((m) => ({ default: m.ProductsTableClient })),
  { loading: () => <TableSkeleton rows={8} cols={5} /> }
);

export const revalidate = 30;

const KINDS = [
  'платье',
  'футболка',
  'свитшот',
  'лосины',
  'брюки',
  'бомбер',
  'шорты',
  'куртка',
  'костюм',
  'туника',
  'сарафан',
  'юбка',
  'худи',
  'капри',
  'джинсы',
  'топ',
  'блузка',
  'рубашка',
] as const;

export default async function ProductsPage() {
  const supabase = await createClient();

  const user = await getAuthUser();
  if (!user) redirect('/login');

  const profile = await getSessionProfile();

  if (!profile || !profile.org_id) {
    return (
      <EnsureProfileBlock
        title="Модели"
        description="Чтобы открыть справочник, нужно создать организацию для вашего аккаунта."
      />
    );
  }
  const role = (profile.role ?? '').toString().toLowerCase();
  if (role && role !== 'admin') redirect('/app');

  const { data: products, error } = await supabase
    .from('products')
    .select('id, display, kind, base_rate, active, created_at')
    .eq('org_id', profile.org_id)
    .order('active', { ascending: false })
    .order('kind', { ascending: true })
    .order('display', { ascending: true });

  async function addProduct(formData: FormData) {
    'use server';
    const supabase = await createClient();

    const display = String(formData.get('display') || '').trim();
    const kind = String(formData.get('kind') || '').trim();
    const baseRateRaw = String(formData.get('base_rate') || '').trim();
    const base_rate = baseRateRaw === '' ? null : Number(baseRateRaw.replace(',', '.'));

    if (!display || !kind) return;
    if (base_rate !== null && (Number.isNaN(base_rate) || base_rate < 0)) {
      throw new Error('Расценка должна быть числом >= 0');
    }

    const { data: user } = await supabase.auth.getUser();
    if (!user.user) throw new Error('Не авторизован');
    
    const { data: profile, error: pErr } = await supabase
      .from('profiles')
      .select('org_id')
      .eq('id', user.user.id)
      .single();
    if (pErr || !profile?.org_id) throw new Error(pErr?.message || 'Нет org_id');

    const { error } = await supabase.from('products').insert({
      org_id: profile.org_id,
      display,
      kind,
      base_rate,
      active: true,
    });

    if (error) throw new Error(error.message);

    const { revalidatePath } = await import('next/cache');
    const { redirect } = await import('next/navigation');
    revalidatePath('/app/products');
    redirect('/app/products');
  }

  async function deactivateProduct(formData: FormData) {
    'use server';
    const supabase = await createClient();
    const id = String(formData.get('id') || '').trim();
    if (!id) return;

    const { error } = await supabase.from('products').update({ active: false }).eq('id', id);
    if (error) throw new Error(error.message);

    const { revalidatePath } = await import('next/cache');
    const { redirect } = await import('next/navigation');
    revalidatePath('/app/products');
    redirect('/app/products');
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Изделия</h1>
          <p className="text-sm text-muted mt-1">
            Справочник моделей: тип, название и расценка. Название и расценку можно править прямо в таблице.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ExcelUploadClient />
        </div>
      </div>

      <details className="border border-border rounded-xl bg-card shadow-soft p-4 max-w-xl" open>
        <summary className="cursor-pointer font-medium text-[14px]">Добавить модель</summary>
        <form action={addProduct} className="grid gap-3 mt-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="grid gap-1">
              <span className="text-[12px] text-muted">Тип изделия</span>
              <select
                name="kind"
                className="h-9 rounded-lg border border-border bg-background px-2 text-[13px]"
                required
                defaultValue="футболка"
              >
                {KINDS.map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            </label>

            <label className="grid gap-1">
              <span className="text-[12px] text-muted">Название модели (например: Лекси)</span>
              <input
                name="display"
                className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] focus:border-accent focus:outline-none"
                required
              />
            </label>
          </div>

          <label className="grid gap-1 max-w-[240px]">
            <span className="text-[12px] text-muted">Расценка (руб/шт)</span>
            <input
              name="base_rate"
              className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] tabular-nums focus:border-accent focus:outline-none"
              inputMode="decimal"
              placeholder="например 120"
            />
          </label>

          <button className="h-9 rounded-lg bg-primary text-primary-contrast px-4 text-[13px] font-medium hover:opacity-90 w-fit">
            Добавить
          </button>
        </form>
      </details>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="font-medium text-[14px]">Список</div>
          <BumpRatesButton
            products={(products || [])
              .filter((p: any) => p.active)
              .map((p: any) => ({ id: p.id as string, display: p.display as string, base_rate: p.base_rate as number | null }))}
          />
        </div>
        {error && <div className="text-sm text-danger">{error.message}</div>}

        <ProductsTableClient products={(products || []) as any} />

        <p className="text-[12px] text-muted">
          Кликните на «Модель» или «Расценка» для редактирования. Сохранение по Enter или при потере фокуса.
          <br />
          Удаление = деактивация, чтобы не ломать историю (крой/упаковка).
        </p>
      </section>
    </div>
  );
}
