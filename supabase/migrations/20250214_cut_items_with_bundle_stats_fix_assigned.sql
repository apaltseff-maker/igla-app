-- Фикс: assigned_qty и packed_qty считаем по пачке в CTE, затем подставляем в строки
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
  WITH bundle_stats AS (
    SELECT
      b.id AS bid,
      COALESCE(SUM(a.qty), 0)::numeric AS aqty,
      COALESCE(SUM(pe.packed_qty), 0)::numeric AS pqty
    FROM cut_bundles b
    LEFT JOIN sewing_assignments a ON a.bundle_id = b.id
    LEFT JOIN packaging_events pe ON pe.bundle_id = b.id AND pe.sewer_employee_id = a.sewer_employee_id
    WHERE b.cut_id = p_cut_id
    GROUP BY b.id
  )
  SELECT
    ci.id,
    ci.bundle_id,
    b.bundle_no,
    ci.product_id,
    COALESCE(p.display, b.cut_name)::text AS product_display,
    ci.color,
    ci.size,
    ci.qty,
    COALESCE(ci.waste_qty, 0)::numeric AS waste_qty,
    COALESCE(bs.aqty, 0)::numeric AS assigned_qty,
    COALESCE(bs.pqty, 0)::numeric AS packed_qty,
    (ci.qty - COALESCE(bs.aqty, 0) + COALESCE(bs.pqty, 0))::numeric AS remaining_qty
  FROM cut_items ci
  INNER JOIN cut_bundles b ON b.id = ci.bundle_id
  LEFT JOIN products p ON p.id = ci.product_id
  LEFT JOIN bundle_stats bs ON bs.bid = b.id
  WHERE b.cut_id = p_cut_id
  ORDER BY b.bundle_no, ci.color, ci.size;
END;
$$;

GRANT EXECUTE ON FUNCTION cut_items_with_bundle_stats(uuid) TO authenticated;
COMMENT ON FUNCTION cut_items_with_bundle_stats(uuid) IS 'Позиции кроя с пачками и агрегатами выдачи/упаковки по пачке; assigned/packed через CTE по bundle_id';
