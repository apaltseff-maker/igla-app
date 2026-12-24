-- Миграция: настройка «запрет упаковки кроя без выдачи швее».
-- Добавляет колонку в public.production_settings (таблица создана миграцией 20251223_operation_minutes_wage.sql).
--
-- forbid_packaging_without_assignment = true:
--   в разделе «Упаковка» нельзя внести упаковку/брак по пачке для швеи, если кроя у неё
--   не хватает (раньше API /api/packaging/create молча добавлял выдачу задним числом
--   «авто-выдачей» source = auto_from_packaging). Теперь в этом случае возвращается ошибка
--   с просьбой сначала оформить выдачу в разделе «Выдача швее».
-- false (по умолчанию): прежнее поведение.
--
-- Идемпотентно: можно запускать повторно. RLS/GRANT уже настроены для production_settings.

ALTER TABLE public.production_settings
  ADD COLUMN IF NOT EXISTS forbid_packaging_without_assignment boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.production_settings.forbid_packaging_without_assignment IS
  'Запрет упаковки кроя, который не выдан швее (без авто-выдачи задним числом)';

-- Перечитать схему PostgREST, чтобы колонка сразу стала доступна через Supabase API
NOTIFY pgrst, 'reload schema';
