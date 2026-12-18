-- Учёт оплат по счетам: таблица payments уже есть в БД, но не использовалась приложением.
-- 1) RLS-изоляция по org_id для payments (чтобы UI мог читать платежи под обычным клиентом).
-- 2) RPC invoice_add_payment / invoice_remove_payment / invoice_pay_recalc:
--    вставка/удаление платежа + пересчёт invoices.paid_amount и статуса (waiting_payment / part_paid / paid).

DO $$
BEGIN
  IF to_regclass('public.payments') IS NOT NULL THEN
    ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'create_org_isolation_policy'
    ) THEN
      PERFORM public.create_org_isolation_policy('payments', 'payments_org_isolation');
    ELSE
      DROP POLICY IF EXISTS payments_org_isolation ON public.payments;
      CREATE POLICY payments_org_isolation ON public.payments
        FOR ALL
        USING (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid()))
        WITH CHECK (org_id = (SELECT org_id FROM public.profiles WHERE id = auth.uid()));
    END IF;

    ALTER TABLE public.payments ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE public.payments ALTER COLUMN created_at SET DEFAULT now();
    ALTER TABLE public.payments ALTER COLUMN payment_date SET DEFAULT CURRENT_DATE;

    GRANT SELECT, INSERT, UPDATE, DELETE ON public.payments TO authenticated;
  END IF;
END $$;

-- Пересчёт paid_amount и статуса счёта по фактическим платежам.
-- Возвращает jsonb: { paid_amount, status }
DROP FUNCTION IF EXISTS public.invoice_pay_recalc(uuid);

CREATE FUNCTION public.invoice_pay_recalc(p_invoice_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_inv RECORD;
  v_paid numeric;
  v_total numeric;
  v_status text;
BEGIN
  SELECT p.org_id INTO v_org_id FROM public.profiles p WHERE p.id = auth.uid();
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Нет организации';
  END IF;

  SELECT * INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.org_id = v_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Счёт не найден';
  END IF;

  IF v_inv.status = 'void' THEN
    RETURN jsonb_build_object('paid_amount', COALESCE(v_inv.paid_amount, 0), 'status', v_inv.status);
  END IF;

  IF to_regclass('public.payments') IS NULL THEN
    RETURN jsonb_build_object('paid_amount', COALESCE(v_inv.paid_amount, 0), 'status', v_inv.status);
  END IF;

  SELECT COALESCE(SUM(amount), 0)::numeric
    INTO v_paid
    FROM public.payments
    WHERE invoice_id = p_invoice_id AND org_id = v_org_id;

  v_paid := ROUND(v_paid, 2);
  v_total := COALESCE(v_inv.current_amount, v_inv.final_amount, 0);

  IF v_paid >= v_total - 0.005 AND v_paid > 0 THEN
    v_status := 'paid';
  ELSIF v_paid > 0 THEN
    v_status := 'part_paid';
  ELSE
    IF v_inv.status IN ('paid', 'part_paid') THEN
      v_status := 'waiting_payment';
    ELSE
      v_status := v_inv.status;
    END IF;
  END IF;

  UPDATE public.invoices
    SET paid_amount = v_paid,
        status = v_status
    WHERE id = p_invoice_id AND org_id = v_org_id;

  RETURN jsonb_build_object('paid_amount', v_paid, 'status', v_status);
END;
$$;

GRANT EXECUTE ON FUNCTION public.invoice_pay_recalc(uuid) TO authenticated;

-- Добавить оплату (полную или частичную).
-- Возвращает jsonb: { payment_id, paid_amount, status }
DROP FUNCTION IF EXISTS public.invoice_add_payment(uuid, numeric, date, text);

CREATE FUNCTION public.invoice_add_payment(
  p_invoice_id uuid,
  p_amount numeric,
  p_payment_date date DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_inv RECORD;
  v_paid numeric;
  v_total numeric;
  v_amount numeric;
  v_payment_id uuid;
BEGIN
  IF to_regclass('public.payments') IS NULL THEN
    RAISE EXCEPTION 'Таблица payments не найдена. Выполните миграцию 20250225_invoice_payments.sql';
  END IF;

  SELECT p.org_id INTO v_org_id FROM public.profiles p WHERE p.id = auth.uid();
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Нет организации';
  END IF;

  SELECT * INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.org_id = v_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Счёт не найден';
  END IF;

  IF v_inv.status = 'void' THEN
    RAISE EXCEPTION 'Нельзя добавить оплату по аннулированному счёту';
  END IF;

  v_amount := ROUND(COALESCE(p_amount, 0), 2);
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Сумма оплаты должна быть больше нуля';
  END IF;

  SELECT COALESCE(SUM(amount), 0)::numeric
    INTO v_paid
    FROM public.payments
    WHERE invoice_id = p_invoice_id AND org_id = v_org_id;

  v_paid := ROUND(v_paid, 2);
  v_total := COALESCE(v_inv.current_amount, v_inv.final_amount, 0);

  IF v_total > 0 AND v_paid + v_amount > v_total + 0.005 THEN
    RAISE EXCEPTION 'Сумма превышает остаток к оплате. Остаток: %', ROUND(v_total - v_paid, 2);
  END IF;
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'В счёте нулевая сумма к оплате. Сначала заполните строки счёта';
  END IF;

  INSERT INTO public.payments (org_id, invoice_id, counterparty_id, amount, payment_date, note)
  VALUES (
    v_org_id,
    p_invoice_id,
    v_inv.counterparty_id,
    v_amount,
    COALESCE(p_payment_date, CURRENT_DATE),
    NULLIF(TRIM(COALESCE(p_note, '')), '')
  )
  RETURNING id INTO v_payment_id;

  RETURN public.invoice_pay_recalc(p_invoice_id) || jsonb_build_object('payment_id', v_payment_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.invoice_add_payment(uuid, numeric, date, text) TO authenticated;

-- Удалить оплату и пересчитать счёт.
DROP FUNCTION IF EXISTS public.invoice_remove_payment(uuid);

CREATE FUNCTION public.invoice_remove_payment(p_payment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_pay RECORD;
BEGIN
  IF to_regclass('public.payments') IS NULL THEN
    RAISE EXCEPTION 'Таблица payments не найдена. Выполните миграцию 20250225_invoice_payments.sql';
  END IF;

  SELECT p.org_id INTO v_org_id FROM public.profiles p WHERE p.id = auth.uid();
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Нет организации';
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND org_id = v_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Платёж не найден';
  END IF;

  IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = v_pay.invoice_id AND i.status = 'void') THEN
    RAISE EXCEPTION 'Нельзя удалить платёж по аннулированному счёту';
  END IF;

  DELETE FROM public.payments WHERE id = p_payment_id AND org_id = v_org_id;

  RETURN public.invoice_pay_recalc(v_pay.invoice_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.invoice_remove_payment(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
