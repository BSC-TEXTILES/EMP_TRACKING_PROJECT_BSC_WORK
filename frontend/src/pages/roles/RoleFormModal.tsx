import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog, Field, Modal } from '../../components/ui';
import { Icon } from '../../components/icons';
import { cx, titleize } from '../../lib/format';

export interface RoleFormRole {
  id: number;
  name: string;
  slug: string;
  level: number;
  description: string | null;
  isSystem: boolean;
}

interface RoleFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  role?: RoleFormRole | null;
  roles: RoleFormRole[];
  actorLevel: number;
  isUnrestricted: boolean;
  onClose: () => void;
  onSaved: (roleId?: number) => void;
}

interface FormState {
  name: string;
  slug: string;
  level: string;
  description: string;
}

type FormErrors = Partial<Record<keyof FormState, string>>;

const SLUG_PATTERN = /^[a-z0-9_]{2,80}$/;

function initialForm(mode: 'create' | 'edit', role?: RoleFormRole | null): FormState {
  if (mode === 'edit' && role) {
    return {
      name: role.name,
      slug: role.slug,
      level: String(role.level),
      description: role.description ?? '',
    };
  }
  return { name: '', slug: '', level: '40', description: '' };
}

export function RoleFormModal({
  open,
  mode,
  role,
  roles,
  actorLevel,
  isUnrestricted,
  onClose,
  onSaved,
}: RoleFormModalProps) {
  const toast = useToast();
  const [form, setForm] = useState<FormState>(() => initialForm(mode, role));
  const [initial, setInitial] = useState<FormState>(() => initialForm(mode, role));
  const [errors, setErrors] = useState<FormErrors>({});
  const [apiError, setApiError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const isSuperAdminRole = mode === 'edit' && (role?.slug === 'super_admin' || role?.level === 100);
  const slugLocked = mode === 'edit' && Boolean(role?.isSystem || role?.slug === 'super_admin');
  const levelLocked = isSuperAdminRole;

  useEffect(() => {
    if (!open) return;
    const next = initialForm(mode, role);
    setForm(next);
    setInitial(next);
    setErrors({});
    setApiError('');
    setBusy(false);
    setConfirmDiscard(false);
  }, [open, mode, role?.id]);

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);

  const validate = (): FormErrors => {
    const next: FormErrors = {};
    const name = form.name.trim();
    if (name.length < 2) next.name = 'Role name must be at least 2 characters.';
    else if (name.length > 120) next.name = 'Role name must be 120 characters or fewer.';

    if (!slugLocked) {
      const slug = form.slug.trim().toLowerCase();
      if (!slug) next.slug = 'Role identifier is required.';
      else if (!SLUG_PATTERN.test(slug)) {
        next.slug = 'Use 2–80 lowercase letters, numbers or underscores (for example floor_manager).';
      } else if (slug === 'super_admin') {
        next.slug = 'That identifier is reserved for the Super Admin role.';
      } else if (roles.some((r) => r.slug.toLowerCase() === slug && r.id !== role?.id)) {
        next.slug = 'Another role already uses this identifier.';
      }
    }

    if (!levelLocked) {
      const level = Number(form.level);
      if (!form.level.trim() || !Number.isInteger(level) || level < 1 || level > 100) {
        next.level = 'Level must be a whole number between 1 and 100.';
      } else if (!isUnrestricted && level >= actorLevel) {
        next.level = `Level must be below your own level (${actorLevel}).`;
      }
    }

    if (form.description.trim().length > 255) {
      next.description = 'Description must be 255 characters or fewer.';
    }
    return next;
  };

  const update = (field: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
    setApiError('');
  };

  const requestClose = () => {
    if (busy) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const submit = async () => {
    if (busy) return;
    const validation = validate();
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      const first = Object.keys(validation)[0];
      const target = document.querySelector<HTMLElement>(`[data-role-field="${first}"]`);
      target?.focus();
      return;
    }

    const name = form.name.trim();
    const description = form.description.trim();
    const slug = form.slug.trim().toLowerCase();
    const level = Number(form.level);
    setBusy(true);
    setApiError('');
    try {
      if (mode === 'create') {
        const res = await api.post<{ id: number }>('/employees/roles', {
          name,
          slug,
          level,
          ...(description ? { description } : {}),
        });
        toast.success(`Role "${name}" created.`);
        onSaved(res?.id);
      } else if (role) {
        const payload: { name: string; level: number; description: string; slug?: string } = {
          name,
          level,
          description,
        };
        if (!slugLocked && slug !== role.slug) payload.slug = slug;
        else if (isSuperAdminRole) payload.level = 100;
        await api.patch(`/employees/roles/${role.id}`, payload);
        toast.success(`Role "${name}" details updated.`);
        onSaved(role.id);
      }
    } catch (caught) {
      const message = errorMessage(caught);
      setApiError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const previewSlug = slugLocked ? role?.slug ?? '' : form.slug.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const previewLevel = levelLocked ? 100 : Number(form.level);

  return (
    <>
      <Modal
        open={open}
        onClose={requestClose}
        title={mode === 'create' ? 'Create role' : 'Edit role details'}
        description={
          mode === 'create'
            ? 'New roles start with no permissions and no extra locations. Configure them after creating the role.'
            : `Update how "${role?.name ?? 'this role'}" appears and where it sits in the hierarchy.`
        }
        size="md"
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={requestClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" form="role-form" className="btn-primary" disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Saving…' : mode === 'create' ? 'Create role' : 'Save changes'}
            </button>
          </>
        }
      >
        <form
          id="role-form"
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {apiError && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
              <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
              <span>{apiError}</span>
            </div>
          )}

          <Field label="Role name" error={errors.name} required hint="Shown in the role list, employee profiles and assignment pickers.">
            <input
              ref={nameRef}
              data-role-field="name"
              className={cx('input w-full', errors.name && 'border-red-400')}
              value={form.name}
              onChange={(event) => update('name', event.target.value)}
              maxLength={120}
              placeholder="e.g. Floor Manager"
              autoComplete="off"
              aria-invalid={errors.name ? true : undefined}
              aria-required="true"
              data-dialog-initial-focus
            />
          </Field>

          <Field
            label="Role identifier (slug)"
            error={errors.slug}
            required={!slugLocked}
            hint={
              slugLocked
                ? 'System role identifiers are locked so existing access rules keep working.'
                : 'Lowercase letters, numbers and underscores. Used by integrations and access checks.'
            }
          >
            <input
              data-role-field="slug"
              className={cx('input w-full font-mono text-sm', errors.slug && 'border-red-400')}
              value={form.slug}
              onChange={(event) => update('slug', event.target.value.toLowerCase())}
              disabled={slugLocked || busy}
              maxLength={80}
              placeholder="e.g. floor_manager"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={errors.slug ? true : undefined}
              aria-required={!slugLocked}
              aria-describedby="role-slug-preview"
            />
          </Field>
          <p id="role-slug-preview" className="-mt-2 text-xs text-ink-400">
            Saved identifier: <code className="rounded bg-ink-100 px-1.5 py-0.5 font-mono text-[11px] text-ink-700">{previewSlug || '—'}</code>
          </p>

          <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,1fr)]">
            <Field
              label="Hierarchy level"
              error={errors.level}
              required={!levelLocked}
              hint={
                levelLocked
                  ? 'Super Admin stays at level 100.'
                  : isUnrestricted
                    ? '1 (junior) to 100 (top).'
                    : `1 to ${Math.max(1, actorLevel - 1)} for your account.`
              }
            >
              <input
                data-role-field="level"
                type="number"
                inputMode="numeric"
                min={1}
                max={levelLocked ? 100 : 100}
                step={1}
                className={cx('input w-full', errors.level && 'border-red-400')}
                value={levelLocked ? '100' : form.level}
                onChange={(event) => update('level', event.target.value)}
                disabled={levelLocked || busy}
                aria-invalid={errors.level ? true : undefined}
                aria-required={!levelLocked}
              />
            </Field>
            <div className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2.5 text-xs text-ink-600">
              <p className="font-medium text-ink-800">How levels work</p>
              <p className="mt-1">
                Higher levels can manage lower roles and their employees. A role&apos;s level never grants permissions by itself —
                permissions are always set in the permission matrix.
              </p>
              <p className="mt-1.5 text-ink-500">
                Preview: <span className="font-medium text-ink-700">{form.name.trim() || titleize(mode === 'edit' ? role?.name ?? 'Role' : 'New role')}</span>{' '}
                · Level {Number.isFinite(previewLevel) ? previewLevel : '—'}
              </p>
            </div>
          </div>

          <Field label="Description" error={errors.description} hint={`${form.description.trim().length}/255 characters. Optional, shown on the role overview.`}>
            <textarea
              data-role-field="description"
              className={cx('input min-h-20 w-full', errors.description && 'border-red-400')}
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              maxLength={255}
              rows={3}
              placeholder="What this role is responsible for…"
              aria-invalid={errors.description ? true : undefined}
            />
          </Field>

          {dirty && (
            <p className="text-xs font-medium text-amber-700" role="status">
              You have unsaved changes.
            </p>
          )}
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDiscard}
        title="Discard unsaved changes?"
        description={
          mode === 'create'
            ? 'The new role has not been created yet. Closing this form will discard what you entered.'
            : `Changes to "${role?.name ?? 'this role'}" have not been saved.`
        }
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        busy={false}
        onClose={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
      />
    </>
  );
}

export default RoleFormModal;
