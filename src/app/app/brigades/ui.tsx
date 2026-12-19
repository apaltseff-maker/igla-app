"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  BRIGADE_MODE_LABEL,
  computeShares,
  money,
  operationsTotal,
  type AssignmentView,
  type BrigadeMode,
  type BrigadeOperation,
  type BrigadeView,
  type SewerLite,
} from "@/lib/brigades";
import { formatRUDate } from "@/lib/format";

type ProductOption = { id: string; display: string };

type BundleLookup = {
  bundle: {
    id: string;
    bundle_no: string;
    cut_id: string | null;
    cut_name: string | null;
    product_display: string | null;
    color: string | null;
    size: string | null;
    qty_total: number;
    rate_final: number | null;
    base_rate: number | null;
  };
  availability: { assigned_regular: number; assigned_brigade: number; available: number };
  auto_rate: { rate: number; source: "bundle" | "product" | "none" };
};

type Tab = "issue" | "brigades" | "history";

type EditorMember = {
  key: string;
  employee_id: string;
  share_pct: string;
  operations: { name: string; rate: string }[];
};

function newKey() {
  return Math.random().toString(36).slice(2);
}

function sewerLabel(s: { code: string; full_name: string }) {
  return `${s.code ? `${s.code} — ` : ""}${s.full_name}`;
}

function statusBadge(status: AssignmentView["status"]) {
  if (status === "closed") return <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">Закрыта</span>;
  if (status === "cancelled") return <span className="text-[11px] px-2 py-0.5 rounded-full bg-muted/50 text-muted border border-border">Отменена</span>;
  return <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">В работе</span>;
}

export default function BrigadesClient({
  initialBrigades,
  initialAssignments,
  sewers,
  products,
}: {
  initialBrigades: BrigadeView[];
  initialAssignments: AssignmentView[];
  sewers: SewerLite[];
  products: ProductOption[];
}) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("brigades");
  const [brigades, setBrigades] = useState<BrigadeView[]>(initialBrigades);
  const [assignments, setAssignments] = useState<AssignmentView[]>(initialAssignments);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const sewerById = useMemo(() => new Map(sewers.map((s) => [s.id, s])), [sewers]);

  async function reload() {
    const [bRes, aRes] = await Promise.all([
      fetch("/api/brigades", { credentials: "include" }).then((r) => r.json().catch(() => ({}))),
      fetch("/api/brigades/assignments?limit=200", { credentials: "include" }).then((r) => r.json().catch(() => ({}))),
    ]);
    if (Array.isArray(bRes.brigades)) setBrigades(bRes.brigades);
    if (Array.isArray(aRes.assignments)) setAssignments(aRes.assignments);
    router.refresh();
  }

  // ======================= Вкладка «Бригады» =======================
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [eName, setEName] = useState("");
  const [eMode, setEMode] = useState<BrigadeMode>("shares");
  const [eNote, setENote] = useState("");
  const [eRef, setERef] = useState("100");
  const [eMembers, setEMembers] = useState<EditorMember[]>([]);
  const [eErr, setEErr] = useState<string | null>(null);

  function openNewBrigade() {
    setEditing("new");
    setEName("");
    setEMode("shares");
    setENote("");
    setERef("100");
    setEMembers([{ key: newKey(), employee_id: "", share_pct: "50", operations: [{ name: "", rate: "" }] }]);
    setEErr(null);
  }

  function openEditBrigade(b: BrigadeView) {
    setEditing(b.id);
    setEName(b.name);
    setEMode(b.mode);
    setENote(b.note ?? "");
    setERef(b.mode === "operations" ? String(Math.round(b.members.reduce((s, m) => s + m.rate, 0) * 100) / 100 || 100) : "100");
    setEMembers(
      b.members.map((m) => ({
        key: newKey(),
        employee_id: m.employee_id,
        share_pct: String(m.share_pct),
        operations: m.operations.length
          ? m.operations.map((o) => ({ name: o.name, rate: String(Math.round(o.rate * 100) / 100) }))
          : [{ name: "", rate: "" }],
      }))
    );
    setEErr(null);
  }

  function addMember() {
    setEMembers((list) => [...list, { key: newKey(), employee_id: "", share_pct: "", operations: [{ name: "", rate: "" }] }]);
  }

  function updateMember(key: string, patch: Partial<EditorMember>) {
    setEMembers((list) => list.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  }

  const editorPreview = useMemo(() => {
    const ref = Number(String(eRef).replace(",", ".")) || 0;
    const filled = eMembers.filter((m) => m.employee_id);
    const computed = computeShares(
      eMode,
      ref,
      filled.map((m) => ({
        employee_id: m.employee_id,
        share_pct: Number(String(m.share_pct).replace(",", ".")) || 0,
        operations: m.operations.map((o) => ({ name: o.name, rate: Number(String(o.rate).replace(",", ".")) || 0 })),
      }))
    );
    return new Map(computed.map((c) => [c.employee_id, c.rate_per_unit]));
  }, [eMembers, eMode, eRef]);

  const editorPctSum = eMembers.reduce((s, m) => s + (Number(String(m.share_pct).replace(",", ".")) || 0), 0);
  const editorOpsSum = eMembers.reduce(
    (s, m) => s + m.operations.reduce((o, x) => o + (Number(String(x.rate).replace(",", ".")) || 0), 0),
    0
  );

  async function saveBrigade() {
    setEErr(null);
    if (!eName.trim()) return setEErr("Укажите название бригады");
    const members = eMembers.filter((m) => m.employee_id);
    if (members.length === 0) return setEErr("Добавьте хотя бы одну швею");
    const ids = members.map((m) => m.employee_id);
    if (new Set(ids).size !== ids.length) return setEErr("Одна и та же швея указана несколько раз");

    const payload = {
      name: eName.trim(),
      mode: eMode,
      note: eNote.trim() || null,
      reference_rate: Number(String(eRef).replace(",", ".")) || 0,
      members: members.map((m) => ({
        employee_id: m.employee_id,
        share_pct: eMode === "shares" ? Number(String(m.share_pct).replace(",", ".")) || 0 : 0,
        operations:
          eMode === "operations"
            ? m.operations
                .filter((o) => o.name.trim() || Number(String(o.rate).replace(",", ".")) > 0)
                .map((o) => ({ name: o.name.trim() || "Операция", rate: Number(String(o.rate).replace(",", ".")) || 0 }))
            : [],
      })),
    };

    setBusy(true);
    try {
      const res = await fetch("/api/brigades", {
        method: editing === "new" ? "POST" : "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editing === "new" ? payload : { id: editing, ...payload }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEErr(body?.error || `Ошибка (${res.status})`);
        return;
      }
      setEditing(null);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(b: BrigadeView) {
    setBusy(true);
    try {
      const res = await fetch("/api/brigades", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: b.id, active: !b.active }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) alert(body?.error || `Ошибка (${res.status})`);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function deleteBrigade(b: BrigadeView) {
    if (!confirm(`Удалить бригаду «${b.name}»?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/brigades", {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: b.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) alert(body?.error || `Ошибка (${res.status})`);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  // ======================= Вкладка «Выдача пачки» =======================
  const activeBrigades = useMemo(() => brigades.filter((b) => b.active), [brigades]);
  const [issueBrigadeId, setIssueBrigadeId] = useState("");
  const [bundleNo, setBundleNo] = useState("");
  const [lookup, setLookup] = useState<BundleLookup | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const [issueQty, setIssueQty] = useState("");
  const [rateInput, setRateInput] = useState("");
  const [rateTouched, setRateTouched] = useState(false);
  const [issueMsg, setIssueMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!issueBrigadeId && activeBrigades.length > 0) setIssueBrigadeId(activeBrigades[0].id);
    if (issueBrigadeId && !activeBrigades.some((b) => b.id === issueBrigadeId)) setIssueBrigadeId(activeBrigades[0]?.id ?? "");
  }, [activeBrigades, issueBrigadeId]);

  useEffect(() => {
    const bn = bundleNo.trim();
    setLookup(null);
    setLookupErr(null);
    if (!bn) return;
    const t = setTimeout(async () => {
      setLookupBusy(true);
      try {
        const res = await fetch("/api/brigades/assignments", {
          method: "PUT",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ bundle_no: bn }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          setLookupErr(body?.error || "Пачка не найдена");
          return;
        }
        const lk = body as BundleLookup;
        setLookup(lk);
        setIssueQty((q) => q || String(Math.max(lk.availability.available, 0)));
        if (!rateTouched) setRateInput(lk.auto_rate.rate > 0 ? String(lk.auto_rate.rate) : "");
      } finally {
        setLookupBusy(false);
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundleNo]);

  const issueBrigade = activeBrigades.find((b) => b.id === issueBrigadeId) ?? null;
  const issueRate = Number(String(rateInput).replace(",", ".")) || 0;
  const issuePreview = useMemo(() => {
    if (!issueBrigade) return [];
    return computeShares(
      issueBrigade.mode,
      issueRate,
      issueBrigade.members.map((m) => ({
        employee_id: m.employee_id,
        share_pct: m.share_pct,
        operations: m.operations.map((o) => ({ name: o.name, rate: o.rate })),
      }))
    );
  }, [issueBrigade, issueRate]);

  async function submitIssue() {
    setErr(null);
    setIssueMsg(null);
    if (!issueBrigade) return setErr("Выберите бригаду");
    if (!lookup) return setErr("Введите существующий номер пачки");
    const qty = Math.trunc(Number(issueQty) || 0);
    if (qty <= 0) return setErr("Укажите количество больше 0");
    if (qty > lookup.availability.available) {
      return setErr(`Нельзя выдать ${qty}: доступно ${lookup.availability.available} шт.`);
    }
    if (!(issueRate > 0)) return setErr("Базовая расценка должна быть больше 0 (или заполните расценку модели)");

    setBusy(true);
    try {
      const res = await fetch("/api/brigades/assignments?action=create", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brigade_id: issueBrigade.id,
          bundle_id: lookup.bundle.id,
          qty,
          rate_base: issueRate,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(body?.error || `Ошибка (${res.status})`);
        return;
      }
      setIssueMsg(`Пачка ${lookup.bundle.bundle_no}: выдано ${qty} шт. бригаде «${issueBrigade.name}»`);
      setBundleNo("");
      setLookup(null);
      setIssueQty("");
      setRateInput("");
      setRateTouched(false);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  // ======================= Вкладка «Выдачи» =======================
  const [historyFilter, setHistoryFilter] = useState<"in_work" | "all">("in_work");
  const [closing, setClosing] = useState<AssignmentView | null>(null);
  const [closeQty, setCloseQty] = useState("");
  const [closeDefect, setCloseDefect] = useState("");
  const [closeErr, setCloseErr] = useState<string | null>(null);

  function openClose(a: AssignmentView) {
    setClosing(a);
    setCloseQty(String(a.closed_qty || a.qty - a.defect_qty));
    setCloseDefect(String(a.defect_qty || 0));
    setCloseErr(null);
  }

  async function submitClose() {
    if (!closing) return;
    setCloseErr(null);
    const c = Math.trunc(Number(closeQty) || 0);
    const d = Math.trunc(Number(closeDefect) || 0);
    if (c < 0 || d < 0) return setCloseErr("Количество не может быть отрицательным");
    if (c + d > closing.qty) return setCloseErr(`Закрыто + брак не может быть больше выданного (${closing.qty})`);
    setBusy(true);
    try {
      const res = await fetch("/api/brigades/assignments?action=close", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_id: closing.id, closed_qty: c, defect_qty: d }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCloseErr(body?.error || `Ошибка (${res.status})`);
        return;
      }
      setClosing(null);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function cancelAssignment(a: AssignmentView) {
    if (!confirm(`Отменить выдачу пачки ${a.bundle_no} бригаде «${a.brigade_name}»? Начисления будут удалены.`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/brigades/assignments?action=cancel", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_id: a.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) alert(body?.error || `Ошибка (${res.status})`);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  const shownAssignments = useMemo(
    () => (historyFilter === "in_work" ? assignments.filter((a) => a.status === "in_work") : assignments),
    [assignments, historyFilter]
  );
  const inWorkCount = assignments.filter((a) => a.status === "in_work").length;

  const issueSum = issuePreview.reduce((s, x) => s + x.rate_per_unit, 0);

  return (
    <div className="space-y-4">
      {/* Вкладки */}
      <div className="flex gap-1 border-b border-border">
        {([
          ["brigades", `Бригады (${brigades.length})`],
          ["issue", "Выдать пачку бригаде"],
          ["history", `Выдачи (${inWorkCount} в работе)`],
        ] as [Tab, string][]).map(([t, label]) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-3 py-2 text-sm -mb-px border-b-2 transition ${
              tab === t ? "border-accent text-text font-semibold" : "border-transparent text-muted hover:text-text"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {err ? <div className="text-sm text-danger">{err}</div> : null}

      {/* ============ БРИГАДЫ ============ */}
      {tab === "brigades" && (
        <div className="space-y-3">
          {!editing && (
            <button
              type="button"
              onClick={openNewBrigade}
              className="h-9 px-4 rounded-lg bg-primary text-primary-contrast text-sm font-medium hover:opacity-90"
            >
              + Новая бригада
            </button>
          )}

          {editing && (
            <div className="rounded-xl border border-border bg-card p-4 space-y-3 shadow-soft">
              <div className="text-[15px] font-semibold">{editing === "new" ? "Новая бригада" : "Редактирование бригады"}</div>

              <div className="grid gap-3 md:grid-cols-3">
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Название бригады</span>
                  <input
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text"
                    value={eName}
                    onChange={(e) => setEName(e.target.value)}
                    placeholder="Например: Бригада №1"
                  />
                </label>
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Способ распределения базовой расценки</span>
                  <select
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text"
                    value={eMode}
                    onChange={(e) => setEMode(e.target.value as BrigadeMode)}
                  >
                    <option value="shares">Долями (проценты)</option>
                    <option value="operations">По операциям</option>
                  </select>
                </label>
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Эталонная расценка изделия, ₽ (для расчёта долей)</span>
                  <input
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text tabular-nums"
                    inputMode="decimal"
                    value={eRef}
                    onChange={(e) => setERef(e.target.value)}
                  />
                </label>
              </div>

              <div className="rounded-lg bg-bg/60 border border-border px-3 py-2 text-[12px] text-muted">
                {eMode === "shares" ? (
                  <>
                    Укажите долю каждой швеи в процентах (сумма {editorPctSum ? editorPctSum.toFixed(2).replace(/\.?0+$/, "") : "0"}% — не обязательно 100,
                    доли нормализуются автоматически). При выдаче пачки базовая расценка делится пропорционально долям.
                  </>
                ) : (
                  <>
                    Назначьте каждой швее операции и расценку за операцию. При выдаче пачки операции каждой швеи
                    масштабируются пропорционально так, чтобы их сумма равнялась базовой расценке изделия
                    (сейчас сумма операций {money(editorOpsSum)} ₽).{" "}
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => {
                        setERef(String(Math.round(editorOpsSum * 100) / 100));
                      }}
                    >
                      Подставить сумму в эталон
                    </button>
                  </>
                )}
              </div>

              <div className="space-y-2">
                {eMembers.map((m, idx) => {
                  const previewRate = m.employee_id ? editorPreview.get(m.employee_id) : undefined;
                  const opsSum = m.operations.reduce((s, o) => s + (Number(String(o.rate).replace(",", ".")) || 0), 0);
                  return (
                    <div key={m.key} className="rounded-lg border border-border p-3 space-y-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs text-muted w-20">Швея {idx + 1}</span>
                        <select
                          className="h-8 rounded-lg border border-border bg-background px-2 text-[13px] min-w-[220px]"
                          value={m.employee_id}
                          onChange={(e) => updateMember(m.key, { employee_id: e.target.value })}
                        >
                          <option value="">— выберите швею —</option>
                          {sewers.map((s) => (
                            <option key={s.id} value={s.id}>
                              {sewerLabel(s)}{s.active === false ? " (не активна)" : ""}
                            </option>
                          ))}
                        </select>
                        {eMode === "shares" && (
                          <label className="flex items-center gap-1 text-xs text-muted">
                            Доля:
                            <input
                              className="h-8 w-20 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                              inputMode="decimal"
                              value={m.share_pct}
                              onChange={(e) => updateMember(m.key, { share_pct: e.target.value })}
                            />
                            %
                          </label>
                        )}
                        {eMode === "operations" && (
                          <span className="text-xs text-muted">
                            Сумма операций: <b className="text-text tabular-nums">{money(opsSum)}</b> ₽
                          </span>
                        )}
                        {previewRate !== undefined && (
                          <span className="text-xs text-muted ml-auto">
                            при расценке {money(Number(String(eRef).replace(",", ".")) || 0)} ₽ →{" "}
                            <b className="text-accent tabular-nums">{money(previewRate)}</b> ₽/шт
                          </span>
                        )}
                        <button
                          type="button"
                          className="text-danger text-xs hover:underline"
                          onClick={() => setEMembers((list) => list.filter((x) => x.key !== m.key))}
                        >
                          Убрать
                        </button>
                      </div>

                      {eMode === "operations" && (
                        <div className="pl-2 space-y-1.5">
                          {m.operations.map((o, oi) => (
                            <div key={oi} className="flex items-center gap-2">
                              <input
                                className="h-8 flex-1 rounded-lg border border-border bg-background px-2 text-[13px]"
                                placeholder="Операция (например: стачать плечи)"
                                value={o.name}
                                onChange={(e) => {
                                  const ops = m.operations.map((x, j) => (j === oi ? { ...x, name: e.target.value } : x));
                                  updateMember(m.key, { operations: ops });
                                }}
                              />
                              <input
                                className="h-8 w-24 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums"
                                inputMode="decimal"
                                placeholder="₽"
                                value={o.rate}
                                onChange={(e) => {
                                  const ops = m.operations.map((x, j) => (j === oi ? { ...x, rate: e.target.value } : x));
                                  updateMember(m.key, { operations: ops });
                                }}
                              />
                              <button
                                type="button"
                                className="text-danger text-xs px-1"
                                title="Удалить операцию"
                                onClick={() => {
                                  const ops = m.operations.filter((_, j) => j !== oi);
                                  updateMember(m.key, { operations: ops.length ? ops : [{ name: "", rate: "" }] });
                                }}
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            className="text-accent text-xs hover:underline"
                            onClick={() => updateMember(m.key, { operations: [...m.operations, { name: "", rate: "" }] })}
                          >
                            + операция
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <button type="button" onClick={addMember} className="text-sm text-accent hover:underline">
                + Добавить швею в бригаду
              </button>

              {eErr ? <div className="text-sm text-danger">{eErr}</div> : null}

              <div className="flex items-center gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  disabled={busy}
                  onClick={saveBrigade}
                  className="h-9 px-4 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50"
                >
                  {busy ? "Сохранение…" : "Сохранить бригаду"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditing(null)}
                  className="h-9 px-4 rounded-lg border border-border bg-card text-sm hover:bg-muted/50"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {!editing && brigades.length === 0 && (
            <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted">
              Бригад пока нет. Нажмите «Новая бригада», выберите швей и задайте, как делить расценку.
            </div>
          )}

          {!editing &&
            brigades.map((b) => (
              <div key={b.id} className={`rounded-xl border border-border bg-card p-4 space-y-3 ${b.active ? "" : "opacity-60"}`}>
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="text-[15px] font-semibold">{b.name}</div>
                  <span className="text-[11px] px-2 py-0.5 rounded-full border border-border text-muted">
                    {BRIGADE_MODE_LABEL[b.mode]}
                  </span>
                  {!b.active && <span className="text-[11px] px-2 py-0.5 rounded-full bg-muted/50 text-muted">неактивна</span>}
                  <span className="text-xs text-muted">швей: {b.members.length} · выдач: {b.assignments_count}</span>
                  <div className="ml-auto flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openEditBrigade(b)}
                      className="h-8 px-3 rounded-lg border border-border text-sm hover:bg-muted/50"
                    >
                      Редактировать
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => toggleActive(b)}
                      className="h-8 px-3 rounded-lg border border-border text-sm hover:bg-muted/50"
                    >
                      {b.active ? "Сделать неактивной" : "Активировать"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => deleteBrigade(b)}
                      className="h-8 px-3 rounded-lg border border-red-200 text-danger text-sm hover:bg-red-50"
                    >
                      Удалить
                    </button>
                  </div>
                </div>

                <div className="border border-border rounded-lg overflow-x-auto">
                  <table className="w-full min-w-[520px] text-[13px]">
                    <thead className="bg-bg">
                      <tr>
                        <th className="px-3 py-1.5 text-left font-semibold">Швея</th>
                        {b.mode === "shares" ? (
                          <>
                            <th className="px-3 py-1.5 text-right font-semibold">Доля</th>
                            <th className="px-3 py-1.5 text-right font-semibold">При эталоне</th>
                          </>
                        ) : (
                          <>
                            <th className="px-3 py-1.5 text-left font-semibold">Операции</th>
                            <th className="px-3 py-1.5 text-right font-semibold">Сумма</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {b.members.map((m) => {
                        const s = sewerById.get(m.employee_id);
                        return (
                          <tr key={m.employee_id} className="border-t border-border">
                            <td className="px-3 py-1.5">
                              {s ? (
                                <Link href={`/app/payroll/${m.employee_id}`} className="text-accent hover:underline">
                                  {sewerLabel(s)}
                                </Link>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            {b.mode === "shares" ? (
                              <>
                                <td className="px-3 py-1.5 text-right tabular-nums">{m.share_pct.toFixed(2).replace(/\.?0+$/, "")}%</td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{money(m.rate)} ₽</td>
                              </>
                            ) : (
                              <>
                                <td className="px-3 py-1.5 text-xs text-muted">
                                  {m.operations.length === 0
                                    ? "—"
                                    : m.operations.map((o, i) => (
                                        <span key={i}>
                                          {i > 0 ? " · " : ""}
                                          {o.name} — {money(o.rate)} ₽
                                        </span>
                                      ))}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{money(m.operations.length ? operationsTotal(m.operations) : m.rate)} ₽</td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                      {b.members.length === 0 && (
                        <tr>
                          <td colSpan={3} className="px-3 py-2 text-muted">В бригаде нет швей</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}

          {!editing && (
            <div className="grid md:grid-cols-3 gap-3 text-[12px] text-muted">
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="font-semibold text-text mb-1">Базовая расценка</div>
                Это как расценка одной швее, которая шьёт изделие целиком: ставка пачки (если задана в «Выдаче швее»),
                иначе базовая расценка модели. На странице выдачи её можно переопределить.
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="font-semibold text-text mb-1">Долями</div>
                Проценты задаёте вручную (60/40, 30/30/40…). Базовая расценка в рублях делится строго пропорционально.
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="font-semibold text-text mb-1">По операциям</div>
                Каждой швее назначаете операции с расценками. При выдаче они пропорционально приводятся к базовой расценке изделия.
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============ ВЫДАЧА ПАЧКИ ============ */}
      {tab === "issue" && (
        <div className="space-y-4">
          {activeBrigades.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted">
              Нет активных бригад. Сначала создайте бригаду на вкладке «Бригады».
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-card p-4 space-y-3 shadow-soft">
              <div className="grid gap-3 md:grid-cols-4 items-end">
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Бригада</span>
                  <select
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text"
                    value={issueBrigadeId}
                    onChange={(e) => setIssueBrigadeId(e.target.value)}
                  >
                    {activeBrigades.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.members.length} чел., {b.mode === "shares" ? "долями" : "по операциям"})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>№ пачки</span>
                  <input
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text"
                    value={bundleNo}
                    onChange={(e) => setBundleNo(e.target.value)}
                    placeholder="Например: 95900"
                  />
                </label>
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Кол-во, шт</span>
                  <input
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                    inputMode="numeric"
                    value={issueQty}
                    onChange={(e) => setIssueQty(e.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Базовая расценка за изделие, ₽</span>
                  <input
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                    inputMode="decimal"
                    value={rateInput}
                    onChange={(e) => {
                      setRateInput(e.target.value);
                      setRateTouched(true);
                    }}
                    placeholder="из ставки пачки / модели"
                  />
                </label>
              </div>

              {/* Инфо о пачке */}
              <div className="rounded-lg bg-bg/60 border border-border px-3 py-2 text-[13px]">
                {lookupBusy && <span className="text-muted">Ищем пачку…</span>}
                {!lookupBusy && lookupErr && <span className="text-danger">{lookupErr}</span>}
                {!lookupBusy && !lookup && !lookupErr && (
                  <span className="text-muted">Введите № пачки — покажем модель, остаток и подставим расценку</span>
                )}
                {!lookupBusy && lookup && (
                  <div className="flex flex-wrap gap-x-6 gap-y-1">
                    <div>
                      <span className="text-muted">Модель:</span>{" "}
                      <b>{lookup.bundle.product_display || lookup.bundle.cut_name || "—"}</b> / {lookup.bundle.color ?? ""} / {lookup.bundle.size ?? ""}
                    </div>
                    <div>
                      <span className="text-muted">В пачке:</span> <b>{lookup.bundle.qty_total}</b>
                    </div>
                    <div>
                      <span className="text-muted">Занято (швеи / бригады):</span>{" "}
                      {lookup.availability.assigned_regular} / {lookup.availability.assigned_brigade}
                    </div>
                    <div>
                      <span className="text-muted">Доступно:</span>{" "}
                      <b className={lookup.availability.available <= 0 ? "text-danger" : "text-accent"}>{lookup.availability.available}</b>
                    </div>
                    <div>
                      <span className="text-muted">Ставка:</span>{" "}
                      {lookup.auto_rate.rate > 0 ? (
                        <>
                          <b>{money(lookup.auto_rate.rate)} ₽</b>{" "}
                          <span className="text-xs text-muted">
                            ({lookup.auto_rate.source === "bundle" ? "ставка пачки" : "базовая расценка модели"})
                          </span>
                        </>
                      ) : (
                        <span className="text-muted">не задана — введите вручную</span>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Предпросмотр распределения */}
              {issueBrigade && (
                <div className="border border-border rounded-lg overflow-x-auto">
                  <table className="w-full min-w-[520px] text-[13px]">
                    <thead className="bg-bg">
                      <tr>
                        <th className="px-3 py-1.5 text-left font-semibold">Швея</th>
                        <th className="px-3 py-1.5 text-left font-semibold">Операции / доля</th>
                        <th className="px-3 py-1.5 text-right font-semibold">Расценка за шт</th>
                        <th className="px-3 py-1.5 text-right font-semibold">
                          Сумма за {Math.trunc(Number(issueQty) || 0)} шт
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {issuePreview.map((p) => {
                        const s = sewerById.get(p.employee_id);
                        const qty = Math.trunc(Number(issueQty) || 0);
                        return (
                          <tr key={p.employee_id} className="border-t border-border">
                            <td className="px-3 py-1.5">{s ? sewerLabel(s) : "—"}</td>
                            <td className="px-3 py-1.5 text-xs text-muted">
                              {issueBrigade.mode === "operations"
                                ? (p.operations ?? []).map((o, i) => (
                                    <span key={i}>
                                      {i > 0 ? " · " : ""}
                                      {o.name} — {money(o.rate)} ₽
                                    </span>
                                  ))
                                : `${p.share_pct.toFixed(2).replace(/\.?0+$/, "")}%`}
                            </td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{money(p.rate_per_unit)} ₽</td>
                            <td className="px-3 py-1.5 text-right tabular-nums font-semibold">{money(p.rate_per_unit * qty)} ₽</td>
                          </tr>
                        );
                      })}
                      <tr className="border-t border-border bg-bg/50">
                        <td className="px-3 py-1.5 font-semibold" colSpan={2}>Итого на изделие / за партию</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-semibold text-accent">{money(issueSum)} ₽</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-semibold text-accent">
                          {money(issueSum * (Math.trunc(Number(issueQty) || 0)))} ₽
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  disabled={busy || !lookup}
                  onClick={submitIssue}
                  className="h-10 px-5 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50 hover:opacity-90"
                >
                  {busy ? "…" : "Выдать пачку бригаде"}
                </button>
                {issueMsg ? <span className="text-sm text-emerald-700">{issueMsg}</span> : null}
                <span className="text-xs text-muted">
                  Распределение фиксируется в момент выдачи: если позже поменять состав бригады или доли, уже выданные пачки не изменятся.
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============ ВЫДАЧИ ============ */}
      {tab === "history" && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setHistoryFilter("in_work")}
              className={`h-8 px-3 rounded-lg text-sm border ${historyFilter === "in_work" ? "border-accent text-accent" : "border-border text-muted hover:text-text"}`}
            >
              Только в работе
            </button>
            <button
              type="button"
              onClick={() => setHistoryFilter("all")}
              className={`h-8 px-3 rounded-lg text-sm border ${historyFilter === "all" ? "border-accent text-accent" : "border-border text-muted hover:text-text"}`}
            >
              Все выдачи
            </button>
          </div>

          {shownAssignments.length === 0 && (
            <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted">Выдач пока нет</div>
          )}

          {shownAssignments.map((a) => {
            const closed = a.closed_qty + a.defect_qty;
            const remaining = a.qty - closed;
            const totalCharged = a.charges.reduce((s, c) => s + c.amount, 0);
            return (
              <div key={a.id} className="rounded-xl border border-border bg-card p-4 space-y-3">
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="text-[15px] font-semibold">Пачка {a.bundle_no}</div>
                  {statusBadge(a.status)}
                  <span className="text-sm text-muted">{a.brigade_name}</span>
                  <span className="text-sm">
                    · {a.item_cut_name ?? "—"} / {a.color ?? ""} / {a.size ?? ""}
                  </span>
                  {a.cut_id ? (
                    <Link
                      href={`/app/cuts/${a.cut_id}?bundle_no=${encodeURIComponent(a.bundle_no)}`}
                      className="text-xs text-accent hover:underline"
                    >
                      карта кроя →
                    </Link>
                  ) : null}
                  <div className="ml-auto flex items-center gap-2">
                    {a.status === "in_work" && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openClose(a)}
                          className="h-8 px-3 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50"
                        >
                          Закрыть / отметить брак
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => cancelAssignment(a)}
                          className="h-8 px-3 rounded-lg border border-red-200 text-danger text-sm hover:bg-red-50"
                        >
                          Отменить выдачу
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
                  <div><span className="text-muted">Выдано:</span> <b>{a.qty}</b> шт</div>
                  <div><span className="text-muted">Базовая расценка:</span> <b>{money(a.rate_base)}</b> ₽/шт <span className="text-xs text-muted">({a.rate_source === "bundle" ? "ставка пачки" : a.rate_source === "product" ? "модель" : "вручную"})</span></div>
                  <div><span className="text-muted">Закрыто:</span> <b>{a.closed_qty}</b> шт</div>
                  <div><span className="text-muted">Брак:</span> <b>{a.defect_qty}</b> шт</div>
                  <div><span className="text-muted">Остаток:</span> <b>{remaining}</b> шт</div>
                  <div><span className="text-muted">Выдана:</span> {formatRUDate(a.assigned_at)}</div>
                  {a.closed_at ? <div><span className="text-muted">Закрыта:</span> {formatRUDate(a.closed_at)}</div> : null}
                  <div><span className="text-muted">Начислено:</span> <b className="text-accent">{money(totalCharged)}</b> ₽</div>
                </div>

                <div className="border border-border rounded-lg overflow-x-auto">
                  <table className="w-full min-w-[560px] text-[13px]">
                    <thead className="bg-bg">
                      <tr>
                        <th className="px-3 py-1.5 text-left font-semibold">Швея</th>
                        <th className="px-3 py-1.5 text-left font-semibold">Операции / доля</th>
                        <th className="px-3 py-1.5 text-right font-semibold">Расценка за шт</th>
                        <th className="px-3 py-1.5 text-right font-semibold">Начислено</th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.members.map((m) => {
                        const ch = a.charges.find((c) => c.employee_id === m.employee_id);
                        return (
                          <tr key={m.employee_id} className="border-t border-border">
                            <td className="px-3 py-1.5">
                              <Link href={`/app/payroll/${m.employee_id}`} className="text-accent hover:underline">
                                {sewerLabel(m)}
                              </Link>
                            </td>
                            <td className="px-3 py-1.5 text-xs text-muted">
                              {m.operations && m.operations.length
                                ? m.operations.map((o, i) => (
                                    <span key={i}>
                                      {i > 0 ? " · " : ""}
                                      {o.name} — {money(o.rate)} ₽
                                    </span>
                                  ))
                                : `${m.share_pct.toFixed(2).replace(/\.?0+$/, "")}%`}
                            </td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{money(m.rate_per_unit)} ₽</td>
                            <td className="px-3 py-1.5 text-right tabular-nums">
                              {ch ? (
                                <span>
                                  <b>{money(ch.amount)} ₽</b> <span className="text-xs text-muted">({ch.qty} шт)</span>
                                </span>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Модалка закрытия */}
      {closing && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onClick={() => setClosing(null)}>
          <div className="bg-card rounded-xl border border-border shadow-card p-4 w-full max-w-md space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="text-[15px] font-semibold">
              Пачка {closing.bundle_no} · бригада «{closing.brigade_name}»
            </div>
            <div className="text-sm text-muted">
              Выдано {closing.qty} шт. Укажите, сколько закрыто (годных) и сколько брака.
              {(() => {
                const filled = closing.members.map((m) => ({
                  employee_id: m.employee_id,
                  share_pct: m.share_pct,
                  operations: m.operations ?? [],
                  rate: m.rate_per_unit,
                }));
                const c = Math.trunc(Number(closeQty) || 0);
                const d = Math.trunc(Number(closeDefect) || 0);
                const res = c + d;
                if (res <= 0) return null;
                const sum = closing.members.reduce((s, m) => s + m.rate_per_unit, 0);
                void filled;
                return (
                  <div className="mt-2 text-text">
                    {res >= closing.qty ? "Выдача будет закрыта полностью." : "Частичное закрытие: пачка останется в работе."}{" "}
                    Начисление за {c} шт ≈ <b>{money(c * sum)}</b> ₽.
                  </div>
                );
              })()}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1 text-[12px] text-muted">
                <span>Закрыто (годных), шт</span>
                <input
                  className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                  inputMode="numeric"
                  value={closeQty}
                  onChange={(e) => setCloseQty(e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-[12px] text-muted">
                <span>Брак, шт</span>
                <input
                  className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                  inputMode="numeric"
                  value={closeDefect}
                  onChange={(e) => setCloseDefect(e.target.value)}
                />
              </label>
            </div>
            {closeErr ? <div className="text-sm text-danger">{closeErr}</div> : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="h-9 px-4 rounded-lg border border-border text-sm hover:bg-muted/50"
                onClick={() => setClosing(null)}
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={submitClose}
                className="h-9 px-4 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50"
              >
                {busy ? "…" : "Сохранить"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
