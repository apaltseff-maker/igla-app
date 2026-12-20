-- Пооперационный пошив, шаг 2:
--   * справочник операций по моделям (product_operations) — «название операции +
--     расценка конкретно для этой модели»; из него операции подтягиваются при выдаче
--     пачки бригаде в расчёте «по операциям»;
--   * операции конкретной выдачи (brigade_assignment_operations) — снимок операций
--     модели на момент выдачи. Внутри выдачи их можно менять (расценки, добавление,
--     удаление, исполнитель) — это не затрагивает модель и другие выдачи;
--   * межоперационный учёт: done_qty — сколько штук по операции уже принято у швеи.
--     Начисления швее считаются по принятым операциям, даже если пачка ещё не закрыта.
--
-- Все таблицы multi-tenant (org_id + RLS-изоляция), доступ только authenticated.

BEGIN;

-- 1) Справочник операций по моделям -----------------------------------------
CREATE TABLE IF NOT EXISTS public.product_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  name text NOT NULL,
  rate numeric(14,2) NOT NULL DEFAULT 0,   -- расценка за операцию для этой модели, ₽/изделие
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_operations_rate_chk CHECK (rate >= 0)
);
CREATE INDEX IF NOT EXISTS product_operations_org_idx ON public.product_operations (org_id, product_id);

-- 2) Операции конкретной выдачи пачки ---------------------------------------
CREATE TABLE IF NOT EXISTS public.brigade_assignment_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  assignment_id uuid NOT NULL REFERENCES public.brigade_assignments(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL,  -- исполнитель
  name text NOT NULL,
  rate numeric(14,2) NOT NULL DEFAULT 0,   -- итоговая расценка за операцию, ₽/изделие (в этой пачке)
  done_qty integer NOT NULL DEFAULT 0,     -- принято штук по операции (межоперационный учёт)
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brigade_assignment_operations_rate_chk CHECK (rate >= 0),
  CONSTRAINT brigade_assignment_operations_done_chk CHECK (done_qty >= 0)
);
CREATE INDEX IF NOT EXISTS brigade_assignment_operations_assignment_idx
  ON public.brigade_assignment_operations (assignment_id, sort_order);

-- 2б) Межоперационный учёт для режима «Долями»: сколько изделий принято у швеи
--     (в режиме «По операциям» принятое ведётся по каждой операции в done_qty выше).
ALTER TABLE public.brigade_assignment_members
  ADD COLUMN IF NOT EXISTS done_qty integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'brigade_assignment_members_done_chk'
      AND conrelid = 'public.brigade_assignment_members'::regclass
  ) THEN
    ALTER TABLE public.brigade_assignment_members
      ADD CONSTRAINT brigade_assignment_members_done_chk CHECK (done_qty >= 0);
  END IF;
END $$;

-- 3) RLS + права ------------------------------------------------------------
DO $$
DECLARE
  t text;
  has_helper boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_org_isolation_policy'
  ) INTO has_helper;

  FOREACH t IN ARRAY ARRAY['product_operations', 'brigade_assignment_operations']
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

COMMIT;

NOTIFY pgrst, 'reload schema';
