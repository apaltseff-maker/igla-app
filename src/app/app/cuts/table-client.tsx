"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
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

type SkippedItem = { cut_id: string; error: string };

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
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<SkippedItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  // После обновления списка (router.refresh / смена страницы / фильтров) убираем из выделения
  // те крои, которых больше нет на экране, — чтобы нельзя было удалить «невидимое».
  const cutsSignature = useMemo(() => (cuts || []).map((c) => c.cut_id).join("|"), [cuts]);
  useEffect(() => {
    const present = new Set((cuts || []).map((c) => c.cut_id));
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (present.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutsSignature]);

  const visibleIds = useMemo(() => (cuts || []).map((c) => c.cut_id), [cuts]);
  const selectedVisibleCount = visibleIds.reduce((n, id) => n + (selected.has(id) ? 1 : 0), 0);
  const allSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;
  const someSelected = selectedVisibleCount > 0 && !allSelected;

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setNotice(null);
  }

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
    setNotice(null);
  }

  function clearSelection() {
    setSelected(new Set());
    setSkipped([]);
    setNotice(null);
  }

  function cutLabel(id: string): string {
    const row = (cuts || []).find((c) => c.cut_id === id);
    const name = row?.cut_name?.trim();
    const date = row?.cut_date ? formatRUDate(row.cut_date) : "";
    return name ? `«${name}»${date ? ` от ${date}` : ""}` : date || "крой";
  }

  async function handleDelete(cutIds: string[]) {
    const ids = cutIds.filter(Boolean);
    if (ids.length === 0 || busy) return;

    const ok = confirm(
      ids.length === 1
        ? "Удалить этот крой? (Если есть движение — удаление будет запрещено)"
        : `Удалить выбранные крои (${ids.length} шт.)? (Если по крою есть движение — он не будет удалён)`
    );
    if (!ok) return;

    setBusy(true);
    setBusyId(ids.length === 1 ? ids[0] : null);
    setSkipped([]);
    setNotice(null);

    try {
      const res = await fetch("/api/cuts/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ids.length === 1 ? { cut_id: ids[0] } : { cut_ids: ids }),
      });

      const body = await res.json().catch(() => ({}));

      if (!res.ok) {
        const skippedList: SkippedItem[] = Array.isArray(body?.skipped)
          ? body.skipped.map((s: { cut_id: string; error?: string }) => ({
              cut_id: s.cut_id,
              error: s.error || body?.error || "Нельзя удалить",
            }))
          : [];
        if (skippedList.length > 0) {
          setSkipped(skippedList);
          // оставляем выделенными только те, что не удалось удалить
          setSelected(new Set(skippedList.map((s) => s.cut_id)));
          if (skippedList.length < ids.length) router.refresh();
        } else {
          alert(body?.error || `Ошибка удаления (status ${res.status})`);
        }
        return;
      }

      const deleted: string[] = Array.isArray(body?.deleted) ? body.deleted : ids.length === 1 ? ids : [];
      const skippedList: SkippedItem[] = Array.isArray(body?.skipped)
        ? body.skipped.map((s: { cut_id: string; error?: string }) => ({
            cut_id: s.cut_id,
            error: s.error || "Нельзя удалить",
          }))
        : [];

      if (deleted.length > 0) {
        setSelected(new Set(skippedList.map((s) => s.cut_id)));
        router.refresh();
      }
      if (skippedList.length > 0) {
        setSkipped(skippedList);
      } else if (deleted.length > 0) {
        setNotice(
          deleted.length === 1 ? "Крой удалён" : `Удалено кроёв: ${deleted.length}`
        );
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : "Ошибка сети при удалении");
    } finally {
      setBusy(false);
      setBusyId(null);
    }
  }

  const selectedIds = visibleIds.filter((id) => selected.has(id));

  return (
    <div className="space-y-2">
      {/* Панель массовых действий */}
      <div className="flex items-center gap-2 flex-wrap min-h-[32px]">
        {selectedVisibleCount > 0 ? (
          <>
            <span className="text-[13px] text-muted">Выбрано: {selectedVisibleCount}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleDelete(selectedIds)}
              className="px-3 py-1.5 rounded-lg bg-danger text-white text-[13px] font-medium disabled:opacity-50 hover:opacity-90"
            >
              {busy && busyId === null ? "Удаление…" : `Удалить выбранные (${selectedVisibleCount})`}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={clearSelection}
              className="px-3 py-1.5 rounded-lg border border-border text-[13px] hover:bg-muted/50 disabled:opacity-50"
            >
              Снять выделение
            </button>
          </>
        ) : (
          <span className="text-[13px] text-muted">Отметьте галочками строки, чтобы удалить их сразу</span>
        )}
      </div>

      {notice && (
        <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          {notice}
        </div>
      )}

      {skipped.length > 0 && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          <div className="font-medium mb-1">
            Не удалено кроев: {skipped.length}
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {skipped.map((s) => (
              <li key={s.cut_id}>
                Крой {cutLabel(s.cut_id)} — {s.error}
              </li>
            ))}
          </ul>
          <div className="mt-1 text-amber-900/80">
            По такому крою есть движение — удалить его целиком нельзя. Откройте крой, найдите номер пачки и нажмите
            «Кол-во / брак», чтобы уменьшить количество или списать остаток в брак.
          </div>
        </div>
      )}

      <div className="border border-border rounded-xl overflow-x-auto">
        <table className="w-full min-w-[920px] text-[13px]">
          <colgroup>
            <col className="w-[36px]" />
            <col className="w-[80px]" />
            <col className="w-[120px]" />
            <col />
            <col className="w-[65px]" />
            <col className="w-[100px]" />
            <col className="w-[150px]" />
            <col className="w-[70px]" />
            <col className="w-[70px]" />
          </colgroup>
          <thead className="bg-bg">
            <tr>
              <th className="px-2 py-1.5 text-left align-middle">
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  aria-label="Выбрать все строки на странице"
                  title="Выбрать все строки на странице"
                  className="h-4 w-4 cursor-pointer align-middle"
                  checked={allSelected}
                  disabled={visibleIds.length === 0 || busy}
                  onChange={toggleAll}
                />
              </th>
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
            {(cuts || []).map((c) => {
              const isSelected = selected.has(c.cut_id);
              return (
                <tr
                  key={c.cut_id}
                  className={`border-t border-border hover:bg-bg/50 cursor-pointer ${isSelected ? "bg-bg/70" : ""}`}
                  onClick={() => router.push(`/app/cuts/${c.cut_id}`)}
                >
                  <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer align-middle"
                      checked={isSelected}
                      disabled={busy}
                      aria-label={`Выбрать крой ${c.cut_name ?? ""}`}
                      onChange={() => toggleOne(c.cut_id)}
                    />
                  </td>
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
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete([c.cut_id]);
                      }}
                    >
                      {busyId === c.cut_id ? "..." : "Удалить"}
                    </button>
                  </td>
                </tr>
              );
            })}

            {cuts?.length === 0 && (
              <tr>
                <td className="px-2 py-3 text-muted" colSpan={9}>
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
    </div>
  );
}
