-- invoices_list: список счетов с кроем, контрагентом и суммами по строкам (план/факт)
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
    i.final_amount,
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
COMMENT ON FUNCTION invoices_list(text, text, uuid) IS 'Список счетов с кроем, контрагентом, планом и фактом по строкам работы.';

-- counterparty_summary: по каждому контрагенту — баланс, накроено, в работе, готово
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
