import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Modal, Skeleton } from '../../components/ui';

interface Preview {
  date: string;
  totalToCreate: number;
  stores: {
    locationId: number; locationName: string;
    people: { employeeId: number; name: string; code: string; departments: string[]; taskSets: string[]; warnings: string[]; toCreate: number; already: number }[];
    skipped: { taskSet: string; place: string; tasks: number; reason: string; departmentMissing: boolean }[];
  }[];
}

/** Shows who would get which tasks today and what is left out, and creates them only after confirming. */
export function AssignTodayModal({ locationId, onClose, onDone }: { locationId: number | null; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Preview>(`/tasks/daily/preview?locationId=${locationId ?? 'all'}`).then(setPreview).catch((err) => setError(errorMessage(err)));
  }, [locationId]);

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.post<{ createdTotal: number; employeesCount: number; failed: string[] }>('/tasks/daily/generate-store', { locationId });
      if (res.failed.length > 0) toast(`${res.createdTotal} tasks assigned. Not finished for: ${res.failed.join('; ')}. Please try again.`, 'error');
      else toast(`${res.createdTotal} task(s) assigned.`, 'success');
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="lg" title="Assign today's tasks" description="Check who gets what. Nothing is created until you confirm."
      footer={
        <div className="touch flex w-full flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy || !preview?.totalToCreate} onClick={() => void confirm()}>
            {busy ? 'Assigning…' : preview && preview.totalToCreate === 0 ? 'Nothing to assign' : `Assign ${preview?.totalToCreate ?? ''} tasks`}
          </button>
        </div>
      }>
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {!preview ? !error && <Skeleton lines={8} /> : (
        <div className="space-y-6">
          {preview.stores.map((store) => (
            <section key={store.locationId} className="space-y-3">
              <h4 className="text-sm font-semibold text-ink-900">{store.locationName}</h4>
              {store.people.length === 0 ? <p className="text-sm text-ink-600">Nobody in this store receives daily tasks yet.</p> : (
                <ul className="divide-y divide-ink-100 rounded-md border border-ink-200">
                  {store.people.map((p) => (
                    <li key={p.employeeId} className="flex items-start justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium text-ink-900">{p.name}</p>
                        <p className="break-words text-xs text-ink-600">{[p.departments.join(', '), p.taskSets.join(', ')].filter(Boolean).join(' · ')}</p>
                        {p.warnings.map((w) => <Badge key={w} tone="warning" className="mt-1">{w}</Badge>)}
                      </div>
                      <p className="shrink-0 text-right text-sm text-ink-900">
                        {p.toCreate > 0 ? <strong>{p.toCreate} task{p.toCreate === 1 ? '' : 's'}</strong> : 'Nothing new'}
                        {p.already > 0 && <span className="block text-xs text-ink-600">{p.already} already given</span>}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {store.skipped.length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5">
                  <p className="text-sm font-medium text-amber-900">Skipped, because nobody is set</p>
                  <ul className="mt-1 space-y-1 text-sm text-amber-900">
                    {store.skipped.map((s, i) => <li key={i} className="break-words"><strong className="font-medium">{s.place}</strong>, {s.taskSet} ({s.tasks} tasks): {s.reason}</li>)}
                  </ul>
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}
