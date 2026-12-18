"use client";

import { useState } from "react";

type Counterparty = { id: string; name: string };

export function CounterpartySelectWithAdd({
  counterparties: initialList,
  defaultId = "",
}: {
  counterparties: Counterparty[];
  defaultId?: string;
}) {
  const [list, setList] = useState<Counterparty[]>(initialList);
  const [selectedId, setSelectedId] = useState(defaultId);
  const [modalOpen, setModalOpen] = useState(false);
  const [cpName, setCpName] = useState("");
  const [cpInn, setCpInn] = useState("");
  const [cpSug, setCpSug] = useState<{ inn: string; name: string }[]>([]);
  const [cpOpen, setCpOpen] = useState(false);
  const [cpSaving, setCpSaving] = useState(false);

  let cpTimer: ReturnType<typeof setTimeout>;
  async function partySuggest(q: string) {
    const res = await fetch("/api/dadata/party-suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ q }),
    });
    const j = await res.json();
    setCpSug(
      (j?.suggestions ?? []).map((s: any) => ({ inn: s.inn, name: s.name }))
    );
  }

  function onCpInnChange(v: string) {
    setCpInn(v);
    clearTimeout(cpTimer);
    cpTimer = setTimeout(() => {
      if (v.trim().length >= 2) partySuggest(v);
      else setCpSug([]);
    }, 350);
  }

  async function createCounterparty() {
    const name = cpName.trim();
    if (!name) return;

    setCpSaving(true);
    try {
      const res = await fetch("/api/counterparties/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, inn: cpInn.trim() || null }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? "Не удалось создать");

      const newCp = { id: j.counterparty.id, name: j.counterparty.name };
      setList((prev) => [...prev, newCp]);
      setSelectedId(newCp.id);
      setModalOpen(false);
      setCpName("");
      setCpInn("");
      setCpSug([]);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Ошибка");
    } finally {
      setCpSaving(false);
    }
  }

  return (
    <>
      <label className="grid gap-1">
        <span className="text-sm">Контрагент (необязательно)</span>
        <div className="flex gap-2">
          <select
            name="counterparty_id"
            className="flex-1 border rounded px-3 py-2 bg-white"
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            <option value="">— не выбран —</option>
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="px-3 py-2 rounded border border-border text-sm hover:bg-muted/50 whitespace-nowrap"
          >
            + Добавить
          </button>
        </div>
      </label>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl shadow-lg w-full max-w-md mx-4 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-[16px] font-semibold">Добавить контрагента</div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-muted-foreground hover:text-foreground text-xl leading-none"
              >
                ×
              </button>
            </div>

            <label className="block space-y-1">
              <div className="text-[12px] text-muted-foreground">Название *</div>
              <input
                className="h-9 w-full rounded-md border border-border px-3 text-[13px]"
                value={cpName}
                onChange={(e) => setCpName(e.target.value)}
                placeholder="ИП Иванов / ООО Ромашка"
              />
            </label>

            <div className="relative">
              <div className="text-[12px] text-muted-foreground mb-1">ИНН (необязательно)</div>
              <input
                className="h-9 w-full rounded-md border border-border px-3 text-[13px]"
                value={cpInn}
                onChange={(e) => onCpInnChange(e.target.value)}
                onFocus={() => setCpOpen(true)}
                onBlur={() => setTimeout(() => setCpOpen(false), 150)}
                placeholder="Введи ИНН или название"
              />
              {cpOpen && cpSug.length > 0 ? (
                <div className="absolute z-30 mt-1 w-full rounded-md border border-border bg-white shadow max-h-48 overflow-auto">
                  {cpSug.map((s) => (
                    <button
                      type="button"
                      key={`${s.inn}-${s.name}`}
                      className="w-full text-left px-3 py-2 text-[13px] hover:bg-muted/50"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setCpInn(s.inn);
                        setCpName(s.name);
                        setCpOpen(false);
                      }}
                    >
                      <div className="font-medium">{s.inn}</div>
                      <div className="text-muted-foreground truncate">{s.name}</div>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="h-9 px-4 rounded-md border border-border text-[13px] hover:bg-muted/50"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={cpSaving || !cpName.trim()}
                onClick={createCounterparty}
                className="h-9 px-4 rounded-md bg-black text-white text-[13px] hover:bg-black/90 disabled:opacity-50"
              >
                {cpSaving ? "Сохраняю..." : "Добавить"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
