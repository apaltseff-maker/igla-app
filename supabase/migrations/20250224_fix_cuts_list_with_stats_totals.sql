-- Фикс бага "386 vs 100": в cuts_list_with_stats джойны cut_bundles × cut_items × sewing_assignments × packaging_events
-- размножали строки и SUM(b.qty_total) / SUM(a.qty) / SUM(pe.packed_qty) завышались.
-- Теперь каждый агрегат считается отдельно (по одной таблице-источнику), без fan-out.
-- Дополнительно добавлен фильтр по модели p_product_id (крои, в которых есть пачки этой модели).

DROP FUNCTION IF EXISTS public.cuts_list_with_stats(uuid, text);

CREATE OR REPLACE FUNCTION public.cuts_list_with_stats(
  p_cutter_employee_id uuid DEFAULT NULL,
  p_q text DEFAULT NULL,
  p_product_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  cut_date date,
  cut_name text,
  note text,
  cutter_employee_id uuid,
  cutter_name text,
  org_id uuid,
  cut_status text,
  bundles_count bigint,
  items_count bigint,
  total_qty numeric,
  assigned_qty numeric,
  packed_qty numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  SELECT p.org_id INTO v_org_id FROM public.profiles p WHERE p.id = auth.uid();
  IF v_org_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
  WITH bundle_base AS (
    SELECT b.id, b.cut_id, b.qty_total
    FROM cut_bundles b
    WHERE b.org_id = v_org_id
      AND (p_product_id IS NULL OR b.product_id = p_product_id)
  ),
  bundle_agg AS (
    SELECT bb.cut_id,
           COUNT(*)::bigint AS bundles_count,
           COALESCE(SUM(bb.qty_total), 0)::numeric AS total_qty,
           BOOL_OR(EXISTS (SELECT 1 FROM sewing_assignments a WHERE a.bundle_id = bb.id)) AS has_assignment
    FROM bundle_base bb
    GROUP BY bb.cut_id
  ),
  items_agg AS (
    SELECT ci.cut_id, COUNT(*)::bigint AS items_count
    FROM cut_items ci
    WHERE ci.org_id = v_org_id
      AND (p_product_id IS NULL OR ci.product_id = p_product_id)
    GROUP BY ci.cut_id
  ),
  assigned_agg AS (
    SELECT bb.cut_id, COALESCE(SUM(a.qty), 0)::numeric AS assigned_qty
    FROM bundle_base bb
    JOIN sewing_assignments a ON a.bundle_id = bb.id
    GROUP BY bb.cut_id
  ),
  packed_agg AS (
    SELECT bb.cut_id, COALESCE(SUM(pe.packed_qty), 0)::numeric AS packed_qty
    FROM bundle_base bb
    JOIN packaging_events pe ON pe.bundle_id = bb.id
    GROUP BY bb.cut_id
  )
  SELECT c.id,
         c.cut_date,
         c.cut_name,
         c.note,
         c.cutter_employee_id,
         e.full_name::text AS cutter_name,
         c.org_id,
         CASE
           WHEN COALESCE(ba.has_assignment, false) THEN 'В работе'
           WHEN COALESCE(ba.bundles_count, 0) > 0 THEN 'Не выдан'
           ELSE 'Пустой'
         END::text AS cut_status,
         COALESCE(ba.bundles_count, 0)::bigint AS bundles_count,
         COALESCE(ia.items_count, 0)::bigint AS items_count,
         COALESCE(ba.total_qty, 0)::numeric AS total_qty,
         COALESCE(aa.assigned_qty, 0)::numeric AS assigned_qty,
         COALESCE(pa.packed_qty, 0)::numeric AS packed_qty
  FROM cuts c
  LEFT JOIN employees e ON e.id = c.cutter_employee_id AND e.org_id = c.org_id
  LEFT JOIN bundle_agg ba ON ba.cut_id = c.id
  LEFT JOIN items_agg ia ON ia.cut_id = c.id
  LEFT JOIN assigned_agg aa ON aa.cut_id = c.id
  LEFT JOIN packed_agg pa ON pa.cut_id = c.id
  WHERE c.org_id = v_org_id
    AND (p_cutter_employee_id IS NULL OR c.cutter_employee_id = p_cutter_employee_id)
    AND (p_q IS NULL OR c.cut_name ILIKE '%' || p_q || '%' OR COALESCE(c.note, '') ILIKE '%' || p_q || '%')
    AND (p_product_id IS NULL OR ba.cut_id IS NOT NULL)
  ORDER BY c.cut_date DESC NULLS LAST, c.cut_name;
END;
$$;

GRANT EXECUTE ON FUNCTION public.cuts_list_with_stats(uuid, text, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
