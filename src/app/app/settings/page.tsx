import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAuthUser, getSessionOrgId } from "@/lib/auth";
import { loadProductionSettings } from "@/lib/brigades-server";
import { SettingsClient } from "./ui";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const supabase = await createClient();

  const user = await getAuthUser();
  if (!user) redirect('/login');

  const orgId = await getSessionOrgId();
  if (!orgId) redirect("/app");

  const [orgSettingsRes, cpsRes, prodSettingsRes] = await Promise.all([
    supabase.from("org_settings").select("*").eq("org_id", orgId).maybeSingle(),
    supabase.from("counterparties").select("id,name,inn,active").eq("org_id", orgId).order("name"),
    loadProductionSettings(supabase, orgId),
  ]);

  return (
    <SettingsClient
      orgId={orgId}
      initialSettings={orgSettingsRes.data ?? null}
      initialCounterparties={cpsRes.error ? [] : (cpsRes.data ?? [])}
      initialForbidPackagingWithoutAssignment={prodSettingsRes.settings.forbid_packaging_without_assignment}
      productionSettingsAvailable={prodSettingsRes.settings.available}
    />
  );
}
