import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { cx, formatDate, formatDateTime } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, Badge, EmptyState, Field, Modal, PageHeader, Skeleton, Tabs } from '../components/ui';
import { Icon } from '../components/icons';

type Status = 'open' | 'done' | 'not_needed';
interface Item { key: 'id_card' | 'uniform' | 'handover' | 'final_payment'; status: Status; note: string | null; doneBy: string | null; doneAt: string | null; canChange: boolean }
interface Person { employeeId: number; lastDay: string; fullName: string; employeeCode: string; photoUrl: string | null; designation: string | null; place: string | null; store: string | null; left: boolean; items: Item[] }

const LABEL: Record<Item['key'], string> = { id_card: 'ID card returned', uniform: 'Uniform returned', handover: 'Stock and keys handed over', final_payment: 'Final payment made' };

/** Everybody whose resignation was accepted, with what still has to be handed back or paid. */
export default function PeopleLeaving() {
  useDocumentTitle('People Leaving');
  const { toast } = useToast();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('open');
  const [chosen, setChosen] = useState<{ person: Person; item: Item } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setPeople((await api.get<{ people: Person[] }>('/exits')).people); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('mall:updated', (p) => { if (['exit', 'employee-request'].includes((p as { module?: string } | undefined)?.module ?? '')) void load(); });

  const save = async (status: Status) => {
    if (!chosen) return;
    setBusy(true);
    try {
      await api.put(`/exits/${chosen.person.employeeId}/${chosen.item.key}`, { lastDay: chosen.person.lastDay, status, note: note.trim() || null });
      toast('Saved.', 'success');
      setChosen(null);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
      await load();
    }
  };

  const open = people?.filter((p) => p.items.some((i) => i.status === 'open'));
  const shown = tab === 'open' ? open : people?.filter((p) => !open?.includes(p));
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title="People Leaving" description="Starts by itself when a resignation is accepted. Tick each thing when it is handed back or paid." />
      <div className="touch"><Tabs ariaLabel="People leaving" value={tab} onChange={setTab} tabs={[{ value: 'open', label: 'Still open', count: open?.length || undefined }, { value: 'done', label: 'Finished' }]} /></div>
      {error && !people && <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary min-h-11" onClick={() => void load()}>Try again</button></div>}
      {!people && !error && <div className="card p-4"><Skeleton lines={6} /></div>}
      {shown?.length === 0 && <div className="card"><EmptyState title={tab === 'open' ? 'Nobody is leaving' : 'Nothing finished yet'} description={tab === 'open' ? 'When a resignation is accepted, the person appears here.' : 'People appear here when everything is handed back and paid.'} /></div>}
      {shown?.map((p) => (
        <section key={`${p.employeeId}-${p.lastDay}`} className="card">
          <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 px-4 py-3">
            <Avatar name={p.fullName} src={p.photoUrl} size={42} />
            <div className="min-w-0 flex-1 basis-48">
              <h2 className="break-words text-base font-semibold text-ink-900">{p.fullName}</h2>
              <p className="text-sm text-ink-600">{[p.employeeCode, p.designation, p.place, p.store].filter(Boolean).join(' · ')}</p>
            </div>
            <Badge tone={p.left ? 'neutral' : 'warning'}>{p.left ? `Left on ${formatDate(p.lastDay)}` : `Last day ${formatDate(p.lastDay)}`}</Badge>
          </div>
          <ul className="divide-y divide-ink-100">
            {p.items.map((i) => (
              <li key={i.key}>
                <button type="button" disabled={!i.canChange} className="row-tap flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left" onClick={() => { setNote(i.note ?? ''); setChosen({ person: p, item: i }); }}>
                  <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2', i.status === 'open' ? 'border-ink-300' : 'border-emerald-600 bg-emerald-600 text-white')}>{i.status !== 'open' && <Icon name="check" size={16} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-base text-ink-900">{LABEL[i.key]}</span>
                    <span className="block text-sm text-ink-600">
                      {i.status === 'open' ? i.canChange ? 'Not yet' : 'The store manager marks this' : `${i.status === 'not_needed' ? 'Not needed' : 'Done'}, ${i.doneBy ?? ''} ${formatDateTime(i.doneAt)}`}{i.note ? `. ${i.note}` : ''}
                    </span>
                  </span>
                  {i.canChange && <Icon name="chevronRight" size={18} className="shrink-0 text-ink-400" />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {chosen && (
        <Modal open size="sm" onClose={() => setChosen(null)} title={LABEL[chosen.item.key]} description={chosen.person.fullName}>
          <div className="touch space-y-4">
            <Field label="Note (optional)"><input className="input" maxLength={255} placeholder={chosen.item.key === 'final_payment' ? 'Amount or reference' : 'For example: one shirt missing'} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div className="grid gap-2">
              <button type="button" className="btn-primary min-h-12" disabled={busy} onClick={() => void save('done')}>Done</button>
              <button type="button" className="btn-secondary min-h-12" disabled={busy} onClick={() => void save('not_needed')}>Not needed</button>
              {chosen.item.status !== 'open' && <button type="button" className="btn-secondary min-h-12" disabled={busy} onClick={() => void save('open')}>Open again</button>}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
