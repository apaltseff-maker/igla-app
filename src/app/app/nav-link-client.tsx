"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";

interface NavLinkProps {
  href: string;
  icon?: string;
  children: React.ReactNode;
}

/** Индикатор ожидания перехода: крутится, пока сервер отдаёт новую страницу. */
function PendingDot() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      aria-hidden
      className="ml-auto h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent opacity-70"
    />
  );
}

export function NavLinkClient({ href, icon, children }: NavLinkProps) {
  const pathname = usePathname();

  // Check if this link is active
  // For "/app" we need exact match, for others we check if pathname starts with href
  const isActive = href === "/app"
    ? pathname === "/app"
    : pathname.startsWith(href);

  return (
    <Link
      href={href}
      prefetch
      className={`
        flex items-center gap-3 px-3 py-2.5 rounded-[var(--radius-sm)]
        text-sm font-medium transition-all duration-150
        ${
          isActive
            ? "bg-accent/10 text-accent"
            : "text-text hover:bg-bg active:bg-border/50"
        }
      `}
    >
      {icon && <span className="text-base">{icon}</span>}
      {children}
      <PendingDot />
    </Link>
  );
}
