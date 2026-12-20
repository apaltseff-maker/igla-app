"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  BRIGADE_MODE_LABEL,
  computeOperationsShares,
  computeShares,
  money,
  scaleOperations,
  type AssignmentOperationView,
  type AssignmentView,
  type BrigadeMode,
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
    product_id: string | null;
    color: string | null;
    size: string | null;
    qty_total: number;
    rate_final: number | null;
    base_rate: number | null;
  };
  availability: { assigned_regular: number; assigned_brigade: number; available: number };
  auto_rate: { rate: number; source: "bundle" | "product" | "none" };
  product_operations?: { name: string; rate: number }[];
  operations_available?: boolean;
};

type Tab = "issue" | "brigades" | "history";

type EditorMember = {
  key: string;
  employee_id: string;
  share_pct: string;
};

/** Операция в форме выдачи (расценка — справочная, при выдаче масштабируется к базовой). */
type IssueOp = {
  key: string;
  employee_id: string;
  name: string;
  rate: string;
};

/** Операция в редакторе конкретной выдачи. */
type EditOp = {
  key: string;
  employee_id: string;
  name: string;
  rate: string;
  done_qty: string;
};

function newKey() {
  return Math.random().toString(36).slice(2);
}

function num(v: string | number | null | undefined) {
  return Number(String(v ?? "").replace(",", ".")) || 0;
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
  void products;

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
    setEMembers([{ key: newKey(), employee_id: "", share_pct: "50" }]);
    setEErr(null);
  }

  function openEditBrigade(b: BrigadeView) {
    setEditing(b.id);
    setEName(b.name);
    setEMode(b.mode);
    setENote(b.note ?? "");
    setERef("100");
    setEMembers(b.members.map((m) => ({ key: newKey(), employee_id: m.employee_id, share_pct: String(m.share_pct) })));
    setEErr(null);
  }

  function addMember() {
    setEMembers((list) => [...list, { key: newKey(), employee_id: "", share_pct: "" }]);
  }

  function updateMember(key: string, patch: Partial<EditorMember>) {
    setEMembers((list) => list.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  }

  const editorPreview = useMemo(() => {
    if (eMode !== "shares") return new Map<string, number>();
    const ref = num(eRef);
    const filled = eMembers.filter((m) => m.employee_id);
    const computed = computeShares(
      "shares",
      ref,
      filled.map((m) => ({ employee_id: m.employee_id, share_pct: num(m.share_pct) }))
    );
    return new Map(computed.map((c) => [c.employee_id, c.rate_per_unit]));
  }, [eMembers, eMode, eRef]);

  const editorPctSum = eMembers.reduce((s, m) => s + num(m.share_pct), 0);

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
      reference_rate: eMode === "shares" ? num(eRef) : 0,
      members: members.map((m) => ({
        employee_id: m.employee_id,
        share_pct: eMode === "shares" ? num(m.share_pct) : 0,
        operations: [],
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

  // ======================= Вкладка «Выдать пачку» =======================
  const activeBrigades = useMemo(() => brigades.filter((b) => b.active), [brigades]);
  const [issueBrigadeId, setIssueBrigadeId] = useState("");
  const [issueMode, setIssueMode] = useState<BrigadeMode>("shares");
  const [bundleNo, setBundleNo] = useState("");
  const [lookup, setLookup] = useState<BundleLookup | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const [issueQty, setIssueQty] = useState("");
  const [rateInput, setRateInput] = useState("");
  const [rateTouched, setRateTouched] = useState(false);
  const [issueOps, setIssueOps] = useState<IssueOp[]>([]);
  const [issueMsg, setIssueMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!issueBrigadeId && activeBrigades.length > 0) setIssueBrigadeId(activeBrigades[0].id);
    if (issueBrigadeId && !activeBrigades.some((b) => b.id === issueBrigadeId)) setIssueBrigadeId(activeBrigades[0]?.id ?? "");
  }, [activeBrigades, issueBrigadeId]);

  // способ расчёта по умолчанию — режим бригады, можно переключить для конкретной выдачи
  useEffect(() => {
    const b = activeBrigades.find((x) => x.id === issueBrigadeId);
    if (b) setIssueMode(b.mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issueBrigadeId]);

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
        const modelOps = (lk.product_operations ?? []).map((o) => ({
          key: newKey(),
          employee_id: "",
          name: o.name,
          rate: o.rate > 0 ? String(o.rate) : "",
        }));
        setIssueOps(modelOps);
      } finally {
        setLookupBusy(false);
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundleNo]);

  const issueBrigade = activeBrigades.find((b) => b.id === issueBrigadeId) ?? null;
  const issueRate = num(rateInput);

  // операции выдачи с масштабированием к базовой расценке изделия
  const issueOpsClean = useMemo(
    () =>
      issueOps
        .map((o) => ({ employee_id: o.employee_id || null, name: o.name.trim(), raw: num(o.rate) }))
        .filter((o) => o.name !== "" || o.raw > 0),
    [issueOps]
  );
  const issueOpsRawSum = issueOpsClean.reduce((s, o) => s + o.raw, 0);
  const issueOpsScaled = useMemo(() => {
    const base = issueOpsClean.map((o) => ({ employee_id: o.employee_id, name: o.name || "Операция", rate: o.raw }));
    if (issueRate <= 0 || issueOpsRawSum <= 0) return base;
    return scaleOperations(base, issueRate);
  }, [issueOpsClean, issueOpsRawSum, issueRate]);

  const issuePreview = useMemo(() => {
    if (!issueBrigade) return [];
    if (issueMode === "operations") {
      return computeOperationsShares(
        issueOpsScaled.map((o) => ({ employee_id: o.employee_id, name: o.name, rate: o.rate })),
        issueBrigade.members.map((m) => m.employee_id)
      );
    }
    return computeShares("shares", issueRate, issueBrigade.members.map((m) => ({ employee_id: m.employee_id, share_pct: m.share_pct })));
  }, [issueBrigade, issueMode, issueRate, issueOpsScaled]);

  function addIssueOp() {
    setIssueOps((list) => [...list, { key: newKey(), employee_id: "", name: "", rate: "" }]);
  }
  function updateIssueOp(key: string, patch: Partial<IssueOp>) {
    setIssueOps((list) => list.map((o) => (o.key === key ? { ...o, ...patch } : o)));
  }
  function removeIssueOp(key: string) {
    setIssueOps((list) => list.filter((o) => o.key !== key));
  }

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

    const payload: any = {
      brigade_id: issueBrigade.id,
      bundle_id: lookup.bundle.id,
      qty,
      rate_base: issueRate,
      shares_mode: issueMode,
    };

    if (issueMode === "operations") {
      if (issueOpsClean.length === 0) return setErr("Добавьте хотя бы одну операцию (или заполните справочник операций модели)");
      if (issueOpsClean.some((o) => !o.name)) return setErr("У каждой операции должно быть название");
      if (issueOpsRawSum <= 0) return setErr("Сумма расценок операций должна быть больше 0");
      payload.operations = issueOpsScaled.map((o) => ({
        employee_id: o.employee_id || null,
        name: o.name,
        rate: o.rate,
      }));
    }

    setBusy(true);
    try {
      const res = await fetch("/api/brigades/assignments?action=create", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(body?.error || `Ошибка (${res.status})`);
        return;
      }
      setIssueMsg(`Пачка ${lookup.bundle.bundle_no}: выдано ${qty} шт. бригаде «${issueBrigade.name}» (${BRIGADE_MODE_LABEL[issueMode]})`);
      setBundleNo("");
      setLookup(null);
      setIssueQty("");
      setRateInput("");
      setRateTouched(false);
      setIssueOps([]);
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

  // --- модалка «Операции и приёмка» (режим по операциям) ---
  const [opsModal, setOpsModal] = useState<AssignmentView | null>(null);
  const [editOps, setEditOps] = useState<EditOp[]>([]);
  const [opsErr, setOpsErr] = useState<string | null>(null);

  function openOpsModal(a: AssignmentView) {
    setOpsModal(a);
    setOpsErr(null);
    setEditOps(
      a.operations.length > 0
        ? a.operations.map((o) => ({
            key: newKey(),
            employee_id: o.employee_id ?? "",
            name: o.name,
            rate: String(o.rate),
            done_qty: String(o.done_qty),
          }))
        : [{ key: newKey(), employee_id: "", name: "", rate: "", done_qty: "0" }]
    );
  }

  function addEditOp() {
    setEditOps((list) => [...list, { key: newKey(), employee_id: "", name: "", rate: "", done_qty: "0" }]);
  }
  function updateEditOp(key: string, patch: Partial<EditOp>) {
    setEditOps((list) => list.map((o) => (o.key === key ? { ...o, ...patch } : o)));
  }
  function removeEditOp(key: string) {
    setEditOps((list) => list.filter((o) => o.key !== key));
  }

  const editOpsScaledPreview = useMemo(() => {
    const ops = editOps
      .map((o) => ({ employee_id: o.employee_id || null, name: o.name.trim(), rate: num(o.rate), done: Math.trunc(Number(o.done_qty) || 0) }))
      .filter((o) => o.name !== "" || o.rate > 0);
    const byEmp = new Map<string, number>();
    for (const o of ops) {
      if (!o.employee_id) continue;
      byEmp.set(o.employee_id, (byEmp.get(o.employee_id) ?? 0) + o.rate * o.done);
    }
    return { ops, byEmp };
  }, [editOps]);

  async function submitOps() {
    if (!opsModal) return;
    setOpsErr(null);
    const clean = editOps
      .map((o) => ({
        employee_id: o.employee_id || null,
        name: o.name.trim(),
        rate: num(o.rate),
        done_qty: Math.trunc(Number(o.done_qty) || 0),
      }))
      .filter((o) => o.name !== "" || o.rate > 0 || o.done_qty > 0);
    for (const o of clean) {
      if (!o.name) return setOpsErr("У каждой операции должно быть название");
      if (o.done_qty < 0) return setOpsErr(`Сдано по операции «${o.name}» не может быть отрицательным`);
      if (o.done_qty > opsModal.qty) return setOpsErr(`Сдано по операции «${o.name}» (${o.done_qty}) больше выданного (${opsModal.qty})`);
    }
    setBusy(true);
    try {
      const res = await fetch("/api/brigades/assignments", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_id: opsModal.id, operations: clean }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOpsErr(body?.error || `Ошибка (${res.status})`);
        return;
      }
      setOpsModal(null);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  // --- модалка «Приёмка» (режим долей) ---
  const [acceptModal, setAcceptModal] = useState<AssignmentView | null>(null);
  const [acceptVals, setAcceptVals] = useState<Record<string, string>>({});
  const [acceptErr, setAcceptErr] = useState<string | null>(null);

  function openAccept(a: AssignmentView) {
    setAcceptModal(a);
    setAcceptErr(null);
    const v: Record<string, string> = {};
    for (const m of a.members) v[m.employee_id] = String(m.done_qty || 0);
    setAcceptVals(v);
  }

  async function submitAccept() {
    if (!acceptModal) return;
    setAcceptErr(null);
    const members = acceptModal.members.map((m) => ({ employee_id: m.employee_id, done_qty: Math.trunc(Number(acceptVals[m.employee_id]) || 0) }));
    for (const m of members) {
      if (m.done_qty < 0) return setAcceptErr("Принятое количество не может быть отрицательным");
      if (m.done_qty > acceptModal.qty) return setAcceptErr(`Принято больше выданного (${acceptModal.qty})`);
    }
    setBusy(true);
    try {
      const res = await fetch("/api/brigades/assignments?action=accept", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_id: acceptModal.id, members }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAcceptErr(body?.error || `Ошибка (${res.status})`);
        return;
      }
      setAcceptModal(null);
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
                {eMode === "shares" && (
                  <label className="grid gap-1 text-[12px] text-muted">
                    <span>Эталонная расценка изделия, ₽ (для расчёта долей)</span>
                    <input
                      className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text tabular-nums"
                      inputMode="decimal"
                      value={eRef}
                      onChange={(e) => setERef(e.target.value)}
                    />
                  </label>
                )}
              </div>

              <div className="rounded-lg bg-bg/60 border border-border px-3 py-2 text-[12px] text-muted">
                {eMode === "shares" ? (
                  <>
                    Укажите долю каждой швеи в процентах (сумма {editorPctSum ? editorPctSum.toFixed(2).replace(/\.?0+$/, "") : "0"}% — не обязательно 100,
                    доли нормализуются автоматически). При выдаче пачки базовая расценка делится пропорционально долям.
                  </>
                ) : (
                  <>
                    Операции задаются в справочнике{" "}
                    <Link href="/app/operations" className="text-accent hover:underline">«Операции по моделям»</Link>{" "}
                    (название + расценка для конкретной модели) и подтягиваются при выдаче пачки. В форме выдачи их можно
                    изменить, а уже в выданной пачке — поменять расценки, добавить или удалить операции только для этой пачки.
                  </>
                )}
              </div>

              <div className="space-y-2">
                {eMembers.map((m, idx) => {
                  const previewRate = m.employee_id ? editorPreview.get(m.employee_id) : undefined;
                  return (
                    <div key={m.key} className="rounded-lg border border-border p-3">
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
                        {previewRate !== undefined && (
                          <span className="text-xs text-muted ml-auto">
                            при расценке {money(num(eRef))} ₽ →{" "}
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
                  <table className="w-full min-w-[420px] text-[13px]">
                    <thead className="bg-bg">
                      <tr>
                        <th className="px-3 py-1.5 text-left font-semibold">Швея</th>
                        {b.mode === "shares" ? (
                          <>
                            <th className="px-3 py-1.5 text-right font-semibold">Доля</th>
                            <th className="px-3 py-1.5 text-right font-semibold">При эталоне</th>
                          </>
                        ) : (
                          <th className="px-3 py-1.5 text-left font-semibold">Как участвует</th>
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
                              <td className="px-3 py-1.5 text-xs text-muted">операции назначаются при выдаче пачки</td>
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
                Операции модели берутся из справочника «Операции по моделям» и при выдаче масштабируются к базовой расценке.
                Внутри выдачи их можно править, а принятое по операциям сразу идёт в оплату швее.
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
              <div className="grid gap-3 md:grid-cols-5 items-end">
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Бригада</span>
                  <select
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text"
                    value={issueBrigadeId}
                    onChange={(e) => setIssueBrigadeId(e.target.value)}
                  >
                    {activeBrigades.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.members.length} чел.)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-[12px] text-muted">
                  <span>Способ расчёта этой выдачи</span>
                  <select
                    className="h-9 rounded-lg border border-border bg-background px-2 text-[13px] text-text"
                    value={issueMode}
                    onChange={(e) => setIssueMode(e.target.value as BrigadeMode)}
                  >
                    <option value="shares">Долями (проценты)</option>
                    <option value="operations">По операциям</option>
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

              {/* Операции модели для выдачи (режим «По операциям») */}
              {issueMode === "operations" && lookup && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="text-[13px] font-semibold">Операции пачки (из справочника модели)</div>
                    {lookup.operations_available === false ? (
                      <span className="text-xs text-danger">
                        Таблица операций моделей не создана — примените миграцию 20251221_brigade_operations.sql
                      </span>
                    ) : (lookup.product_operations ?? []).length === 0 ? (
                      <span className="text-xs text-muted">
                        У модели операции не заданы —{" "}
                        <Link href="/app/operations" className="text-accent hover:underline">заполните справочник</Link> или добавьте вручную
                      </span>
                    ) : (
                      <span className="text-xs text-muted">
                        Сумма по справочнику {money(issueOpsRawSum)} ₽ → при базовой расценке {money(issueRate)} ₽ операции масштабируются пропорционально
                      </span>
                    )}
                  </div>
                  {issueOps.length > 0 && (
                    <div className="border border-border rounded-lg overflow-x-auto">
                      <table className="w-full min-w-[620px] text-[13px]">
                        <thead className="bg-bg">
                          <tr>
                            <th className="px-2 py-1.5 text-left font-semibold">Операция</th>
                            <th className="px-2 py-1.5 text-left font-semibold">Исполнитель</th>
                            <th className="px-2 py-1.5 text-right font-semibold">Расценка (справочная)</th>
                            <th className="px-2 py-1.5 text-right font-semibold">В этой пачке, ₽</th>
                            <th className="px-2 py-1.5"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {issueOps.map((o, i) => {
                            const scaled = issueOpsScaled[i]?.rate ?? 0;
                            return (
                              <tr key={o.key} className="border-t border-border">
                                <td className="px-2 py-1.5">
                                  <input
                                    className="h-8 w-full rounded-lg border border-border bg-background px-2 text-[13px]"
                                    placeholder="Название операции"
                                    value={o.name}
                                    onChange={(e) => updateIssueOp(o.key, { name: e.target.value })}
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  <select
                                    className="h-8 rounded-lg border border-border bg-background px-2 text-[13px] min-w-[160px]"
                                    value={o.employee_id}
                                    onChange={(e) => updateIssueOp(o.key, { employee_id: e.target.value })}
                                  >
                                    <option value="">— не назначен —</option>
                                    {issueBrigade?.members.map((m) => {
                                      const s = sewerById.get(m.employee_id);
                                      return (
                                        <option key={m.employee_id} value={m.employee_id}>
                                          {s ? sewerLabel(s) : m.employee_id}
                                        </option>
                                      );
                                    })}
                                  </select>
                                </td>
                                <td className="px-2 py-1.5">
                                  <input
                                    className="h-8 w-24 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums"
                                    inputMode="decimal"
                                    placeholder="₽"
                                    value={o.rate}
                                    onChange={(e) => updateIssueOp(o.key, { rate: e.target.value })}
                                  />
                                </td>
                                <td className="px-2 py-1.5 text-right tabular-nums font-semibold">{money(scaled)}</td>
                                <td className="px-2 py-1.5 text-right">
                                  <button type="button" className="text-danger text-xs px-1" title="Удалить операцию" onClick={() => removeIssueOp(o.key)}>
                                    ✕
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <button type="button" onClick={addIssueOp} className="text-accent text-xs hover:underline">
                    + операция
                  </button>
                </div>
              )}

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
                              {issueMode === "operations"
                                ? p.operations && p.operations.length > 0
                                  ? p.operations.map((o, i) => (
                                      <span key={i}>
                                        {i > 0 ? " · " : ""}
                                        {o.name} — {money(o.rate)} ₽
                                      </span>
                                    ))
                                  : "—"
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
                  Распределение фиксируется в момент выдачи: если позже поменять состав бригады, доли или справочник операций, уже выданные пачки не изменятся.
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
            const isOps = a.shares_mode === "operations" || a.operations.length > 0;
            return (
              <div key={a.id} className="rounded-xl border border-border bg-card p-4 space-y-3">
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="text-[15px] font-semibold">Пачка {a.bundle_no}</div>
                  {statusBadge(a.status)}
                  <span className="text-[11px] px-2 py-0.5 rounded-full border border-border text-muted">
                    {BRIGADE_MODE_LABEL[a.shares_mode]}
                  </span>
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
                  <div className="ml-auto flex items-center gap-2 flex-wrap">
                    {a.status === "in_work" && (
                      <>
                        {isOps ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openOpsModal(a)}
                            className="h-8 px-3 rounded-lg border border-border text-sm hover:bg-muted/50"
                          >
                            Операции и приёмка
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openAccept(a)}
                            className="h-8 px-3 rounded-lg border border-border text-sm hover:bg-muted/50"
                          >
                            Приёмка
                          </button>
                        )}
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

                {/* Операции пачки (межоперационный учёт) */}
                {isOps && (
                  <div>
                    <div className="text-xs text-muted mb-1">Операции пачки и приёмка (сдано штук по операции)</div>
                    <div className="border border-border rounded-lg overflow-x-auto">
                      <table className="w-full min-w-[560px] text-[13px]">
                        <thead className="bg-bg">
                          <tr>
                            <th className="px-3 py-1.5 text-left font-semibold">Операция</th>
                            <th className="px-3 py-1.5 text-left font-semibold">Исполнитель</th>
                            <th className="px-3 py-1.5 text-right font-semibold">Расценка за шт</th>
                            <th className="px-3 py-1.5 text-right font-semibold">Сдано</th>
                            <th className="px-3 py-1.5 text-right font-semibold">Сумма</th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.operations.map((o: AssignmentOperationView) => {
                            const emp = o.employee_id ? sewerById.get(o.employee_id) : null;
                            return (
                              <tr key={o.id} className="border-t border-border">
                                <td className="px-3 py-1.5">{o.name}</td>
                                <td className="px-3 py-1.5">
                                  {o.employee_id ? (
                                    emp ? (
                                      <Link href={`/app/payroll/${o.employee_id}`} className="text-accent hover:underline">
                                        {sewerLabel(emp)}
                                      </Link>
                                    ) : (
                                      <span className="text-muted">швея не в списке</span>
                                    )
                                  ) : (
                                    <span className="text-muted">не назначен</span>
                                  )}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{money(o.rate)} ₽</td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{o.done_qty} шт</td>
                                <td className="px-3 py-1.5 text-right tabular-nums font-semibold">{money(o.rate * o.done_qty)} ₽</td>
                              </tr>
                            );
                          })}
                          {a.operations.length === 0 && (
                            <tr>
                              <td colSpan={5} className="px-3 py-2 text-muted">Операции не заданы</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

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
                                  <b>{money(ch.amount)} ₽</b>{" "}
                                  <span className="text-xs text-muted">({ch.qty} шт{!isOps && m.done_qty > 0 ? `, принято ${m.done_qty}` : ""})</span>
                                </span>
                              ) : !isOps && m.done_qty > 0 ? (
                                <span className="text-xs text-muted">принято {m.done_qty} шт</span>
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
                const c = Math.trunc(Number(closeQty) || 0);
                const d = Math.trunc(Number(closeDefect) || 0);
                const res = c + d;
                if (res <= 0) return null;
                const sum = closing.members.reduce((s, m) => s + m.rate_per_unit, 0);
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

      {/* Модалка «Операции и приёмка» (режим по операциям) */}
      {opsModal && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-start justify-center p-4 overflow-y-auto" onClick={() => setOpsModal(null)}>
          <div className="bg-card rounded-xl border border-border shadow-card p-4 w-full max-w-3xl space-y-3 my-6" onClick={(e) => e.stopPropagation()}>
            <div className="text-[15px] font-semibold">
              Пачка {opsModal.bundle_no} · бригада «{opsModal.brigade_name}» · операции пачки
            </div>
            <div className="text-sm text-muted">
              Изменения касаются только этой выдачи и не меняют справочник модели. Раньше выданные и другие пачки не изменятся.
              В колонке «Сдано» отмечайте, сколько изделий по операции уже принято у швеи — оплата начисляется по принятому
              количеству, даже если пачка ещё не закрыта. Выдано: <b className="text-text">{opsModal.qty}</b> шт.
            </div>
            <div className="border border-border rounded-lg overflow-x-auto">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead className="bg-bg">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-semibold">Операция</th>
                    <th className="px-2 py-1.5 text-left font-semibold">Исполнитель</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Расценка, ₽</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Сдано, шт</th>
                    <th className="px-2 py-1.5"></th>
                  </tr>
                </thead>
                <tbody>
                  {editOps.map((o) => (
                    <tr key={o.key} className="border-t border-border">
                      <td className="px-2 py-1.5">
                        <input
                          className="h-8 w-full rounded-lg border border-border bg-background px-2 text-[13px]"
                          placeholder="Название операции"
                          value={o.name}
                          onChange={(e) => updateEditOp(o.key, { name: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <select
                          className="h-8 rounded-lg border border-border bg-background px-2 text-[13px] min-w-[160px]"
                          value={o.employee_id}
                          onChange={(e) => updateEditOp(o.key, { employee_id: e.target.value })}
                        >
                          <option value="">— не назначен —</option>
                          {opsModal.members.map((m) => (
                            <option key={m.employee_id} value={m.employee_id}>
                              {sewerLabel(m)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className="h-8 w-24 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums"
                          inputMode="decimal"
                          placeholder="₽"
                          value={o.rate}
                          onChange={(e) => updateEditOp(o.key, { rate: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className="h-8 w-20 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums"
                          inputMode="numeric"
                          value={o.done_qty}
                          onChange={(e) => updateEditOp(o.key, { done_qty: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <button type="button" className="text-danger text-xs px-1" title="Удалить операцию" onClick={() => removeEditOp(o.key)}>
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                  {editOps.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-2 text-muted">Операций нет — добавьте</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <button type="button" onClick={addEditOp} className="text-sm text-accent hover:underline">
                + операция
              </button>
              <span className="text-xs text-muted">
                Начислено по принятому:{" "}
                {[...editOpsScaledPreview.byEmp.entries()].length === 0
                  ? "—"
                  : [...editOpsScaledPreview.byEmp.entries()].map(([id, amt], i) => {
                      const s = sewerById.get(id);
                      return (
                        <span key={id}>
                          {i > 0 ? " · " : ""}
                          {s ? sewerLabel(s) : id}: <b className="text-text">{money(amt)} ₽</b>
                        </span>
                      );
                    })}
              </span>
            </div>
            {opsErr ? <div className="text-sm text-danger">{opsErr}</div> : null}
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                className="h-9 px-4 rounded-lg border border-border text-sm hover:bg-muted/50"
                onClick={() => setOpsModal(null)}
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={submitOps}
                className="h-9 px-4 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50"
              >
                {busy ? "…" : "Сохранить операции"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модалка «Приёмка» (режим долей) */}
      {acceptModal && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onClick={() => setAcceptModal(null)}>
          <div className="bg-card rounded-xl border border-border shadow-card p-4 w-full max-w-md space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="text-[15px] font-semibold">
              Пачка {acceptModal.bundle_no} · приёмка у швей
            </div>
            <div className="text-sm text-muted">
              Отметьте, сколько изделий принято у каждой швеи. Оплата начисляется по принятому количеству
              (или по закрытому, если оно больше), даже если пачка ещё не закрыта. Выдано: <b className="text-text">{acceptModal.qty}</b> шт.
            </div>
            <div className="space-y-2">
              {acceptModal.members.map((m) => {
                const done = Math.trunc(Number(acceptVals[m.employee_id]) || 0);
                return (
                  <div key={m.employee_id} className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13px] flex-1">{sewerLabel(m)}</span>
                    <span className="text-xs text-muted">{money(m.rate_per_unit)} ₽/шт</span>
                    <input
                      className="h-8 w-20 rounded-lg border border-border bg-background px-2 text-[13px] text-right tabular-nums text-text"
                      inputMode="numeric"
                      value={acceptVals[m.employee_id] ?? ""}
                      onChange={(e) => setAcceptVals((v) => ({ ...v, [m.employee_id]: e.target.value }))}
                    />
                    <span className="text-xs text-muted w-20 text-right tabular-nums">
                      ≈ {money(done * m.rate_per_unit)} ₽
                    </span>
                  </div>
                );
              })}
            </div>
            {acceptErr ? <div className="text-sm text-danger">{acceptErr}</div> : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="h-9 px-4 rounded-lg border border-border text-sm hover:bg-muted/50"
                onClick={() => setAcceptModal(null)}
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={submitAccept}
                className="h-9 px-4 rounded-lg bg-primary text-primary-contrast text-sm font-medium disabled:opacity-50"
              >
                {busy ? "…" : "Сохранить приёмку"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
