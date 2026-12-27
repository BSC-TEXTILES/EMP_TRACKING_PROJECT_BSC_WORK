import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, errorMessage } from '../lib/api';
import { cx } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { isNative, mediaUrl } from '../lib/native';
import { useToast } from '../contexts/ToastContext';
import { useLocationScope } from '../contexts/LocationContext';
import { Avatar, Badge, EmptyState, Field, PageHeader, Skeleton } from '../components/ui';
import { Icon } from '../components/icons';

interface Person { id: number; employeeCode: string; fullName: string; designation: string | null; department: string | null; store: string | null; bloodGroup: string | null; photoUrl: string | null; printed: boolean }

/** Upright card, 54 x 86 mm, nine on an A4 sheet. */
function IdCard({ person: p }: { person: Person }) {
  return (
    <div className="id-card">
      <div className="id-card-head"><img src="/bsc-logo.jpg" alt="" /><span>BSC Textiles</span></div>
      {p.photoUrl ? <img className="id-card-photo" src={mediaUrl(p.photoUrl)} alt="" /> : <div className="id-card-photo id-card-nophoto">Photo</div>}
      <p className={cx('id-card-name', p.fullName.length > 22 && 'id-card-long')}>{p.fullName}</p>
      <p className="id-card-code">{p.employeeCode}</p>
      <p className="id-card-line">{p.designation ?? ''}</p>
      <p className="id-card-line">{p.department ?? ''}</p>
      <p className="id-card-foot">{p.store ?? ''}{p.bloodGroup ? ` · Blood group ${p.bloodGroup}` : ''}</p>
    </div>
  );
}

const SHEET = 9;

export default function IdCards() {
  useDocumentTitle('ID Cards');
  const { toast } = useToast();
  const { selectedLocationId } = useLocationScope();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState('');
  const [store, setStore] = useState('');
  const [department, setDepartment] = useState('');
  const [show, setShow] = useState('');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Set<number>>(new Set());

  const load = () => api.get<{ employees: Person[] }>('/id-cards').then((r) => { setPeople(r.employees); setError(''); }).catch((err) => setError(errorMessage(err)));
  useEffect(() => { void load(); }, [selectedLocationId]);

  const names = (key: 'store' | 'department', list: Person[]) => [...new Set(list.map((p) => p[key]).filter((v): v is string => Boolean(v)))].sort();
  const inStore = useMemo(() => (people ?? []).filter((p) => !store || p.store === store), [people, store]);
  const q = search.trim().toLowerCase();
  const shown = inStore.filter((p) => (!department || p.department === department) && (show !== 'new' || !p.printed) && (show !== 'nophoto' || !p.photoUrl)
    && (!q || p.fullName.toLowerCase().includes(q) || p.employeeCode.toLowerCase().includes(q)));
  const cards = (people ?? []).filter((p) => chosen.has(p.id));
  const all = shown.length > 0 && shown.every((p) => chosen.has(p.id));
  const toggle = (ids: number[], on: boolean) => setChosen((c) => { const next = new Set(c); for (const id of ids) if (on) next.add(id); else next.delete(id); return next; });

  const print = async () => {
    // Pictures that are still loading would leave empty frames on the paper.
    await Promise.all([...document.querySelectorAll<HTMLImageElement>('#print-root img')].map((img) => img.decode().catch(() => undefined)));
    window.print();
    try {
      await api.post('/id-cards/printed', { employeeIds: cards.map((c) => c.id) });
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader title="ID Cards" description="Choose a department, tick the people and print. The photo is the one the department heads took." />
      <div className="card touch grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Store"><select className="input" value={store} onChange={(e) => { setStore(e.target.value); setDepartment(''); }}><option value="">All stores</option>{names('store', people ?? []).map((n) => <option key={n}>{n}</option>)}</select></Field>
        <Field label="Department"><select className="input" value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All departments</option>{names('department', inStore).map((n) => <option key={n}>{n}</option>)}</select></Field>
        <Field label="Show"><select className="input" value={show} onChange={(e) => setShow(e.target.value)}><option value="">Everybody</option><option value="new">Not printed yet</option><option value="nophoto">Photo missing</option></select></Field>
        <Field label="Find"><input type="search" className="input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
      </div>
      {error && <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>}
      {!people && !error && <div className="card p-4"><Skeleton lines={8} /></div>}
      {people && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
          <div className="card">
            {shown.length === 0 ? <EmptyState title="Nobody found" description="Change the filters or the search." /> : (
              <>
                <label className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-ink-200 px-4 text-sm font-medium text-ink-900">
                  <input type="checkbox" className="h-5 w-5" checked={all} onChange={(e) => toggle(shown.map((p) => p.id), e.target.checked)} /> Choose all {shown.length}
                </label>
                <ul className="divide-y divide-ink-100">
                  {shown.map((p) => (
                    <li key={p.id}>
                      <label className="row-tap flex min-h-14 cursor-pointer items-center gap-3 px-4 py-2">
                        <input type="checkbox" className="h-5 w-5 shrink-0" checked={chosen.has(p.id)} onChange={(e) => toggle([p.id], e.target.checked)} />
                        <Avatar name={p.fullName} src={p.photoUrl} size={38} />
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink-900">{p.fullName}</span><span className="block truncate text-xs text-ink-600">{[p.employeeCode, p.designation, p.department].filter(Boolean).join(' · ')}</span></span>
                        {!p.photoUrl ? <Badge tone="danger">No photo</Badge> : p.printed ? <Badge tone="neutral">Printed</Badge> : null}
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          <div className="card sticky bottom-0 z-10 space-y-3 p-4 lg:bottom-auto lg:top-20">
            {cards[0] && <div className="hidden justify-center lg:flex"><IdCard person={cards[0]} /></div>}
            <button type="button" className="btn-primary min-h-12 w-full" disabled={cards.length === 0 || isNative} onClick={() => void print()}><Icon name="printer" size={18} /> Print {cards.length || ''} {cards.length === 1 ? 'card' : 'cards'}</button>
            <p className="text-xs text-ink-600">{isNative ? 'Open this page on a computer to print.' : `${Math.ceil(cards.length / SHEET)} A4 ${cards.length > 0 && cards.length <= SHEET ? 'sheet' : 'sheets'}, nine cards on each. Print at 100% size.`}</p>
          </div>
        </div>
      )}
      {cards.length > 0 && createPortal(
        <div id="print-root">
          {Array.from({ length: Math.ceil(cards.length / SHEET) }, (_, i) => <div key={i} className="id-sheet">{cards.slice(i * SHEET, (i + 1) * SHEET).map((p) => <IdCard key={p.id} person={p} />)}</div>)}
        </div>, document.body)}
    </div>
  );
}
