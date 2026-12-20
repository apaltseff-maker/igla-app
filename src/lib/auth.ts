import { cache } from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

/**
 * Текущий пользователь (проверка через Supabase Auth).
 *
 * Обёрнуто в React cache(): за один серверный рендер (layout + page + вложенные
 * компоненты) запрос к GoTrue выполняется один раз, а не на каждый вызов.
 */
export const getAuthUser = cache(async (): Promise<User | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user ?? null;
});

/**
 * Профиль текущего пользователя (org_id и роль). Кэшируется на время рендера:
 * повторные вызовы в layout/page/хелперах не делают новых запросов.
 */
export const getSessionProfile = cache(
  async (): Promise<{ org_id: string | null; role: string | null } | null> => {
    const user = await getAuthUser();
    if (!user) return null;
    const supabase = await createClient();
    const { data: profile } = await supabase
      .from("profiles")
      .select("org_id, role")
      .eq("id", user.id)
      .single();
    if (!profile) return null;
    return {
      org_id: (profile.org_id as string | undefined) ?? null,
      role: (profile.role as string | undefined) ?? null,
    };
  }
);

/**
 * org_id текущего пользователя (профиль). Кэшируется на время рендера:
 * повторные вызовы в layout/page/хелперах не делают новых запросов.
 */
export const getSessionOrgId = cache(async (): Promise<string | null> => {
  const profile = await getSessionProfile();
  return profile?.org_id ?? null;
});
