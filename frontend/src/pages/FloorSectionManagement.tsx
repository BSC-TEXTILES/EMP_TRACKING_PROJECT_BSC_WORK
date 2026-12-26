import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { Card, PageHeader, Skeleton, Tabs } from '../components/ui';
import OrgAssignmentAuditSection from '../components/OrgAssignmentAuditSection';
import { useMasterData } from './floor-section/useMasterData';
import { OverviewTab, type TabKey } from './floor-section/OverviewTab';
import { DepartmentsTab, DesignationsTab, FloorsTab, LocationsTab, SectionsTab } from './floor-section/MasterListTabs';
import { AssignmentTab, type Unassigned } from './floor-section/AssignmentTab';
import { HeadsTab } from './floor-section/HeadsTab';
import { SettingsTab } from './floor-section/SettingsTab';
import { RecordEditor } from './floor-section/RecordEditor';
import { StatusDialog } from './floor-section/StatusDialog';
import { DeleteDialog } from './floor-section/DeleteDialog';
import { BulkDeleteDialog, type BulkDeleteRequest } from './floor-section/BulkDeleteDialog';
import { ImportSectionsModal } from './floor-section/ImportSectionsModal';
import { ImportMasterModal, type MasterImportKind } from './floor-section/ImportMasterModal';
import { ImportDepartmentsModal } from './floor-section/ImportDepartmentsModal';
import type { DeleteRequest, EditorRequest, Permissions, StatusRequest } from './floor-section/types';

const TAB_KEYS: TabKey[] = ['overview', 'locations', 'floors', 'sections', 'departments', 'designations', 'assignment', 'heads', 'history', 'settings'];

export default function FloorSectionManagement() {
  const { user, canAny } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab') as TabKey | null;
  const tab: TabKey = tabParam && TAB_KEYS.includes(tabParam) ? tabParam : 'overview';
  const unassignedParam = params.get('unassigned');
  const unassigned: Unassigned = unassignedParam === 'floor' || unassignedParam === 'section' ? unassignedParam : '';

  const { data, loading, error, reload, retry } = useMasterData();
  const [editor, setEditor] = useState<EditorRequest | null>(null);
  const [statusRequest, setStatusRequest] = useState<StatusRequest | null>(null);
  const [deleteRequest, setDeleteRequest] = useState<DeleteRequest | null>(null);
  const [bulkDeleteRequest, setBulkDeleteRequest] = useState<BulkDeleteRequest | null>(null);
  const [importSectionsOpen, setImportSectionsOpen] = useState(false);
  const [importMasterKind, setImportMasterKind] = useState<MasterImportKind | null>(null);

  // Mirrors the server checks in StoreOrgService / EmployeeService / OrgAssignmentService.
  const perms: Permissions = useMemo(() => {
    const superAdmin = user?.roleSlug === 'super_admin';
    return {
      structure: superAdmin || canAny('org.manage', 'locations.manage', 'hierarchy.manage'),
      locations: superAdmin || (user?.roleLevel ?? 0) >= 90 || canAny('org.manage', 'locations.manage'),
      designations: superAdmin || canAny('org.manage'),
      assign: superAdmin || canAny('org.manage', 'employees.manage', 'hierarchy.manage'),
    };
  }, [user, canAny]);

  const goTo = (next: TabKey, preset?: { unassigned?: Unassigned }) => {
    const nextParams = new URLSearchParams();
    if (next !== 'overview') nextParams.set('tab', next);
    if (preset?.unassigned) nextParams.set('unassigned', preset.unassigned);
    setParams(nextParams);
  };

  const tabs = [
    { value: 'overview', label: 'Overview' },
    { value: 'locations', label: 'Locations', count: data?.locations.filter((l) => l.isActive).length },
    { value: 'floors', label: 'Floors', count: data?.floors.filter((f) => f.isActive).length },
    { value: 'sections', label: 'Sections', count: data?.sections.filter((s) => s.isActive).length },
    { value: 'departments', label: 'Departments', count: data?.departments.filter((d) => d.isActive).length },
    { value: 'designations', label: 'Designations', count: data?.designations.filter((d) => d.isActive).length },
    { value: 'assignment', label: 'Assignment' },
    { value: 'heads', label: 'Heads' },
    { value: 'history', label: 'History' },
    { value: 'settings', label: 'Settings' },
  ];

  const readOnly = !perms.structure && !perms.locations && !perms.designations && !perms.assign;

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title="Floor & Section Management"
        description="Set up each store's floors, sections, departments and designations, and assign employees to them. Changes appear in Employee Master straight away."
      />

      {readOnly && (
        <p className="rounded-md border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-600">
          You can view the structure of your permitted locations. Ask an administrator if you need to make changes.
        </p>
      )}

      <Tabs tabs={tabs} value={tab} onChange={(v) => goTo(v as TabKey)} ariaLabel="Floor and section management" />

      {error && !data ? (
        <Card className="card-pad">
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-ink-900">The store structure could not be loaded.</p>
              <p className="mt-0.5 text-sm text-ink-600">{error}</p>
            </div>
            <button type="button" className="btn-secondary" onClick={retry}>
              Try again
            </button>
          </div>
        </Card>
      ) : loading || !data ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading store structure">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="card p-4">
                <div className="skeleton h-3 w-24" />
                <div className="skeleton mt-3 h-7 w-16" />
              </div>
            ))}
          </div>
          <Card className="card-pad">
            <Skeleton lines={6} />
          </Card>
        </div>
      ) : (
        <div role="tabpanel" aria-label={tabs.find((t) => t.value === tab)?.label}>
          {error && (
            <p role="alert" className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Showing the last loaded data. Refreshing failed: {error}
            </p>
          )}
          {tab === 'overview' && (
            <OverviewTab
              data={data}
              perms={perms}
              onEdit={setEditor}
              onDelete={setDeleteRequest}
              onTab={(t) => goTo(t)}
              onUnassigned={(kind) => goTo('assignment', { unassigned: kind })}
            />
          )}
          {tab === 'locations' && <LocationsTab data={data} perms={perms} onEdit={setEditor} onStatus={setStatusRequest} onDelete={setDeleteRequest} onBulkDelete={setBulkDeleteRequest} />}
          {tab === 'floors' && <FloorsTab data={data} perms={perms} onEdit={setEditor} onStatus={setStatusRequest} onDelete={setDeleteRequest} onBulkDelete={setBulkDeleteRequest} onImportKind={setImportMasterKind} />}
          {tab === 'sections' && <SectionsTab data={data} perms={perms} onEdit={setEditor} onStatus={setStatusRequest} onDelete={setDeleteRequest} onBulkDelete={setBulkDeleteRequest} onImportSections={() => setImportSectionsOpen(true)} />}
          {tab === 'departments' && <DepartmentsTab data={data} perms={perms} onEdit={setEditor} onStatus={setStatusRequest} onDelete={setDeleteRequest} onBulkDelete={setBulkDeleteRequest} onImportKind={setImportMasterKind} />}
          {tab === 'designations' && <DesignationsTab data={data} perms={perms} onEdit={setEditor} onStatus={setStatusRequest} onDelete={setDeleteRequest} onBulkDelete={setBulkDeleteRequest} onImportKind={setImportMasterKind} />}
          {tab === 'assignment' && <AssignmentTab data={data} perms={perms} initialUnassigned={unassigned} />}
          {tab === 'heads' && <HeadsTab data={data} perms={perms} />}
          {tab === 'history' && <OrgAssignmentAuditSection />}
          {tab === 'settings' && <SettingsTab data={data} perms={perms} onEdit={setEditor} onStatus={setStatusRequest} onDelete={setDeleteRequest} />}
        </div>
      )}

      {editor && data && (
        <RecordEditor
          key={`${editor.kind}-${editor.record?.id ?? 'new'}`}
          request={editor}
          data={data}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            void reload();
          }}
        />
      )}
      {statusRequest && (
        <StatusDialog
          request={statusRequest}
          onClose={() => setStatusRequest(null)}
          onDone={() => {
            setStatusRequest(null);
            void reload();
          }}
        />
      )}
      {deleteRequest && data && (
        <DeleteDialog
          request={deleteRequest}
          data={data}
          onClose={() => setDeleteRequest(null)}
          onDone={() => {
            setDeleteRequest(null);
            void reload();
          }}
        />
      )}
      {bulkDeleteRequest && data && (
        <BulkDeleteDialog
          request={bulkDeleteRequest}
          data={data}
          onClose={() => setBulkDeleteRequest(null)}
          onDone={() => {
            setBulkDeleteRequest(null);
            void reload();
          }}
        />
      )}
      {importSectionsOpen && data && (
        <ImportSectionsModal
          open={importSectionsOpen}
          data={data}
          onClose={() => setImportSectionsOpen(false)}
          onImported={() => void reload()}
        />
      )}
      {importMasterKind === 'department' && data && (
        <ImportDepartmentsModal
          data={data}
          canGlobal={perms.designations}
          onClose={() => setImportMasterKind(null)}
          onImported={() => void reload()}
        />
      )}
      {importMasterKind && importMasterKind !== 'department' && data && (
        <ImportMasterModal
          kind={importMasterKind}
          data={data}
          onClose={() => setImportMasterKind(null)}
          onImported={() => void reload()}
        />
      )}
    </div>
  );
}
