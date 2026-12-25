import { useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog, Field } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { EntityKind, MasterData } from './types';

export interface BulkDeleteRequest {
  kind: EntityKind;
  ids: number[];
}

export function BulkDeleteDialog({
  request,
  data,
  onClose,
  onDone,
}: {
  request: BulkDeleteRequest;
  data: MasterData;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [force, setForce] = useState(true);
  const [moveToLocationId, setMoveToLocationId] = useState('');
  const [error, setError] = useState('');

  const otherLocations =
    request.kind === 'location'
      ? data.locations.filter((l) => l.isActive && !request.ids.includes(l.id))
      : [];

  const endpointFor = (id: number) => {
    switch (request.kind) {
      case 'location':
        return `/employees/locations/${id}`;
      case 'floor':
        return `/store-org/floors/${id}`;
      case 'section':
        return `/store-org/sections/${id}`;
      case 'department':
        return `/store-org/departments/${id}`;
      case 'designation':
        return `/employees/designations/${id}`;
    }
  };

  return (
    <ConfirmDialog
      open
      title={`Bulk Delete ${request.ids.length} ${request.kind}(s)?`}
      confirmLabel={`Delete ${request.ids.length}`}
      tone="danger"
      busy={busy}
      onClose={onClose}
      onConfirm={async () => {
        setBusy(true);
        setError('');
        let deleted = 0;
        let archived = 0;
        const failures: string[] = [];
        const qs =
          request.kind === 'location'
            ? (moveToLocationId ? `?moveTo=${moveToLocationId}` : '')
            : (force ? '?force=true' : '');

        for (const id of request.ids) {
          try {
            const res = await api.del<{ outcome?: 'removed' | 'archived' }>(`${endpointFor(id)}${qs}`);
            if (res?.outcome === 'archived') archived++;
            else deleted++;
          } catch (err) {
            failures.push(`#${id}: ${errorMessage(err)}`);
          }
        }

        setBusy(false);
        if (deleted > 0) toast.success(`Deleted ${deleted} ${request.kind}(s).`);
        if (archived > 0) {
          toast.info(`${archived} ${request.kind}(s) are still used by other records, so they were made Inactive instead of deleted.`);
        }
        if (deleted > 0 || archived > 0) announceStructureChange();
        if (failures.length > 0) {
          setError(`Failed on ${failures.length} item(s): ${failures[0]}`);
          if (deleted > 0 || archived > 0) onDone();
          return;
        }
        onDone();
      }}
    >
      <p className="text-sm text-ink-700">
        Are you sure you want to delete <strong>{request.ids.length}</strong> selected {request.kind}(s)?
      </p>

      {request.kind !== 'location' && (
        <label className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={force}
            onChange={(e) => setForce(e.target.checked)}
          />
          <span>
            Unassign any active employees and deactivate child sections if needed so all selected items can be deleted.
          </span>
        </label>
      )}

      {request.kind === 'location' && otherLocations.length > 0 && (
        <div className="mt-3">
          <Field label="Move any assigned employees to (optional if empty)">
            <select
              className="input"
              value={moveToLocationId}
              onChange={(e) => setMoveToLocationId(e.target.value)}
            >
              <option value="">Only if location has 0 employees</option>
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
