'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function ExcelUploadClient() {
  const router = useRouter();
  const [showModal, setShowModal] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const downloadTemplate = () => {
    window.open('/api/products/template', '_blank');
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      if (!selectedFile.name.endsWith('.xlsx') && !selectedFile.name.endsWith('.xls')) {
        setError('Файл должен быть в формате Excel (.xlsx или .xls)');
        return;
      }
      setFile(selectedFile);
      setError(null);
    }
  };

  const handleUpload = async () => {
    if (!file) {
      setError('Выберите файл');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch('/api/products/upload', {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || 'Ошибка загрузки');
        if (data.details && Array.isArray(data.details)) {
          setError(data.error + '\n' + data.details.join('\n'));
        }
        return;
      }

      setSuccess(`Успешно загружено: ${data.imported} моделей`);
      if (data.errors && data.errors.length > 0) {
        setError('Частичная загрузка. Ошибки:\n' + data.errors.join('\n'));
      }

      // Обновляем страницу через 2 секунды
      setTimeout(() => {
        router.refresh();
        setShowModal(false);
        setFile(null);
      }, 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Неизвестная ошибка');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setShowModal(true)}
        className="h-9 px-3 rounded-lg border border-border bg-card text-[13px] hover:bg-bg"
      >
        Загрузить через Excel
      </button>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-card space-y-4">
            <h2 className="text-lg font-semibold">Загрузка моделей из Excel</h2>

            <div className="space-y-2">
              <div>
                <a
                  href="/api/products/template"
                  download
                  className="text-accent underline text-[13px]"
                  onClick={downloadTemplate}
                >
                  Скачать шаблон Excel
                </a>
              </div>

              <label className="block">
                <span className="text-[13px] text-muted mb-1 block">Выберите файл Excel:</span>
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={handleFileChange}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-[13px]"
                />
              </label>

              {file && (
                <div className="text-[13px] text-muted">
                  Выбран файл: {file.name}
                </div>
              )}

              {error && (
                <div className="text-[13px] text-danger bg-danger/10 p-3 rounded-lg border border-danger/30 whitespace-pre-line">
                  {error}
                </div>
              )}

              {success && (
                <div className="text-[13px] text-emerald-700 bg-emerald-50 p-3 rounded-lg border border-emerald-200">
                  {success}
                </div>
              )}
            </div>

            <div className="flex gap-2 justify-end">
              <button
                onClick={() => {
                  setShowModal(false);
                  setFile(null);
                  setError(null);
                  setSuccess(null);
                }}
                className="h-9 px-4 rounded-lg border border-border text-[13px] hover:bg-bg disabled:opacity-50"
                disabled={loading}
              >
                Отмена
              </button>
              <button
                onClick={handleUpload}
                disabled={loading || !file}
                className="h-9 px-4 rounded-lg bg-primary text-primary-contrast text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
              >
                {loading ? 'Загрузка...' : 'Загрузить'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
