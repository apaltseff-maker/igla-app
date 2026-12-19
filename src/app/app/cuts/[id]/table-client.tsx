'use client';

import { useMemo, useState, useRef, useEffect } from 'react';

function n(v: any) {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

function statusForRow(row: any) {
  const qtyTotal = n(row.bundle_qty_total ?? row.qty);
  const assigned = n(row.assigned_qty);
  const packed = n(row.packed_qty);
  const defect = n(row.defect_qty ?? row.waste_qty);
  const closed = packed + defect;

  if (qtyTotal <= 0) return '—';
  if (assigned <= 0) return 'Не выдан швее';
  if (closed < assigned) return 'В работе';
  if (closed >= assigned && assigned >= qtyTotal) return 'Готово';
  return 'В работе';
}

async function postJson(url: string, body: any) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Ошибка');
  return data;
}

export default function ClientImpl({
  cutId,
  products,
  initialProductId,
  initialColor,
  initialItems,
  highlightBundleNo,
}: {
  cutId: string;
  products: { id: string; display: string }[];
  initialProductId: string;
  initialColor: string;
  initialItems: any[];
  highlightBundleNo?: string;
}) {
  const [items, setItems] = useState<any[]>(initialItems);

  // форма добавления позиции
  const [addProductId, setAddProductId] = useState(initialProductId || '');
  const [addColor, setAddColor] = useState(initialColor || '');
  const [addSize, setAddSize] = useState('');
  const [addQty, setAddQty] = useState('');

  const [busy, setBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Режим редактирования строки: ключ строки и черновик полей
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<{
    product_id: string;
    product_display: string;
    color: string;
    size: string;
    qty: number;
    waste_qty: number;
  } | null>(null);
  const [editProductQuery, setEditProductQuery] = useState('');
  const [editShowDropdown, setEditShowDropdown] = useState(false);
  const editDropdownRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => items, [items]);

  // Если пришли из журнала упаковки с номером пачки — прокрутить к её строке
  useEffect(() => {
    if (!highlightBundleNo) return;
    const el = document.getElementById('bundle-highlight');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredEditProducts = useMemo(() => {
    const q = editProductQuery.trim().toLowerCase();
    if (q.length < 1) return [];
    return products.filter(p => p.display.toLowerCase().includes(q)).slice(0, 15);
  }, [products, editProductQuery]);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (editDropdownRef.current && !editDropdownRef.current.contains(e.target as Node)) {
        setEditShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  async function createProductAndReturnId(display: string): Promise<string> {
    const data = await postJson('/api/products/create', { display, kind: display || 'другое' });
    return data.id;
  }

  async function createItem() {
    setAddError(null);
    let productId = addProductId;
    const nameToUse = (selectedProduct?.display ?? productQuery).trim();
    if (!productId && nameToUse) {
      setAddError(null);
      setBusy(true);
      try {
        productId = await createProductAndReturnId(nameToUse);
        setAddProductId(productId);
        setProductQuery('');
      } catch (e: any) {
        setAddError(e.message || 'Не удалось создать модель');
        setBusy(false);
        return;
      } finally {
        setBusy(false);
      }
    }
    if (!productId) {
      setAddError('Введи или выбери модель (можно новое название — сохранится в справочник).');
      return;
    }
    const qty = Number(addQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setAddError('Введи количество (раскроили шт) больше 0.');
      return;
    }

    setBusy(true);
    try {
      await postJson('/api/cut-items/create', {
        cut_id: cutId,
        product_id: productId,
        color: addColor,
        size: addSize,
        qty,
      });

      location.href = `/app/cuts/${cutId}?product_id=${encodeURIComponent(productId)}&color=${encodeURIComponent(addColor)}`;
    } catch (e: any) {
      setAddError(e.message || 'Ошибка при создании позиции');
    } finally {
      setBusy(false);
    }
  }

  async function inlineUpdate(itemId: string, patch: Record<string, any>) {
    setBusy(true);
    try {
      await postJson('/api/cut-items/update', { id: itemId, patch });
      // простой способ: обновить страницу, чтобы подтянулись пересчёты qty_total/статусы
      location.reload();
    } catch (e: any) {
      alert(e.message || 'Ошибка');
      location.reload();
    } finally {
      setBusy(false);
    }
  }

  async function deleteRow(itemId: string) {
    if (!confirm('Удалить позицию и её пачку?')) return;
    setBusy(true);
    try {
      await postJson('/api/cut-items/delete', { id: itemId });
      location.reload();
    } catch (e: any) {
      alert(e.message || 'Ошибка');
      location.reload();
    } finally {
      setBusy(false);
    }
  }

  async function deleteBundle(bundleId: string) {
    if (!confirm('Удалить пачку полностью?')) return;
    setBusy(true);
    try {
      await postJson('/api/cut-bundles/delete', { id: bundleId });
      location.reload();
    } catch (e: any) {
      alert(e.message || 'Ошибка');
      location.reload();
    } finally {
      setBusy(false);
    }
  }

  function startEditRow(r: any, rowKey: string) {
    const model = r.product_display || r.product_name || '';
    const qty = n(r.qty);
    const waste = n(r.waste_qty);
    setEditingRowKey(rowKey);
    setEditingDraft({
      product_id: r.product_id || '',
      product_display: model,
      color: r.color ?? '',
      size: r.size ?? '',
      qty,
      waste_qty: waste,
    });
    setEditProductQuery('');
    setEditShowDropdown(false);
  }

  async function saveEditRow(rowKey: string) {
    if (!editingDraft) return;
    const isBundleOnly = rowKey.startsWith('bundle-');
    setBusy(true);
    try {
      if (isBundleOnly) {
        const bundleId = rowKey.replace(/^bundle-/, '');
        const patch: Record<string, any> = {
          color: editingDraft.color,
          size: editingDraft.size,
          qty_total: editingDraft.qty,
        };
        if (editingDraft.product_id) patch.product_id = editingDraft.product_id;
        await postJson('/api/cut-bundles/update', { id: bundleId, patch });
      } else {
        const patch: Record<string, any> = {
          color: editingDraft.color,
          size: editingDraft.size,
          qty: editingDraft.qty,
          waste_qty: editingDraft.waste_qty,
        };
        if (editingDraft.product_id) patch.product_id = editingDraft.product_id;
        await postJson('/api/cut-items/update', { id: rowKey, patch });
      }
      setEditingRowKey(null);
      setEditingDraft(null);
      location.reload();
    } catch (e: any) {
      alert(e.message || 'Ошибка');
    } finally {
      setBusy(false);
    }
  }

  async function createProductAndSelect(display: string) {
    if (!editingDraft) return;
    setBusy(true);
    try {
      const data = await postJson('/api/products/create', { display, kind: 'платье' });
      setEditingDraft(d => d ? { ...d, product_id: data.id, product_display: display } : null);
      setEditProductQuery('');
      setEditShowDropdown(false);
    } catch (e: any) {
      alert(e.message || 'Ошибка');
    } finally {
      setBusy(false);
    }
  }

  // Автокомплит модели
  const [productQuery, setProductQuery] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const selectedProduct = products.find(p => p.id === addProductId);
  
  const filteredProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    if (q.length < 1) return [];
    const byStart = products.filter(p => p.display.toLowerCase().startsWith(q));
    const byInclude = products.filter(p => !p.display.toLowerCase().startsWith(q) && p.display.toLowerCase().includes(q));
    return [...byStart, ...byInclude].slice(0, 15);
  }, [products, productQuery]);

  // Закрыть dropdown при клике снаружи
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <section className="space-y-4">
      <div className="border rounded-lg p-4 space-y-4 max-w-4xl">
        <div className="font-medium">Добавить позицию (пачка создастся сразу)</div>

        {/* Модель с автокомплитом */}
        <div className="relative" ref={dropdownRef}>
          <label className="block text-sm mb-1">Модель</label>
          <input
            className="border rounded px-3 py-2 w-full"
            placeholder="Начни вводить название..."
            value={selectedProduct ? selectedProduct.display : productQuery}
            onChange={(e) => {
              setProductQuery(e.target.value);
              setAddProductId('');
              setShowDropdown(true);
            }}
            onFocus={() => setShowDropdown(true)}
          />
          {showDropdown && filteredProducts.length > 0 && (
            <div className="absolute z-20 mt-1 w-full bg-white border rounded shadow-lg max-h-60 overflow-auto">
              {filteredProducts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="w-full text-left px-3 py-2 hover:bg-gray-100"
                  onClick={() => {
                    setAddProductId(p.id);
                    setProductQuery('');
                    setShowDropdown(false);
                  }}
                >
                  {p.display}
                </button>
              ))}
            </div>
          )}
          {showDropdown && productQuery.length >= 1 && filteredProducts.length === 0 && (
            <div className="absolute z-20 mt-1 w-full bg-white border rounded shadow px-3 py-2 text-sm text-gray-500">
              Нет в списке — нажми «Добавить»: создастся новая модель «{productQuery}» и позиция.
            </div>
          )}
          <p className="text-xs text-gray-500 mt-1">Список появится после ввода первой буквы.</p>
        </div>

        {/* Цвет, Размер, Кол-во, Кнопка — в ряд */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-sm mb-1">Цвет</label>
            <input 
              className="border rounded px-3 py-2 w-full" 
              value={addColor} 
              onChange={(e) => setAddColor(e.target.value)} 
            />
          </div>

          <div>
            <label className="block text-sm mb-1">Размер</label>
            <input 
              className="border rounded px-3 py-2 w-full" 
              value={addSize} 
              onChange={(e) => setAddSize(e.target.value)} 
            />
          </div>

          <div>
            <label className="block text-sm mb-1">Раскроили (шт)</label>
            <input 
              className="border rounded px-3 py-2 w-full" 
              value={addQty} 
              onChange={(e) => setAddQty(e.target.value)} 
              inputMode="numeric" 
            />
          </div>

          <div>
            <button
              type="button"
              className="rounded bg-black text-white py-2 px-4 w-full disabled:opacity-60"
              disabled={busy}
              onClick={createItem}
            >
              {busy ? '…' : 'Добавить'}
            </button>
          </div>
        </div>
        {addError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {addError}
          </div>
        )}
      </div>

      <div className="overflow-auto border rounded-lg">
        <table className="min-w-[1100px] w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="text-left p-2">Модель</th>
              <th className="text-left p-2">Цвет</th>
              <th className="text-left p-2">Размер</th>
              <th className="text-left p-2">Раскроили</th>
              <th className="text-left p-2">Брак ткани</th>
              <th className="text-left p-2">В пачке</th>
              <th className="text-left p-2">№ пачки</th>
              <th className="text-left p-2">Печать</th>
              <th className="text-left p-2">Статус</th>
              <th className="text-left p-2 w-32 sticky right-0 bg-gray-50 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.05)]">Действия</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r: any) => {
              const itemId = r.id || r.cut_item_id;
              const isBundleOnly = itemId == null && r.bundle_id;
              const rowKey = isBundleOnly ? `bundle-${r.bundle_id}` : String(itemId);
              const model = r.product_display || r.product_name || '';
              const qty = n(r.qty);
              const waste = n(r.waste_qty);
              const inBundle = Math.max(0, qty - waste);
              const status = statusForRow(r);
              const isEditing = editingRowKey === rowKey && editingDraft;
              const isHighlighted =
                !!highlightBundleNo && String(r.bundle_no ?? '') === highlightBundleNo;

              return (
                <tr
                  key={rowKey}
                  id={isHighlighted ? 'bundle-highlight' : undefined}
                  className={`border-t align-top hover:bg-gray-50 ${isEditing ? 'bg-amber-50/50' : ''} ${
                    isHighlighted ? 'bg-amber-100 ring-2 ring-amber-400 ring-inset' : ''
                  }`}
                >
                  {/* Модель */}
                  {isEditing && editingDraft ? (
                    <td className="p-2" onClick={e => e.stopPropagation()}>
                      <div className="relative min-w-[140px]" ref={editDropdownRef}>
                        <input
                          className="border rounded px-2 py-1 w-full text-sm"
                          value={editProductQuery || editingDraft.product_display}
                          onChange={(e) => {
                            setEditProductQuery(e.target.value);
                            setEditShowDropdown(true);
                          }}
                          onFocus={() => setEditShowDropdown(true)}
                          placeholder="Модель"
                        />
                        {editShowDropdown && (
                          <div className="absolute z-20 mt-0.5 left-0 right-0 bg-white border rounded shadow-lg max-h-48 overflow-auto">
                            {filteredEditProducts.map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                className="w-full text-left px-2 py-1.5 text-sm hover:bg-gray-100"
                                onClick={() => {
                                  setEditingDraft(d => d ? { ...d, product_id: p.id, product_display: p.display } : null);
                                  setEditProductQuery('');
                                  setEditShowDropdown(false);
                                }}
                              >
                                {p.display}
                              </button>
                            ))}
                            {editProductQuery.trim() && (
                              <button
                                type="button"
                                className="w-full text-left px-2 py-1.5 text-sm text-blue-600 hover:bg-blue-50 border-t"
                                onClick={() => createProductAndSelect(editProductQuery.trim())}
                              >
                                ➕ Создать «{editProductQuery.trim()}»
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                  ) : (
                    <td className="p-2">{model}</td>
                  )}

                  {/* Цвет */}
                  {isEditing && editingDraft ? (
                    <td className="p-2" onClick={e => e.stopPropagation()}>
                      <input
                        className="border rounded px-2 py-1 w-full text-sm"
                        value={editingDraft.color}
                        onChange={e => setEditingDraft(d => d ? { ...d, color: e.target.value } : null)}
                      />
                    </td>
                  ) : (
                    <td className="p-2">{r.color ?? ''}</td>
                  )}

                  {/* Размер */}
                  {isEditing && editingDraft ? (
                    <td className="p-2" onClick={e => e.stopPropagation()}>
                      <input
                        className="border rounded px-2 py-1 w-full text-sm"
                        value={editingDraft.size}
                        onChange={e => setEditingDraft(d => d ? { ...d, size: e.target.value } : null)}
                      />
                    </td>
                  ) : (
                    <td className="p-2">{r.size ?? ''}</td>
                  )}

                  {/* Раскроили — в режиме редактирования всегда поле ввода */}
                  {isEditing && editingDraft ? (
                    <td className="p-2" onClick={e => e.stopPropagation()}>
                      <input
                        className="border rounded px-2 py-1 w-16 text-sm"
                        type="number"
                        min={1}
                        value={editingDraft.qty}
                        onChange={e => setEditingDraft(d => d ? { ...d, qty: Number(e.target.value) || 0 } : null)}
                      />
                    </td>
                  ) : isBundleOnly ? (
                    <td className="p-2">{qty}</td>
                  ) : (
                    <EditableNumber value={qty} onCommit={(v) => inlineUpdate(itemId, { qty: v })} />
                  )}

                  {/* Брак ткани — в режиме редактирования всегда поле ввода (для «только пачка» не сохраняется в БД) */}
                  {isEditing && editingDraft ? (
                    <td className="p-2" onClick={e => e.stopPropagation()}>
                      <input
                        className="border rounded px-2 py-1 w-16 text-sm"
                        type="number"
                        min={0}
                        value={editingDraft.waste_qty}
                        onChange={e => setEditingDraft(d => d ? { ...d, waste_qty: Number(e.target.value) || 0 } : null)}
                      />
                    </td>
                  ) : isBundleOnly ? (
                    <td className="p-2">{waste}</td>
                  ) : (
                    <EditableNumber value={waste} onCommit={(v) => inlineUpdate(itemId, { waste_qty: v })} />
                  )}

                  <td className="p-2 font-medium">{isEditing && editingDraft ? Math.max(0, editingDraft.qty - editingDraft.waste_qty) : inBundle}</td>
                  <td className="p-2 font-semibold text-gray-700 select-none">
                    {r.bundle_no ?? ''}
                  </td>
                  <td className="p-2">
                    {r.bundle_no ? (
                      <a className="underline" href={`/print/30x20?bundle=${encodeURIComponent(r.bundle_no)}`} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>
                        Печать
                      </a>
                    ) : ''}
                  </td>
                  <td className="p-2">{status}</td>
                  <td className="p-2 whitespace-nowrap sticky right-0 bg-white border-l border-gray-100 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.05)]" onClick={e => e.stopPropagation()}>
                    {r.bundle_id && (
                      <>
                        {isEditing ? (
                          <button
                            type="button"
                            className="text-sm text-green-700 font-medium px-2"
                            onClick={() => saveEditRow(rowKey)}
                            disabled={busy}
                          >
                            Готово
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="text-sm underline px-1"
                            onClick={(e) => { e.stopPropagation(); startEditRow(r, rowKey); }}
                          >
                            Редактировать
                          </button>
                        )}
                        {isBundleOnly ? (
                          <button
                            type="button"
                            className="text-red-600 font-bold px-2"
                            onClick={() => deleteBundle(r.bundle_id)}
                            title="Удалить пачку"
                          >
                            ×
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="text-red-600 font-bold px-2"
                            onClick={() => deleteRow(itemId)}
                            title="Удалить"
                          >
                            ×
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}

            {rows.length === 0 && (
              <tr>
                <td className="p-2 text-gray-500" colSpan={10}>
                  Пока нет позиций
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-gray-500">
        Редактировать — открыть строку для правки модели (из справочника или создать новую), цвета, размера, раскроили, брака. Готово — применить изменения. Числа можно также менять кликом. Удаление: × (с подтверждением).
      </p>
    </section>
  );
}

function EditableNumber({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (v: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));

  function commit() {
    const v = Number(draft);
    if (!Number.isFinite(v) || v < 0) {
      setDraft(String(value));
      setEditing(false);
      return;
    }
    setEditing(false);
    if (v !== value) onCommit(v);
  }

  return (
    <td className="p-2">
      {!editing ? (
        <button
          type="button"
          className="underline decoration-dotted"
          onClick={(e) => {
            e.stopPropagation();
            setDraft(String(value));
            setEditing(true);
          }}
        >
          {value}
        </button>
      ) : (
        <input
          className="border rounded px-2 py-1 w-20"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') {
              setDraft(String(value));
              setEditing(false);
            }
          }}
          autoFocus
          inputMode="numeric"
        />
      )}
    </td>
  );
}
