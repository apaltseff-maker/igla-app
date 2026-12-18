-- Пачки кроя без позиции (cut_bundles с cut_id, но без cut_items) — чтобы отображать в таблице кроя
DROP FUNCTION IF EXISTS cut_bundles_only_for_cut(uuid);

CREATE FUNCTION cut_bundles_only_for_cut(p_cut_id uuid)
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
  defect_qty numeric,
  bundle_qty_total numeric,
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
    NULL::uuid AS id,
    b.id AS bundle_id,
    b.bundle_no,
    b.product_id,
    COALESCE(p.display, b.cut_name) AS product_display,
    b.color,
    b.size,
    b.qty_total::numeric AS qty,
    0::numeric AS waste_qty,
    COALESCE(SUM(a.qty), 0)::numeric AS assigned_qty,
    COALESCE(SUM(pe.packed_qty), 0)::numeric AS packed_qty,
    COALESCE(SUM(pe.defect_qty), 0)::numeric AS defect_qty,
    b.qty_total::numeric AS bundle_qty_total,
    (b.qty_total - COALESCE(SUM(a.qty), 0) + COALESCE(SUM(pe.packed_qty), 0) + COALESCE(SUM(pe.defect_qty), 0))::numeric AS remaining_qty
  FROM cut_bundles b
  LEFT JOIN products p ON p.id = b.product_id
  LEFT JOIN sewing_assignments a ON a.bundle_id = b.id
  LEFT JOIN packaging_events pe ON pe.bundle_id = b.id AND pe.sewer_employee_id = a.sewer_employee_id
  WHERE b.cut_id = p_cut_id
    AND b.org_id = v_org_id
    AND NOT EXISTS (SELECT 1 FROM cut_items ci WHERE ci.bundle_id = b.id)
  GROUP BY b.id, b.bundle_no, b.product_id, p.display, b.cut_name, b.color, b.size, b.qty_total
  ORDER BY b.bundle_no, b.color, b.size;
END;
$$;

GRANT EXECUTE ON FUNCTION cut_bundles_only_for_cut(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
