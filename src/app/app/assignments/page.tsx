import dynamic from "next/dynamic";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getSessionOrgId } from "@/lib/auth";
import { TableSkeleton } from "../_components/table-skeleton";

const AssignmentsClient = dynamic(() => import("./ui"), {
  loading: () => <TableSkeleton rows={5} cols={6} />,
});

export const revalidate = 30;

export default async function AssignmentsPage() {
  const supabase = await createClient();
  const orgId = await getSessionOrgId();
  if (!orgId) redirect("/login");

  const { data: sewers } = await supabase
    .from("employees")
    .select("id, full_name, code")
    .eq("org_id", orgId)
    .eq("role", "sewer")
    .eq("active", true)
    .order("code", { ascending: true });

  return <AssignmentsClient sewers={(sewers as any) || []} />;
}
