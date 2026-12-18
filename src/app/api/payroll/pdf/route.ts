export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const sewer_id = searchParams.get("sewer_id");
    const from = searchParams.get("from");
    const to = searchParams.get("to");

    if (!sewer_id || !from || !to) {
      return Response.json(
        { error: "sewer_id, from, to required" },
        { status: 400 }
      );
    }

    const { renderPayrollPdf } = await import("@/lib/pdf/render-payroll-pdf");
    const { buffer } = await renderPayrollPdf(sewer_id, from, to);

    return new Response(buffer as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="payroll.pdf"',
        "Cache-Control": "no-store",
      },
    });
  } catch (e: unknown) {
    const err = e as Error;
    console.error("Payroll PDF error:", err);
    return Response.json(
      { error: err?.message ?? String(e) },
      { status: 500 }
    );
  }
}
