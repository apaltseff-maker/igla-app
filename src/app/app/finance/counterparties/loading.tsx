export default function CounterpartiesLoading() {
  return (
    <main className="p-6 space-y-4">
      <div className="h-7 w-56 animate-pulse rounded bg-muted" />
      <div className="h-9 w-full max-w-md animate-pulse rounded bg-muted" />
      <div className="border border-border rounded-xl overflow-hidden">
        <div className="h-10 bg-muted/50" />
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="h-12 border-t border-border flex gap-4 px-3 items-center">
            <div className="h-4 w-40 rounded bg-muted animate-pulse" />
            <div className="h-4 w-20 rounded bg-muted animate-pulse" />
            <div className="h-4 w-16 rounded bg-muted animate-pulse" />
          </div>
        ))}
      </div>
    </main>
  );
}
