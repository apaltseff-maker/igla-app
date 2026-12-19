-- Пооперационный пошив: бригады швей, распределение базовой расценки пачки
-- между участницами (долями/процентами или через операции с расценками),
-- выдача пачки бригаде и начисление ЗП участницам при закрытии пачки.
--
-- Бригадный учёт живёт в собственных таблицах и НЕ смешивается с обычными
-- выдачами sewing_assignments / упаковкой packaging_events:
--   * обычная упаковка (партия "пачка-код швеи") работает как раньше;
--   * бригадная пачка закрывается на странице "Пооперационный пошив",
--     начисления пишутся в brigade_charges и показываются в профиле швеи.
-- Все таблицы multi-tenant (org_id + RLS-изоляция), доступ только authenticated.

BEGIN;

-- 1) Бригады ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brigades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL,
  mode text NOT NULL DEFAULT 'shares',      -- 'shares' = доли/проценты, 'operations' = по операциям
  active boolean NOT NULL DEFAULT true,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brigades_mode_chk CHECK (mode IN ('shares', 'operations'))
);
CREATE INDEX IF NOT EXISTS brigades_org_idx ON public.brigades (org_id, active);

-- 2) Участницы бригады + распределение ---------------------------------------
CREATE TABLE IF NOT EXISTS public.brigade_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  brigade_id uuid NOT NULL REFERENCES public.brigades(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  share_pct numeric(7,2) NOT NULL DEFAULT 0,     -- доля 0..100 (режим 'shares')
  rate numeric(14,2) NOT NULL DEFAULT 0,         -- итоговая расценка за изделие (считается при сохранении)
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brigade_id, employee_id),
  CONSTRAINT brigade_members_share_chk CHECK (share_pct >= 0 AND share_pct <= 100),
  CONSTRAINT brigade_members_rate_chk CHECK (rate >= 0)
);
CREATE INDEX IF NOT EXISTS brigade_members_brigade_idx ON public.brigade_members (brigade_id);

-- 3) Операции швеи в бригаде (режим 'operations') ---------------------------
CREATE TABLE IF NOT EXISTS public.brigade_member_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  brigade_id uuid NOT NULL REFERENCES public.brigades(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  name text NOT NULL,
  rate numeric(14,2) NOT NULL DEFAULT 0,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brigade_member_operations_rate_chk CHECK (rate >= 0)
);
CREATE INDEX IF NOT EXISTS brigade_member_operations_brigade_idx
  ON public.brigade_member_operations (brigade_id, employee_id);

-- 4) Выдача пачки бригаде -----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brigade_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  brigade_id uuid NOT NULL REFERENCES public.brigades(id) ON DELETE RESTRICT,
  bundle_id uuid NOT NULL REFERENCES public.cut_bundles(id) ON DELETE RESTRICT,
  qty integer NOT NULL CHECK (qty > 0),
  rate_base numeric(14,2) NOT NULL DEFAULT 0 CHECK (rate_base >= 0),
  rate_source text NOT NULL DEFAULT 'bundle',   -- 'bundle' (rate_final), 'product' (base_rate), 'manual'
  shares_mode text NOT NULL DEFAULT 'shares',   -- снимок режима бригады на момент выдачи
  assigned_at timestamptz NOT NULL DEFAULT now(),
  closed_qty integer NOT NULL DEFAULT 0 CHECK (closed_qty >= 0),
  defect_qty integer NOT NULL DEFAULT 0 CHECK (defect_qty >= 0),
  closed_at timestamptz,
  note text,
  status text NOT NULL DEFAULT 'in_work',       -- 'in_work' | 'closed' | 'cancelled'
  CONSTRAINT brigade_assignments_status_chk CHECK (status IN ('in_work', 'closed', 'cancelled')),
  CONSTRAINT brigade_assignments_closed_chk CHECK (closed_qty + defect_qty <= qty)
);
CREATE INDEX IF NOT EXISTS brigade_assignments_org_idx ON public.brigade_assignments (org_id, status, assigned_at DESC);
CREATE INDEX IF NOT EXISTS brigade_assignments_bundle_idx ON public.brigade_assignments (bundle_id);

-- 5) Снимок распределения расценки на момент выдачи ---------------------------
CREATE TABLE IF NOT EXISTS public.brigade_assignment_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  assignment_id uuid NOT NULL REFERENCES public.brigade_assignments(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  share_pct numeric(7,2) NOT NULL DEFAULT 0,
  rate_per_unit numeric(14,2) NOT NULL DEFAULT 0,
  operations jsonb,                              -- снимок операций швеи: [{ name, rate }, ...]
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, employee_id)
);
CREATE INDEX IF NOT EXISTS brigade_assignment_members_assignment_idx
  ON public.brigade_assignment_members (assignment_id);

-- 6) Начисления участницам при закрытии пачки --------------------------------
CREATE TABLE IF NOT EXISTS public.brigade_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  assignment_id uuid NOT NULL REFERENCES public.brigade_assignments(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  qty integer NOT NULL CHECK (qty >= 0),         -- закрыто штук (без брака)
  rate_per_unit numeric(14,2) NOT NULL DEFAULT 0,
  amount numeric(14,2) NOT NULL DEFAULT 0,      -- qty * rate_per_unit
  charged_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brigade_charges_assignment_idx ON public.brigade_charges (assignment_id);
CREATE INDEX IF NOT EXISTS brigade_charges_employee_idx ON public.brigade_charges (employee_id, charged_at);
CREATE INDEX IF NOT EXISTS brigade_charges_org_idx ON public.brigade_charges (org_id, charged_at);

-- 7) RLS + права ------------------------------------------------------------
DO $$
DECLARE
  t text;
  has_helper boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_org_isolation_policy'
  ) INTO has_helper;

  FOREACH t IN ARRAY ARRAY[
    'brigades',
    'brigade_members',
    'brigade_member_operations',
    'brigade_assignments',
    'brigade_assignment_members',
    'brigade_charges'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);

    IF has_helper THEN
      PERFORM public.create_org_isolation_policy(t, t || '_org_isolation');
    ELSE
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_org_isolation', t);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL USING (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid())) WITH CHECK (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid()))',
        t || '_org_isolation', t
      );
    END IF;

    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
  END LOOP;
END $$;

-- 8) Триггер updated_at для бригад ------------------------------------------
CREATE OR REPLACE FUNCTION public.brigades_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brigades_touch_updated_at ON public.brigades;
CREATE TRIGGER brigades_touch_updated_at
  BEFORE UPDATE ON public.brigades
  FOR EACH ROW EXECUTE FUNCTION public.brigades_touch_updated_at();

COMMIT;

NOTIFY pgrst, 'reload schema';
