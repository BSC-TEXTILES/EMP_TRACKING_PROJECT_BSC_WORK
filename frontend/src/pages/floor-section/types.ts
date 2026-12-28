export interface LocationRow {
  id: number;
  name: string;
  code: string;
  city: string | null;
  state: string | null;
  address: string | null;
  isActive: boolean;
  updatedAt: string | null;
  floorCount: number;
  departmentCount: number;
  sectionCount: number;
  activeEmployeeCount: number;
}

export interface FloorRow {
  id: number;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  name: string;
  code: string;
  sortOrder: number;
  isActive: boolean;
  supervisorName: string | null;
  employeeCount: number;
}

export interface SectionRow {
  id: number;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  floorId: number | null;
  floorName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  name: string;
  code: string;
  isActive: boolean;
  isMain: boolean;
  supervisorName: string | null;
  employeeCount: number;
}

export interface DepartmentRow {
  id: number;
  name: string;
  code: string;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  floorId: number | null;
  floorName: string | null;
  headName: string | null;
  description: string | null;
  isActive: boolean;
  sectionCount: number;
  employeeCount: number;
}

export interface DesignationRow {
  id: number;
  title: string;
  code: string | null;
  level: number;
  employmentCategory: string | null;
  description: string | null;
  isActive: boolean;
  departmentId: number | null;
  departmentName: string | null;
  locationIds: number[];
  employeeCount: number;
}

export interface SummarySection {
  id: number;
  code: string;
  name: string;
  isActive: boolean;
  departmentName: string | null;
  employeeCount: number;
}

export interface SummaryFloor {
  id: number;
  code: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
  employeeCount: number;
  withoutSection: number;
  sections: SummarySection[];
}

export interface SummaryLocation {
  id: number;
  code: string;
  name: string;
  city: string | null;
  isActive: boolean;
  activeEmployees: number;
  withoutFloor: number;
  withoutSection: number;
  floors: SummaryFloor[];
}

export interface Summary {
  totals: {
    locations: number;
    inactiveLocations: number;
    floors: number;
    sections: number;
    departments: number;
    designations: number;
    activeEmployees: number;
    withoutFloor: number;
    withoutSection: number;
    withoutLocation: number;
  };
  locations: SummaryLocation[];
}

export interface MasterData {
  summary: Summary;
  locations: LocationRow[];
  floors: FloorRow[];
  sections: SectionRow[];
  departments: DepartmentRow[];
  designations: DesignationRow[];
}

/** What the signed-in user may change. The API enforces the same rules. */
export interface Permissions {
  structure: boolean;
  locations: boolean;
  designations: boolean;
  assign: boolean;
}

export type EntityKind = 'location' | 'floor' | 'section' | 'department' | 'designation';

/** Opens the add/edit form: `record` edits, `preset` pre-fills a new record's parents. */
export interface EditorRequest {
  kind: EntityKind;
  record?: LocationRow | FloorRow | SectionRow | DepartmentRow | DesignationRow;
  preset?: { locationId?: number; floorId?: number };
}

export type StatusRequest =
  | { kind: 'location'; record: LocationRow }
  | { kind: 'floor'; record: FloorRow }
  | { kind: 'section'; record: SectionRow }
  | { kind: 'department'; record: DepartmentRow }
  | { kind: 'designation'; record: DesignationRow };

export type DeleteRequest = StatusRequest;

export const ENTITY_LABEL: Record<EntityKind, string> = {
  location: 'location',
  floor: 'floor',
  section: 'section',
  department: 'department',
  designation: 'designation',
};

export function locationLabel(code: string | null, name: string | null): string {
  if (code && name) return `${code} – ${name}`;
  return name ?? code ?? 'No location';
}
