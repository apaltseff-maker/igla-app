-- counterparty_summary: по каждому контрагенту — баланс, накроено, в работе, готово
-- (на случай если 20250220 не применялась)
CREATE OR REPLACE FUNCTION counterparty_summary(p_counterparty_id uuid DEFAULT NULL)
RETURNS TABLE (
  counterparty_id uuid,
  counterparty_name text,
  invoice_count bigint,
  total_invoiced numeric,
  total_paid numeric,
  balance numeric,
  cuts_count bigint,
  qty_cut numeric,
  qty_assigned numeric,
  qty_packed numeric,
  qty_in_work numeric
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
  WITH cp_list AS (
    SELECT id, name
    FROM counterparties
    WHERE org_id = v_org_id AND active = true
      AND (p_counterparty_id IS NULL OR id = p_counterparty_id)
  ),
  inv_agg AS (
    SELECT
      i.counterparty_id,
      COUNT(i.id)::bigint AS invoice_count,
      COALESCE(SUM(i.current_amount), 0)::numeric AS total_invoiced,
      COALESCE(SUM(i.paid_amount), 0)::numeric AS total_paid
    FROM invoices i
    WHERE i.org_id = v_org_id AND i.status <> 'void'
      AND i.counterparty_id IN (SELECT id FROM cp_list)
    GROUP BY i.counterparty_id
  ),
  cut_stats AS (
    SELECT
      c.counterparty_id,
      COUNT(DISTINCT c.id)::bigint AS cuts_count,
      COALESCE(SUM(b.qty_total), 0)::numeric AS qty_cut
    FROM cuts c
    INNER JOIN cut_bundles b ON b.cut_id = c.id
    WHERE c.org_id = v_org_id
      AND c.counterparty_id IN (SELECT id FROM cp_list)
    GROUP BY c.counterparty_id
  ),
  assigned_stats AS (
    SELECT
      c.counterparty_id,
      COALESCE(SUM(a.qty), 0)::numeric AS qty_assigned
    FROM cuts c
    INNER JOIN cut_bundles b ON b.cut_id = c.id
    INNER JOIN sewing_assignments a ON a.bundle_id = b.id
    WHERE c.org_id = v_org_id
      AND c.counterparty_id IN (SELECT id FROM cp_list)
    GROUP BY c.counterparty_id
  ),
  packed_stats AS (
    SELECT
      c.counterparty_id,
      (COALESCE(SUM(pe.packed_qty), 0) + COALESCE(SUM(pe.defect_qty), 0))::numeric AS qty_packed
    FROM cuts c
    INNER JOIN cut_bundles b ON b.cut_id = c.id
    INNER JOIN packaging_events pe ON pe.bundle_id = b.id
    WHERE c.org_id = v_org_id
      AND c.counterparty_id IN (SELECT id FROM cp_list)
    GROUP BY c.counterparty_id
  )
  SELECT
    cp.id AS counterparty_id,
    cp.name::text AS counterparty_name,
    COALESCE(ia.invoice_count, 0)::bigint,
    COALESCE(ia.total_invoiced, 0)::numeric,
    COALESCE(ia.total_paid, 0)::numeric,
    (COALESCE(ia.total_invoiced, 0) - COALESCE(ia.total_paid, 0))::numeric AS balance,
    COALESCE(cs.cuts_count, 0)::bigint,
    COALESCE(cs.qty_cut, 0)::numeric,
    COALESCE(ast.qty_assigned, 0)::numeric,
    COALESCE(pst.qty_packed, 0)::numeric,
    (COALESCE(ast.qty_assigned, 0) - COALESCE(pst.qty_packed, 0))::numeric AS qty_in_work
  FROM cp_list cp
  LEFT JOIN inv_agg ia ON ia.counterparty_id = cp.id
  LEFT JOIN cut_stats cs ON cs.counterparty_id = cp.id
  LEFT JOIN assigned_stats ast ON ast.counterparty_id = cp.id
  LEFT JOIN packed_stats pst ON pst.counterparty_id = cp.id
  ORDER BY cp.name;
END;
$$;

GRANT EXECUTE ON FUNCTION counterparty_summary(uuid) TO authenticated;
COMMENT ON FUNCTION counterparty_summary(uuid) IS 'Сводка по контрагентам: счета (баланс), накроено, выдано, упаковано, в работе.';
