import React from "react";
import { pdf } from "@react-pdf/renderer";
import { PayrollPdf } from "./payroll-pdf";
import { createClient } from "@/lib/supabase/server";

export async function renderPayrollPdf(
  sewer_id: string,
  from: string,
  to: string
): Promise<{ buffer: Uint8Array; filename: string }> {
  const supabase = await createClient();

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) throw new Error("unauthorized");

  const [{ data: rows, error: eData }, { data: sewer, error: eSewer }] = await Promise.all([
    supabase.rpc("payroll_details", {
      p_from: from,
      p_to: to,
      p_sewer_id: sewer_id,
    }),
    supabase.from("employees").select("code, full_name").eq("id", sewer_id).single(),
  ]);

  if (eData) throw new Error(eData.message);
  if (eSewer) throw new Error(eSewer.message);

  const sewerName = sewer?.full_name ?? "Швея";
  const sewerCode = sewer?.code ?? null;

  const dataRows = (rows ?? []).map((r: any) => ({
    bundle_no: r.bundle_no ?? null,
    item_cut_name: r.item_cut_name ?? "",
    color: r.color ?? null,
    size: r.size ?? null,
    rate: Number(r.rate ?? 0),
    qty_closed: Number(r.qty_closed ?? 0),
    amount: Number(r.amount ?? 0),
  }));

  const total = dataRows.reduce((s: number, r: { amount: number }) => s + r.amount, 0);

  const fromFormatted = from.replace(/-/g, ".");
  const toFormatted = to.replace(/-/g, ".");

  const doc = (
    <PayrollPdf
      sewerCode={sewerCode}
      sewerName={sewerName}
      from={fromFormatted}
      to={toFormatted}
      rows={dataRows}
      total={total}
    />
  );

  const buf = await pdf(doc).toBuffer();
  const buffer =
    buf instanceof Uint8Array
      ? buf
      : buf instanceof ArrayBuffer
        ? new Uint8Array(buf)
        : new Uint8Array(await new Response(buf as unknown as BodyInit).arrayBuffer());

  const safeName = (sewerName || "sewer").replace(/[^\p{L}\p{N}\s-]/gu, "").trim().replace(/\s+/g, "_");
  const codePart = sewerCode ? `_${sewerCode}` : "";
  const filename = `${safeName}${codePart}_${fromFormatted}-${toFormatted}.pdf`;

  return { buffer, filename };
}
