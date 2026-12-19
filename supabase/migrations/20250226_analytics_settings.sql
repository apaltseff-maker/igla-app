-- Параметры калькулятора себестоимости пошива (страница /app/analytics).
-- Одна строка на организацию. Если таблицы ещё нет — страница работает на localStorage.

CREATE TABLE IF NOT EXISTS public.analytics_settings (
  org_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  rent numeric(14,2) NOT NULL DEFAULT 7500,
  cutters_count numeric(6,2) NOT NULL DEFAULT 2,
  cutter_rate_per_day numeric(14,2) NOT NULL DEFAULT 4000,
  office_salary_month numeric(14,2) NOT NULL DEFAULT 500000,
  overhead_month numeric(14,2) NOT NULL DEFAULT 50000,
  working_days_month numeric(5,1) NULL,
  monthly_volume numeric(14,2) NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.analytics_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_org_isolation_policy'
  ) THEN
    PERFORM public.create_org_isolation_policy('analytics_settings', 'analytics_settings_org_isolation');
  ELSE
    DROP POLICY IF EXISTS analytics_settings_org_isolation ON public.analytics_settings;
    CREATE POLICY analytics_settings_org_isolation ON public.analytics_settings
      FOR ALL
      USING (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid()))
      WITH CHECK (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid()));
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.analytics_settings TO authenticated;

NOTIFY pgrst, 'reload schema';
