-- Замер времени по операциям моделей + ЗП швеи в час (для авторасчёта расценки).
-- 1) product_operations: минуты на операцию и признак ручной расценки.
-- 2) production_settings: настройки производства (одна строка на организацию), пока только ЗП швеи в час.
-- Миграция идемпотентна — можно применять повторно.

ALTER TABLE public.product_operations
  ADD COLUMN IF NOT EXISTS minutes numeric(10,2) NULL;

ALTER TABLE public.product_operations
  ADD COLUMN IF NOT EXISTS rate_manual boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'product_operations_minutes_chk'
      AND conrelid = 'public.product_operations'::regclass
  ) THEN
    ALTER TABLE public.product_operations
      ADD CONSTRAINT product_operations_minutes_chk CHECK (minutes IS NULL OR minutes >= 0);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.production_settings (
  org_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  sewer_hourly_rate numeric(14,2) NOT NULL DEFAULT 0 CHECK (sewer_hourly_rate >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.production_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_org_isolation_policy'
  ) THEN
    PERFORM public.create_org_isolation_policy('production_settings', 'production_settings_org_isolation');
  ELSE
    DROP POLICY IF EXISTS production_settings_org_isolation ON public.production_settings;
    CREATE POLICY production_settings_org_isolation ON public.production_settings
      FOR ALL
      USING (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid()))
      WITH CHECK (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid()));
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.production_settings TO authenticated;

NOTIFY pgrst, 'reload schema';
