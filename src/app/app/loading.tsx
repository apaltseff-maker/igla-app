/** Универсальный скелет загрузки для страниц раздела /app (пока сервер отдаёт данные). */
export default function AppLoading() {
  return (
    <main className="space-y-4" aria-busy="true" aria-label="Загрузка">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div className="space-y-2">
          <div className="h-7 w-56 animate-pulse rounded bg-muted/50" />
          <div className="h-4 w-72 max-w-full animate-pulse rounded bg-muted/40" />
        </div>
        <div className="h-10 w-36 animate-pulse rounded-xl bg-muted/40" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-[76px] animate-pulse rounded-xl border border-border bg-card" />
        ))}
      </div>

      <div className="border border-border rounded-xl overflow-hidden">
        <div className="h-10 bg-bg" />
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-11 border-t border-border flex gap-4 px-3 items-center">
            <div className="h-4 w-16 animate-pulse rounded bg-muted/40" />
            <div className="h-4 w-40 animate-pulse rounded bg-muted/40" />
            <div className="h-4 w-24 animate-pulse rounded bg-muted/40" />
            <div className="ml-auto h-4 w-16 animate-pulse rounded bg-muted/40" />
          </div>
        ))}
      </div>
    </main>
  );
}
