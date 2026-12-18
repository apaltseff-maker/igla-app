"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { formatRUDate } from "@/lib/format";

export default function CutHeaderClient({
  cut_id,
  cut_date,
  cut_name,
  cutter_employee_id,
  counterparty_id: initialCounterpartyId = "",
  counterparty_name = "",
  note,
  employees,
  counterparties = [],
}: {
  cut_id: string;
  cut_date: string | null;
  cut_name: string;
  cutter_employee_id: string;
  counterparty_id?: string;
  counterparty_name?: string;
  note: string | null;
  employees: { id: string; full_name: string }[];
  counterparties?: { id: string; name: string }[];
}) {
  const router = useRouter();

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState(cut_name ?? "");
  const [cutterId, setCutterId] = useState(cutter_employee_id ?? "");
  const [counterpartyId, setCounterpartyId] = useState(initialCounterpartyId ?? "");
  const [n, setN] = useState(note ?? "");
  const [cpList, setCpList] = useState<{ id: string; name: string }[]>(counterparties);
  const [cpModalOpen, setCpModalOpen] = useState(false);
  const [cpName, setCpName] = useState("");
  const [cpInn, setCpInn] = useState("");
  const [cpSug, setCpSug] = useState<{ inn: string; name: string }[]>([]);
  const [cpOpen, setCpOpen] = useState(false);
  const [cpSaving, setCpSaving] = useState(false);

  useEffect(() => {
    if (!cutterId && employees?.length) setCutterId(employees[0].id);
  }, [cutterId, employees]);

  useEffect(() => {
    setCounterpartyId(initialCounterpartyId ?? "");
  }, [initialCounterpartyId]);

  useEffect(() => {
    setCpList(counterparties);
  }, [counterparties]);

  let cpTimer: ReturnType<typeof setTimeout>;
  async function partySuggest(q: string) {
    const res = await fetch("/api/dadata/party-suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ q }),
    });
    const j = await res.json();
    setCpSug((j?.suggestions ?? []).map((s: any) => ({ inn: s.inn, name: s.name })));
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
    if (!name) {
      alert("Введите название контрагента.");
      return;
    }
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
      setCpList((prev) => [...prev, newCp]);
      setCounterpartyId(newCp.id);
      setCpModalOpen(false);
      setCpName("");
      setCpInn("");
      setCpSug([]);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Ошибка");
    } finally {
      setCpSaving(false);
    }
  }

  async function save() {
    if (!name.trim()) {
      alert("Название (модель) не может быть пустым");
      return;
    }
    if (!cutterId) {
      alert("Выберите закройщика");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/cuts/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cut_id,
          cut_name: name,
          cutter_employee_id: cutterId,
          counterparty_id: counterpartyId || null,
          note: n,
        }),
      });

      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(body?.error || `Ошибка сохранения (status ${res.status})`);
        return;
      }

      setEditing(false);
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  const cutterName =
    employees.find((e) => e.id === cutter_employee_id)?.full_name ?? "";

  return (
    <div className="border rounded-lg p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm text-gray-600">ID кроёв</div>
          <div className="text-lg font-semibold">{cut_name}</div>
          <div className="text-sm text-gray-600">
            {cut_date ? `Дата: ${formatRUDate(cut_date)}` : ""}
            {cutterName ? ` • Закройщик: ${cutterName}` : ""}
            {counterparty_name ? ` • Контрагент: ${counterparty_name}` : counterparties.length ? " • Контрагент: не выбран" : ""}
          </div>
        </div>

        <button
          className="text-sm underline disabled:opacity-50"
          onClick={() => setEditing((v) => !v)}
          disabled={saving}
        >
          {editing ? "Отмена" : "Редактировать"}
        </button>
      </div>

      {editing && (
        <div className="grid gap-2 max-w-3xl">
          <label className="grid gap-1">
            <span className="text-sm">Название (модель)</span>
            <input
              className="border rounded px-3 py-2"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <label className="grid gap-1">
            <span className="text-sm">Закройщик</span>
            <select
              className="border rounded px-3 py-2"
              value={cutterId}
              onChange={(e) => setCutterId(e.target.value)}
            >
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name}
                </option>
              ))}
            </select>
          </label>

          <label className="grid gap-1">
            <span className="text-sm">Контрагент</span>
            <div className="flex gap-2">
              <select
                className="border rounded px-3 py-2 flex-1"
                value={counterpartyId}
                onChange={(e) => setCounterpartyId(e.target.value)}
              >
                <option value="">— не выбран —</option>
                {cpList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setCpModalOpen(true)}
                className="px-3 py-2 rounded border border-border text-sm hover:bg-muted/50 whitespace-nowrap"
              >
                + Добавить
              </button>
            </div>
          </label>

          <label className="grid gap-1">
            <span className="text-sm">Примечание</span>
            <input
              className="border rounded px-3 py-2"
              value={n}
              onChange={(e) => setN(e.target.value)}
            />
          </label>

          <button
            className="rounded bg-black text-white py-2 px-4 w-fit disabled:opacity-50"
            onClick={save}
            disabled={saving}
          >
            {saving ? "Сохранение..." : "Сохранить"}
          </button>
        </div>
      )}

      {cpModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl shadow-lg w-full max-w-md mx-4 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-[16px] font-semibold">Добавить контрагента</div>
              <button
                type="button"
                onClick={() => setCpModalOpen(false)}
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
              {cpOpen && cpSug.length > 0 && (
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
              )}
            </div>
            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => setCpModalOpen(false)}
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
    </div>
  );
}
