-- Добавить waste_qty (брак ткани) в cut_items_with_bundle_stats, чтобы отображался и сохранялся
DROP FUNCTION IF EXISTS cut_items_with_bundle_stats(uuid);

CREATE FUNCTION cut_items_with_bundle_stats(p_cut_id uuid)
RETURNS TABLE (
  id uuid,
  bundle_id uuid,
  bundle_no text,
  product_id uuid,
  product_display text,
  color text,
  size text,
  qty numeric,
  waste_qty numeric,
  assigned_qty numeric,
  packed_qty numeric,
  remaining_qty numeric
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

  IF NOT EXISTS (
    SELECT 1 FROM public.cuts c
    WHERE c.id = p_cut_id AND c.org_id = v_org_id
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    ci.id,
    ci.bundle_id,
    b.bundle_no,
    ci.product_id,
    COALESCE(p.display, b.cut_name) AS product_display,
    ci.color,
    ci.size,
    ci.qty,
    COALESCE(ci.waste_qty, 0)::numeric AS waste_qty,
    COALESCE(SUM(a.qty), 0)::numeric AS assigned_qty,
    COALESCE(SUM(pe.packed_qty), 0)::numeric AS packed_qty,
    (ci.qty - COALESCE(SUM(a.qty), 0) + COALESCE(SUM(pe.packed_qty), 0))::numeric AS remaining_qty
  FROM cut_items ci
  INNER JOIN cut_bundles b ON b.id = ci.bundle_id
  LEFT JOIN products p ON p.id = ci.product_id
  LEFT JOIN sewing_assignments a ON a.bundle_id = b.id
  LEFT JOIN packaging_events pe ON pe.bundle_id = b.id AND pe.sewer_employee_id = a.sewer_employee_id
  WHERE b.cut_id = p_cut_id
  GROUP BY ci.id, ci.bundle_id, b.bundle_no, ci.product_id, p.display, b.cut_name, ci.color, ci.size, ci.qty, ci.waste_qty
  ORDER BY b.bundle_no, ci.color, ci.size;
END;
$$;

GRANT EXECUTE ON FUNCTION cut_items_with_bundle_stats(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
