import { createClient } from '@/lib/supabase/server';

export default async function Print30x20Page({
  searchParams,
}: {
  searchParams: Promise<{ bundle?: string }>;
}) {
  const { bundle } = await searchParams;
  const bundleNo = String(bundle || '').trim();

  if (!bundleNo) {
    return <div style={{ padding: 16 }}>Missing bundle</div>;
  }

  const supabase = await createClient();

  // Берём актуальные данные из cut_bundles (после редактирования пачки — новая версия)
  const { data: bundleRow } = await supabase
    .from('cut_bundles')
    .select('id, bundle_no, cut_name, color, size, product_id, products(display)')
    .eq('bundle_no', bundleNo)
    .maybeSingle();

  const model = (bundleRow as any)?.products?.display ?? (bundleRow as any)?.cut_name ?? '';
  const color = (bundleRow as any)?.color ?? '';
  const size = (bundleRow as any)?.size ?? '';

  return (
    <html>
      <head>
        <meta charSet="utf-8" />
        <title>Label 30x20</title>
        <style>{`
          @page { size: 30mm 20mm; margin: 0; }
          body { margin: 0; font-family: Arial, sans-serif; }
          .wrap { width: 30mm; height: 20mm; padding: 1mm; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; }
          .l1 { font-size: 12pt; font-weight: 700; line-height: 1.0; white-space: nowrap; }
          .l2wrap { font-size: 7pt; line-height: 1.15; margin-top: 1mm; overflow: hidden; }
          .l2model { font-size: 9pt; font-weight: 600; }
          .l2size { font-size: 14pt; font-weight: 700; }
        `}</style>
      </head>
      <body>
        <div className="wrap">
          <div className="l1">№ {bundleNo}</div>
          <div className="l2wrap">
            {model && <span className="l2model">{model}</span>}
            {(color || size) && (
              <>
                {model && ' '}
                {color}{color && size ? ' / ' : ''}
                <span className="l2size">{size}</span>
              </>
            )}
          </div>
        </div>
        <script
          dangerouslySetInnerHTML={{
            __html: `window.onload = () => window.print();`,
          }}
        />
      </body>
    </html>
  );
}
