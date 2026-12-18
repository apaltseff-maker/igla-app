-- Add final_amount to invoices_list so UI can show "по факту" (runs after 20250220)
-- Must DROP first because return type (OUT params) changed.
DROP FUNCTION IF EXISTS invoices_list(text, text, uuid);

CREATE OR REPLACE FUNCTION invoices_list(
  p_q text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_counterparty_id uuid DEFAULT NULL
)
RETURNS TABLE (
  invoice_id uuid,
  issue_date date,
  status text,
  basis text,
  current_amount numeric,
  final_amount numeric,
  paid_amount numeric,
  cut_id uuid,
  cut_date date,
  cut_name text,
  counterparty_id uuid,
  counterparty_name text,
  planned_qty numeric,
  final_qty numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
    i.id AS invoice_id,
    i.issue_date,
    i.status::text,
    i.basis::text,
    i.current_amount,
    COALESCE(i.final_amount, i.current_amount, 0)::numeric AS final_amount,
    COALESCE(i.paid_amount, 0)::numeric AS paid_amount,
    i.cut_id,
    c.cut_date,
    c.cut_name::text,
    i.counterparty_id,
    cp.name::text AS counterparty_name,
    COALESCE(agg.planned_qty, 0)::numeric AS planned_qty,
    COALESCE(agg.final_qty, 0)::numeric AS final_qty
  FROM invoices i
  LEFT JOIN cuts c ON c.id = i.cut_id AND c.org_id = v_org_id
  LEFT JOIN counterparties cp ON cp.id = i.counterparty_id
  LEFT JOIN LATERAL (
    SELECT
      SUM(il.planned_qty)::numeric AS planned_qty,
      SUM(il.final_qty)::numeric AS final_qty
    FROM invoice_lines il
    WHERE il.invoice_id = i.id AND il.org_id = v_org_id AND il.line_type = 'work'
  ) agg ON true
  WHERE i.org_id = v_org_id
    AND i.status <> 'void'
    AND (p_q IS NULL OR c.cut_name ILIKE '%' || p_q || '%' OR cp.name ILIKE '%' || p_q || '%')
    AND (p_status IS NULL OR i.status = p_status)
    AND (p_counterparty_id IS NULL OR i.counterparty_id = p_counterparty_id)
  ORDER BY cp.name, i.issue_date;
END;
$$;

GRANT EXECUTE ON FUNCTION invoices_list(text, text, uuid) TO authenticated;
