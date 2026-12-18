-- Отчёт "В работе": пересоздаём оба RPC с явными типами (исправляет "structure does not match").
-- Выполни целиком в Supabase → SQL Editor.

-- 1) bundles_not_assigned
DROP FUNCTION IF EXISTS bundles_not_assigned();

CREATE OR REPLACE FUNCTION bundles_not_assigned()
RETURNS TABLE (
  id uuid,
  org_id uuid,
  bundle_no text,
  cut_id uuid,
  cut_date date,
  cut_name text,
  color text,
  size text,
  qty_total numeric,
  assigned_qty numeric,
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

  RETURN QUERY
  SELECT
    b.id::uuid,
    b.org_id::uuid,
    b.bundle_no::text,
    b.cut_id::uuid,
    b.cut_date::date,
    b.cut_name::text,
    b.color::text,
    b.size::text,
    (b.qty_total)::numeric,
    (COALESCE(SUM(a.qty), 0))::numeric,
    (b.qty_total - COALESCE(SUM(a.qty), 0))::numeric
  FROM cut_bundles b
  LEFT JOIN sewing_assignments a ON a.bundle_id = b.id
  WHERE b.org_id = v_org_id
    AND NOT EXISTS (SELECT 1 FROM sewing_assignments a2 WHERE a2.bundle_id = b.id)
  GROUP BY b.id, b.org_id, b.bundle_no, b.cut_id, b.cut_date, b.cut_name, b.color, b.size, b.qty_total
  HAVING (b.qty_total - COALESCE(SUM(a.qty), 0)) > 0
  ORDER BY b.cut_date DESC NULLS LAST, b.bundle_no;
END;
$$;

GRANT EXECUTE ON FUNCTION bundles_not_assigned() TO authenticated;

-- 2) sewing_wip
DROP FUNCTION IF EXISTS sewing_wip();

CREATE OR REPLACE FUNCTION sewing_wip()
RETURNS TABLE (
  id uuid,
  org_id uuid,
  bundle_id uuid,
  bundle_no text,
  cut_name text,
  color text,
  size text,
  sewer_employee_id uuid,
  sewer_code text,
  sewer_name text,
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

  RETURN QUERY
  SELECT
    a.id::uuid,
    b.org_id::uuid,
    a.bundle_id::uuid,
    b.bundle_no::text,
    b.cut_name::text,
    b.color::text,
    b.size::text,
    a.sewer_employee_id::uuid,
    e.code::text,
    e.full_name::text,
    (a.qty)::numeric,
    (COALESCE(SUM(pe.packed_qty), 0))::numeric,
    (a.qty - COALESCE(SUM(pe.packed_qty), 0))::numeric
  FROM sewing_assignments a
  INNER JOIN cut_bundles b ON b.id = a.bundle_id
  INNER JOIN employees e ON e.id = a.sewer_employee_id
  LEFT JOIN packaging_events pe ON pe.bundle_id = a.bundle_id AND pe.sewer_employee_id = a.sewer_employee_id
  WHERE b.org_id = v_org_id
  GROUP BY a.id, b.org_id, a.bundle_id, b.bundle_no, b.cut_name, b.color, b.size, b.cut_date,
           a.sewer_employee_id, e.code, e.full_name, a.qty
  HAVING (a.qty - COALESCE(SUM(pe.packed_qty), 0)) > 0
  ORDER BY b.cut_date DESC NULLS LAST, e.code;
END;
$$;

GRANT EXECUTE ON FUNCTION sewing_wip() TO authenticated;

NOTIFY pgrst, 'reload schema';
