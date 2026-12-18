-- Fix: invoices.cut_id is NOT NULL, so we cannot set cut_id = NULL when voiding.
-- Keep cut_id; cuts_without_invoices shows cuts that have no non-void invoice.

DROP FUNCTION IF EXISTS invoice_void(uuid);

CREATE FUNCTION invoice_void(p_invoice_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_org_id uuid;
  v_paid_amount numeric;
BEGIN
  SELECT org_id, paid_amount
  INTO v_org_id, v_paid_amount
  FROM invoices
  WHERE id = p_invoice_id;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Invoice not found: %', p_invoice_id;
  END IF;

  IF v_paid_amount IS NOT NULL AND v_paid_amount > 0 THEN
    RAISE EXCEPTION 'Cannot void invoice with paid_amount > 0. Current paid_amount: %', v_paid_amount;
  END IF;

  IF EXISTS (SELECT 1 FROM invoices WHERE id = p_invoice_id AND status = 'void') THEN
    RAISE EXCEPTION 'Invoice is already void';
  END IF;

  DELETE FROM invoice_lines
  WHERE invoice_id = p_invoice_id
    AND org_id = v_org_id;

  UPDATE invoices
  SET
    status = 'void',
    current_amount = 0,
    planned_amount = 0,
    final_amount = 0
  WHERE id = p_invoice_id
    AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Failed to void invoice: %', p_invoice_id;
  END IF;
END;
$fn$;

GRANT EXECUTE ON FUNCTION invoice_void(uuid) TO authenticated;
COMMENT ON FUNCTION invoice_void(uuid) IS 'Voids an invoice: status=void, zero amounts, deletes lines. cut_id kept (NOT NULL). Cannot void if paid_amount > 0.';

-- Крои без активного счёта: нет ни одного счёта со статусом <> 'void' по этому крою
DROP FUNCTION IF EXISTS cuts_without_invoices();

CREATE FUNCTION cuts_without_invoices() RETURNS TABLE (cut_id uuid, cut_date date, cut_name text, counterparty_id uuid, counterparty_name text, planned_qty numeric) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_org_id uuid;
BEGIN
  SELECT p.org_id INTO v_org_id
  FROM public.profiles p
  WHERE p.id = auth.uid();

  IF v_org_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    c.id AS cut_id,
    c.cut_date,
    c.cut_name::text,
    c.counterparty_id,
    cp.name::text AS counterparty_name,
    COALESCE(SUM(b.qty_total), 0)::numeric AS planned_qty
  FROM cuts c
  LEFT JOIN counterparties cp ON cp.id = c.counterparty_id AND cp.org_id = c.org_id
  LEFT JOIN cut_bundles b ON b.cut_id = c.id
  WHERE c.org_id = v_org_id
    AND NOT EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.cut_id = c.id
        AND i.org_id = v_org_id
        AND i.status <> 'void'
    )
  GROUP BY c.id, c.cut_date, c.cut_name, c.counterparty_id, cp.name
  ORDER BY c.cut_date DESC NULLS LAST, c.cut_name;
END;
$fn$;

GRANT EXECUTE ON FUNCTION cuts_without_invoices() TO authenticated;
COMMENT ON FUNCTION cuts_without_invoices() IS 'Крои, по которым нет активного счёта (нет счёта или только аннулированные).';

-- Индекс для быстрого NOT EXISTS в cuts_without_invoices
CREATE INDEX IF NOT EXISTS idx_invoices_cut_org_status ON invoices(cut_id, org_id, status);
