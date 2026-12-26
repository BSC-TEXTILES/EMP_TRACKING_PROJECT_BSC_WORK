import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Pagination, Skeleton, StatCard, Tabs } from '../../components/ui';
import { ImportTab } from './ImportTab';
import { RecordEditorModal } from './RecordEditorModal';
import { RecordProfileModal } from './RecordProfileModal';
import {
  COMPLETENESS_FIELDS, EMPTY_FILTERS, FIELDS, LABEL, SENSITIVE_FIELDS, toQuery, valueOf,
  type EmployeeRecord, type FieldKey, type Filters, type Group, type Options, type Summary,
} from './types';

/**
 * Employee Records: all employee fields, a dashboard, Unfilled Data (records
 * with missing details), Excel/CSV import and export. Location limits are applied
 * by the server, so every list, count and export shows only permitted employees.
 */

type TabKey = 'dashboard' | 'records' | 'unfilled' | 'import';
const TABS: TabKey[] = ['dashboard', 'records', 'unfilled', 'import'];
const SORT_KEY: Partial<Record<FieldKey, string>> = {
  employeeCode: 'employeeCode', fullName: 'fullName', phone: 'phone', bloodGroup: 'bloodGroup', section: 'section', location: 'location',
  division: 'division', designation: 'designation', floor: 'floor', department: 'department', shift: 'shift',
  joiningDate: 'joiningDate', gender: 'gender', dateOfBirth: 'dateOfBirth', email: 'email', employmentStatus: 'employmentStatus',
};

export default function EmployeeRecords() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab') as TabKey | null;
  const tab: TabKey = tabParam && TABS.includes(tabParam) ? tabParam : 'dashboard';
  const setTab = (t: TabKey) => setParams((p) => { const n = new URLSearchParams(p); if (t === 'dashboard') n.delete('tab'); else n.set('tab', t); return n; }, { replace: true });

  const [options, setOptions] = useState<Options | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadError, setLoadError] = useState('');
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ by: string; dir: 'asc' | 'desc' }>({ by: 'employeeCode', dir: 'asc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [items, setItems] = useState<EmployeeRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [profileId, setProfileId] = useState<number | null>(null);
  const [editor, setEditor] = useState<{ mode: 'add' | 'edit' | 'complete'; record: EmployeeRecord | null } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [unfilledCount, setUnfilledCount] = useState<number | null>(null);

  const listTab = tab === 'records' || tab === 'unfilled';
  const effective = useMemo<Filters>(() => ({ ...filters, search, completeness: tab === 'unfilled' ? 'incomplete' : filters.completeness }), [filters, search, tab]);

  const loadOptions = useCallback(async () => {
    try {
      setOptions(await api.get<Options>('/employee-master/options'));
      setLoadError('');
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, []);
  const loadSummary = useCallback(async () => {
    try {
      const s = await api.get<Summary>('/employee-master/summary');
      setSummary(s);
      setUnfilledCount(s.incomplete);
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, []);
  const loadList = useCallback(async () => {
    if (!listTab) return;
    setLoading(true);
    try {
      const res = await api.get<{ items: EmployeeRecord[]; total: number }>(
        `/employee-master/records?${toQuery({ ...effective, sortBy: sort.by, sortDir: sort.dir, page, pageSize })}`,
      );
      setItems(res.items);
      setTotal(res.total);
      setListError('');
    } catch (e) {
      setListError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [listTab, effective, sort, page, pageSize]);

  useEffect(() => { void loadOptions(); void loadSummary(); }, [loadOptions, loadSummary]);
  useEffect(() => {
    const t = window.setTimeout(() => void loadList(), 250);
    return () => window.clearTimeout(t);
  }, [loadList]);
  useSocketEvent('employees:updated', () => { void loadSummary(); void loadList(); });
  useSocketEvent('org:structure-updated', () => { void loadOptions(); });

  const setFilter = (patch: Partial<Filters>) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); };
  const clearFilters = () => { setFilters(EMPTY_FILTERS); setSearch(''); setPage(1); };
  const openList = (t: 'records' | 'unfilled', patch: Partial<Filters>) => {
    setFilters({ ...EMPTY_FILTERS, ...patch });
    setSearch('');
    setPage(1);
    setTab(t);
  };

  /** A saved record updates the table, counts and profile at once, without a page refresh. */
  const onSaved = (saved: EmployeeRecord) => {
    setEditor(null);
    setItems((list) => {
      const stillShown = tab !== 'unfilled' || !saved.complete;
      return stillShown ? list.map((r) => (r.id === saved.id ? saved : r)) : list.filter((r) => r.id !== saved.id);
    });
    if (tab === 'unfilled' && saved.complete) setTotal((t) => Math.max(0, t - 1));
    void loadSummary();
    void loadList();
    void loadOptions();
  };

  const canManage = options?.canManage ?? false;
  const columns = FIELDS.filter((f) => canManage || !SENSITIVE_FIELDS.includes(f.key));
  const floors = useMemo(() => (options?.floors ?? []).filter((f) => !filters.locationId || f.locationId === null || String(f.locationId) === filters.locationId), [options, filters.locationId]);
  const sections = useMemo(() => (options?.sections ?? []).filter((s) =>
    (!filters.locationId || s.locationId === null || String(s.locationId) === filters.locationId) && (!filters.floorId || filters.floorId === 'missing' || String(s.floorId) === filters.floorId)), [options, filters.locationId, filters.floorId]);
  const departments = useMemo(() => (options?.departments ?? []).filter((d) => !filters.locationId || d.locationId === null || String(d.locationId) === filters.locationId), [options, filters.locationId]);
  const locCode = useMemo(() => new Map((options?.locations ?? []).map((l) => [l.id, l.code])), [options]);
  const activeFilterCount = Object.entries(filters).filter(([k, v]) => v && !(tab === 'unfilled' && k === 'completeness')).length + (search ? 1 : 0);

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title="Employee Records"
        description="All employee fields, missing information, Excel import and export, for the locations you are permitted to see."
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary" onClick={() => setExportOpen(true)}>Export</button>
            {canManage && <button type="button" className="btn-primary" onClick={() => setEditor({ mode: 'add', record: null })}>Add Employee</button>}
          </div>
        }
      />

      <Tabs
        ariaLabel="Employee records sections"
        value={tab}
        onChange={(v) => setTab(v as TabKey)}
        tabs={[
          { value: 'dashboard', label: 'Dashboard' },
          { value: 'records', label: 'All Employees', count: summary?.total },
          { value: 'unfilled', label: 'Unfilled Data', count: unfilledCount ?? undefined },
          ...(canManage ? [{ value: 'import', label: 'Excel Import' }] : []),
        ]}
      />

      {loadError && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p>}

      {tab === 'dashboard' && (
        <Dashboard summary={summary} onOpen={openList} />
      )}

      {listTab && (
        <Card className="card-pad space-y-3">
          {tab === 'unfilled' && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Employees with at least one missing field. Use <strong>Complete details</strong> to fill them in; a record leaves this list as soon as all fields are filled.
            </p>
          )}
          <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-4 xl:grid-cols-6">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="em-search">Search</label>
              <input id="em-search" className="input" placeholder="Emp ID, name or phone number" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </div>
            <FilterSelect label="Location" value={filters.locationId} onChange={(v) => setFilter({ locationId: v, floorId: '', sectionId: '', departmentId: '' })}
              options={(options?.locations ?? []).map((l) => [String(l.id), `${l.code} – ${l.name}`])} />
            <FilterSelect label="Floor" value={filters.floorId} onChange={(v) => setFilter({ floorId: v, sectionId: '' })}
              options={floors.map((f) => [String(f.id), filters.locationId || f.locationId === null ? f.name : `${locCode.get(f.locationId!) ?? ''} · ${f.name}`])} />
            <FilterSelect label="Section" value={filters.sectionId} onChange={(v) => setFilter({ sectionId: v })}
              options={sections.map((s) => [String(s.id), filters.locationId || s.locationId === null ? s.name : `${locCode.get(s.locationId!) ?? ''} · ${s.name}`])} />
            <FilterSelect label="Department" value={filters.departmentId} onChange={(v) => setFilter({ departmentId: v })}
              options={departments.map((d) => [String(d.id), d.name])} />
            <FilterSelect label="Designation" value={filters.designationId} onChange={(v) => setFilter({ designationId: v })}
              options={(options?.designations ?? []).map((d) => [String(d.id), d.title])} />
            <FilterSelect label="Division" value={filters.division} onChange={(v) => setFilter({ division: v })}
              options={(options?.divisions ?? []).map((d) => [d, d])} />
            <FilterSelect label="Blood Group" value={filters.bloodGroup} onChange={(v) => setFilter({ bloodGroup: v })}
              options={(options?.bloodGroups ?? []).map((b) => [b, b])} />
            <FilterSelect label="Shift" value={filters.shift} onChange={(v) => setFilter({ shift: v })}
              options={(options?.shifts ?? []).map((s) => [s, s])} />
            {tab === 'records' && (
              <div>
                <label className="label" htmlFor="em-completeness">Record status</label>
                <select id="em-completeness" className="input" value={filters.completeness} onChange={(e) => setFilter({ completeness: e.target.value as Filters['completeness'] })}>
                  <option value="">Complete and incomplete</option>
                  <option value="complete">Complete only</option>
                  <option value="incomplete">Incomplete only</option>
                </select>
              </div>
            )}
            <div>
              <label className="label" htmlFor="em-missing">Missing field</label>
              <select id="em-missing" className="input" value={filters.missingField} onChange={(e) => setFilter({ missingField: e.target.value })}>
                <option value="">Any</option>
                {COMPLETENESS_FIELDS.map((k) => <option key={k} value={k}>{LABEL[k]} missing</option>)}
              </select>
            </div>
            <div className="flex items-end">
              <button type="button" className="btn-secondary w-full" disabled={activeFilterCount === 0} onClick={clearFilters}>
                Clear filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
              </button>
            </div>
          </div>

          {listError && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{listError}</p>}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
            <span>{loading ? 'Loading…' : `${total} employee${total === 1 ? '' : 's'}`}</span>
            <label className="flex items-center gap-1.5">Rows per page
              <select className="input h-8 w-20 py-0 text-xs" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>

          {loading && items.length === 0 ? (
            <Skeleton lines={8} />
          ) : items.length === 0 ? (
            <EmptyState
              title={tab === 'unfilled' && activeFilterCount === 0 ? 'No unfilled data' : 'No employees match'}
              description={tab === 'unfilled' && activeFilterCount === 0 ? 'Every employee record you can see has all the required fields filled.' : 'Clear or change the filters to see more employees.'}
              action={activeFilterCount ? <button type="button" className="btn-secondary btn-sm" onClick={clearFilters}>Clear filters</button> : undefined}
            />
          ) : (
            <div className={`overflow-x-auto rounded-md border border-ink-200 ${loading ? 'opacity-60' : ''}`}>
              <table className="table min-w-[2000px] text-xs">
                <thead className="sticky top-0 bg-white">
                  <tr>
                    {columns.map((f) => (
                      <th key={f.key}>
                        {!SORT_KEY[f.key] ? f.label : <button type="button" className="inline-flex items-center gap-1 font-semibold" onClick={() => setSort((s) => ({ by: SORT_KEY[f.key]!, dir: s.by === SORT_KEY[f.key] && s.dir === 'asc' ? 'desc' : 'asc' }))}>
                          {f.label}{sort.by === SORT_KEY[f.key] ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                        </button>}
                      </th>
                    ))}
                    <th>
                      <button type="button" className="font-semibold" onClick={() => setSort((s) => ({ by: 'missing', dir: s.by === 'missing' && s.dir === 'desc' ? 'asc' : 'desc' }))}>
                        Status{sort.by === 'missing' ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                      </button>
                    </th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id}>
                      {columns.map((f) => {
                        const v = valueOf(r, f.key);
                        return (
                          <td key={f.key} className={f.key === 'fullName' ? 'font-medium text-ink-900' : undefined}>
                            {v ?? (!COMPLETENESS_FIELDS.includes(f.key) && !r.importHints[f.key] ? <span className="text-ink-400">—</span> : <span className="font-medium text-amber-700" title={r.importHints[f.key] ? `Import file said "${r.importHints[f.key]}"` : undefined}>Missing</span>)}
                          </td>
                        );
                      })}
                      <td>
                        <Badge tone={r.complete ? 'success' : 'warning'}>{r.complete ? 'Complete' : 'Incomplete'}</Badge>
                        {!r.complete && tab === 'unfilled' && <p className="mt-0.5 max-w-[200px] text-[10px] text-amber-700">{r.missingFields.map((k) => LABEL[k]).join(', ')}</p>}
                      </td>
                      <td className="whitespace-nowrap text-right">
                        <button type="button" className="text-brand-700 hover:underline" onClick={() => setProfileId(r.id)}>View</button>
                        {canManage && (
                          <button type="button" className="ml-3 font-medium text-brand-700 hover:underline" onClick={() => setEditor({ mode: r.complete ? 'edit' : 'complete', record: r })}>
                            {r.complete ? 'Edit' : 'Complete details'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {total > pageSize && <Pagination page={page} pageSize={pageSize} total={total} onPage={setPage} />}
        </Card>
      )}

      {tab === 'import' && options && canManage && (
        <ImportTab options={options} onImported={() => { void loadSummary(); void loadOptions(); }} onOptionsChanged={loadOptions} onOpenUnfilled={() => openList('unfilled', {})} />
      )}

      {profileId !== null && (
        <RecordProfileModal
          id={profileId}
          canManage={canManage}
          onClose={() => setProfileId(null)}
          onEdit={(record) => { setProfileId(null); setEditor({ mode: record.complete ? 'edit' : 'complete', record }); }}
        />
      )}
      {editor && options && (
        <RecordEditorModal record={editor.record} options={options} mode={editor.mode} onClose={() => setEditor(null)} onSaved={onSaved} />
      )}
      {exportOpen && <ExportModal filters={effective} tab={tab} onClose={() => setExportOpen(false)} toastError={(m) => toast.error(m)} />}
    </div>
  );
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  const id = `em-f-${label.replace(/\s+/g, '-').toLowerCase()}`;
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        <option value="missing">Missing</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}

function Dashboard({ summary, onOpen }: { summary: Summary | null; onOpen: (t: 'records' | 'unfilled', f: Partial<Filters>) => void }) {
  if (!summary) return <Card className="card-pad"><Skeleton lines={6} /></Card>;
  const pct = summary.total ? Math.round((summary.complete / summary.total) * 100) : 0;
  const groupList = (title: string, list: Group[], key: 'locationId' | 'sectionId' | 'departmentId') => (
    <Card className="card-pad">
      <h3 className="mb-2 text-sm font-semibold text-ink-800">{title}</h3>
      {list.length === 0 ? <p className="text-xs text-ink-500">No employees yet.</p> : (
        <ul className="max-h-72 space-y-1 overflow-auto pr-1">
          {list.map((g) => (
            <li key={`${g.id ?? 'none'}`}>
              <button type="button" className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-ink-50"
                onClick={() => onOpen('records', { [key]: g.id === null ? 'missing' : String(g.id) })}>
                <span className={g.id === null ? 'text-amber-700' : 'text-ink-800'}>{g.label ?? 'Not provided'}</span>
                <span className="flex items-center gap-2 text-xs">
                  {g.incomplete > 0 && <span className="text-amber-700">{g.incomplete} incomplete</span>}
                  <span className="min-w-[2.5rem] rounded bg-ink-100 px-1.5 py-0.5 text-right font-semibold text-ink-700">{g.total}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Total Employees" value={summary.total} tone="brand" onClick={() => onOpen('records', {})} />
        <StatCard label="Complete Records" value={summary.complete} hint={`${pct}% of employees`} tone="success" onClick={() => onOpen('records', { completeness: 'complete' })} />
        <StatCard label="Incomplete Records" value={summary.incomplete} hint="Open Unfilled Data" tone="warning" onClick={() => onOpen('unfilled', {})} />
        <StatCard label="Missing Information" value={summary.missingValues} hint="Empty fields across all records" tone="danger" onClick={() => onOpen('unfilled', {})} />
      </div>
      <Card className="card-pad">
        <h3 className="mb-2 text-sm font-semibold text-ink-800">Missing information by field</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-9">
          {COMPLETENESS_FIELDS.map((k) => {
            const n = summary.missingByField[k] ?? 0;
            return (
              <button key={k} type="button" disabled={n === 0} onClick={() => onOpen('unfilled', { missingField: k })}
                className={`rounded-md border px-2 py-2 text-center ${n ? 'border-amber-200 bg-amber-50 hover:bg-amber-100' : 'border-ink-200 text-ink-400'}`}>
                <p className={`text-lg font-semibold ${n ? 'text-amber-800' : ''}`}>{n}</p>
                <p className="text-[11px]">{LABEL[k]}</p>
              </button>
            );
          })}
        </div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-3">
        {groupList('Location-wise Employees', summary.byLocation, 'locationId')}
        {groupList('Section-wise Employees', summary.bySection, 'sectionId')}
        {groupList('Department-wise Employees', summary.byDepartment, 'departmentId')}
      </div>
    </div>
  );
}

function ExportModal({ filters, tab, onClose, toastError }: { filters: Filters; tab: TabKey; onClose: () => void; toastError: (m: string) => void }) {
  const listTab = tab === 'records' || tab === 'unfilled';
  const [scope, setScope] = useState<'current' | 'all' | 'complete' | 'incomplete'>(listTab ? 'current' : 'all');
  const [groupBy, setGroupBy] = useState<'' | 'location' | 'section' | 'department'>('');
  const [busy, setBusy] = useState<'' | 'xlsx' | 'csv'>('');
  const run = async (format: 'xlsx' | 'csv') => {
    setBusy(format);
    const f: Filters = scope === 'current' ? filters : { ...EMPTY_FILTERS, completeness: scope === 'all' ? '' : scope };
    try {
      await downloadFile(`/employee-master/export?${toQuery({ ...f, format, groupBy })}`, `bsc-employees.${format}`);
      onClose();
    } catch (e) {
      toastError(errorMessage(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal open onClose={onClose} title="Export employees" description="All fields with each record's status. Missing values are left empty." size="sm"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => void run('csv')}>{busy === 'csv' ? 'Exporting…' : 'CSV'}</button>
          <button type="button" className="btn-primary" disabled={!!busy} onClick={() => void run('xlsx')}>{busy === 'xlsx' ? 'Exporting…' : 'Excel'}</button>
        </>
      }>
      <div className="space-y-3">
        <Field label="Employees">
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            {listTab && <option value="current">As currently filtered</option>}
            <option value="all">All employees</option>
            <option value="complete">Complete records</option>
            <option value="incomplete">Incomplete records (Unfilled Data)</option>
          </select>
        </Field>
        <Field label="Group by" hint="Excel: one sheet per group. CSV: a group column, sorted by group.">
          <select className="input" value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}>
            <option value="">No grouping</option>
            <option value="location">Location-wise</option>
            <option value="section">Section-wise</option>
            <option value="department">Department-wise</option>
          </select>
        </Field>
      </div>
    </Modal>
  );
}
