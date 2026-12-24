import { useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { StatusRequest } from './types';

function describe(request: StatusRequest): { name: string; path: string; activating: boolean; consequence: string } {
  const activating = !request.record.isActive;
  switch (request.kind) {
    case 'location':
      return {
        name: `${request.record.code} – ${request.record.name}`,
        path: `/employees/locations/${request.record.id}`,
        activating,
        consequence: activating
          ? 'It will appear again in location lists and Employee Master filters.'
          : 'It disappears from new assignments and Employee Master filters. Locations with active employees cannot be deactivated.',
      };
    case 'floor':
      return {
        name: `${request.record.name} (${request.record.locationCode ?? 'no location'})`,
        path: `/store-org/floors/${request.record.id}`,
        activating,
        consequence: activating
          ? 'Sections can be added to it again and it returns to the Employee Master floor filter.'
          : 'A floor can only be deactivated once it has no active employees and no active sections.',
      };
    case 'section':
      return {
        name: `${request.record.name} (${request.record.floorName ?? 'no floor'}, ${request.record.locationCode ?? 'no location'})`,
        path: `/store-org/sections/${request.record.id}`,
        activating,
        consequence: activating
          ? 'Employees can be assigned to it again. Its floor must be active.'
          : 'A section can only be deactivated once no active employees are assigned to it.',
      };
    case 'department':
      return {
        name: request.record.name,
        path: `/store-org/departments/${request.record.id}`,
        activating,
        consequence: activating
          ? 'It returns to department lists and filters.'
          : 'A department can only be deactivated once no active employees are assigned to it.',
      };
    case 'designation':
      return {
        name: request.record.title,
        path: `/employees/designations/${request.record.id}`,
        activating,
        consequence: activating
          ? 'It can be given to employees again.'
          : 'Employees who already hold it keep it; it can no longer be chosen for new assignments.',
      };
  }
}

export function StatusDialog({ request, onClose, onDone }: { request: StatusRequest; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [force, setForce] = useState(false);
  const [error, setError] = useState('');
  const info = describe(request);
  const verb = info.activating ? 'Activate' : 'Deactivate';
  const isFloorDeactivate = request.kind === 'floor' && !info.activating;

  return (
    <ConfirmDialog
      open
      title={`${verb} ${request.kind}?`}
      confirmLabel={verb}
      tone={info.activating ? 'brand' : 'danger'}
      busy={busy}
      onClose={onClose}
      onConfirm={async () => {
        setBusy(true);
        setError('');
        try {
          await api.patch(info.path, { isActive: info.activating, ...(isFloorDeactivate && force ? { force: true } : {}) });
          toast.success(`${info.name} ${info.activating ? 'activated' : 'deactivated'}.`);
          announceStructureChange();
          onDone();
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-sm text-ink-700">
        <span className="font-semibold text-ink-900">{info.name}</span>
      </p>
      <p className="mt-2 text-sm text-ink-600">{info.consequence}</p>
      {isFloorDeactivate && (
        <label className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={force}
            onChange={(e) => setForce(e.target.checked)}
          />
          <span>
            Force deactivate: unassign any active employees and deactivate child sections on this floor.
          </span>
        </label>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
    </ConfirmDialog>
  );
}
