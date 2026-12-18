-- payroll_details: добавить колонку bundle_no в результат.
-- Удаляем обе возможные сигнатуры (date/date и text/text), чтобы не было конфликта overloads.
DROP FUNCTION IF EXISTS payroll_details(text, text, uuid);
DROP FUNCTION IF EXISTS payroll_details(date, date, uuid);

CREATE OR REPLACE FUNCTION payroll_details(
  p_from text,
  p_to text,
  p_sewer_id uuid
)
RETURNS TABLE (
  bundle_no text,
  item_cut_name text,
  color text,
  size text,
  rate numeric,
  qty_closed numeric,
  amount numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  SELECT prof.org_id INTO v_org_id
  FROM public.profiles prof
  WHERE prof.id = auth.uid();

  IF v_org_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    b.bundle_no::text,
    b.cut_name::text,
    b.color::text,
    b.size::text,
    (COALESCE(MAX(b.rate_final), MAX(p.base_rate), 0))::numeric AS rate,
    (SUM(pe.packed_qty))::numeric AS qty_closed,
    (SUM(pe.packed_qty) * COALESCE(MAX(b.rate_final), MAX(p.base_rate), 0))::numeric AS amount
  FROM packaging_events pe
  INNER JOIN cut_bundles b ON b.id = pe.bundle_id AND b.org_id = v_org_id
  LEFT JOIN products p ON p.id = b.product_id AND p.org_id = v_org_id
  WHERE pe.sewer_employee_id = p_sewer_id
    AND pe.packaged_at::date >= (p_from::date)
    AND pe.packaged_at::date <= (p_to::date)
  GROUP BY b.bundle_no, b.cut_name, b.color, b.size
  ORDER BY b.bundle_no, b.cut_name, b.color, b.size;
END;
$$;

GRANT EXECUTE ON FUNCTION payroll_details(text, text, uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
