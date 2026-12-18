export default function CutsLoading() {
  return (
    <main className="p-6 space-y-4">
      <div className="flex justify-between gap-3">
        <div className="h-8 w-32 animate-pulse rounded bg-gray-200" />
        <div className="h-10 w-36 animate-pulse rounded bg-gray-200" />
      </div>
      <div className="h-12 max-w-4xl animate-pulse rounded bg-gray-100" />
      <div className="border rounded-xl overflow-hidden animate-pulse">
        <div className="h-10 bg-gray-100" />
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="h-12 border-t border-gray-200 flex gap-4 px-3 items-center">
            <div className="h-5 w-12 rounded bg-gray-200" />
            <div className="h-5 w-24 rounded bg-gray-200" />
            <div className="h-5 w-16 rounded bg-gray-200" />
          </div>
        ))}
      </div>
    </main>
  );
}
