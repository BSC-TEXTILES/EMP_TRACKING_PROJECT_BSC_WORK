import { useMemo, useState, type ReactNode } from 'react';
import { Icon } from '../../components/icons';
import { Card, EmptyState } from '../../components/ui';
import { DataTable, ListToolbar, StatusPill, matchesSearch, matchesStatus, type Column } from './DataTable';
import type { DeleteRequest, DepartmentRow, DesignationRow, EditorRequest, FloorRow, LocationRow, MasterData, Permissions, SectionRow, StatusRequest } from './types';
import type { BulkDeleteRequest } from './BulkDeleteDialog';
import type { MasterImportKind } from './ImportMasterModal';

interface TabProps {
  data: MasterData;
  perms: Permissions;
  onEdit: (request: EditorRequest) => void;
  onStatus: (request: StatusRequest) => void;
  onDelete: (request: DeleteRequest) => void;
  onBulkDelete?: (request: BulkDeleteRequest) => void;
  onImportSections?: () => void;
  onImportKind?: (kind: MasterImportKind) => void;
}

function RowActions({ canEdit, active, onEdit, onToggle, onDelete, extra }: { canEdit: boolean; active: boolean; onEdit: () => void; onToggle: () => void; onDelete: () => void; extra?: ReactNode }) {
  if (!canEdit) return <span className="text-xs text-ink-400">View only</span>;
  return (
    <div className="inline-flex flex-wrap justify-end gap-1.5">
      {extra}
      <button type="button" className="btn-secondary btn-sm" onClick={onEdit}>
        Edit
      </button>
      <button type="button" className={active ? 'btn-ghost btn-sm text-amber-700 hover:bg-amber-50' : 'btn-ghost btn-sm text-brand-700'} onClick={onToggle}>
        {active ? 'Deactivate' : 'Activate'}
      </button>
      <button type="button" className="btn-danger btn-sm" onClick={onDelete}>
        Delete
      </button>
    </div>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="btn-primary" onClick={onClick}>
      <Icon name="plus" size={16} />
      {label}
    </button>
  );
}

function LocationFilter({ data, value, onChange }: { data: MasterData; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="label">Location</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All permitted locations</option>
        {data.locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.code} – {l.name}
            {l.isActive ? '' : ' (inactive)'}
          </option>
        ))}
      </select>
    </label>
  );
}

const count = (v: number) => <span className="tabular-nums">{v.toLocaleString('en-IN')}</span>;

// ---------------------------------------------------------------- Locations
export function LocationsTab({ data, perms, onEdit, onStatus, onDelete, onBulkDelete }: TabProps) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const rows = useMemo(
    () => data.locations.filter((l) => matchesStatus(l.isActive, status) && matchesSearch(search, l.name, l.code, l.city, l.state)),
    [data.locations, search, status],
  );
  const columns: Column<LocationRow>[] = [
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono font-semibold text-brand-800">{r.code}</span>, sortValue: (r) => r.code },
    { key: 'name', header: 'Location', render: (r) => <span className="font-medium text-ink-900">{r.name}</span>, sortValue: (r) => r.name },
    { key: 'city', header: 'City / State', render: (r) => [r.city, r.state].filter(Boolean).join(', ') || '—', sortValue: (r) => r.city ?? '' },
    { key: 'floors', header: 'Floors', render: (r) => count(r.floorCount), sortValue: (r) => r.floorCount, align: 'right' },
    { key: 'sections', header: 'Sections', render: (r) => count(r.sectionCount), sortValue: (r) => r.sectionCount, align: 'right' },
    { key: 'employees', header: 'Active staff', render: (r) => count(r.activeEmployeeCount), sortValue: (r) => r.activeEmployeeCount, align: 'right' },
    { key: 'status', header: 'Status', render: (r) => <StatusPill active={r.isActive} />, sortValue: (r) => (r.isActive ? 0 : 1) },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <RowActions
          canEdit={perms.locations}
          active={r.isActive}
          onEdit={() => onEdit({ kind: 'location', record: r })}
          onToggle={() => onStatus({ kind: 'location', record: r })}
          onDelete={() => onDelete({ kind: 'location', record: r })}
          extra={
            perms.structure && r.isActive ? (
              <button type="button" className="btn-ghost btn-sm" onClick={() => onEdit({ kind: 'floor', preset: { locationId: r.id } })}>
                Add floor
              </button>
            ) : undefined
          }
        />
      ),
    },
  ];
  return (
    <Card>
      <ListToolbar
        search={search}
        onSearch={setSearch}
        status={status}
        onStatus={setStatus}
        placeholder="Name, code or city"
        action={perms.locations ? <AddButton label="Add location" onClick={() => onEdit({ kind: 'location' })} /> : undefined}
      />
      <DataTable
        caption="Locations"
        rows={rows}
        columns={columns}
        initialSort={{ key: 'name', dir: 'asc' }}
        selectedIds={perms.locations ? selectedIds : undefined}
        onSelectionChange={perms.locations ? setSelectedIds : undefined}
        bulkActions={
          perms.locations && onBulkDelete ? (
            <button type="button" className="btn-danger btn-sm" onClick={() => { onBulkDelete({ kind: 'location', ids: selectedIds }); setSelectedIds([]); }}>
              Bulk Delete ({selectedIds.length})
            </button>
          ) : undefined
        }
        empty={
          <EmptyState
            title={data.locations.length ? 'No locations match these filters' : 'No locations yet'}
            description={data.locations.length ? 'Clear the search or status filter to see every location.' : 'Add your first store location to start building floors and sections.'}
            action={!data.locations.length && perms.locations ? <AddButton label="Add location" onClick={() => onEdit({ kind: 'location' })} /> : undefined}
          />
        }
      />
    </Card>
  );
}

// ---------------------------------------------------------------- Floors
export function FloorsTab({ data, perms, onEdit, onStatus, onDelete, onBulkDelete, onImportKind }: TabProps) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [locationId, setLocationId] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const sectionCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const s of data.sections) if (s.isActive && s.floorId) map.set(s.floorId, (map.get(s.floorId) ?? 0) + 1);
    return map;
  }, [data.sections]);
  const rows = useMemo(
    () =>
      data.floors.filter(
        (f) => matchesStatus(f.isActive, status) && (!locationId || f.locationId === null || String(f.locationId) === locationId) && matchesSearch(search, f.name, f.code, f.locationName, f.locationCode),
      ),
    [data.floors, search, status, locationId],
  );
  const columns: Column<FloorRow>[] = [
    {
      key: 'location',
      header: 'Location',
      render: (r) => <span className="whitespace-nowrap text-xs font-medium text-ink-700">{r.locationCode ? `${r.locationCode} – ${r.locationName}` : '—'}</span>,
      sortValue: (r) => `${r.locationName ?? ''} ${String(r.sortOrder).padStart(3, '0')}`,
    },
    { key: 'name', header: 'Floor', render: (r) => <span className="font-medium text-ink-900">{r.name}</span>, sortValue: (r) => r.name },
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span>, sortValue: (r) => r.code },
    { key: 'order', header: 'Order', render: (r) => count(r.sortOrder), sortValue: (r) => r.sortOrder, align: 'right' },
    { key: 'sections', header: 'Sections', render: (r) => count(sectionCounts.get(r.id) ?? 0), sortValue: (r) => sectionCounts.get(r.id) ?? 0, align: 'right' },
    { key: 'employees', header: 'Active staff', render: (r) => count(r.employeeCount), sortValue: (r) => r.employeeCount, align: 'right' },
    { key: 'status', header: 'Status', render: (r) => <StatusPill active={r.isActive} />, sortValue: (r) => (r.isActive ? 0 : 1) },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <RowActions
          canEdit={perms.structure}
          active={r.isActive}
          onEdit={() => onEdit({ kind: 'floor', record: r })}
          onToggle={() => onStatus({ kind: 'floor', record: r })}
          onDelete={() => onDelete({ kind: 'floor', record: r })}
          extra={
            r.isActive ? (
              <button type="button" className="btn-ghost btn-sm" onClick={() => onEdit({ kind: 'section', preset: { locationId: r.locationId ?? undefined, floorId: r.id } })}>
                Add section
              </button>
            ) : undefined
          }
        />
      ),
    },
  ];
  return (
    <Card>
      <ListToolbar
        search={search}
        onSearch={setSearch}
        status={status}
        onStatus={setStatus}
        placeholder="Floor name or code"
        action={
          perms.structure ? (
            <div className="flex flex-wrap items-center gap-2">
              {onImportKind && (
                <button type="button" className="btn-secondary" onClick={() => onImportKind('floor')}>
                  <Icon name="file" size={16} />
                  Import floors
                </button>
              )}
              <AddButton label="Add floor" onClick={() => onEdit({ kind: 'floor', preset: { locationId: locationId ? Number(locationId) : undefined } })} />
            </div>
          ) : undefined
        }
      >
        <LocationFilter data={data} value={locationId} onChange={setLocationId} />
      </ListToolbar>
      <DataTable
        caption="Floors"
        rows={rows}
        columns={columns}
        initialSort={{ key: 'location', dir: 'asc' }}
        selectedIds={perms.structure ? selectedIds : undefined}
        onSelectionChange={perms.structure ? setSelectedIds : undefined}
        bulkActions={
          perms.structure && onBulkDelete ? (
            <button type="button" className="btn-danger btn-sm" onClick={() => { onBulkDelete({ kind: 'floor', ids: selectedIds }); setSelectedIds([]); }}>
              Bulk Delete ({selectedIds.length})
            </button>
          ) : undefined
        }
        empty={
          <EmptyState
            title={data.floors.length ? 'No floors match these filters' : 'No floors yet'}
            description={data.floors.length ? 'Try another location or clear the search.' : 'Add a floor to a location, then add its sections.'}
            action={!data.floors.length && perms.structure ? <AddButton label="Add floor" onClick={() => onEdit({ kind: 'floor' })} /> : undefined}
          />
        }
      />
    </Card>
  );
}

// ---------------------------------------------------------------- Sections
export function SectionsTab({ data, perms, onEdit, onStatus, onDelete, onBulkDelete, onImportSections }: TabProps) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const floorOptions = data.floors.filter((f) => !locationId || f.locationId === null || String(f.locationId) === locationId);
  const rows = useMemo(
    () =>
      data.sections.filter(
        (s) =>
          matchesStatus(s.isActive, status) &&
          (!locationId || String(s.locationId) === locationId) &&
          (!floorId || String(s.floorId) === floorId) &&
          matchesSearch(search, s.name, s.code, s.departmentName, s.floorName),
      ),
    [data.sections, search, status, locationId, floorId],
  );
  const floorOrder = useMemo(() => new Map(data.floors.map((f) => [f.id, f.sortOrder])), [data.floors]);
  const columns: Column<SectionRow>[] = [
    {
      key: 'location',
      header: 'Location / Floor',
      render: (r) => (
        <span className="whitespace-nowrap text-xs">
          <span className="font-medium text-ink-700">{r.locationCode ?? '—'}</span>
          <span className="text-ink-500"> · {r.floorName ?? 'No floor'}</span>
        </span>
      ),
      sortValue: (r) => `${r.locationName ?? ''} ${String(floorOrder.get(r.floorId ?? 0) ?? 999).padStart(3, '0')} ${r.name}`,
    },
    { key: 'name', header: 'Section', render: (r) => <span className="font-medium text-ink-900">{r.name}</span>, sortValue: (r) => r.name },
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span>, sortValue: (r) => r.code },
    { key: 'department', header: 'Department', render: (r) => r.departmentName ?? <span className="text-ink-400">None</span>, sortValue: (r) => r.departmentName ?? '' },
    { key: 'employees', header: 'Active staff', render: (r) => count(r.employeeCount), sortValue: (r) => r.employeeCount, align: 'right' },
    { key: 'status', header: 'Status', render: (r) => <StatusPill active={r.isActive} />, sortValue: (r) => (r.isActive ? 0 : 1) },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <RowActions canEdit={perms.structure} active={r.isActive} onEdit={() => onEdit({ kind: 'section', record: r })} onToggle={() => onStatus({ kind: 'section', record: r })} onDelete={() => onDelete({ kind: 'section', record: r })} />
      ),
    },
  ];
  return (
    <Card>
      <ListToolbar
        search={search}
        onSearch={setSearch}
        status={status}
        onStatus={setStatus}
        placeholder="Section, code or department"
        action={
          perms.structure ? (
            <div className="flex flex-wrap items-center gap-2">
              {onImportSections && (
                <button type="button" className="btn-secondary" onClick={onImportSections}>
                  <Icon name="file" size={16} />
                  Import sections
                </button>
              )}
              <AddButton
                label="Add section"
                onClick={() => onEdit({ kind: 'section', preset: { locationId: locationId ? Number(locationId) : undefined, floorId: floorId ? Number(floorId) : undefined } })}
              />
            </div>
          ) : undefined
        }
      >
        <LocationFilter
          data={data}
          value={locationId}
          onChange={(v) => {
            setLocationId(v);
            setFloorId('');
          }}
        />
        <label className="block">
          <span className="label">Floor</span>
          <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
            <option value="">All floors</option>
            {floorOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {locationId ? f.name : `${f.locationCode ?? '—'} · ${f.name}`}
                {f.isActive ? '' : ' (inactive)'}
              </option>
            ))}
          </select>
        </label>
      </ListToolbar>
      <DataTable
        caption="Sections"
        rows={rows}
        columns={columns}
        initialSort={{ key: 'location', dir: 'asc' }}
        selectedIds={perms.structure ? selectedIds : undefined}
        onSelectionChange={perms.structure ? setSelectedIds : undefined}
        bulkActions={
          perms.structure && onBulkDelete ? (
            <button type="button" className="btn-danger btn-sm" onClick={() => { onBulkDelete({ kind: 'section', ids: selectedIds }); setSelectedIds([]); }}>
              Bulk Delete ({selectedIds.length})
            </button>
          ) : undefined
        }
        empty={
          <EmptyState
            title={data.sections.length ? 'No sections match these filters' : 'No sections yet'}
            description={data.sections.length ? 'Try another floor or clear the search.' : 'Sections sit under a floor. Add a floor first, then its sections.'}
            action={!data.sections.length && perms.structure ? <AddButton label="Add section" onClick={() => onEdit({ kind: 'section' })} /> : undefined}
          />
        }
      />
    </Card>
  );
}

// ---------------------------------------------------------------- Departments
export function DepartmentsTab({ data, perms, onEdit, onStatus, onDelete, onBulkDelete, onImportKind }: TabProps) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [locationId, setLocationId] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const rows = useMemo(
    () =>
      data.departments.filter(
        (d) =>
          matchesStatus(d.isActive, status) &&
          (!locationId || d.locationId === null || String(d.locationId) === locationId) &&
          matchesSearch(search, d.name, d.code, d.headName),
      ),
    [data.departments, search, status, locationId],
  );
  const columns: Column<DepartmentRow>[] = [
    { key: 'name', header: 'Department', render: (r) => <span className="font-medium text-ink-900">{r.name}</span>, sortValue: (r) => r.name },
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span>, sortValue: (r) => r.code },
    {
      key: 'location',
      header: 'Location / Floor',
      render: (r) => (r.locationCode ? `${r.locationCode}${r.floorName ? ` · ${r.floorName}` : ''}` : <span className="text-ink-500">All locations</span>),
      sortValue: (r) => r.locationName ?? '',
    },
    { key: 'head', header: 'Head', render: (r) => r.headName ?? <span className="text-ink-400">Not set</span>, sortValue: (r) => r.headName ?? '' },
    { key: 'sections', header: 'Sections', render: (r) => count(r.sectionCount), sortValue: (r) => r.sectionCount, align: 'right' },
    { key: 'employees', header: 'Active staff', render: (r) => count(r.employeeCount), sortValue: (r) => r.employeeCount, align: 'right' },
    { key: 'status', header: 'Status', render: (r) => <StatusPill active={r.isActive} />, sortValue: (r) => (r.isActive ? 0 : 1) },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <RowActions canEdit={perms.structure} active={r.isActive} onEdit={() => onEdit({ kind: 'department', record: r })} onToggle={() => onStatus({ kind: 'department', record: r })} onDelete={() => onDelete({ kind: 'department', record: r })} />
      ),
    },
  ];
  return (
    <Card>
      <ListToolbar
        search={search}
        onSearch={setSearch}
        status={status}
        onStatus={setStatus}
        placeholder="Department, code or head"
        action={
          perms.structure ? (
            <div className="flex flex-wrap items-center gap-2">
              {onImportKind && (
                <button type="button" className="btn-secondary" onClick={() => onImportKind('department')}>
                  <Icon name="file" size={16} />
                  Import departments
                </button>
              )}
              <AddButton label="Add department" onClick={() => onEdit({ kind: 'department', preset: { locationId: locationId ? Number(locationId) : undefined } })} />
            </div>
          ) : undefined
        }
      >
        <LocationFilter data={data} value={locationId} onChange={setLocationId} />
      </ListToolbar>
      <DataTable
        caption="Departments"
        rows={rows}
        columns={columns}
        initialSort={{ key: 'name', dir: 'asc' }}
        selectedIds={perms.structure ? selectedIds : undefined}
        onSelectionChange={perms.structure ? setSelectedIds : undefined}
        bulkActions={
          perms.structure && onBulkDelete ? (
            <button type="button" className="btn-danger btn-sm" onClick={() => { onBulkDelete({ kind: 'department', ids: selectedIds }); setSelectedIds([]); }}>
              Bulk Delete ({selectedIds.length})
            </button>
          ) : undefined
        }
        empty={
          <EmptyState
            title={data.departments.length ? 'No departments match these filters' : 'No departments yet'}
            description={data.departments.length ? 'Clear the filters to see every department.' : 'Add departments such as Sarees or Menswear, then link sections to them.'}
            action={!data.departments.length && perms.structure ? <AddButton label="Add department" onClick={() => onEdit({ kind: 'department' })} /> : undefined}
          />
        }
      />
    </Card>
  );
}

// ---------------------------------------------------------------- Designations
export function DesignationsTab({ data, perms, onEdit, onStatus, onDelete, onBulkDelete, onImportKind }: TabProps) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const locationCodes = useMemo(() => new Map(data.locations.map((l) => [l.id, l.code])), [data.locations]);
  const rows = useMemo(
    () => data.designations.filter((d) => matchesStatus(d.isActive, status) && matchesSearch(search, d.title, d.code, d.departmentName)),
    [data.designations, search, status],
  );
  const columns: Column<DesignationRow>[] = [
    { key: 'title', header: 'Designation', render: (r) => <span className="font-medium text-ink-900">{r.title}</span>, sortValue: (r) => r.title },
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs">{r.code ?? '—'}</span>, sortValue: (r) => r.code ?? '' },
    { key: 'department', header: 'Department', render: (r) => r.departmentName ?? <span className="text-ink-500">Any</span>, sortValue: (r) => r.departmentName ?? '' },
    { key: 'level', header: 'Level', render: (r) => count(r.level), sortValue: (r) => r.level, align: 'right' },
    {
      key: 'locations',
      header: 'Locations',
      render: (r) =>
        r.locationIds.length === 0 ? <span className="text-ink-500">All</span> : r.locationIds.map((id) => locationCodes.get(id) ?? `#${id}`).join(', '),
    },
    { key: 'employees', header: 'Active staff', render: (r) => count(r.employeeCount), sortValue: (r) => r.employeeCount, align: 'right' },
    { key: 'status', header: 'Status', render: (r) => <StatusPill active={r.isActive} />, sortValue: (r) => (r.isActive ? 0 : 1) },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <RowActions canEdit={perms.designations} active={r.isActive} onEdit={() => onEdit({ kind: 'designation', record: r })} onToggle={() => onStatus({ kind: 'designation', record: r })} onDelete={() => onDelete({ kind: 'designation', record: r })} />
      ),
    },
  ];
  return (
    <Card>
      <ListToolbar
        search={search}
        onSearch={setSearch}
        status={status}
        onStatus={setStatus}
        placeholder="Title, code or department"
        action={
          perms.designations ? (
            <div className="flex flex-wrap items-center gap-2">
              {onImportKind && (
                <button type="button" className="btn-secondary" onClick={() => onImportKind('designation')}>
                  <Icon name="file" size={16} />
                  Import designations
                </button>
              )}
              <AddButton label="Add designation" onClick={() => onEdit({ kind: 'designation' })} />
            </div>
          ) : undefined
        }
      />
      <DataTable
        caption="Designations"
        rows={rows}
        columns={columns}
        initialSort={{ key: 'level', dir: 'desc' }}
        selectedIds={perms.designations ? selectedIds : undefined}
        onSelectionChange={perms.designations ? setSelectedIds : undefined}
        bulkActions={
          perms.designations && onBulkDelete ? (
            <button type="button" className="btn-danger btn-sm" onClick={() => { onBulkDelete({ kind: 'designation', ids: selectedIds }); setSelectedIds([]); }}>
              Bulk Delete ({selectedIds.length})
            </button>
          ) : undefined
        }
        empty={
          <EmptyState
            title={data.designations.length ? 'No designations match these filters' : 'No designations yet'}
            description={data.designations.length ? 'Clear the search or status filter.' : 'Add job titles such as Sales Associate or Floor Supervisor.'}
            action={!data.designations.length && perms.designations ? <AddButton label="Add designation" onClick={() => onEdit({ kind: 'designation' })} /> : undefined}
          />
        }
      />
    </Card>
  );
}
