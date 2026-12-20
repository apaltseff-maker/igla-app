import dynamic from "next/dynamic";
import { redirect } from "next/navigation";
import { getAuthUser } from "@/lib/auth";
import { TableSkeleton } from "../_components/table-skeleton";

const PackagingClient = dynamic(() => import("./ui"), {
  loading: () => <TableSkeleton rows={5} cols={5} />,
});

export const revalidate = 30;

export default async function PackagingPage() {
  const user = await getAuthUser();
  if (!user) redirect("/login");

  return <PackagingClient />;
}
