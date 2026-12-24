import { redirect } from "next/navigation";
import Link from "next/link";
import { getAuthUser } from "@/lib/auth";
import { NavLinkClient } from "./nav-link-client";
import { PreconnectSupabase } from "./_components/preconnect-supabase";
import { RatesMissingBanner } from "./_components/rates-missing-banner";

const navItems = [
  { href: "/app", label: "Главная", icon: "🏠" },
  { href: "/app/cuts", label: "Крой", icon: "✂️" },
  { href: "/app/assignments", label: "Выдача швее", icon: "📦" },
  { href: "/app/packaging", label: "Упаковка", icon: "📋" },
  { href: "/app/packaging/journal", label: "Журнал упаковки", icon: "📊" },
  { href: "/app/reports/wip", label: "В работе", icon: "🔄" },
  { href: "/app/brigades", label: "Пооперационный пошив", icon: "🧵" },
  { href: "/app/payroll", label: "ЗП швей", icon: "💰" },
  { href: "/app/sewers", label: "Швеи", icon: "👥" },
];

const financeItems = [
  { href: "/app/finance/to-invoice", label: "Выставить счёт", icon: "📝" },
  { href: "/app/finance/invoices", label: "Счета", icon: "📄" },
  { href: "/app/finance/counterparties", label: "Сводка по контрагентам", icon: "📊" },
  { href: "/app/finance/analytics", label: "Аналитика", icon: "📈" },
  { href: "/app/finance/cut-supply", label: "Достаточность кроя", icon: "🧵" },
];

const refItems = [
  { href: "/app/products", label: "Модели", icon: "👗" },
  { href: "/app/operations", label: "Операции по моделям", icon: "🧮" },
  { href: "/app/inventory", label: "Склад", icon: "📦" },
  { href: "/app/employees", label: "Сотрудники", icon: "👥" },
  { href: "/app/settings", label: "Настройки", icon: "⚙️" },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  try {
    const user = await getAuthUser();
    if (!user) redirect("/login");

    return (
    <div className="min-h-screen bg-bg">
      <PreconnectSupabase />
      <div className="grid grid-cols-1 md:grid-cols-[260px_1fr]">
        {/* Sidebar */}
        <aside className="bg-card border-b md:border-b-0 md:border-r border-border md:min-h-screen flex flex-col">
          {/* Logo */}
          <div className="p-4 border-b border-border">
            <Link href="/app" className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-[var(--radius-sm)] flex items-center justify-center shrink-0 bg-[#2c2416]">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <defs>
                    <linearGradient id="gold-needle" x1="12" y1="4" x2="12" y2="20" gradientUnits="userSpaceOnUse">
                      <stop stopColor="#e8c547" />
                      <stop offset="0.5" stopColor="#d4af37" />
                      <stop offset="1" stopColor="#b8860b" />
                    </linearGradient>
                  </defs>
                  <circle cx="12" cy="5" r="2.8" fill="url(#gold-needle)" stroke="#c9a227" strokeWidth="0.8" />
                  <line x1="12" y1="7.9" x2="12" y2="19.8" stroke="url(#gold-needle)" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </div>
              <div className="min-w-0">
                <div className="font-semibold text-text leading-tight">Золотая Игла</div>
                <div className="text-xs text-muted">учёт швейного производства</div>
              </div>
            </Link>
          </div>

          {/* Navigation */}
          <nav className="flex-1 p-3 space-y-1">
            {navItems.map((item) => (
              <NavLinkClient key={item.href} href={item.href} icon={item.icon}>
                {item.label}
              </NavLinkClient>
            ))}

            <div className="pt-4 mt-4 border-t border-border">
              <div className="px-3 pb-2 text-xs font-medium text-muted uppercase tracking-wider">
                Финансы
              </div>
              {financeItems.map((item) => (
                <NavLinkClient key={item.href} href={item.href} icon={item.icon}>
                  {item.label}
                </NavLinkClient>
              ))}
            </div>

            <div className="pt-4 mt-4 border-t border-border">
              <div className="px-3 pb-2 text-xs font-medium text-muted uppercase tracking-wider">
                Справочники
              </div>
              {refItems.map((item) => (
                <NavLinkClient key={item.href} href={item.href} icon={item.icon}>
                  {item.label}
                </NavLinkClient>
              ))}
            </div>
          </nav>

          {/* User / Logout */}
          <div className="p-4 border-t border-border">
            <div className="text-xs text-muted mb-2 truncate">
              {user.email}
            </div>
            <form action="/auth/signout" method="post">
              <button className="w-full text-left text-sm text-muted hover:text-danger transition-colors">
                Выйти из системы
              </button>
            </form>
          </div>
        </aside>

        {/* Content */}
        <main className="p-6 md:p-8">
          <RatesMissingBanner />
          {children}
        </main>
      </div>
    </div>
    );
  } catch (error: any) {
    // redirect()/notFound() в Next.js реализованы через исключение с полем digest.
    // Их нельзя глотать — иначе пользователь увидит "Ошибка загрузки: NEXT_REDIRECT" вместо редиректа на /login.
    if (typeof error?.digest === "string" && (error.digest === "NEXT_REDIRECT" || error.digest.startsWith("NEXT_REDIRECT;") || error.digest.startsWith("NEXT_HTTP_ERROR_FALLBACK"))) {
      throw error;
    }
    console.error("AppLayout error:", error);
    // Возвращаем простую страницу вместо redirect в catch
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-xl font-semibold mb-2">Ошибка загрузки</h1>
          <p className="text-sm text-muted mb-4">{error?.message || "Неизвестная ошибка"}</p>
          <a href="/login" className="text-sm text-primary hover:underline">Войти заново</a>
        </div>
      </div>
    );
  }
}
