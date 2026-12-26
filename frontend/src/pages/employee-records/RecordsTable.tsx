import { Badge } from '../../components/ui';
import { FIELDS, LABEL, SENSITIVE_FIELDS, valueOf, type EmployeeRecord, type FieldKey } from './types';

/**
 * The employee list: cards on phones, a table from tablet size up. The everyday columns fit
 * the page; "All columns" adds the rest with the name kept in view while scrolling sideways.
 */

export interface Sort { by: string; dir: 'asc' | 'desc' }

const MAIN: FieldKey[] = ['phone', 'location', 'department', 'section', 'floor', 'designation', 'shift'];
const NOT_SORTABLE: FieldKey[] = SENSITIVE_FIELDS;

interface Props {
  items: EmployeeRecord[];
  allColumns: boolean;
  canManage: boolean;
  showUnfilled: boolean;
  sort: Sort;
  onSort: (sort: Sort) => void;
  onView: (id: number) => void;
  onEdit: (record: EmployeeRecord) => void;
}

export function RecordsTable({ items, allColumns, canManage, showUnfilled, sort, onSort, onView, onEdit }: Props) {
  const columns = (allColumns
    ? FIELDS.filter((f) => canManage || !SENSITIVE_FIELDS.includes(f.key))
    : MAIN.map((key) => ({ key, label: LABEL[key] }))
  ).filter((f) => f.key !== 'employeeCode' && f.key !== 'fullName');

  const header = (key: string, label: string) => {
    const on = sort.by === key;
    return (
      <button type="button" className={`inline-flex items-center gap-1 font-semibold hover:text-ink-900 ${on ? 'text-brand-700' : ''}`}
        title={`Sort by ${label}`} onClick={() => onSort({ by: key, dir: on && sort.dir === 'asc' ? 'desc' : 'asc' })}>
        {label}<span aria-hidden="true" className={on ? '' : 'text-ink-300'}>{on ? (sort.dir === 'asc' ? '↑' : '↓') : '↕'}</span>
      </button>
    );
  };
  const ariaSort = (key: string) => (sort.by === key ? (sort.dir === 'asc' ? 'ascending' as const : 'descending' as const) : undefined);
  const editLabel = (r: EmployeeRecord) => (r.complete ? 'Edit' : 'Fill details');
  const toFill = (r: EmployeeRecord) => r.missingFields.map((k) => LABEL[k]).join(', ');

  return (
    <>
      <ul className="touch divide-y divide-ink-100 rounded-md border border-ink-200 md:hidden">
        {items.map((r) => (
          <li key={r.id} className="space-y-2 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words text-sm font-semibold text-ink-900">{r.fullName}</p>
                <p className="text-xs text-ink-500">{[r.employeeCode, r.locationCode, r.phone].filter(Boolean).join(' · ')}</p>
              </div>
              <Badge tone={r.complete ? 'success' : 'neutral'}>{r.complete ? 'Complete' : 'Incomplete'}</Badge>
            </div>
            <p className="text-xs text-ink-700">
              {[r.designationTitle, r.departmentName, r.sectionName, r.floorName, r.shift && `Shift ${r.shift}`].filter(Boolean).join(' · ') || 'No work details yet'}
            </p>
            {showUnfilled && !r.complete && <p className="text-xs text-ink-500">To fill: {toFill(r)}</p>}
            <div className="flex gap-2">
              <button type="button" className="btn-secondary flex-1" onClick={() => onView(r.id)}>View</button>
              {canManage && <button type="button" className="btn-secondary flex-1" onClick={() => onEdit(r)}>{editLabel(r)}</button>}
            </div>
          </li>
        ))}
      </ul>

      <div className="hidden overflow-x-auto rounded-md border border-ink-200 md:block">
        <table className="table-base">
          <thead>
            <tr>
              <th aria-sort={ariaSort('employeeCode')}>{header('employeeCode', 'Emp ID')}</th>
              <th aria-sort={ariaSort('fullName')} className="sticky left-0 z-10">{header('fullName', 'Name')}</th>
              {columns.map((f) => <th key={f.key} aria-sort={ariaSort(f.key)}>{NOT_SORTABLE.includes(f.key) ? f.label : header(f.key, f.label)}</th>)}
              {showUnfilled ? <th>To fill</th> : <th aria-sort={ariaSort('missing')}>{header('missing', 'Record')}</th>}
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id} className="group">
                <td className="whitespace-nowrap font-medium">{r.employeeCode}</td>
                <td className="sticky left-0 z-10 min-w-[11rem] bg-surface font-medium text-ink-900 group-hover:bg-ink-50">{r.fullName}</td>
                {columns.map((f) => {
                  const v = valueOf(r, f.key);
                  const hint = r.importHints[f.key];
                  return (
                    <td key={f.key} className={['phone', 'joiningDate', 'dateOfBirth', 'location', 'shift'].includes(f.key) ? 'whitespace-nowrap' : 'min-w-[7rem]'}>
                      {v ?? <span className="text-ink-300" title={hint ? `The import file said "${hint}"` : 'Not filled'}>—</span>}
                    </td>
                  );
                })}
                <td className={showUnfilled ? 'min-w-[12rem] text-xs text-ink-600' : 'whitespace-nowrap'}>
                  {showUnfilled ? toFill(r) : <Badge tone={r.complete ? 'success' : 'neutral'}>{r.complete ? 'Complete' : 'Incomplete'}</Badge>}
                </td>
                <td className="whitespace-nowrap text-right">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => onView(r.id)}>View</button>
                  {canManage && <button type="button" className="btn-secondary btn-sm ml-1" onClick={() => onEdit(r)}>{editLabel(r)}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
