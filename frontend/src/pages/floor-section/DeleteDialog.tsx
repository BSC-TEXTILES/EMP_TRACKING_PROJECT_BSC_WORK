import { useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog, Field } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { DeleteRequest, MasterData } from './types';

function describeDelete(request: DeleteRequest): { name: string; path: string; count: number } {
  switch (request.kind) {
    case 'location':
      return {
        name: `${request.record.code} – ${request.record.name}`,
        path: `/employees/locations/${request.record.id}`,
        count: request.record.activeEmployeeCount,
      };
    case 'floor':
      return {
        name: `${request.record.name} (${request.record.locationCode ?? 'no location'})`,
        path: `/store-org/floors/${request.record.id}`,
        count: request.record.employeeCount,
      };
    case 'section':
      return {
        name: `${request.record.name} (${request.record.floorName ?? 'no floor'})`,
        path: `/store-org/sections/${request.record.id}`,
        count: request.record.employeeCount,
      };
    case 'department':
      return {
        name: `${request.record.name} (${request.record.code})`,
        path: `/store-org/departments/${request.record.id}`,
        count: request.record.employeeCount,
      };
    case 'designation':
      return {
        name: request.record.title,
        path: `/employees/designations/${request.record.id}`,
        count: request.record.employeeCount,
      };
  }
}

export function DeleteDialog({
  request,
  data,
  onClose,
  onDone,
}: {
  request: DeleteRequest;
  data: MasterData;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [force, setForce] = useState(false);
  const [moveToLocationId, setMoveToLocationId] = useState('');
  const [error, setError] = useState('');
  const info = describeDelete(request);

  const otherLocations =
    request.kind === 'location'
      ? data.locations.filter((l) => l.isActive && l.id !== request.record.id)
      : [];

  const activeSectionsOnFloor =
    request.kind === 'floor'
      ? data.sections.filter((s) => s.isActive && s.floorId === request.record.id).length
      : 0;
  const childSectionsOnDept =
    request.kind === 'department' ? request.record.sectionCount : 0;
  const needsForceOption =
    request.kind !== 'location' && (info.count > 0 || activeSectionsOnFloor > 0);

  return (
    <ConfirmDialog
      open
      title={`Delete ${request.kind}?`}
      confirmLabel="Delete"
      tone="danger"
      busy={busy}
      onClose={onClose}
      onConfirm={async () => {
        if (request.kind === 'location' && info.count > 0 && !moveToLocationId) {
          setError('Select another active location to move the assigned employees to.');
          return;
        }
        setBusy(true);
        setError('');
        try {
          const qs =
            request.kind === 'location' && moveToLocationId
              ? `?moveTo=${moveToLocationId}`
              : force
                ? '?force=true'
                : '';
          const res = await api.del<{ outcome?: 'removed' | 'archived' }>(`${info.path}${qs}`);
          if (res?.outcome === 'archived') {
            toast.info(`${info.name} is still used by other records, so it was made Inactive instead of deleted.`);
          } else {
            toast.success(`${info.name} deleted.`);
          }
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
        Are you sure you want to delete <span className="font-semibold text-ink-900">{info.name}</span>?
      </p>

      {needsForceOption && (
        <label className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={force}
            onChange={(e) => setForce(e.target.checked)}
          />
          <span>
            {info.count > 0 && (
              <>
                <strong>{info.count}</strong> active employee(s) are assigned.{' '}
              </>
            )}
            {activeSectionsOnFloor > 0 && (
              <>
                <strong>{activeSectionsOnFloor}</strong> active section(s) are on this floor.{' '}
              </>
            )}
            {childSectionsOnDept > 0 && info.count === 0 && (
              <>
                <strong>{childSectionsOnDept}</strong> section(s) are linked.{' '}
              </>
            )}
            Check this box to unassign employees / deactivate child sections and proceed with deletion.
          </span>
        </label>
      )}

      {info.count > 0 && request.kind === 'location' && (
        <div className="mt-3">
          <Field label={`Move ${info.count} active employee(s) to another location`} required>
            <select
              className="input"
              value={moveToLocationId}
              onChange={(e) => setMoveToLocationId(e.target.value)}
            >
              <option value="">Select target location…</option>
              {otherLocations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} – {l.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
    </ConfirmDialog>
  );
}
