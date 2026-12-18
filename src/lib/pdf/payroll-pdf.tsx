import React from "react";
import { Document, Page, Text, View, StyleSheet } from "@react-pdf/renderer";
import "./fonts";

const s = StyleSheet.create({
  page: { padding: 28, fontSize: 10, fontFamily: "Roboto" },
  h1: { fontSize: 14, fontWeight: 700, marginBottom: 4 },
  period: { fontSize: 10, marginBottom: 12, color: "#333" },
  table: { borderWidth: 1, borderColor: "#000" },
  row: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: "#000" },
  th: { fontWeight: 700 },
  cell: { padding: 6, borderRightWidth: 1, borderRightColor: "#000" },
  cellLast: { padding: 6 },
  right: { textAlign: "right" },
  total: { marginTop: 10, fontSize: 11, fontWeight: 700 },
});

function money(v: number) {
  return v.toFixed(2).replace(".", ",");
}

type Row = {
  bundle_no: string | null;
  item_cut_name: string;
  color: string | null;
  size: string | null;
  rate: number;
  qty_closed: number;
  amount: number;
};

type Props = {
  sewerCode: string | null;
  sewerName: string;
  from: string;
  to: string;
  rows: Row[];
  total: number;
};

export function PayrollPdf({ sewerCode, sewerName, from, to, rows, total }: Props) {
  const title = sewerCode ? `${sewerCode} — ${sewerName}` : sewerName;
  const period = `${from} — ${to}`;

  return (
    <Document>
      <Page size="A4" style={s.page}>
        <Text style={s.h1}>Детализация ЗП</Text>
        <Text style={s.period}>{title}</Text>
        <Text style={s.period}>Период: {period}</Text>

        <View style={s.table}>
          <View style={s.row}>
            <Text style={[s.cell, s.th, { width: 70 }]}>№ пачки</Text>
            <Text style={[s.cell, s.th, { flex: 1 }]}>Артикул / цвет / размер</Text>
            <Text style={[s.cell, s.th, s.right, { width: 65 }]}>Расценка</Text>
            <Text style={[s.cell, s.th, s.right, { width: 55 }]}>Закрыто</Text>
            <Text style={[s.cellLast, s.th, s.right, { width: 75 }]}>Сумма</Text>
          </View>

          {rows.length === 0 ? (
            <View style={s.row}>
              <Text style={[s.cellLast, { flex: 1, padding: 12 }]}>Нет данных за период</Text>
            </View>
          ) : (
            rows.map((r, idx) => (
              <View key={idx} style={s.row}>
                <Text style={[s.cell, { width: 70 }]}>{r.bundle_no ?? "—"}</Text>
                <Text style={[s.cell, { flex: 1 }]}>
                  {r.item_cut_name} / {r.color ?? ""} / {r.size ?? ""}
                </Text>
                <Text style={[s.cell, s.right, { width: 65 }]}>{money(r.rate)}</Text>
                <Text style={[s.cell, s.right, { width: 55 }]}>{r.qty_closed}</Text>
                <Text style={[s.cellLast, s.right, { width: 75 }]}>{money(r.amount)}</Text>
              </View>
            ))
          )}
        </View>

        <Text style={s.total}>Итого: {money(total)}</Text>
      </Page>
    </Document>
  );
}
