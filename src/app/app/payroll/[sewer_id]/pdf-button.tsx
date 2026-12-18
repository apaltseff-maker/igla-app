"use client";

import { useState } from "react";

type Props = {
  sewerId: string;
  from: string;
  to: string;
};

export function PayrollPdfButton({ sewerId, from, to }: Props) {
  const [loading, setLoading] = useState(false);

  async function handleClick() {
    setLoading(true);
    try {
      const url = `/api/payroll/pdf?sewer_id=${encodeURIComponent(sewerId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const res = await fetch(url, { credentials: "include" });
      const ct = res.headers.get("content-type") ?? "";

      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        alert(j?.error ?? `Ошибка ${res.status}`);
        return;
      }
      if (!ct.includes("application/pdf")) {
        const j = await res.json().catch(() => ({}));
        alert(j?.error ?? "Сервер вернул не PDF");
        return;
      }

      const blob = await res.blob();
      const disp = res.headers.get("content-disposition");
      let filename = `payroll_${from}-${to}.pdf`;
      const m = disp?.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i) ?? disp?.match(/filename=["']?([^"';]+)["']?/i);
      if (m?.[1]) filename = decodeURIComponent(m[1].replace(/^["']|["']$/g, ""));

      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: unknown) {
      const err = e as Error;
      alert(err?.message ?? "Не удалось скачать PDF");
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={loading}
      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-border bg-card text-sm hover:bg-muted/50 disabled:opacity-50"
    >
      {loading ? "Загрузка…" : "Печать (PDF)"}
    </button>
  );
}
