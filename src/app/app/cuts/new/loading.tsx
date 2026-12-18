export default function CutNewLoading() {
  return (
    <main className="p-6 space-y-6">
      <div className="flex justify-between">
        <div className="h-8 w-48 animate-pulse rounded bg-gray-200" />
        <div className="h-9 w-20 animate-pulse rounded bg-gray-200" />
      </div>
      <div className="border rounded-lg p-4 grid gap-3 max-w-xl">
        <div className="grid gap-1">
          <div className="h-4 w-20 rounded bg-gray-100" />
          <div className="h-10 w-full rounded bg-gray-100" />
        </div>
        <div className="grid gap-1">
          <div className="h-4 w-32 rounded bg-gray-100" />
          <div className="h-10 w-full rounded bg-gray-100" />
        </div>
        <div className="grid gap-1">
          <div className="h-4 w-36 rounded bg-gray-100" />
          <div className="h-10 w-full rounded bg-gray-100" />
        </div>
        <div className="h-10 w-24 rounded bg-gray-200" />
      </div>
    </main>
  );
}
