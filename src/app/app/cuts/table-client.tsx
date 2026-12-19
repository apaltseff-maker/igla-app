"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatRUDate } from "@/lib/format";

type CutRow = {
  cut_id: string;
  cut_date: string | null;
  cutter_name: string | null;
  cut_name: string | null;
  qty_in_cut: number | null;
  cut_status: string | null;
  note: string | null;
};

type Props = {
  cuts: CutRow[];
  totalCount: number;
  currentPage: number;
  totalPages: number;
  pageSize: number;
  searchParams: Record<string, string>;
};

function buildPageUrl(sp: Record<string, string>, page: number): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (v) params.set(k, v);
  }
  params.set("page", String(page));
  return `/app/cuts?${params.toString()}`;
}

export default function CutsTableClient({ cuts, totalCount, currentPage, totalPages, pageSize, searchParams }: Props) {
  const router = useRouter();
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function handleDelete(cut_id: string) {
    const ok = confirm(
      "Удалить эти крои? (Если есть движение — удаление будет запрещено)"
    );
    if (!ok) return;

    try {
      setDeletingId(cut_id);
      const res = await fetch("/api/cuts/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cut_id }),
      });

      const body = await res.json().catch(() => ({}));

      if (!res.ok) {
        alert(body?.error || `Ошибка удаления (status ${res.status})`);
        return;
      }

      router.refresh(); // обновит server data
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="border border-border rounded-xl overflow-x-auto">
      <table className="w-full min-w-[880px] text-[13px]">
        <colgroup>
          <col className="w-[80px]" /><col className="w-[120px]" /><col /><col className="w-[65px]" /><col className="w-[100px]" /><col className="w-[150px]" /><col className="w-[70px]" /><col className="w-[70px]" />
        </colgroup>
        <thead className="bg-bg">
          <tr>
            <th className="px-2 py-1.5 text-left font-semibold">Дата</th>
            <th className="px-2 py-1.5 text-left font-semibold">Закройщик</th>
            <th className="px-2 py-1.5 text-left font-semibold">Название</th>
            <th className="px-2 py-1.5 text-right font-semibold">Шт</th>
            <th className="px-2 py-1.5 text-left font-semibold">Статус</th>
            <th className="px-2 py-1.5 text-left font-semibold">Примечание</th>
            <th className="px-2 py-1.5 text-left font-semibold"></th>
            <th className="px-2 py-1.5 text-left font-semibold"></th>
          </tr>
        </thead>

        <tbody className="bg-card">
          {(cuts || []).map((c) => (
            <tr
              key={c.cut_id}
              className="border-t border-border hover:bg-bg/50 cursor-pointer"
              onClick={() => router.push(`/app/cuts/${c.cut_id}`)}
            >
              <td className="px-2 py-1.5 whitespace-nowrap">{formatRUDate(c.cut_date)}</td>
              <td className="px-2 py-1.5 truncate" title={c.cutter_name ?? ""}>{c.cutter_name ?? ""}</td>
              <td className="px-2 py-1.5 truncate" title={c.cut_name ?? ""}>{c.cut_name ?? ""}</td>
              <td className="px-2 py-1.5 text-right tabular-nums whitespace-nowrap">{c.qty_in_cut ?? 0}</td>
              <td className="px-2 py-1.5 whitespace-nowrap">{c.cut_status ?? ""}</td>
              <td className="px-2 py-1.5 truncate" title={c.note ?? ""}>{c.note ?? ""}</td>

              <td className="px-2 py-1.5">
                <button
                  className="text-accent hover:underline text-xs"
                  onClick={(e) => {
                    e.stopPropagation();
                    router.push(`/app/cuts/${c.cut_id}`);
                  }}
                >
                  Открыть
                </button>
              </td>

              <td className="px-2 py-1.5">
                <button
                  className="text-danger hover:underline text-xs disabled:opacity-50"
                  disabled={deletingId === c.cut_id}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDelete(c.cut_id);
                  }}
                >
                  {deletingId === c.cut_id ? "..." : "Удалить"}
                </button>
              </td>
            </tr>
          ))}

          {cuts?.length === 0 && (
            <tr>
              <td className="px-2 py-3 text-muted" colSpan={8}>
                Ничего не найдено
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-4 px-3 py-2 border-t border-border bg-bg text-[13px]">
          <span className="text-muted">
            Показано {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, totalCount)} из {totalCount}
          </span>
          <div className="flex gap-2">
            {currentPage > 1 && (
              <Link
                href={buildPageUrl(searchParams, currentPage - 1)}
                className="px-3 py-1 rounded border border-border hover:bg-muted/50"
              >
                ← Назад
              </Link>
            )}
            <span className="px-2 py-1">
              Стр. {currentPage} из {totalPages}
            </span>
            {currentPage < totalPages && (
              <Link
                href={buildPageUrl(searchParams, currentPage + 1)}
                className="px-3 py-1 rounded border border-border hover:bg-muted/50"
              >
                Вперёд →
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
