-- Индексы для ускорения портала (только производительность, схему данных не меняет).
-- Все индексы создаются через IF NOT EXISTS — миграцию можно применять повторно.
-- Покрывают тяжёлые запросы: список кроёв со статистикой, дашборд, выдачу,
-- упаковку, ЗП/профиль швеи, аналитику, счета и пооперационный пошив.

-- ─── Крои и пачки ────────────────────────────────────────────────────────────
-- Список кроёв: выборки по организации с сортировкой по дате
CREATE INDEX IF NOT EXISTS idx_cuts_org_date ON public.cuts (org_id, cut_date DESC);
-- Пачки по крою / модели / номеру пачки (поиск, статистика, выдача)
CREATE INDEX IF NOT EXISTS idx_cut_bundles_org_cut ON public.cut_bundles (org_id, cut_id);
CREATE INDEX IF NOT EXISTS idx_cut_bundles_org_product ON public.cut_bundles (org_id, product_id);
CREATE INDEX IF NOT EXISTS idx_cut_bundles_org_bundle_no ON public.cut_bundles (org_id, bundle_no);
CREATE INDEX IF NOT EXISTS idx_cut_bundles_product ON public.cut_bundles (product_id);
-- Строки кроя и состав пачек
CREATE INDEX IF NOT EXISTS idx_cut_items_cut ON public.cut_items (cut_id);
CREATE INDEX IF NOT EXISTS idx_cut_items_bundle ON public.cut_items (bundle_id);
CREATE INDEX IF NOT EXISTS idx_cut_items_org_product ON public.cut_items (org_id, product_id);
CREATE INDEX IF NOT EXISTS idx_bundle_items_bundle ON public.bundle_items (bundle_id);
CREATE INDEX IF NOT EXISTS idx_bundle_items_cut_item ON public.bundle_items (cut_item_id);

-- ─── Выдача швеям и упаковка ─────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_sewing_assignments_bundle ON public.sewing_assignments (bundle_id);
CREATE INDEX IF NOT EXISTS idx_sewing_assignments_org_sewer ON public.sewing_assignments (org_id, sewer_employee_id);
CREATE INDEX IF NOT EXISTS idx_packaging_events_bundle ON public.packaging_events (bundle_id);
CREATE INDEX IF NOT EXISTS idx_packaging_events_org_date ON public.packaging_events (org_id, packaged_at);
CREATE INDEX IF NOT EXISTS idx_packaging_events_org_sewer ON public.packaging_events (org_id, sewer_employee_id);

-- ─── Справочники ─────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_employees_org_role ON public.employees (org_id, role);
CREATE INDEX IF NOT EXISTS idx_products_org_active ON public.products (org_id, active);
CREATE INDEX IF NOT EXISTS idx_counterparties_org_active ON public.counterparties (org_id, active);

-- ─── Счета и оплаты ──────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_invoices_org_status ON public.invoices (org_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON public.payments (invoice_id);

-- ─── Пооперационный пошив (выборка выдач по швее) ────────────────────────────
CREATE INDEX IF NOT EXISTS idx_brigade_assignment_members_org_emp ON public.brigade_assignment_members (org_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_brigade_assignment_operations_org_emp ON public.brigade_assignment_operations (org_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_brigade_charges_org_emp ON public.brigade_charges (org_id, employee_id, charged_at);

NOTIFY pgrst, 'reload schema';
