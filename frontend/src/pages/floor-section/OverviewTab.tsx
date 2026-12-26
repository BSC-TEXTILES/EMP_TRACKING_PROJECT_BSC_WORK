import { useState } from 'react';
import { Icon } from '../../components/icons';
import { Card, EmptyState, StatCard } from '../../components/ui';
import { StatusPill } from './DataTable';
import type { DeleteRequest, EditorRequest, MasterData, Permissions, SummaryFloor, SummaryLocation } from './types';

export type TabKey = 'overview' | 'locations' | 'floors' | 'sections' | 'departments' | 'designations' | 'assignment' | 'heads' | 'history' | 'settings';

function Chevron({ open }: { open: boolean }) {
  return <Icon name="chevronRight" size={16} className={`shrink-0 text-ink-500 transition-transform ${open ? 'rotate-90' : ''}`} />;
}

function FloorNode({ floor, data, perms, onEdit, onDelete, locationId }: { floor: SummaryFloor; data: MasterData; perms: Permissions; onEdit: (r: EditorRequest) => void; onDelete: (r: DeleteRequest) => void; locationId: number }) {
  const [open, setOpen] = useState(false);
  const panelId = `fs-floor-${floor.id}`;
  const floorRow = data.floors.find((f) => f.id === floor.id);
  return (
    <li className="border-t border-ink-100 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 pl-8 pr-3">
        <button
          type="button"
          className="flex min-h-[44px] min-w-0 basis-full items-center gap-2 text-left sm:min-h-0 sm:flex-1 sm:basis-0"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
        >
          <Chevron open={open} />
          <span className="min-w-0 truncate text-sm font-medium text-ink-900" title={floor.name}>{floor.name}</span>
          <span className="shrink-0 text-xs text-ink-500">{floor.code}</span>
          {!floor.isActive && <StatusPill active={false} />}
        </button>
        <span className="text-xs tabular-nums text-ink-600">
          {floor.sections.filter((s) => s.isActive).length} sections · {floor.employeeCount} employees
        </span>
        {floor.withoutSection > 0 && (
          <span className="badge bg-amber-100 text-amber-800">{floor.withoutSection} without section</span>
        )}
        {perms.structure && floor.isActive && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => onEdit({ kind: 'section', preset: { locationId, floorId: floor.id } })}>
            <Icon name="plus" size={14} />
            Add section
          </button>
        )}
        {perms.structure && floorRow && (
          <>
            <button type="button" className="btn-secondary btn-sm" onClick={() => onEdit({ kind: 'floor', record: floorRow })}>
              Edit
            </button>
            <button type="button" className="btn-danger btn-sm" onClick={() => onDelete({ kind: 'floor', record: floorRow })}>
              Delete
            </button>
          </>
        )}
      </div>
      {open && (
        <ul id={panelId} className="mb-2 ml-14 mr-3 divide-y divide-ink-100 rounded-md border border-ink-200 bg-ink-50/60">
          {floor.sections.length === 0 ? (
            <li className="px-3 py-2.5 text-xs text-ink-500">No sections on this floor yet.</li>
          ) : (
            floor.sections.map((section) => {
              const secRow = data.sections.find((s) => s.id === section.id);
              return (
                <li key={section.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className={section.isActive ? 'text-ink-900' : 'text-ink-500 line-through'}>{section.name}</span>
                    <span className="ml-2 text-xs text-ink-500">{section.code}</span>
                    {section.departmentName && <span className="ml-2 text-xs text-ink-500">· {section.departmentName}</span>}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs tabular-nums text-ink-600">{section.employeeCount} employees</span>
                    {perms.structure && secRow && (
                      <>
                        <button type="button" className="btn-secondary btn-sm" onClick={() => onEdit({ kind: 'section', record: secRow })}>
                          Edit
                        </button>
                        <button type="button" className="btn-danger btn-sm" onClick={() => onDelete({ kind: 'section', record: secRow })}>
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })
          )}
        </ul>
      )}
    </li>
  );
}

function LocationNode({ location, data, perms, onEdit, onDelete, defaultOpen }: { location: SummaryLocation; data: MasterData; perms: Permissions; onEdit: (r: EditorRequest) => void; onDelete: (r: DeleteRequest) => void; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = `fs-location-${location.id}`;
  const activeFloors = location.floors.filter((f) => f.isActive).length;
  const locRow = data.locations.find((l) => l.id === location.id);
  return (
    <li className="border-t border-ink-200 first:border-t-0">
      <div className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
        <button
          type="button"
          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left sm:min-h-0"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
        >
          <Chevron open={open} />
          <span className="shrink-0 rounded bg-brand-50 px-1.5 py-0.5 font-mono text-xs font-semibold text-brand-800">{location.code}</span>
          <span className="min-w-0 truncate font-semibold text-ink-900" title={location.name}>{location.name}</span>
          {location.city && location.city !== location.name && <span className="hidden shrink-0 text-xs text-ink-500 md:inline">{location.city}</span>}
          {!location.isActive && <StatusPill active={false} />}
        </button>
        <div className="flex flex-wrap items-center gap-2 pl-7 sm:pl-0">
          <span className="text-xs tabular-nums text-ink-600">
            {activeFloors} {activeFloors === 1 ? 'floor' : 'floors'} · {location.activeEmployees} active {location.activeEmployees === 1 ? 'employee' : 'employees'}
          </span>
          {location.withoutFloor > 0 && <span className="badge bg-amber-100 text-amber-800">{location.withoutFloor} without floor</span>}
          {perms.structure && location.isActive && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => onEdit({ kind: 'floor', preset: { locationId: location.id } })}>
              <Icon name="plus" size={14} />
              Add floor
            </button>
          )}
          {perms.locations && locRow && (
            <>
              <button type="button" className="btn-secondary btn-sm" onClick={() => onEdit({ kind: 'location', record: locRow })}>
                Edit
              </button>
              <button type="button" className="btn-danger btn-sm" onClick={() => onDelete({ kind: 'location', record: locRow })}>
                Delete
              </button>
            </>
          )}
        </div>
      </div>
      {open && (
        <ul id={panelId} className="pb-2">
          {location.floors.length === 0 ? (
            <li className="py-2 pl-14 text-sm text-ink-500">No floors yet. Add the first floor to start assigning sections.</li>
          ) : (
            location.floors.map((floor) => <FloorNode key={floor.id} floor={floor} data={data} perms={perms} onEdit={onEdit} onDelete={onDelete} locationId={location.id} />)
          )}
        </ul>
      )}
    </li>
  );
}

export function OverviewTab({
  data,
  perms,
  onEdit,
  onDelete,
  onTab,
  onUnassigned,
}: {
  data: MasterData;
  perms: Permissions;
  onEdit: (r: EditorRequest) => void;
  onDelete: (r: DeleteRequest) => void;
  onTab: (t: TabKey) => void;
  onUnassigned: (kind: 'floor' | 'section') => void;
}) {
  const { totals, locations } = data.summary;
  const n = (v: number) => v.toLocaleString('en-IN');
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Locations" value={n(totals.locations)} hint={totals.inactiveLocations ? `${totals.inactiveLocations} inactive` : 'All active'} icon={<Icon name="building" size={18} />} onClick={() => onTab('locations')} />
        <StatCard label="Floors" value={n(totals.floors)} hint="Active floors" icon={<Icon name="list" size={18} />} onClick={() => onTab('floors')} />
        <StatCard label="Sections" value={n(totals.sections)} hint="Active sections" icon={<Icon name="folder" size={18} />} onClick={() => onTab('sections')} />
        <StatCard label="Departments" value={n(totals.departments)} hint="Active departments" icon={<Icon name="org" size={18} />} onClick={() => onTab('departments')} />
        <StatCard label="Designations" value={n(totals.designations)} hint="Available in your locations" tone="neutral" icon={<Icon name="userCheck" size={18} />} onClick={() => onTab('designations')} />
        <StatCard label="Active employees" value={n(totals.activeEmployees)} hint="In your permitted locations" tone="success" icon={<Icon name="users" size={18} />} onClick={() => onTab('assignment')} />
        <StatCard
          label="Without floor"
          value={n(totals.withoutFloor)}
          hint={totals.withoutFloor ? 'Need a floor assignment' : 'Everyone has a floor'}
          tone={totals.withoutFloor ? 'warning' : 'success'}
          icon={<Icon name="alertTriangle" size={18} />}
          onClick={() => onUnassigned('floor')}
        />
        <StatCard
          label="Without section"
          value={n(totals.withoutSection)}
          hint={totals.withoutSection ? 'Need a section assignment' : 'Everyone has a section'}
          tone={totals.withoutSection ? 'warning' : 'success'}
          icon={<Icon name="alertTriangle" size={18} />}
          onClick={() => onUnassigned('section')}
        />
      </div>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 px-4 py-3">
          <div>
            <h2 className="section-title">Location and floor overview</h2>
            <p className="muted mt-0.5">Expand a location to see its floors, and a floor to see its sections and staff counts.</p>
          </div>
          {perms.locations && (
            <button type="button" className="btn-secondary btn-sm" onClick={() => onEdit({ kind: 'location' })}>
              <Icon name="plus" size={14} />
              Add location
            </button>
          )}
        </div>
        {locations.length === 0 ? (
          <EmptyState
            title="No locations in your access"
            description="Ask an administrator to give you access to a store, or add the first location."
            action={perms.locations ? <button type="button" className="btn-primary btn-sm" onClick={() => onEdit({ kind: 'location' })}>Add location</button> : undefined}
          />
        ) : (
          <ul>
            {locations.map((location) => (
              <LocationNode key={location.id} location={location} data={data} perms={perms} onEdit={onEdit} onDelete={onDelete} defaultOpen={locations.length === 1} />
            ))}
          </ul>
        )}
        {totals.withoutLocation > 0 && (
          <p className="border-t border-ink-100 px-4 py-2.5 text-xs text-amber-800">
            {totals.withoutLocation} active employee(s) have no location. Assign them from the Employee Assignment tab.
          </p>
        )}
      </Card>
    </div>
  );
}
