export type TargetType = 'location' | 'floor' | 'department' | 'section' | 'designation' | 'role' | 'employee';
export type Audience = 'everyone' | 'targeted';
export type SopShift = 'morning' | 'evening' | 'night' | 'both';

export interface Target { type: TargetType; id: number; name: string; locationId: number | null; locationName: string | null }

export interface SopTemplate {
  id: number; code: string; title: string; description: string | null; category: string;
  audience: Audience; targets: Target[]; hiddenTargets: number; canEdit: boolean;
  shift: SopShift; timeSlot: string | null; deadlineTime: string | null; sortOrder: number; isActive: boolean;
}

export interface AudienceOptions {
  canChooseEveryone: boolean;
  locations: { id: number; name: string }[];
  departments: { id: number; name: string; locationId: number | null }[];
  sections: { id: number; name: string; locationId: number | null; departmentId: number | null }[];
  roles: { id: number; name: string }[];
  employees: { id: number; name: string; code: string; locationId: number | null; departmentId: number | null; sectionId: number | null }[];
  categories: string[];
}

/** Order and wording used wherever targets are shown. */
export const TARGET_LABELS: [TargetType, string][] = [
  ['location', 'Store'], ['floor', 'Floor'], ['department', 'Department'], ['section', 'Section'],
  ['designation', 'Designation'], ['role', 'Role'], ['employee', 'People'],
];

export const SHIFT_LABEL: Record<SopShift, string> = { both: 'Any shift', morning: 'Morning', evening: 'Evening', night: 'Night' };
