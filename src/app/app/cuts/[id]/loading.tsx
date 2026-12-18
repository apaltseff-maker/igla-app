export default function CutDetailLoading() {
  return (
    <main className="p-6 space-y-4">
      <div className="flex justify-between items-start gap-3">
        <div className="space-y-1">
          <div className="h-5 w-16 animate-pulse rounded bg-gray-200" />
          <div className="h-6 w-48 animate-pulse rounded bg-gray-200" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-24 animate-pulse rounded bg-gray-200" />
          <div className="h-9 w-20 animate-pulse rounded bg-gray-200" />
        </div>
      </div>
      <div className="border rounded-xl overflow-hidden animate-pulse">
        <div className="h-10 bg-gray-100 grid grid-cols-8 gap-2 px-2 items-center" />
        {[1, 2, 3, 4, 5, 6, 7].map((i) => (
          <div
            key={i}
            className="h-12 border-t border-gray-200 grid grid-cols-8 gap-2 px-2 items-center"
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((j) => (
              <div key={j} className="h-5 rounded bg-gray-200" style={{ width: j === 1 ? 48 : 64 }} />
            ))}
          </div>
        ))}
      </div>
    </main>
  );
}
