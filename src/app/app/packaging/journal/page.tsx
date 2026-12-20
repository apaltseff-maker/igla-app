import { createClient } from "@/lib/supabase/server";
import { getSessionOrgId } from "@/lib/auth";
import PackagingJournalClient from "./ui";

export const dynamic = "force-dynamic";

export default async function PackagingJournalPage() {
  const supabase = await createClient();
  const orgId = await getSessionOrgId();

  let products: { id: string; display: string }[] = [];
  let sewers: { id: string; code: string; full_name: string }[] = [];
  if (orgId) {
    const [{ data }, { data: sewersData }] = await Promise.all([
      supabase
        .from("products")
        .select("id, display")
        .eq("org_id", orgId)
        .order("display", { ascending: true }),
      supabase
        .from("employees")
        .select("id, code, full_name")
        .eq("org_id", orgId)
        .eq("role", "sewer")
        .order("code", { ascending: true }),
    ]);
    products = (data ?? [])
      .map((p: { id: string; display: string | null }) => ({
        id: String(p.id),
        display: String(p.display ?? ""),
      }))
      .filter((p) => p.display.trim() !== "");

    sewers = (sewersData ?? [])
        .map((s: { id: string; code: string | null; full_name: string | null }) => ({
          id: String(s.id),
          code: String(s.code ?? ""),
          full_name: String(s.full_name ?? ""),
        }))
        .sort((a, b) =>
          a.code.localeCompare(b.code, "ru", { numeric: true }) ||
          a.full_name.localeCompare(b.full_name, "ru")
        );
  }

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="text-[15px] font-semibold">Журнал упаковки</div>
      </div>
      <PackagingJournalClient products={products} sewers={sewers} />
    </div>
  );
}
