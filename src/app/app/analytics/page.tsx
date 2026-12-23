import { redirect } from "next/navigation";

// Аналитика переехала в раздел «Финансы» → /app/finance/analytics
export default function AnalyticsLegacyPage() {
  redirect("/app/finance/analytics");
}
