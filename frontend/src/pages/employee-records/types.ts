/** Employee Records: the 18 employee fields (see backend EmployeeMasterService). */
import { formatDate } from '../../lib/format';

export type FieldKey =
  | 'employeeCode' | 'fullName' | 'joiningDate' | 'gender' | 'dateOfBirth' | 'email' | 'phone' | 'bloodGroup'
  | 'employmentStatus' | 'panNumber' | 'uanNumber' | 'section' | 'location'
  | 'division' | 'designation' | 'floor' | 'department' | 'shift';

export const FIELDS: { key: FieldKey; label: string }[] = [
  { key: 'employeeCode', label: 'Emp ID' },
  { key: 'fullName', label: 'Emp Name' },
  { key: 'joiningDate', label: 'DOJ' },
  { key: 'gender', label: 'Gender' },
  { key: 'dateOfBirth', label: 'DOB' },
  { key: 'email', label: 'Email ID' },
  { key: 'phone', label: 'Phone No' },
  { key: 'bloodGroup', label: 'Blood Group' },
  { key: 'employmentStatus', label: 'Employment Status' },
  { key: 'panNumber', label: 'PAN No' },
  { key: 'uanNumber', label: 'UAN No' },
  { key: 'section', label: 'Section' },
  { key: 'location', label: 'Location' },
  { key: 'division', label: 'Division' },
  { key: 'designation', label: 'Designation' },
  { key: 'floor', label: 'Floor' },
  { key: 'department', label: 'Department' },
  { key: 'shift', label: 'Shift' },
];
export const LABEL = Object.fromEntries(FIELDS.map((f) => [f.key, f.label])) as Record<FieldKey, string>;
/** Government ID numbers: the server sends them only to users who can manage records. */
export const SENSITIVE_FIELDS: FieldKey[] = ['panNumber', 'uanNumber'];
/** Fields that decide Complete / Incomplete (Emp ID and Name are always present). */
export const COMPLETENESS_FIELDS: FieldKey[] = ['phone', 'bloodGroup', 'section', 'location', 'division', 'designation', 'floor', 'department', 'shift'];

export interface EmployeeRecord {
  id: number;
  employeeCode: string;
  fullName: string;
  joiningDate: string | null;
  gender: 'male' | 'female' | 'other' | null;
  dateOfBirth: string | null;
  email: string;
  panNumber: string | null;
  uanNumber: string | null;
  phone: string | null;
  bloodGroup: string | null;
  sectionId: number | null; sectionName: string | null;
  locationId: number | null; locationCode: string | null; locationName: string | null;
  division: string | null;
  designationId: number | null; designationTitle: string | null;
  floorId: number | null; floorName: string | null;
  departmentId: number | null; departmentName: string | null;
  shift: string | null;
  status: string;
  missingFields: FieldKey[];
  complete: boolean;
  importHints: Partial<Record<FieldKey, string>>;
  createdAt: string;
  updatedAt: string;
}

export interface Options {
  bloodGroups: string[];
  locations: { id: number; code: string; name: string }[];
  floors: { id: number; locationId: number | null; code: string; name: string }[];
  sections: { id: number; locationId: number | null; floorId: number | null; name: string }[];
  departments: { id: number; locationId: number | null; name: string }[];
  designations: { id: number; title: string }[];
  divisions: string[];
  shifts: string[];
  canManage: boolean;
}

export interface Filters {
  search: string;
  bloodGroup: string;
  locationId: string;
  floorId: string;
  sectionId: string;
  division: string;
  designationId: string;
  departmentId: string;
  shift: string;
  completeness: '' | 'complete' | 'incomplete';
  missingField: string;
}

export const EMPTY_FILTERS: Filters = {
  search: '', bloodGroup: '', locationId: '', floorId: '', sectionId: '', division: '',
  designationId: '', departmentId: '', shift: '', completeness: '', missingField: '',
};

export interface Summary {
  total: number;
  complete: number;
  incomplete: number;
  missingValues: number;
  missingByField: Record<string, number>;
  byLocation: Group[];
  bySection: Group[];
  byDepartment: Group[];
}
export interface Group { id: number | null; label: string | null; total: number; incomplete: number }

/** Displayed value of a field on a record, or null when missing. */
export function valueOf(r: EmployeeRecord, key: FieldKey): string | null {
  switch (key) {
    case 'employeeCode': return r.employeeCode;
    case 'fullName': return r.fullName;
    case 'joiningDate': return r.joiningDate ? formatDate(r.joiningDate) : null;
    case 'gender': return r.gender ? r.gender[0].toUpperCase() + r.gender.slice(1) : null;
    case 'dateOfBirth': return r.dateOfBirth ? formatDate(r.dateOfBirth) : null;
    case 'email': return r.email;
    case 'employmentStatus': return r.status[0].toUpperCase() + r.status.slice(1).replace(/_/g, ' ');
    case 'panNumber': return r.panNumber;
    case 'uanNumber': return r.uanNumber;
    case 'phone': return r.phone;
    case 'bloodGroup': return r.bloodGroup;
    case 'section': return r.sectionName;
    case 'location': return r.locationCode;
    case 'division': return r.division;
    case 'designation': return r.designationTitle;
    case 'floor': return r.floorName;
    case 'department': return r.departmentName;
    case 'shift': return r.shift;
  }
}

export function toQuery(f: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== '') p.set(k, String(v));
  return p.toString();
}
