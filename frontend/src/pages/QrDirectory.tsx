import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';

const API_BASE = (import.meta.env.VITE_API_BASE ?? '/api').replace(/\/+$/, '');

interface Directory {
  qr: { code: string; entityType: string; label: string; status: string };
  location: { id: number; code: string; name: string; city: string | null; address: string | null };
  floors: { id: number; name: string; code: string; sections: { id: number; name: string; code: string }[] }[];
  title: string;
  scope: { locationId: number; floorId: number | null; sectionId: number | null };
}

/** Public page opened by scanning a BSC store QR code. No login, no employee data. */
export default function QrDirectory() {
  const { code = '' } = useParams();
  const [data, setData] = useState<Directory | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    fetch(`${API_BASE}/qr/public/${encodeURIComponent(code)}`)
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'This QR code could not be opened.');
        return payload as Directory;
      })
      .then((payload) => { if (!cancelled) setData(payload); })
      .catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'This QR code could not be opened.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [code]);

  return (
    <div className="min-h-screen bg-[#f2f5f3]">
      <header className="border-b border-[#dbe3df] bg-[#243d3b] px-4 py-4 text-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold tracking-wide">BSC TEXTILES</p>
            <p className="text-[11px] text-slate-300">Store Directory</p>
          </div>
          {data && <span className="rounded-full bg-white/10 px-3 py-1 text-[11px] font-semibold">{data.location.code}</span>}
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-6">
        {loading && (
          <div className="space-y-3">
            <div className="h-24 animate-pulse rounded-xl bg-white" />
            <div className="h-40 animate-pulse rounded-xl bg-white" />
          </div>
        )}
        {!loading && error && (
          <div className="rounded-xl border border-red-200 bg-white p-6 text-center">
            <h1 className="text-base font-bold text-ink-900">QR code unavailable</h1>
            <p className="mt-2 text-sm text-ink-600">{error}</p>
            <p className="mt-3 text-xs text-ink-400">Ask the store administrator for a current QR code.</p>
          </div>
        )}
        {!loading && data && (
          <>
            <section className="mb-5 rounded-xl border border-[#dbe3df] bg-white p-5 shadow-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5a716e]">{data.location.name} · {data.location.code}</p>
              <h1 className="mt-1 text-xl font-bold text-ink-900">{data.title}</h1>
              {(data.location.address || data.location.city) && (
                <p className="mt-1 text-xs text-ink-500">{[data.location.address, data.location.city].filter(Boolean).join(', ')}</p>
              )}
              <p className="mt-3 text-xs text-ink-500">Approved store structure only. Employee and HR information is not shown here.</p>
            </section>

            {data.floors.length === 0 ? (
              <div className="rounded-xl border border-[#dbe3df] bg-white p-6 text-center text-sm text-ink-500">
                No floors are configured for this directory yet.
              </div>
            ) : (
              <div className="space-y-4">
                {data.floors.map((floor) => (
                  <section key={floor.id} className="overflow-hidden rounded-xl border border-[#dbe3df] bg-white shadow-sm">
                    <div className="flex items-center justify-between border-b border-[#e7ece9] bg-[#f7faf8] px-5 py-3">
                      <h2 className="text-base font-bold text-[#243d3b]">{floor.name}</h2>
                      <span className="rounded-full bg-[#e4eeeb] px-2.5 py-1 text-[11px] font-semibold text-[#315552]">{floor.sections.length} section{floor.sections.length === 1 ? '' : 's'}</span>
                    </div>
                    {floor.sections.length === 0 ? (
                      <p className="px-5 py-4 text-sm text-ink-500">No sections are configured on this floor.</p>
                    ) : (
                      <ul className="divide-y divide-[#eef2f0]">
                        {floor.sections.map((section) => (
                          <li key={section.id} className="flex items-center justify-between px-5 py-3">
                            <span className="text-sm font-medium text-ink-800">{section.name}</span>
                            <span className="font-mono text-[11px] text-ink-400">{section.code}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                ))}
              </div>
            )}
            <p className="mt-6 text-center text-[11px] text-ink-400">BSC Textiles · Dynamic store directory</p>
          </>
        )}
      </main>
    </div>
  );
}
