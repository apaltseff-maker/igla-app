-- Add cutter_name to cuts_list_with_stats (JOIN employees)
DROP FUNCTION IF EXISTS cuts_list_with_stats(uuid, text);

CREATE OR REPLACE FUNCTION cuts_list_with_stats(
  p_cutter_employee_id uuid DEFAULT NULL,
  p_q text DEFAULT NULL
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
  SELECT p.org_id INTO v_org_id
  FROM public.profiles p
  WHERE p.id = auth.uid();

  IF v_org_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.cut_date,
    c.cut_name,
    c.note,
    c.cutter_employee_id,
    e.full_name::text AS cutter_name,
    c.org_id,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM cut_bundles b
        WHERE b.cut_id = c.id
        AND EXISTS (SELECT 1 FROM sewing_assignments a WHERE a.bundle_id = b.id)
      ) THEN 'В работе'
      WHEN EXISTS (SELECT 1 FROM cut_bundles b WHERE b.cut_id = c.id) THEN 'Не выдан'
      ELSE 'Пустой'
    END::text AS cut_status,
    COUNT(DISTINCT b.id)::bigint AS bundles_count,
    COUNT(DISTINCT ci.id)::bigint AS items_count,
    COALESCE(SUM(b.qty_total), 0)::numeric AS total_qty,
    COALESCE(SUM(a.qty), 0)::numeric AS assigned_qty,
    COALESCE(SUM(pe.packed_qty), 0)::numeric AS packed_qty
  FROM cuts c
  LEFT JOIN employees e ON e.id = c.cutter_employee_id AND e.org_id = c.org_id
  LEFT JOIN cut_bundles b ON b.cut_id = c.id
  LEFT JOIN cut_items ci ON ci.bundle_id = b.id
  LEFT JOIN sewing_assignments a ON a.bundle_id = b.id
  LEFT JOIN packaging_events pe ON pe.bundle_id = b.id
  WHERE c.org_id = v_org_id
    AND (p_cutter_employee_id IS NULL OR c.cutter_employee_id = p_cutter_employee_id)
    AND (p_q IS NULL OR c.cut_name ILIKE '%' || p_q || '%' OR c.note ILIKE '%' || p_q || '%')
  GROUP BY c.id, c.cut_date, c.cut_name, c.note, c.cutter_employee_id, c.org_id, e.full_name
  ORDER BY c.cut_date DESC NULLS LAST, c.cut_name;
END;
$$;

GRANT EXECUTE ON FUNCTION cuts_list_with_stats(uuid, text) TO authenticated;
