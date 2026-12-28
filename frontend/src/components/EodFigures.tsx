import { useState, type ReactNode } from 'react';
import { StatusBadge } from './ui';

/** What the API collects for one department and day (DepartmentEodService.collectData). */
interface Listed { no: string; title: string; status: string; raisedBy: string }
export interface EodFigures {
  stock: { hasRecord: boolean; applies?: boolean } & Record<'openingBalance' | 'inwardQty' | 'cartonsReceived' | 'cartonsOpened' | 'outwardQty' | 'damagedQty' | 'closingStock', number | null> & { piecesOpened?: number | null };
  sop: { hasSubmissions: boolean; total: number; completed: number; completionPercent: number; open: { id: number; title: string; status: string; person: string }[] };
  tasks: { total: number; completed: number; pending: number; overdue: number; items: { id: number; title: string; status: string; due: string | null; people: string | null }[] };
  issues: { items: Listed[] };
  queries: { items: Listed[] };
  /** Finished during the day; reports sent before this was kept have none. */
  work?: { at: string | null; kind: string; title: string; person: string | null }[];
}

export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-ink-900">{title}</h3>
      {children}
    </section>
  );
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label}><dt className="text-xs text-ink-600">{label}</dt><dd className="font-medium tabular-nums text-ink-900">{value}</dd></div>
      ))}
    </dl>
  );
}

export function Lines({ items, empty }: { items: { key: string | number; title: string; note: string; status: string }[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-ink-600">{empty}</p>;
  return (
    <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
      {items.map((i) => (
        <li key={i.key} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]"><span className="text-ink-900">{i.title}</span>{i.note && <span className="block text-xs text-ink-600">{i.note}</span>}</span>
          <StatusBadge status={i.status} className="shrink-0" />
        </li>
      ))}
    </ul>
  );
}

const raised = (items: Listed[]) => items.map((i) => ({ key: i.no, title: i.title, note: i.raisedBy, status: i.status }));

/** What was finished, from the morning on. The same work of several people is one line. */
function WorkDone({ work }: { work: NonNullable<EodFigures['work']> }) {
  const [all, setAll] = useState(false);
  const lines = new Map<string, { at: string | null; kind: string; title: string; people: Set<string> }>();
  for (const w of [...work].sort((a, b) => (a.at ?? '99').localeCompare(b.at ?? '99'))) {
    const key = `${w.kind}|${w.title}`;
    const line = lines.get(key) ?? { at: w.at, kind: w.kind, title: w.title, people: new Set<string>() };
    if (w.person) line.people.add(w.person);
    lines.set(key, line);
  }
  const shown = [...lines.values()].slice(0, all ? undefined : 8);
  return (
    <Block title="Work done today">
      {lines.size === 0 ? <p className="text-sm text-ink-600">Nothing is marked as finished yet.</p> : (
        <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
          {shown.map((l) => (
            <li key={`${l.kind}|${l.title}`} className="flex items-start gap-3 px-3 py-2 text-sm">
              <span className="w-11 shrink-0 font-medium tabular-nums text-ink-900">{l.at ?? '-'}</span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="text-ink-900">{l.title}</span><span className="block text-xs text-ink-600">{l.people.size > 3 ? `${l.people.size} people` : [...l.people].join(', ')}</span></span>
              <span className="shrink-0 text-xs text-ink-600">{l.kind}</span>
            </li>
          ))}
        </ul>
      )}
      {lines.size > shown.length && <button type="button" className="btn-ghost mt-1 min-h-11" onClick={() => setAll(true)}>Show all {lines.size}</button>}
    </Block>
  );
}

/** Stock, SOPs, tasks, issues and queries of one department for one day. */
export function EodWork({ data: { stock, sop, tasks, issues, queries, work } }: { data: EodFigures }) {
  return (
    <>
      {work && <WorkDone work={work} />}
      {(stock.hasRecord || stock.applies !== false) && <Block title="Stock">
        {stock.hasRecord ? (
          <Facts items={[
            ['Opening', stock.openingBalance], ['In', stock.inwardQty], ['Out', stock.outwardQty], ['Closing', stock.closingStock],
            ['Damaged', stock.damagedQty], ['Cartons received', stock.cartonsReceived], stock.piecesOpened == null || (stock.cartonsOpened && !stock.piecesOpened) ? ['Cartons opened', stock.cartonsOpened] : ['Pieces opened', stock.piecesOpened],
          ]} />
        ) : <p className="text-sm text-ink-600">No stock entry for this day.</p>}
      </Block>}
      <Block title={sop.hasSubmissions ? `SOPs: ${sop.completed} of ${sop.total} done (${sop.completionPercent}%)` : 'SOPs'}>
        <Lines empty={sop.hasSubmissions ? 'Nothing left to do.' : 'No SOPs were filled in for this day.'} items={sop.open.map((x) => ({ key: x.id, title: x.title, note: x.person, status: x.status }))} />
      </Block>
      <Block title={tasks.total ? `Tasks: ${tasks.completed} of ${tasks.total} done${tasks.overdue ? `, ${tasks.overdue} late` : ''}` : 'Tasks'}>
        <Lines empty="No tasks for this day." items={tasks.items.map((t) => ({ key: t.id, title: t.title, note: [t.people, t.due && `due ${t.due.split('-').reverse().join('-')}`].filter(Boolean).join(', '), status: t.status }))} />
      </Block>
      <Block title="Issues"><Lines empty="No open issues." items={raised(issues.items)} /></Block>
      <Block title="Queries"><Lines empty="No open queries." items={raised(queries.items)} /></Block>
    </>
  );
}
