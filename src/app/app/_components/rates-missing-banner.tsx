import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getSessionOrgId } from "@/lib/auth";
import { getModelsWithoutRates, type MissingRateModel } from "@/lib/rates-missing";

async function loadMissingModels(): Promise<MissingRateModel[]> {
  try {
    const orgId = await getSessionOrgId();
    if (!orgId) return [];
    const supabase = await createClient();
    const { models } = await getModelsWithoutRates(supabase, orgId);
    return models;
  } catch {
    return [];
  }
}

/**
 * Заметный баннер вверху всех страниц приложения: есть модели, по которым уже есть движение
 * (выдача швее / бригаде, упаковка), но не внесена расценка. Клик — список таких моделей.
 * Серверный компонент; при любой ошибке просто ничего не рисует.
 */
export async function RatesMissingBanner() {
  const models = await loadMissingModels();
  if (models.length === 0) return null;

  const n = models.length;
  const names = models.slice(0, 3).map((m) => `«${m.display}»`).join(", ");
  const more = n > 3 ? ` и ещё ${n - 3}` : "";

  return (
    <div
      role="alert"
      className="mb-4 rounded-xl border-2 border-amber-400 bg-amber-50 text-amber-950 shadow-soft px-4 py-3 flex items-center justify-between gap-4 flex-wrap"
    >
      <div className="flex items-start gap-3 min-w-0">
        <span className="text-xl leading-none mt-0.5" aria-hidden>
          ⚠️
        </span>
        <div className="min-w-0">
          <div className="font-semibold text-[14px]">
            Нужно внести расценки: моделей без расценок с движением — {n}
          </div>
          <div className="text-[13px] text-amber-900/90">
            По этим моделям уже брали крой в работу или отшили, а расценка не заполнена: {names}
            {more}. Пока расценки нет, ЗП и суммы считать не из чего.
          </div>
        </div>
      </div>
      <Link
        href="/app/products/missing-rates"
        className="h-9 px-4 inline-flex items-center rounded-lg bg-amber-600 text-white text-[13px] font-medium hover:bg-amber-700 whitespace-nowrap"
      >
        Внести расценки →
      </Link>
    </div>
  );
}
