import { useCallback, useEffect, useState } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Card, ConfirmDialog, EmptyState, Skeleton } from '../../components/ui';

type Kind = 'wrong' | 'misdated';
interface Group { total: number; people: { employeeId: number; name: string; code: string; designation: string | null; storeName: string | null; count: number; firstDate: string; lastDate: string }[] }

const TEXT: Record<Kind, { title: string; about: string; none: string }> = {
  wrong: {
    title: 'Given to the wrong person',
    about: 'Daily tasks that "Who does what" would not give to this person, and that nobody has touched.',
    none: 'No wrongly given tasks found',
  },
  misdated: {
    title: "Right person, day before's date",
    about: "Daily tasks for the right person that were created with the day before's date, so they were overdue at once. Nobody has touched them.",
    none: 'No tasks with a wrong date found',
  },
};

/** Administrators only. Looks for wrong daily tasks and archives them after confirming; nothing runs by itself. */
export function CleanupTab() {
  const { toast } = useToast();
  const [found, setFound] = useState<Record<Kind, Group> | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      setFound(await api.get<Record<Kind, Group>>('/store-tasks/cleanup'));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const archive = async () => {
    if (!confirming || !found) return;
    setBusy(true);
    try {
      const res = await api.post<{ archived: number; skipped: number }>('/store-tasks/cleanup/archive', { kind: confirming, expected: found[confirming].total });
      toast(`${res.archived} task(s) archived.${res.skipped ? ` ${res.skipped} left alone because someone had started them.` : ''}`, 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setConfirming(null);
      setBusy(false);
      await load();
    }
  };
  const download = (kind: Kind) => downloadFile(`/store-tasks/cleanup/export?kind=${kind}`, `${kind === 'wrong' ? 'wrong-tasks' : 'tasks-with-wrong-date'}.csv`).catch((err) => toast(errorMessage(err), 'error'));

  if (error) return <Card className="card-pad flex flex-wrap items-center justify-between gap-3 text-sm text-red-700"><span role="alert">{error}</span><button type="button" className="btn-secondary" onClick={() => void load()}>Try again</button></Card>;
  if (!found) return <Card className="card-pad"><p className="mb-3 text-sm text-ink-600">Looking through the daily tasks…</p><Skeleton lines={6} /></Card>;

  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-700">Tasks someone has started, commented on or added a photo to are never listed, and neither are tasks assigned by hand. Archived tasks leave everyone's lists, scores and reports, but stay in the history.</p>
      {(['wrong', 'misdated'] as const).map((kind) => (
        <Card key={kind}>
          <div className="touch flex flex-wrap items-start justify-between gap-3 border-b border-ink-100 p-4">
            <div className="min-w-0 max-w-2xl">
              <h2 className="text-base font-semibold text-ink-900">{TEXT[kind].title}: {found[kind].total}</h2>
              <p className="text-sm text-ink-600">{TEXT[kind].about}</p>
            </div>
            {found[kind].total > 0 && (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-secondary" onClick={() => void download(kind)}>Download list</button>
                <button type="button" className="btn-primary" onClick={() => setConfirming(kind)}>Archive {found[kind].total}</button>
              </div>
            )}
          </div>
          {found[kind].total === 0 ? <EmptyState compact title={TEXT[kind].none} /> : (
            <ul className="max-h-[28rem] divide-y divide-ink-100 overflow-y-auto">
              {found[kind].people.map((p) => (
                <li key={p.employeeId} className="flex items-start justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium text-ink-900">{p.name}</p>
                    <p className="break-words text-xs text-ink-600">{[p.code, p.designation ?? 'No designation', p.storeName].filter(Boolean).join(' · ')}</p>
                  </div>
                  <p className="shrink-0 text-right text-sm font-semibold text-ink-900">{p.count}
                    <span className="block text-xs font-normal text-ink-600">{formatDate(p.firstDate)}{p.lastDate !== p.firstDate ? ` to ${formatDate(p.lastDate)}` : ''}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
      <ConfirmDialog open={confirming !== null} title={`Archive ${confirming ? found[confirming].total : ''} tasks?`}
        description={`${confirming ? `${found[confirming].total} task(s) of ${found[confirming].people.length} person(s)` : ''} will leave everyone's lists, scores and reports. Nothing is deleted. Download the list first if you want to keep a copy.`}
        confirmLabel="Archive tasks" busy={busy} onConfirm={() => void archive()} onClose={() => setConfirming(null)} />
    </div>
  );
}
