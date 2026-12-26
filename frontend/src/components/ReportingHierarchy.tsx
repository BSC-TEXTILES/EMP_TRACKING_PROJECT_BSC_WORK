import { useCallback, useEffect, useMemo, useState, type ReactNode, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, Badge, Card, EmptyState, Field, Modal, Skeleton, StatCard, Tabs } from './ui';
import { BarChart, LineChart } from './Charts';
import { Icon } from './icons';
import { cx, formatDate, formatDateTime, formatTime, minutesToHours, relativeTime, titleize } from '../lib/format';
import BulkOrgAssignmentModal from './BulkOrgAssignmentModal';

// ------------------------------------------------------------------ types

type WorkState =
  | 'working' | 'on_break' | 'in_meeting' | 'inactive' | 'offline'
  | 'checked_out' | 'on_leave' | 'online_not_checked_in' | 'not_logged_in';

export interface HierarchyNode {
  id: number;
  employeeCode: string;
  name: string;
  email: string | null;
  mobile: string | null;
  photoUrl: string | null;
  managerId: number | null;
  managerName: string | null;
  hierarchyOrder?: number;
  departmentId: number | null;
  department: string | null;
  designation: string | null;
  locationId: number | null;
  locationCode: string | null;
  locationName: string | null;
  roleSlug: string;
  roleName: string;
  roleLevel: number;
  isRoot: boolean;
  directReports: number;
  responsibilities: string[];
  headOf: { scope: 'department' | 'section'; id: number; name: string; locationId: number | null }[];
  attendance: { status: 'present' | 'late' | 'checked_out' | 'on_leave' | 'absent'; checkInAt: string | null; checkOutAt: string | null; isLate: boolean; earlyDeparture: boolean; workedMinutes: number };
  presence: { status: string; label: string; online: boolean; lastActiveAt: string | null; lastSeenAt: string | null } | null;
  workState: WorkState;
  currentModule: string | null;
  lastLoginAt: string | null;
  lastLogoutAt: string | null;
}

interface Summary { total: number; present: number; working: number; onBreak: number; inactive: number; onLeave: number; offline: number; managers: number }
interface LocationSummary extends Summary {
  id: number; code: string; name: string; city: string | null;
  locationManagers: { id: number; name: string }[];
  hr: { id: number; name: string }[];
  heads: { employeeId: number; name: string; employeeCode: string; scope: 'department' | 'section'; id: number; unitName: string }[];
}

type SortBy = 'heads' | 'name' | 'code';
const SORTERS: Record<SortBy, (a: HierarchyNode, b: HierarchyNode) => number> = {
  heads: (a, b) =>
    (a.hierarchyOrder ?? 0) - (b.hierarchyOrder ?? 0) ||
    Number(b.directReports > 0) - Number(a.directReports > 0) ||
    Number(b.headOf.length > 0) - Number(a.headOf.length > 0) ||
    b.roleLevel - a.roleLevel ||
    a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name) || a.id - b.id,
  code: (a, b) => a.employeeCode.localeCompare(b.employeeCode, undefined, { numeric: true }) || a.id - b.id,
};

/** One entry per head, with everything they look after. */
function headsByPerson(heads: LocationSummary['heads']) {
  const people = new Map<number, { id: number; name: string; units: string[] }>();
  for (const h of heads) {
    const p = people.get(h.employeeId) ?? { id: h.employeeId, name: h.name, units: [] };
    p.units.push(h.unitName);
    people.set(h.employeeId, p);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

interface Overview {
  scope: { mode: 'all' | 'location' | 'team' | 'own'; canManage: boolean; canManageLocations: boolean; allLocations: boolean };
  root: Partial<HierarchyNode> | null;
  manager: Partial<HierarchyNode> | null;
  locations: LocationSummary[];
  departments: { id: number; name: string }[];
  summary: Summary;
  employees: HierarchyNode[];
  generatedAt: string;
}

interface Metrics {
  employees: number; present: number; absent: number; onLeave: number; lateArrivals: number; earlyDepartures: number;
  workingNow: number; offlineNow: number; totalWorkedMinutes: number; averageWorkedMinutes: number; attendancePercent: number | null;
}
interface Analytics {
  range: { from: string; to: string; days: number; countedThrough: string | null };
  overall: Metrics;
  locations: (Metrics & { id: number; code: string; name: string })[];
  departments: (Metrics & { locationId: number; department: string })[];
  daily: { date: string; present: number; expected: number; attendancePercent: number | null }[];
  logins: { employeeId: number; name: string; employeeCode: string; locationCode: string | null; loginAt: string | null; logoutAt: string | null; durationMinutes: number; logoutReason: string | null; status: string }[];
}

interface Detail {
  employee: HierarchyNode;
  attendance: { date: string; status: string; checkInAt: string | null; checkOutAt: string | null; workedMinutes: number; isLate: boolean; earlyDeparture: boolean }[];
  sessions: { loginAt: string | null; logoutAt: string | null; durationMinutes: number; browser: string | null; os: string | null; logoutReason: string | null; status: string }[];
  reportingHistory: { managerName: string | null; previousManagerName: string | null; reason: string | null; source: string; from: string | null; to: string | null; assignedBy: string | null }[];
  directReports: { id: number; name: string; employeeCode: string; locationCode: string | null }[];
}

// ---------------------------------------------------------------- helpers

const WORK_STATE: Record<WorkState, { label: string; tone: string; dot: string }> = {
  working: { label: 'Working', tone: 'success', dot: 'bg-emerald-500' },
  on_break: { label: 'On break', tone: 'warning', dot: 'bg-amber-500' },
  in_meeting: { label: 'In a meeting', tone: 'info', dot: 'bg-sky-500' },
  inactive: { label: 'Inactive (idle)', tone: 'warning', dot: 'bg-amber-400' },
  offline: { label: 'Offline · checked in', tone: 'danger', dot: 'bg-red-400' },
  checked_out: { label: 'Checked out', tone: 'neutral', dot: 'bg-ink-300' },
  on_leave: { label: 'On leave', tone: 'brand', dot: 'bg-brand-400' },
  online_not_checked_in: { label: 'Online · not checked in', tone: 'warning', dot: 'bg-amber-300' },
  not_logged_in: { label: 'Not logged in', tone: 'neutral', dot: 'bg-ink-200' },
};

const ATTENDANCE: Record<HierarchyNode['attendance']['status'], { label: string; tone: string }> = {
  present: { label: 'Present', tone: 'success' },
  late: { label: 'Present · late', tone: 'warning' },
  checked_out: { label: 'Present · checked out', tone: 'neutral' },
  on_leave: { label: 'On leave', tone: 'brand' },
  absent: { label: 'Not checked in', tone: 'danger' },
};

function localDay(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function presetRange(preset: string): { from: string; to: string } {
  const now = new Date();
  if (preset === 'yesterday') return { from: localDay(-1), to: localDay(-1) };
  if (preset === 'week') {
    const back = (now.getDay() + 6) % 7; // Monday start
    return { from: localDay(-back), to: localDay(0) };
  }
  if (preset === 'month') return { from: localDay(-(now.getDate() - 1)), to: localDay(0) };
  return { from: localDay(0), to: localDay(0) };
}

function moduleLabel(module: string | null): string {
  if (!module) return '—';
  return titleize(module.replace(/^admin-/, 'admin ').replace(/-/g, ' '));
}

function pct(value: number | null): string {
  return value === null ? '—' : `${value}%`;
}

// -------------------------------------------------------------- component

export default function ReportingHierarchy() {
  const toast = useToast();
  const { user } = useAuth();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [location, setLocation] = useState<number | 'all'>('all');
  const [view, setView] = useState<'tree' | 'live' | 'analytics'>('tree');
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState<number | 'all'>('all');
  const [groupBy, setGroupBy] = useState<'reporting' | 'department'>('reporting');
  const [sortBy, setSortBy] = useState<SortBy>('heads');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [drawer, setDrawer] = useState<number | null>(null);
  const [assignFor, setAssignFor] = useState<{ location: LocationSummary; kind: 'managers' | 'hr' } | null>(null);
  const [addingLocation, setAddingLocation] = useState(false);
  const [deletingLocation, setDeletingLocation] = useState<LocationSummary | null>(null);
  const [movingNode, setMovingNode] = useState<HierarchyNode | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.get<Overview>('/hierarchy/overview');
      setData(result);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const handler = () => void load();
    window.addEventListener('org:synced', handler);
    return () => window.removeEventListener('org:synced', handler);
  }, [load]);

  useSocketEvent('hierarchy:updated', () => void load());
  useSocketEvent('org:structure-updated', () => void load());

  // Live statuses refresh every 30 seconds while the page is visible.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    return data.employees.filter((n) =>
      (location === 'all' || n.locationId === location)
      && (department === 'all' || n.departmentId === department || n.headOf.some((h) => h.scope === 'department' && h.id === department))
      && (!term || `${n.name} ${n.employeeCode} ${n.designation ?? ''}`.toLowerCase().includes(term)));
  }, [data, location, department, search]);

  if (error) return <Card className="card-pad"><EmptyState title="Could not load the reporting hierarchy" description={error} /></Card>;
  if (!data) return <Card className="card-pad"><Skeleton lines={10} /></Card>;

  const isOwn = data.scope.mode === 'own';
  const toggle = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  return (
    <div className="space-y-4">
      <RootHeader root={data.root} summary={data.summary} mode={data.scope.mode} />

      {isOwn ? (
        <OwnView me={data.employees[0] ?? null} manager={data.manager} onOpen={setDrawer} />
      ) : (
        <>
          <LocationSwitcher
            locations={data.locations}
            total={data.employees.length}
            value={location}
            allLocations={data.scope.allLocations}
            onChange={setLocation}
            onAdd={data.scope.canManageLocations ? () => setAddingLocation(true) : undefined}
          />

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <Tabs
              tabs={[
                { value: 'tree', label: 'Reporting tree' },
                { value: 'live', label: 'Live tracking', count: data.summary.working },
                { value: 'analytics', label: 'Attendance analytics' },
              ]}
              value={view}
              onChange={(value) => setView(value as typeof view)}
              className="border-b-0"
            />
            {view !== 'analytics' && (
              <div className="flex flex-wrap gap-2 max-sm:grid max-sm:grid-cols-2">
                <div className="relative max-sm:col-span-2">
                  <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" />
                  <input className="input w-full pl-8 sm:w-56" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search employees" />
                </div>
                <select className="input w-auto max-sm:w-full" value={department} onChange={(e) => setDepartment(e.target.value === 'all' ? 'all' : Number(e.target.value))} aria-label="Department">
                  <option value="all">All departments</option>
                  {data.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                {view === 'tree' && (
                  <select className="input w-auto max-sm:w-full" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} aria-label="Sort by">
                    <option value="heads">Sort: heads first</option>
                    <option value="name">Sort: name A to Z</option>
                    <option value="code">Sort: Emp ID</option>
                  </select>
                )}
                {view === 'tree' && (
                  <select className="input w-auto max-sm:w-full" value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)} aria-label="Group by">
                    <option value="reporting">Group by reporting line</option>
                    <option value="department">Group by department</option>
                  </select>
                )}
                {data.scope.canManage && view === 'tree' && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => {
                        const visibleIds = filtered.filter((n) => !n.isRoot).map((n) => n.id);
                        const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
                        setSelectedIds(allSelected ? [] : visibleIds);
                      }}
                    >
                      {filtered.filter((n) => !n.isRoot).length > 0 &&
                      filtered.filter((n) => !n.isRoot).every((n) => selectedIds.includes(n.id))
                        ? 'Clear Selection'
                        : 'Select All'}
                    </button>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      onClick={() => setBulkOpen(true)}
                    >
                      {selectedIds.length > 0 ? `Bulk Assign (${selectedIds.length})` : 'Bulk Assign'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {data.scope.canManage && selectedIds.length > 0 && (
            <div className="rounded-xl border border-brand-200 bg-brand-50 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-brand-900">
                {selectedIds.length} employee(s) selected in Reporting Hierarchy
              </span>
              <div className="flex items-center gap-2">
                <button type="button" className="btn-secondary btn-xs" onClick={() => setSelectedIds([])}>
                  Clear Selection
                </button>
                <button type="button" className="btn-primary btn-xs" onClick={() => setBulkOpen(true)}>
                  Bulk Assign ({selectedIds.length})
                </button>
              </div>
            </div>
          )}

          {view === 'tree' && (
            <TreeView
              data={data}
              nodes={filtered}
              location={location}
              groupBy={groupBy}
              sortBy={sortBy}
              searching={Boolean(search.trim()) || department !== 'all'}
              collapsed={collapsed}
              canManage={data.scope.canManage}
              selectedIds={selectedIds}
              onToggleSelect={(id) =>
                setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
              }
              onToggle={toggle}
              onOpen={setDrawer}
              onReload={load}
              onMove={(node) => setMovingNode(node)}
              actions={{
                onManagers: data.scope.canManage ? (l) => setAssignFor({ location: l, kind: 'managers' }) : undefined,
                onHr: data.scope.canManage || data.scope.canManageLocations ? (l) => setAssignFor({ location: l, kind: 'hr' }) : undefined,
                onDelete: data.scope.canManageLocations ? setDeletingLocation : undefined,
              }}
            />
          )}
          {view === 'live' && <LiveView nodes={filtered} onOpen={setDrawer} generatedAt={data.generatedAt} onRefresh={load} />}
          {view === 'analytics' && <AnalyticsView location={location} />}
        </>
      )}

      {drawer !== null && (
        <ProfileDrawer
          employeeId={drawer}
          canManage={data.scope.canManage && drawer !== user?.id}
          employees={data.employees}
          locations={data.locations}
          onClose={() => setDrawer(null)}
          onChanged={() => {
            void load();
            toast.success('Reporting assignment saved');
          }}
        />
      )}
      {assignFor && (
        <LocationPeopleModal location={assignFor.location} kind={assignFor.kind} employees={data.employees} onClose={() => setAssignFor(null)} onSaved={load} />
      )}
      {addingLocation && <AddLocationModal onClose={() => setAddingLocation(false)} onSaved={load} />}
      {deletingLocation && (
        <DeleteLocationModal
          location={deletingLocation}
          others={data.locations.filter((l) => l.id !== deletingLocation.id)}
          onClose={() => setDeletingLocation(null)}
          onDeleted={() => {
            if (location === deletingLocation.id) setLocation('all');
            void load();
          }}
        />
      )}
      {movingNode && (
        <MoveEmployeeModal
          employee={movingNode}
          employees={data.employees}
          locations={data.locations}
          onClose={() => setMovingNode(null)}
          onMoved={() => {
            setMovingNode(null);
            void load();
          }}
        />
      )}

      <BulkOrgAssignmentModal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onSuccess={() => {
          setSelectedIds([]);
          void load();
        }}
        initialEmployeeIds={selectedIds.length > 0 ? selectedIds : undefined}
        initialFilter={
          selectedIds.length === 0
            ? {
                locationId: location !== 'all' ? location : undefined,
                departmentId: department !== 'all' ? department : undefined,
              }
            : undefined
        }
      />
    </div>
  );
}

// ------------------------------------------------------------- root header

function RootHeader({ root, summary, mode }: { root: Partial<HierarchyNode> | null; summary: Summary; mode: Overview['scope']['mode'] }) {
  return (
    <Card className="overflow-hidden">
      <div className="bg-brand-700 px-5 py-5 text-white sm:px-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <div className="rounded-full ring-4 ring-white/30">
              <Avatar name={root?.name ?? 'Software Manager'} src={root?.photoUrl ?? null} size={56} online={root?.presence?.online} />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wider text-white/70">Primary reporting manager</p>
              <h2 className="truncate text-xl font-semibold sm:text-2xl">
                {root?.name ?? 'Software Manager not assigned'} <span className="font-normal text-white/80">| {root?.designation ?? 'Software Manager'}</span>
              </h2>
              <p className="truncate text-sm text-white/80">
                {[root?.employeeCode, root?.department, root?.locationCode ? `${root.locationCode} – ${root.locationName}` : null].filter(Boolean).join(' · ') || 'All BSC Textiles locations'}
              </p>
            </div>
          </div>
          {mode !== 'own' && (
            <div className="grid grid-cols-4 gap-2 text-center sm:gap-3">
              {[
                ['Employees', summary.total],
                ['Present', summary.present],
                ['Working', summary.working],
                ['On leave', summary.onLeave],
              ].map(([label, value]) => (
                <div key={label as string} className="rounded-lg bg-white/15 px-2 py-2 sm:px-3">
                  <p className="text-lg font-semibold leading-none sm:text-xl">{value}</p>
                  <p className="mt-1 text-[10px] uppercase tracking-wide text-white/75 sm:text-[11px]">{label}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {mode !== 'all' && mode !== 'own' && (
        <p className="border-t border-ink-100 bg-ink-50 px-5 py-2 text-xs text-ink-500">
          {mode === 'location' ? 'You are seeing the employees of the locations assigned to you.' : 'You are seeing your own reporting team.'}
        </p>
      )}
    </Card>
  );
}

// -------------------------------------------------------- location switcher

function LocationSwitcher({ locations, total, value, allLocations, onChange, onAdd }: {
  locations: LocationSummary[]; total: number; value: number | 'all'; allLocations: boolean; onChange: (v: number | 'all') => void; onAdd?: () => void;
}) {
  const chip = (key: number | 'all', title: string, subtitle: string, count: number, working: number) => (
    <button
      key={String(key)}
      type="button"
      onClick={() => onChange(key)}
      aria-pressed={value === key}
      className={cx(
        'flex min-w-[9.5rem] flex-1 items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition',
        value === key ? 'border-brand-500 bg-brand-50 shadow-sm ring-1 ring-brand-500' : 'border-ink-200 bg-white hover:border-brand-300 hover:bg-ink-50',
      )}
    >
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-ink-900">{title}</span>
        <span className="block truncate text-xs text-ink-500">{subtitle}</span>
      </span>
      <span className="text-right">
        <span className="block text-lg font-semibold leading-none text-ink-900">{count}</span>
        <span className="text-[11px] text-emerald-600">{working} working</span>
      </span>
    </button>
  );
  return (
    <div className="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap" role="group" aria-label="Location">
      {chip('all', allLocations ? 'All locations' : 'All my locations', 'Consolidated view', total, locations.reduce((s, l) => s + l.working, 0))}
      {locations.map((l) => chip(l.id, l.code, l.name, l.total, l.working))}
      {onAdd && (
        <button type="button" onClick={onAdd} className="flex min-w-[9.5rem] items-center justify-center gap-2 rounded-xl border border-dashed border-brand-300 px-3.5 py-3 text-sm font-medium text-brand-700 hover:bg-brand-50">
          <Icon name="plus" size={16} /> Add location
        </button>
      )}
    </div>
  );
}

// --------------------------------------------------------------- tree view

function NodeRow({
  node,
  depth,
  hasChildren,
  isCollapsed,
  canManage,
  selected,
  onToggleSelect,
  isDragging,
  isDragOver,
  onToggle,
  onOpen,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  onMove,
}: {
  node: HierarchyNode;
  depth: number;
  hasChildren: boolean;
  isCollapsed: boolean;
  canManage: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  isDragging?: boolean;
  isDragOver?: boolean;
  onToggle: () => void;
  onOpen: (id: number) => void;
  onDragStart?: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
  onDragOver?: (e: DragEvent<HTMLDivElement>) => void;
  onDragLeave?: () => void;
  onDrop?: (e: DragEvent<HTMLDivElement>) => void;
  onMove?: (node: HierarchyNode) => void;
}) {
  const state = WORK_STATE[node.workState];
  const att = ATTENDANCE[node.attendance.status];
  const isDraggable = canManage && !node.isRoot;

  return (
    <div
      draggable={isDraggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cx(
        'group relative flex items-center gap-2 rounded-xl border bg-white px-2.5 py-2 transition select-none',
        depth === 0 ? 'border-ink-200' : 'border-ink-100',
        isDragging && 'opacity-40 border-dashed border-brand-500 bg-brand-50/40 scale-[0.99]',
        isDragOver && 'ring-2 ring-brand-500 border-brand-500 bg-brand-50 shadow-md',
        !isDragging && !isDragOver && 'hover:border-brand-300 hover:shadow-sm',
      )}
    >
      {isDraggable && onToggleSelect && (
        <input
          type="checkbox"
          aria-label={`Select ${node.name}`}
          checked={Boolean(selected)}
          onChange={onToggleSelect}
          onClick={(e) => e.stopPropagation()}
        />
      )}
      {isDraggable && (
        <span
          className="cursor-grab active:cursor-grabbing text-ink-300 hover:text-brand-600 p-0.5 rounded transition"
          title="Drag to change reporting manager"
        >
          <Icon name="gripVertical" size={14} />
        </span>
      )}
      {hasChildren ? (
        <button type="button" className="rounded p-1 text-ink-500 hover:bg-ink-100" onClick={onToggle} aria-label={isCollapsed ? 'Expand' : 'Collapse'} aria-expanded={!isCollapsed}>
          <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
        </button>
      ) : (
        <span className="w-5" />
      )}
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => onOpen(node.id)}>
        <span className="relative">
          <Avatar name={node.name} src={node.photoUrl} size={34} />
          <span className={cx('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white', state.dot)} title={state.label} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-ink-900">{node.name}</span>
            <span className="hidden text-[11px] text-ink-400 sm:inline">{node.employeeCode}</span>
            {node.directReports > 0 && <span className="hidden rounded bg-ink-100 px-1.5 text-[10px] font-medium text-ink-600 md:inline">{node.directReports} reports</span>}
          </span>
          {node.headOf.length > 0 && <span className="block truncate text-xs font-medium text-brand-700">Head of {node.headOf.map((h) => h.name).join(', ')}</span>}
          <span className="block truncate text-xs text-ink-500">
            {node.designation ?? node.roleName} · {node.department ?? 'No department'}
            {node.managerName && <span className="hidden lg:inline"> · reports to {node.managerName}</span>}
          </span>
        </span>
      </button>

      {isDraggable && onMove && (
        <button
          type="button"
          className="opacity-0 group-hover:opacity-100 focus:opacity-100 rounded p-1 text-ink-400 hover:text-brand-600 hover:bg-ink-100 transition hidden sm:inline-flex"
          title="Move / Reassign reporting manager"
          onClick={(e) => {
            e.stopPropagation();
            onMove(node);
          }}
        >
          <Icon name="arrowRightLeft" size={13} />
        </button>
      )}

      <span className="hidden sm:inline-flex"><Badge tone={att.tone}>{att.label}</Badge></span>
      <Badge tone={state.tone}>{state.label}</Badge>

      {isDragOver && (
        <div className="pointer-events-none absolute -bottom-6 left-8 z-20 flex items-center gap-1 rounded bg-brand-700 px-2 py-0.5 text-[11px] font-medium text-white shadow-md animate-pulse">
          <Icon name="userCheck" size={12} /> Drop to report to {node.name}
        </div>
      )}
    </div>
  );
}

interface LocationActions { onManagers?: (l: LocationSummary) => void; onHr?: (l: LocationSummary) => void; onDelete?: (l: LocationSummary) => void }

function TreeView({
  data,
  nodes,
  location,
  groupBy,
  sortBy,
  searching,
  collapsed,
  canManage,
  selectedIds,
  onToggleSelect,
  onToggle,
  onOpen,
  onReload,
  onMove,
  actions,
}: {
  data: Overview;
  nodes: HierarchyNode[];
  location: number | 'all';
  groupBy: 'reporting' | 'department';
  sortBy: SortBy;
  searching: boolean;
  collapsed: Set<string>;
  canManage: boolean;
  selectedIds: number[];
  onToggleSelect: (id: number) => void;
  onToggle: (key: string) => void;
  onOpen: (id: number) => void;
  onReload: () => void;
  onMove: (node: HierarchyNode) => void;
  actions: LocationActions;
}) {
  const toast = useToast();
  const [draggedNode, setDraggedNode] = useState<HierarchyNode | null>(null);
  const [dragOverNodeId, setDragOverNodeId] = useState<number | null>(null);
  const [undoItem, setUndoItem] = useState<{ empId: number; restoreManagerId: number | null; prevManagerName: string | null; empName: string; targetName: string } | null>(null);

  const sections = data.locations.filter((l) => location === 'all' || l.id === location);
  const unassigned = nodes.filter((n) => !n.isRoot && !data.locations.some((l) => l.id === n.locationId));

  // Circular reference check: returns true if targetId is inside parentId's reporting chain
  const isDescendant = useCallback((parentId: number, targetId: number): boolean => {
    if (parentId === targetId) return true;
    const directReports = data.employees.filter((e) => e.managerId === parentId);
    return directReports.some((r) => isDescendant(r.id, targetId));
  }, [data.employees]);

  const handleDropOnTarget = async (targetManager: HierarchyNode) => {
    setDragOverNodeId(null);
    if (!draggedNode) return;
    if (draggedNode.id === targetManager.id) {
      setDraggedNode(null);
      return;
    }

    if (isDescendant(draggedNode.id, targetManager.id)) {
      toast.error(`Cannot assign ${draggedNode.name} to report to subordinate ${targetManager.name} (circular hierarchy).`);
      setDraggedNode(null);
      return;
    }

    const isCrossStore = !targetManager.isRoot && targetManager.locationId && draggedNode.locationId !== targetManager.locationId;
    const empId = draggedNode.id;
    const empName = draggedNode.name;
    const previousManagerId = draggedNode.managerId;
    const previousManagerName = draggedNode.managerName;
    const previousLocationId = draggedNode.locationId;
    const targetName = targetManager.name;

    try {
      const res = await api.put<{ changed: boolean }>(`/hierarchy/employees/${empId}/assignment`, {
        managerId: targetManager.id,
        locationId: isCrossStore ? targetManager.locationId : undefined,
        reason: isCrossStore
          ? `Transferred to ${targetManager.locationName ?? 'store'} and reassigned under ${targetName} via organisation drag-and-drop`
          : `Reassigned under ${targetName} via organisation drag-and-drop`,
      });
      if (res.changed) {
        toast.success(
          isCrossStore
            ? `Transferred ${empName} to ${targetManager.locationName ?? 'store'} under ${targetName}.`
            : `Moved ${empName} under ${targetName}.`
        );
        setUndoItem({ empId, restoreManagerId: previousManagerId, prevManagerName: previousManagerName, empName, targetName });
        onReload();
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDraggedNode(null);
    }
  };

  const handleDropOnLocation = async (targetLoc: LocationSummary) => {
    setDragOverNodeId(null);
    if (!draggedNode) return;
    const empId = draggedNode.id;
    const empName = draggedNode.name;
    if (draggedNode.locationId === targetLoc.id) {
      setDraggedNode(null);
      return;
    }

    try {
      const locMgr = targetLoc.locationManagers[0] ?? data.employees.find((e) => e.locationId === targetLoc.id && e.directReports > 0);
      const newManagerId = locMgr ? locMgr.id : (data.root ? data.root.id : null);
      const res = await api.put<{ changed: boolean }>(`/hierarchy/employees/${empId}/assignment`, {
        locationId: targetLoc.id,
        managerId: newManagerId,
        reason: `Transferred to ${targetLoc.code} – ${targetLoc.name} via organisation drag-and-drop`,
      });
      if (res.changed) {
        toast.success(`Transferred ${empName} to ${targetLoc.code} – ${targetLoc.name}.`);
        onReload();
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDraggedNode(null);
    }
  };

  const handleUndo = async (empId: number, restoreManagerId: number | null, prevManagerName: string | null, empName: string) => {
    try {
      await api.put(`/hierarchy/employees/${empId}/assignment`, {
        managerId: restoreManagerId,
        reason: 'Undo reporting manager reassignment',
      });
      toast.info(`Restored ${empName}'s reporting manager to ${prevManagerName ?? 'Software Manager / Root'}`);
      onReload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const renderReporting = (list: HierarchyNode[], key: string) => {
    const ids = new Set(list.map((n) => n.id));
    const children = new Map<number, HierarchyNode[]>();
    for (const n of list) {
      if (n.managerId !== null && ids.has(n.managerId)) {
        if (!children.has(n.managerId)) children.set(n.managerId, []);
        children.get(n.managerId)!.push(n);
      }
    }
    const order = SORTERS[sortBy];
    const tops = list.filter((n) => n.managerId === null || !ids.has(n.managerId)).sort(order);

    const render = (n: HierarchyNode, depth: number): ReactNode => {
      const kids = (children.get(n.id) ?? []).sort(order);
      const k = `${key}:${n.id}`;
      const isCollapsed = !searching && collapsed.has(k);
      const isDraggingThis = draggedNode?.id === n.id;
      const isOverThis = dragOverNodeId === n.id && draggedNode?.id !== n.id;

      return (
        <div key={n.id} className="relative">
          <NodeRow
            node={n}
            depth={depth}
            hasChildren={kids.length > 0}
            isCollapsed={isCollapsed}
            canManage={canManage}
            selected={selectedIds.includes(n.id)}
            onToggleSelect={() => onToggleSelect(n.id)}
            isDragging={isDraggingThis}
            isDragOver={isOverThis}
            onToggle={() => onToggle(k)}
            onOpen={onOpen}
            onDragStart={(e) => {
              e.dataTransfer.setData('text/plain', String(n.id));
              e.dataTransfer.effectAllowed = 'move';
              setDraggedNode(n);
            }}
            onDragEnd={() => {
              setDraggedNode(null);
              setDragOverNodeId(null);
            }}
            onDragOver={(e) => {
              if (draggedNode && draggedNode.id !== n.id && !isDescendant(draggedNode.id, n.id)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverNodeId !== n.id) setDragOverNodeId(n.id);
              }
            }}
            onDragLeave={() => {
              if (dragOverNodeId === n.id) setDragOverNodeId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              void handleDropOnTarget(n);
            }}
            onMove={onMove}
          />
          {kids.length > 0 && !isCollapsed && (
            <div className="ml-4 mt-1.5 space-y-1.5 border-l-2 border-dashed border-ink-200 pl-3 sm:ml-6">{kids.map((c) => render(c, depth + 1))}</div>
          )}
        </div>
      );
    };
    return <div className="space-y-1.5">{tops.map((n) => render(n, 0))}</div>;
  };

  const renderDepartments = (list: HierarchyNode[], key: string, heads: LocationSummary['heads']) => {
    const groups = new Map<string, HierarchyNode[]>();
    for (const n of list) {
      const name = n.department ?? 'No department';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name)!.push(n);
    }
    const headsOf = (name: string) => heads.filter((h) => h.scope === 'department' && h.unitName === name);
    return (
      <div className="space-y-3">
        {[...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, members]) => {
          const k = `${key}:dept:${name}`;
          const isCollapsed = !searching && collapsed.has(k);
          const unitHeads = headsOf(name);
          return (
            <div key={name}>
              <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <button type="button" className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500" onClick={() => onToggle(k)}>
                <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={12} /> {name} <span className="font-normal normal-case text-ink-400">({members.length})</span>
              </button>
              {name !== 'No department' && (
                <span className="text-xs text-ink-600">
                  {unitHeads.length ? <>Head: {unitHeads.map((h, i) => <span key={h.employeeId}>{i > 0 && ', '}<button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => onOpen(h.employeeId)}>{h.name}</button></span>)}</> : 'No head yet'}
                </span>
              )}
              </div>
              {!isCollapsed && (
                <div className="space-y-1.5">
                  {[...members].sort(SORTERS[sortBy]).map((n) => (
                    <NodeRow
                      key={n.id}
                      node={n}
                      depth={0}
                      hasChildren={false}
                      isCollapsed={false}
                      canManage={canManage}
                      selected={selectedIds.includes(n.id)}
                      onToggleSelect={() => onToggleSelect(n.id)}
                      onToggle={() => undefined}
                      onOpen={onOpen}
                      onMove={onMove}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {undoItem && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-brand-300 bg-brand-50 px-4 py-2.5 text-xs text-brand-900 shadow-xs">
          <div className="flex items-center gap-2">
            <Icon name="checkCircle" size={16} className="text-brand-600 shrink-0" />
            <span>
              Reassigned <strong>{undoItem.empName}</strong> to report to <strong>{undoItem.targetName}</strong>.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-primary btn-sm inline-flex items-center gap-1 !bg-brand-700 hover:!bg-brand-800 text-white font-semibold"
              onClick={() => {
                void handleUndo(undoItem.empId, undoItem.restoreManagerId, undoItem.prevManagerName, undoItem.empName);
                setUndoItem(null);
              }}
            >
              <Icon name="undo" size={13} /> Undo Move
            </button>
            <button
              type="button"
              className="rounded p-1 text-ink-400 hover:text-ink-600"
              onClick={() => setUndoItem(null)}
              title="Dismiss"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>
      )}
      {sections.map((l) => {
        const members = nodes.filter((n) => n.locationId === l.id && !n.isRoot);
        const key = `loc:${l.id}`;
        const isCollapsed = !searching && collapsed.has(key);
        const isLocOver = dragOverNodeId === -l.id;
        const heads = headsByPerson(l.heads);
        return (
          <div
            key={l.id}
            className={cx(
              'rounded-2xl transition-all duration-200',
              isLocOver && 'ring-2 ring-brand-500 shadow-md bg-brand-50/20'
            )}
            onDragOver={(e: React.DragEvent) => {
              if (canManage && draggedNode && draggedNode.locationId !== l.id) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverNodeId !== -l.id) setDragOverNodeId(-l.id);
              }
            }}
            onDragLeave={() => {
              if (dragOverNodeId === -l.id) setDragOverNodeId(null);
            }}
            onDrop={(e: React.DragEvent) => {
              e.preventDefault();
              setDragOverNodeId(null);
              void handleDropOnLocation(l);
            }}
          >
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 bg-ink-50/70 px-4 py-3">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => onToggle(key)} aria-expanded={!isCollapsed}>
                  <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={16} className="text-ink-500" />
                  <span className="flex h-9 w-12 items-center justify-center rounded-lg bg-brand-600 text-xs font-bold text-white">{l.code}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-ink-900">{l.code} – {l.name}</span>
                    <span className="block text-xs text-ink-500">{l.total} employees · {l.managers} with a team · {heads.length} head{heads.length === 1 ? '' : 's'} · {l.present} present · {l.working} working · {l.onLeave} on leave</span>
                    <span className="block truncate text-xs text-ink-500">
                      HR: {l.hr.length ? l.hr.map((p) => p.name).join(', ') : <span className="text-amber-600">not assigned</span>}
                      {l.locationManagers.length > 0 && <> · Managers: {l.locationManagers.map((p) => p.name).join(', ')}</>}
                    </span>
                  </span>
                </button>
                <div className="flex flex-wrap gap-2">
                  {actions.onHr && (
                    <button type="button" className="btn-secondary btn-sm" onClick={() => actions.onHr!(l)}>
                      <Icon name="users" size={14} /> Location HR
                    </button>
                  )}
                  {actions.onManagers && (
                    <button type="button" className="btn-secondary btn-sm" onClick={() => actions.onManagers!(l)}>
                      <Icon name="userCheck" size={14} /> Location managers
                    </button>
                  )}
                  {actions.onDelete && (
                    <button type="button" className="btn-ghost btn-sm text-red-600 hover:bg-red-50" onClick={() => actions.onDelete!(l)} aria-label={`Delete ${l.code}`}>
                      <Icon name="trash" size={14} /> Delete
                    </button>
                  )}
                </div>
              </div>
              {!isCollapsed && (heads.length > 0 || canManage) && (
                <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-3">
                  <span className="text-xs font-semibold text-ink-700">Department and section heads</span>
                  {heads.length === 0 && <span className="text-xs text-ink-500">None assigned yet.</span>}
                  {heads.map((h) => (
                    <button key={h.id} type="button" onClick={() => onOpen(h.id)} className="max-w-full rounded-lg border border-ink-200 bg-white px-2.5 py-1.5 text-left hover:border-brand-300">
                      <span className="block truncate text-sm font-medium text-ink-900">{h.name}</span>
                      <span className="block text-xs text-ink-500">{h.units.join(', ')}</span>
                    </button>
                  ))}
                  {canManage && <Link className="btn-secondary btn-sm ml-auto" to={`/mall/floor-sections?tab=heads&store=${l.id}&show=department`}>Assign heads</Link>}
                </div>
              )}
              {!isCollapsed && (
                <div className="p-3 sm:p-4">
                  {members.length === 0 ? (
                    <div
                      className={cx(
                        'rounded-xl border-2 border-dashed py-8 px-4 text-center transition-all',
                        isLocOver
                          ? 'border-brand-500 bg-brand-50/80 text-brand-900 shadow-inner ring-2 ring-brand-300'
                          : 'border-ink-200 bg-ink-50/40 text-ink-500'
                      )}
                    >
                      <Icon name="users" size={26} className="mx-auto mb-2 text-ink-400" />
                      <p className="text-sm font-semibold text-ink-800">
                        {searching ? 'No matching employees here.' : 'No employees assigned to this location yet.'}
                      </p>
                      {canManage && (
                        <p className="mt-1 text-xs text-brand-700 font-medium">
                          Drag and drop employee cards here to assign them to {l.name} ({l.code}).
                        </p>
                      )}
                    </div>
                  ) : (
                    groupBy === 'department' ? renderDepartments(members, key, l.heads) : renderReporting(members, key)
                  )}
                </div>
              )}
            </Card>
          </div>
        );
      })}
      {unassigned.length > 0 && location === 'all' && (
        <Card className="card-pad">
          <p className="mb-2 text-sm font-semibold text-ink-800">Without a location</p>
          {renderReporting(unassigned, 'none')}
        </Card>
      )}
    </div>
  );
}

// --------------------------------------------------- move employee modal

function MoveEmployeeModal({
  employee,
  employees,
  locations,
  onClose,
  onMoved,
}: {
  employee: HierarchyNode;
  employees: HierarchyNode[];
  locations: LocationSummary[];
  onClose: () => void;
  onMoved: () => void;
}) {
  const toast = useToast();
  const [targetLocationId, setTargetLocationId] = useState<string>(employee.locationId ? String(employee.locationId) : '');
  const [managerId, setManagerId] = useState<string>(employee.managerId ? String(employee.managerId) : '');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  // Eligible managers: employees in the selected location (or root), excluding self and direct/indirect reports
  const isDescendant = (parentId: number, targetId: number): boolean => {
    if (parentId === targetId) return true;
    const directReports = employees.filter((e) => e.managerId === parentId);
    return directReports.some((r) => isDescendant(r.id, targetId));
  };

  const locIdToUse = targetLocationId ? Number(targetLocationId) : employee.locationId;
  const eligibleManagers = employees.filter(
    (m) =>
      m.id !== employee.id &&
      !isDescendant(employee.id, m.id) &&
      (m.isRoot || (locIdToUse ? m.locationId === locIdToUse : true)),
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managerId && !targetLocationId) {
      toast.error('Please select a target store location or reporting manager.');
      return;
    }
    setSaving(true);
    try {
      const selectedManager = managerId ? employees.find((m) => m.id === Number(managerId)) : null;
      const selectedLoc = targetLocationId ? locations.find((l) => l.id === Number(targetLocationId)) : null;
      const newLocId = targetLocationId ? Number(targetLocationId) : undefined;
      const newMgrId = managerId ? Number(managerId) : null;

      await api.put(`/hierarchy/employees/${employee.id}/assignment`, {
        managerId: newMgrId,
        locationId: newLocId,
        reason:
          reason.trim() ||
          (selectedLoc && selectedManager
            ? `Transferred to ${selectedLoc.code} and reassigned under ${selectedManager.name}`
            : selectedLoc
              ? `Transferred to ${selectedLoc.code} – ${selectedLoc.name}`
              : `Reassigned reporting manager to ${selectedManager?.name ?? 'manager'}`),
      });
      toast.success(
        selectedLoc
          ? `Transferred ${employee.name} to ${selectedLoc.code} – ${selectedLoc.name}.`
          : `Successfully reassigned ${employee.name} to report to ${selectedManager?.name ?? 'manager'}.`
      );
      onMoved();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open title="Move / Reassign Reporting Manager & Store" onClose={onClose} size="md">
      <form onSubmit={handleSave} className="space-y-4">
        <div className="flex items-center gap-3 rounded-xl border border-ink-200 bg-ink-50/50 p-3">
          <Avatar name={employee.name} src={employee.photoUrl} size={42} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-ink-900">{employee.name}</p>
            <p className="truncate text-xs text-ink-500">
              {employee.employeeCode} · {employee.designation ?? employee.roleName} · {employee.locationCode ?? '—'}
            </p>
            <p className="mt-0.5 text-xs text-ink-600">
              Current Manager: <span className="font-medium text-ink-800">{employee.managerName ?? 'Software Manager / Root'}</span>
            </p>
          </div>
        </div>

        <Field label="Target Store Location" hint="Move or transfer employee to another store location (e.g. BEL, DAV, SHI).">
          <select
            className="input w-full"
            value={targetLocationId}
            onChange={(e) => {
              setTargetLocationId(e.target.value);
              setManagerId('');
            }}
            disabled={saving}
          >
            <option value="">-- Keep Current Location ({employee.locationCode ?? 'None'}) --</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.code} – {loc.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Select Target Reporting Manager" required hint="Choose an authorized manager within the selected store location or the Software Manager.">
          <select
            className="input w-full"
            value={managerId}
            onChange={(e) => setManagerId(e.target.value)}
            disabled={saving}
          >
            <option value="">-- Choose New Reporting Manager --</option>
            {eligibleManagers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.employeeCode}) — {m.designation ?? m.roleName} {m.isRoot ? '· Super Admin (Root)' : ''}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Reason for Reassignment (Optional)">
          <input
            className="input w-full"
            placeholder="e.g. Store team reorganization, direct supervisor change"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={saving}
          />
        </Field>

        <div className="flex justify-end gap-2 pt-2 border-t border-ink-100">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving || !managerId}>
            {saving ? 'Saving...' : 'Confirm Reassign'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- own view

function OwnView({ me, manager, onOpen }: { me: HierarchyNode | null; manager: Partial<HierarchyNode> | null; onOpen: (id: number) => void }) {
  if (!me) return <Card className="card-pad"><EmptyState title="Profile unavailable" description="Your employee record could not be loaded." /></Card>;
  const state = WORK_STATE[me.workState];
  const att = ATTENDANCE[me.attendance.status];
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card className="card-pad">
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">My position</p>
        <button type="button" className="mt-3 flex w-full items-center gap-3 text-left" onClick={() => onOpen(me.id)}>
          <Avatar name={me.name} src={me.photoUrl} size={48} />
          <span className="min-w-0">
            <span className="block truncate font-semibold text-ink-900">{me.name}</span>
            <span className="block truncate text-sm text-ink-500">{me.employeeCode} · {me.designation ?? me.roleName}</span>
            <span className="block truncate text-xs text-ink-400">{me.department ?? 'No department'} · {me.locationCode ? `${me.locationCode} – ${me.locationName}` : 'No location'}</span>
          </span>
        </button>
        <div className="mt-4 flex flex-wrap gap-2"><Badge tone={att.tone}>{att.label}</Badge><Badge tone={state.tone}>{state.label}</Badge></div>
        <p className="mt-3 text-xs text-ink-500">Checked in {me.attendance.checkInAt ? formatTime(me.attendance.checkInAt) : '—'} · worked {minutesToHours(me.attendance.workedMinutes)} today</p>
      </Card>
      <Card className="card-pad">
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">I report to</p>
        {manager ? (
          <div className="mt-3 flex items-center gap-3">
            <Avatar name={manager.name} src={manager.photoUrl ?? null} size={48} />
            <div className="min-w-0">
              <p className="truncate font-semibold text-ink-900">{manager.name}</p>
              <p className="truncate text-sm text-ink-500">{manager.employeeCode} · {manager.designation ?? '—'}{manager.locationCode ? ` · ${manager.locationCode}` : ''}</p>
            </div>
          </div>
        ) : (
          <p className="mt-3 text-sm text-ink-500">No reporting manager assigned.</p>
        )}
      </Card>
    </div>
  );
}

// --------------------------------------------------------------- live view

function LiveView({ nodes, onOpen, generatedAt, onRefresh }: { nodes: HierarchyNode[]; onOpen: (id: number) => void; generatedAt: string; onRefresh: () => void }) {
  const [state, setState] = useState<WorkState | 'all'>('all');
  const counts = useMemo(() => {
    const map = new Map<WorkState, number>();
    for (const n of nodes) map.set(n.workState, (map.get(n.workState) ?? 0) + 1);
    return map;
  }, [nodes]);
  const order: WorkState[] = ['working', 'in_meeting', 'on_break', 'inactive', 'online_not_checked_in', 'offline', 'checked_out', 'on_leave', 'not_logged_in'];
  const list = nodes
    .filter((n) => state === 'all' || n.workState === state)
    .sort((a, b) => order.indexOf(a.workState) - order.indexOf(b.workState) || a.name.localeCompare(b.name));
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-3">
        <button type="button" className={cx('rounded-full border px-3 py-1 text-xs', state === 'all' ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600')} onClick={() => setState('all')}>
          All ({nodes.length})
        </button>
        {order.filter((s) => counts.get(s)).map((s) => (
          <button key={s} type="button" onClick={() => setState(s)}
            className={cx('flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs', state === s ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600')}>
            <span className={cx('h-2 w-2 rounded-full', WORK_STATE[s].dot)} /> {WORK_STATE[s].label} ({counts.get(s)})
          </button>
        ))}
        <span className="ml-auto flex items-center gap-2 text-xs text-ink-400">
          Updated {formatTime(generatedAt)} · refreshes every 30 s
          <button type="button" className="rounded p-1 hover:bg-ink-100" onClick={onRefresh} aria-label="Refresh"><Icon name="refresh" size={14} /></button>
        </span>
      </div>
      {list.length === 0 ? (
        <EmptyState title="No employees" description="Nobody matches these filters." />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr><th>Employee</th><th>Location</th><th>Status</th><th>Section in use</th><th>Login</th><th>Logout</th><th>Last activity</th><th>Worked today</th></tr>
            </thead>
            <tbody>
              {list.map((n) => (
                <tr key={n.id} className="cursor-pointer hover:bg-ink-50" onClick={() => onOpen(n.id)}>
                  <td>
                    <div className="flex items-center gap-2">
                      <Avatar name={n.name} src={n.photoUrl} size={28} online={n.presence?.online} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink-800">{n.name}</p>
                        <p className="truncate text-[11px] text-ink-400">{n.employeeCode} · {n.designation ?? n.roleName}</p>
                      </div>
                    </div>
                  </td>
                  <td className="text-xs">{n.locationCode ?? '—'}</td>
                  <td><Badge tone={WORK_STATE[n.workState].tone}>{WORK_STATE[n.workState].label}</Badge></td>
                  <td className="text-xs">{moduleLabel(n.currentModule)}</td>
                  <td className="whitespace-nowrap text-xs">{n.attendance.checkInAt ? formatTime(n.attendance.checkInAt) : n.lastLoginAt ? formatDateTime(n.lastLoginAt) : '—'}</td>
                  <td className="whitespace-nowrap text-xs">{n.attendance.checkOutAt ? formatTime(n.attendance.checkOutAt) : n.lastLogoutAt ? formatDateTime(n.lastLogoutAt) : '—'}</td>
                  <td className="whitespace-nowrap text-xs">{n.presence?.lastActiveAt ? relativeTime(n.presence.lastActiveAt) : '—'}</td>
                  <td className="whitespace-nowrap text-xs font-medium">{n.attendance.workedMinutes ? minutesToHours(n.attendance.workedMinutes) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-ink-100 px-4 py-2 text-[11px] text-ink-400">
        Status comes from attendance check-in and the employee's real activity in the app. "Section in use" is the page they have open (updated when they navigate); nothing on the page is recorded.
      </p>
    </Card>
  );
}

// ---------------------------------------------------------- analytics view

function AnalyticsView({ location }: { location: number | 'all' }) {
  const [preset, setPreset] = useState('today');
  const [custom, setCustom] = useState(() => ({ from: localDay(-6), to: localDay(0) }));
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const range = preset === 'custom' ? custom : presetRange(preset);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams({ from: range.from, to: range.to });
    if (location !== 'all') params.set('locationId', String(location));
    api.get<Analytics>(`/hierarchy/analytics?${params.toString()}`)
      .then((result) => { if (!cancelled) { setData(result); setError(null); } })
      .catch((caught) => { if (!cancelled) setError(errorMessage(caught)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [range.from, range.to, location]);

  const o = data?.overall;
  return (
    <div className="space-y-4">
      <Card className="card-pad flex flex-wrap items-end gap-3">
        <Field label="Period">
          <select className="input w-auto" value={preset} onChange={(e) => setPreset(e.target.value)}>
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="week">This week</option>
            <option value="month">This month</option>
            <option value="custom">Custom range</option>
          </select>
        </Field>
        {preset === 'custom' && (
          <>
            <Field label="From"><input type="date" className="input w-auto" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></Field>
            <Field label="To"><input type="date" className="input w-auto" value={custom.to} min={custom.from} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></Field>
          </>
        )}
        <p className="pb-2 text-xs text-ink-500">
          {formatDate(range.from)}{range.to !== range.from ? ` – ${formatDate(range.to)}` : ''}{location === 'all' ? ' · all permitted locations' : ''}
        </p>
      </Card>

      {error ? <Card className="card-pad"><EmptyState title="Analytics unavailable" description={error} /></Card>
        : !data || !o ? <Card className="card-pad"><Skeleton lines={6} /></Card>
        : (
          <div className={cx('space-y-4', loading && 'opacity-60')}>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
              <StatCard label="Total employees" value={o.employees} />
              <StatCard label="Present (employee-days)" value={o.present} tone="success" />
              <StatCard label="Absent (employee-days)" value={o.absent} tone="danger" />
              <StatCard label="On leave (employee-days)" value={o.onLeave} tone="brand" />
              <StatCard label="Working now" value={o.workingNow} tone="success" />
              <StatCard label="Offline now" value={o.offlineNow} tone="neutral" />
              <StatCard label="Late arrivals" value={o.lateArrivals} tone="warning" />
              <StatCard label="Early departures" value={o.earlyDepartures} tone="warning" />
              <StatCard label="Total working hours" value={minutesToHours(o.totalWorkedMinutes)} />
              <StatCard label="Average per present day" value={minutesToHours(o.averageWorkedMinutes)} />
              <StatCard label="Attendance" value={pct(o.attendancePercent)} tone="brand" hint="Present ÷ expected working days" />
              <StatCard label="Days in range" value={data.range.days} tone="neutral" />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="card-pad">
                <p className="mb-2 text-sm font-semibold text-ink-800">Attendance % by location</p>
                <BarChart data={data.locations.map((l) => ({ label: l.code, value: l.attendancePercent ?? 0 }))} suffix="%" />
              </Card>
              <Card className="card-pad">
                <p className="mb-2 text-sm font-semibold text-ink-800">Daily attendance %</p>
                <LineChart data={data.daily.map((d) => ({ label: d.date.slice(5), value: d.attendancePercent ?? 0 }))} suffix="%" />
              </Card>
            </div>

            <Card>
              <p className="border-b border-ink-100 px-4 py-3 text-sm font-semibold text-ink-800">Location comparison</p>
              <div className="overflow-x-auto">
                <table className="table-base">
                  <thead><tr><th>Location</th><th>Employees</th><th>Present</th><th>Absent</th><th>Leave</th><th>Late</th><th>Early out</th><th>Working now</th><th>Total hours</th><th>Avg / day</th><th>Attendance</th></tr></thead>
                  <tbody>
                    {data.locations.map((l) => (
                      <tr key={l.id}>
                        <td className="font-medium text-ink-800">{l.code} <span className="text-xs font-normal text-ink-400">{l.name}</span></td>
                        <td>{l.employees}</td><td>{l.present}</td><td>{l.absent}</td><td>{l.onLeave}</td><td>{l.lateArrivals}</td><td>{l.earlyDepartures}</td>
                        <td>{l.workingNow}</td><td>{minutesToHours(l.totalWorkedMinutes)}</td><td>{minutesToHours(l.averageWorkedMinutes)}</td>
                        <td className="font-semibold">{pct(l.attendancePercent)}</td>
                      </tr>
                    ))}
                    {data.locations.length > 1 && (
                      <tr className="bg-ink-50 font-semibold">
                        <td>All</td><td>{o.employees}</td><td>{o.present}</td><td>{o.absent}</td><td>{o.onLeave}</td><td>{o.lateArrivals}</td><td>{o.earlyDepartures}</td>
                        <td>{o.workingNow}</td><td>{minutesToHours(o.totalWorkedMinutes)}</td><td>{minutesToHours(o.averageWorkedMinutes)}</td><td>{pct(o.attendancePercent)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card>
              <p className="border-b border-ink-100 px-4 py-3 text-sm font-semibold text-ink-800">Department-wise attendance</p>
              {data.departments.length === 0 ? <EmptyState title="No data" description="No employees in this selection." /> : (
                <div className="overflow-x-auto">
                  <table className="table-base">
                    <thead><tr><th>Department</th><th>Location</th><th>Employees</th><th>Present</th><th>Absent</th><th>Leave</th><th>Late</th><th>Avg / day</th><th>Attendance</th></tr></thead>
                    <tbody>
                      {data.departments.map((d) => (
                        <tr key={`${d.locationId}-${d.department}`}>
                          <td className="font-medium text-ink-800">{d.department}</td>
                          <td className="text-xs">{data.locations.find((l) => l.id === d.locationId)?.code ?? '—'}</td>
                          <td>{d.employees}</td><td>{d.present}</td><td>{d.absent}</td><td>{d.onLeave}</td><td>{d.lateArrivals}</td>
                          <td>{minutesToHours(d.averageWorkedMinutes)}</td><td className="font-semibold">{pct(d.attendancePercent)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card>
              <p className="border-b border-ink-100 px-4 py-3 text-sm font-semibold text-ink-800">Login and logout records <span className="font-normal text-ink-400">({data.logins.length}{data.logins.length === 300 ? ', latest 300' : ''})</span></p>
              {data.logins.length === 0 ? <EmptyState title="No sign-ins" description="Nobody signed in during this period." /> : (
                <div className="max-h-96 overflow-auto">
                  <table className="table-base">
                    <thead><tr><th>Employee</th><th>Location</th><th>Login</th><th>Logout</th><th>Duration</th><th>Ended by</th></tr></thead>
                    <tbody>
                      {data.logins.map((l, i) => (
                        <tr key={`${l.employeeId}-${l.loginAt}-${i}`}>
                          <td><span className="font-medium text-ink-800">{l.name}</span> <span className="text-[11px] text-ink-400">{l.employeeCode}</span></td>
                          <td className="text-xs">{l.locationCode ?? '—'}</td>
                          <td className="whitespace-nowrap text-xs">{formatDateTime(l.loginAt)}</td>
                          <td className="whitespace-nowrap text-xs">{l.logoutAt ? formatDateTime(l.logoutAt) : <Badge tone="success">Signed in</Badge>}</td>
                          <td className="text-xs">{l.logoutAt ? minutesToHours(l.durationMinutes) : '—'}</td>
                          <td className="text-xs">{l.logoutReason ? titleize(l.logoutReason) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            <p className="text-[11px] text-ink-400">
              Calculated from attendance records, approved leave and holidays. Expected days count from each employee's joining date up to today;
              today counts as absent until the employee checks in.
            </p>
          </div>
        )}
    </div>
  );
}

// ---------------------------------------------------------- profile drawer

function ProfileDrawer({ employeeId, canManage, employees, locations, onClose, onChanged }: {
  employeeId: number; canManage: boolean; employees: HierarchyNode[]; locations: LocationSummary[]; onClose: () => void; onChanged: () => void;
}) {
  const toast = useToast();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [managerId, setManagerId] = useState<string>('');
  const [locationId, setLocationId] = useState<string>('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const fetchDetail = useCallback(() => {
    api.get<Detail>(`/hierarchy/employees/${employeeId}`)
      .then((d) => {
        setDetail(d);
        setManagerId(d.employee.managerId ? String(d.employee.managerId) : '');
        setLocationId(d.employee.locationId ? String(d.employee.locationId) : '');
      })
      .catch((caught) => setError(errorMessage(caught)));
  }, [employeeId]);
  useEffect(() => { setDetail(null); setError(null); fetchDetail(); }, [fetchDetail]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    if (!detail) return;
    const body: Record<string, unknown> = { reason: reason.trim() || undefined };
    if (managerId && Number(managerId) !== detail.employee.managerId) body.managerId = Number(managerId);
    if (locationId && Number(locationId) !== detail.employee.locationId) body.locationId = Number(locationId);
    if (!('managerId' in body) && !('locationId' in body)) { toast.info('Nothing changed'); return; }
    setSaving(true);
    try {
      await api.put(`/hierarchy/employees/${employeeId}/assignment`, body);
      setReason('');
      fetchDetail();
      onChanged();
    } catch (caught) {
      toast.error(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const e = detail?.employee;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Employee profile">
      <button type="button" className="absolute inset-0 bg-ink-900/40" onClick={onClose} aria-label="Close" />
      <aside className="relative flex h-full w-full max-w-md flex-col overflow-y-auto bg-white shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-ink-100 bg-white px-5 py-3">
          <p className="text-sm font-semibold text-ink-800">Employee profile</p>
          <button type="button" className="rounded p-1 text-ink-500 hover:bg-ink-100" onClick={onClose} aria-label="Close"><Icon name="close" size={18} /></button>
        </div>
        {error ? <div className="p-5"><EmptyState title="Unavailable" description={error} /></div> : !detail || !e ? <div className="p-5"><Skeleton lines={10} /></div> : (
          <div className="space-y-5 p-5">
            <div className="flex items-center gap-3">
              <Avatar name={e.name} src={e.photoUrl} size={56} online={e.presence?.online} />
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-ink-900">{e.name}</p>
                <p className="truncate text-sm text-ink-500">{e.designation ?? e.roleName}</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <Badge tone={WORK_STATE[e.workState].tone}>{WORK_STATE[e.workState].label}</Badge>
                  <Badge tone={ATTENDANCE[e.attendance.status].tone}>{ATTENDANCE[e.attendance.status].label}</Badge>
                </div>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              {[
                ['Employee ID', e.employeeCode],
                ['Role', e.roleName],
                ['Department', e.department ?? '—'],
                ['Location', e.locationCode ? `${e.locationCode} – ${e.locationName}` : '—'],
                ['Reporting manager', e.managerName ?? (e.isRoot ? 'Top of hierarchy' : '—')],
                ['Direct reports', String(e.directReports)],
                ['Checked in', e.attendance.checkInAt ? formatTime(e.attendance.checkInAt) : '—'],
                ['Checked out', e.attendance.checkOutAt ? formatTime(e.attendance.checkOutAt) : '—'],
                ['Last login', e.lastLoginAt ? formatDateTime(e.lastLoginAt) : '—'],
                ['Last logout', e.lastLogoutAt ? formatDateTime(e.lastLogoutAt) : '—'],
                ['Last activity', e.presence?.lastActiveAt ? relativeTime(e.presence.lastActiveAt) : '—'],
                ['Section in use', moduleLabel(e.currentModule)],
                ['Worked today', minutesToHours(e.attendance.workedMinutes)],
                ['Email', e.email ?? '—'],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[11px] uppercase tracking-wide text-ink-400">{label}</dt>
                  <dd className="truncate text-ink-800" title={value}>{value}</dd>
                </div>
              ))}
            </dl>

            <section>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">Responsibilities</p>
              <div className="flex flex-wrap gap-1.5">{e.responsibilities.map((r) => <span key={r} className="rounded-full bg-ink-100 px-2.5 py-1 text-xs text-ink-700">{r}</span>)}</div>
            </section>

            {canManage && !e.isRoot && (
              <section className="rounded-xl border border-brand-200 bg-brand-50/40 p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-brand-700">Change reporting / location</p>
                <div className="space-y-2">
                  <Field label="Reporting manager">
                    <select className="input" value={managerId} onChange={(ev) => setManagerId(ev.target.value)}>
                      {employees.filter((x) => x.id !== e.id).sort((a, b) => Number(b.isRoot) - Number(a.isRoot) || a.name.localeCompare(b.name)).map((x) => (
                        <option key={x.id} value={x.id}>{x.name} ({x.employeeCode}{x.locationCode ? ` · ${x.locationCode}` : ''}){x.isRoot ? ' – Software Manager' : ''}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Location">
                    <select className="input" value={locationId} onChange={(ev) => setLocationId(ev.target.value)}>
                      {locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Reason (kept in history)">
                    <input className="input" value={reason} maxLength={160} onChange={(ev) => setReason(ev.target.value)} placeholder="e.g. Transferred to Davanagere store" />
                  </Field>
                  <button type="button" className="btn-primary w-full" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save assignment'}</button>
                </div>
              </section>
            )}

            {detail.directReports.length > 0 && (
              <section>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">Direct reports ({detail.directReports.length})</p>
                <ul className="space-y-1 text-sm">{detail.directReports.map((r) => <li key={r.id} className="flex justify-between"><span className="text-ink-800">{r.name}</span><span className="text-xs text-ink-400">{r.employeeCode} · {r.locationCode ?? '—'}</span></li>)}</ul>
              </section>
            )}

            <section>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">Attendance – last 14 days</p>
              {detail.attendance.length === 0 ? <p className="text-sm text-ink-400">No attendance records.</p> : (
                <table className="w-full text-xs">
                  <thead className="text-left text-ink-400"><tr><th className="py-1">Date</th><th>In</th><th>Out</th><th>Worked</th><th /></tr></thead>
                  <tbody className="divide-y divide-ink-100">
                    {detail.attendance.map((a) => (
                      <tr key={a.date}>
                        <td className="py-1.5">{formatDate(a.date)}</td><td>{formatTime(a.checkInAt)}</td><td>{a.checkOutAt ? formatTime(a.checkOutAt) : '—'}</td><td>{minutesToHours(a.workedMinutes)}</td>
                        <td className="text-right">{a.isLate && <Badge tone="warning">Late</Badge>} {a.earlyDeparture && <Badge tone="warning">Early</Badge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">Recent sessions</p>
              {detail.sessions.length === 0 ? <p className="text-sm text-ink-400">No sign-ins recorded.</p> : (
                <ul className="space-y-1.5 text-xs">
                  {detail.sessions.map((s, i) => (
                    <li key={i} className="flex justify-between gap-2">
                      <span>{formatDateTime(s.loginAt)} → {s.logoutAt ? formatTime(s.logoutAt) : <span className="text-emerald-600">signed in</span>}</span>
                      <span className="text-ink-400">{[s.browser, s.os].filter(Boolean).join(' · ')}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">Reporting history</p>
              {detail.reportingHistory.length === 0 ? <p className="text-sm text-ink-400">No changes recorded.</p> : (
                <ol className="space-y-2 border-l-2 border-ink-100 pl-3 text-xs">
                  {detail.reportingHistory.map((h, i) => (
                    <li key={i}>
                      <p className="text-ink-800">Reports to <b>{h.managerName ?? 'nobody (top)'}</b>{h.previousManagerName ? <span className="text-ink-500"> (was {h.previousManagerName})</span> : null}</p>
                      <p className="text-ink-400">{formatDateTime(h.from)}{h.to ? ` – ${formatDateTime(h.to)}` : ' – current'} · {h.reason ?? titleize(h.source)}{h.assignedBy ? ` · by ${h.assignedBy}` : ''}</p>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        )}
      </aside>
    </div>
  );
}

// ------------------------------------------- location managers / HR modal

function LocationPeopleModal({ location, kind, employees, onClose, onSaved }: {
  location: LocationSummary; kind: 'managers' | 'hr'; employees: HierarchyNode[]; onClose: () => void; onSaved: () => void;
}) {
  const toast = useToast();
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const isHr = kind === 'hr';

  useEffect(() => {
    api.get<{ managers?: { id: number }[]; hr?: { id: number }[] }>(`/hierarchy/locations/${location.id}/${kind}`)
      .then((r) => setSelected(new Set((isHr ? r.hr : r.managers)?.map((m) => m.id) ?? [])))
      .catch((caught) => { toast.error(errorMessage(caught)); setSelected(new Set()); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.id, kind]);

  const candidates = employees
    .filter((e) => !e.isRoot && (!isHr || e.roleSlug.startsWith('hr_') || selected?.has(e.id)) && `${e.name} ${e.employeeCode}`.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(b.locationId === location.id) - Number(a.locationId === location.id) || b.roleLevel - a.roleLevel || a.name.localeCompare(b.name));

  const save = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await api.put(`/hierarchy/locations/${location.id}/${kind}`, { employeeIds: [...selected] });
      toast.success(`${isHr ? 'HR' : 'Managers'} for ${location.code} saved`);
      onSaved();
      onClose();
    } catch (caught) {
      toast.error(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`${isHr ? 'Location HR' : 'Location managers'} – ${location.code}`}
      description={isHr
        ? `Only these HR people handle ${location.code} leave approvals and HR work, and they see ${location.code} employees. HR of other locations no longer receive ${location.code} requests. Only employees with an HR role are listed.`
        : 'Selected employees can track this location’s employees, attendance and reports. Give them the Location Manager (or Store Manager) role in Employees so they have tracking permissions.'}
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={saving || !selected} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button></>}
    >
      <input className="input mb-3" placeholder="Search employees" value={filter} onChange={(e) => setFilter(e.target.value)} />
      {!selected ? <Skeleton lines={5} /> : candidates.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-500">{isHr ? 'No employees with an HR role yet. Give someone the HR Manager role in Employees first.' : 'No employees match.'}</p>
      ) : (
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {candidates.map((e) => (
            <li key={e.id}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-ink-50">
                <input type="checkbox" checked={selected.has(e.id)} onChange={() => setSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(e.id)) next.delete(e.id);
                  else next.add(e.id);
                  return next;
                })} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink-800">{e.name}</span>
                  <span className="block truncate text-[11px] text-ink-400">{e.employeeCode} · {e.roleName} · {e.locationCode ?? '—'}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

// ------------------------------------------------------ add / delete location

function AddLocationModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ name: '', code: '', city: '', state: 'Karnataka' });
  const [saving, setSaving] = useState(false);
  const valid = form.name.trim().length >= 2 && /^[A-Za-z0-9]{2,12}$/.test(form.code.trim());
  const save = async () => {
    setSaving(true);
    try {
      await api.post('/employees/locations', {
        name: form.name.trim(), code: form.code.trim().toUpperCase(), city: form.city.trim() || undefined, state: form.state.trim() || undefined, timezone: 'Asia/Kolkata',
      });
      toast.success(`Location ${form.code.trim().toUpperCase()} added`);
      onSaved();
      onClose();
    } catch (caught) {
      toast.error(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Add location" description="The new location appears in the hierarchy, employee forms, attendance and analytics."
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={!valid || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Add location'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required><input className="input" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Hubballi Store" /></Field>
        <Field label="Code" required hint="2–12 letters or digits"><input className="input uppercase" value={form.code} maxLength={12} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="e.g. HUB" /></Field>
        <Field label="City"><input className="input" value={form.city} maxLength={80} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
        <Field label="State"><input className="input" value={form.state} maxLength={80} onChange={(e) => setForm({ ...form, state: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function DeleteLocationModal({ location, others, onClose, onDeleted }: { location: LocationSummary; others: LocationSummary[]; onClose: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const [moveTo, setMoveTo] = useState<string>(() => String(others.find((l) => l.code === 'HQ')?.id ?? others[0]?.id ?? ''));
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const needsTarget = location.total > 0;
  const ok = others.length > 0 && confirm.trim().toUpperCase() === location.code.toUpperCase() && (!needsTarget || Boolean(moveTo));
  const remove = async () => {
    setSaving(true);
    try {
      const query = needsTarget ? `?moveTo=${moveTo}` : '';
      const result = await api.del<{ outcome: 'removed' | 'archived'; moved: number; movedTo: string | null }>(`/employees/locations/${location.id}${query}`);
      toast.success(`${location.code} deleted${result.moved ? ` · ${result.moved} employee(s) moved to ${result.movedTo}` : ''}`);
      onDeleted();
      onClose();
    } catch (caught) {
      toast.error(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Delete ${location.code} – ${location.name}`}
      description="The location disappears from the hierarchy, forms and analytics. Attendance, leave and audit history are kept."
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-danger" disabled={!ok || saving} onClick={() => void remove()}>{saving ? 'Deleting…' : 'Delete location'}</button></>}>
      <div className="space-y-3">
        {others.length === 0 ? <p className="text-sm text-red-600">The last location cannot be deleted.</p> : needsTarget ? (
          <Field label={`Move its ${location.total} employee(s) to`} required>
            <select className="input" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
              {others.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
            </select>
          </Field>
        ) : <p className="text-sm text-ink-600">No employees are assigned to this location.</p>}
        <Field label={`Type ${location.code} to confirm`} required>
          <input className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
        </Field>
      </div>
    </Modal>
  );
}
