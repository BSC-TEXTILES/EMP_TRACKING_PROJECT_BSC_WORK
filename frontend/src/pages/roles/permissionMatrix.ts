import { titleize } from '../../lib/format';

export type ActionKey = 'view' | 'create' | 'edit' | 'delete' | 'approve' | 'export' | 'manage';

export const MATRIX_COLUMNS: { key: ActionKey; label: string }[] = [
  { key: 'view', label: 'View' },
  { key: 'create', label: 'Create' },
  { key: 'edit', label: 'Edit' },
  { key: 'delete', label: 'Delete' },
  { key: 'approve', label: 'Approve' },
  { key: 'export', label: 'Export' },
  { key: 'manage', label: 'Manage' },
];

export interface PermissionItem {
  id: number;
  code: string;
  module: string;
  action: string;
  description: string | null;
}

export interface ModuleMeta {
  label: string;
  icon: string;
  description: string;
}

export interface ModuleGroup {
  module: string;
  meta: ModuleMeta;
  columns: Record<ActionKey, PermissionItem[]>;
  allIds: number[];
}

const MODULE_META: Record<string, ModuleMeta> = {
  dashboard: { label: 'Dashboard', icon: 'dashboard', description: 'Personal dashboard and daily overview' },
  admin: { label: 'Admin Dashboard', icon: 'gauge', description: 'Company-wide administration dashboard' },
  attendance: { label: 'Attendance', icon: 'clock', description: 'Check-in, shifts, corrections and attendance registers' },
  tasks: { label: 'Tasks', icon: 'tasks', description: 'Task assignment, progress and approvals' },
  reports: { label: 'Daily Reports', icon: 'report', description: 'Daily work reports and manager review' },
  calls: { label: 'Calls', icon: 'phone', description: 'Internal calling, receiving and call history' },
  chat: { label: 'Chat & Messaging', icon: 'chat', description: 'Direct messages, groups and channels' },
  tickets: { label: 'Tickets', icon: 'ticket', description: 'Support tickets, assignment and resolution' },
  issues: { label: 'Issues', icon: 'alertTriangle', description: 'Issue reporting, escalation and resolution' },
  notifications: { label: 'Notifications', icon: 'bell', description: 'Announcements and notification delivery' },
  meetings: { label: 'Meetings', icon: 'video', description: 'Meeting scheduling, rooms and video calls' },
  kpi: { label: 'Performance & KPI', icon: 'kpi', description: 'KPI targets, scores and performance reviews' },
  leave: { label: 'Leave', icon: 'leave', description: 'Leave requests and approval workflow' },
  employees: { label: 'Employees', icon: 'users', description: 'Employee directory, profiles and lifecycle' },
  collections: { label: 'Collections', icon: 'wallet', description: 'Cash collections, invoices and reconciliation' },
  activity: { label: 'Activity Tracking', icon: 'activity', description: 'Workforce activity, monitoring and device data' },
  roles: { label: 'Roles & Access', icon: 'shield', description: 'Roles, permissions and access management' },
  org: { label: 'Organization', icon: 'org', description: 'Departments, designations and org structure' },
  locations: { label: 'Locations', icon: 'building', description: 'Locations, floors and sections' },
  hierarchy: { label: 'Hierarchy', icon: 'org', description: 'Reporting hierarchy and manager structure' },
  groups: { label: 'Groups', icon: 'users', description: 'Teams, groups and working clusters' },
  mfa: { label: 'Security & MFA', icon: 'lock', description: 'Multi-factor authentication and security policies' },
  projects: { label: 'Projects', icon: 'project', description: 'Projects, milestones and sourcing' },
  analytics: { label: 'Analytics', icon: 'chart', description: 'Cross-module analytics and trends' },
  travel: { label: 'Travel', icon: 'mapPin', description: 'Travel requests and bookings' },
  exports: { label: 'Exports', icon: 'download', description: 'Data exports and downloads' },
  audit: { label: 'Audit Logs', icon: 'file', description: 'Audit trail and activity logs' },
  settings: { label: 'Settings', icon: 'settings', description: 'System configuration and preferences' },
  stock: { label: 'Stock', icon: 'inbox', description: 'Stock levels, movements and catalog' },
  sop: { label: 'SOPs', icon: 'list', description: 'Standard operating procedures and checklists' },
};

export function moduleMeta(moduleKey: string): ModuleMeta {
  const known = MODULE_META[moduleKey];
  if (known) return known;
  return {
    label: titleize(moduleKey || 'general'),
    icon: 'shield',
    description: 'Module permissions',
  };
}

const ACTION_DICTIONARY: Record<string, ActionKey> = {
  view: 'view',
  'view.own': 'view',
  'view.team': 'view',
  'view.all': 'view',
  history: 'view',
  use: 'view',
  dashboard: 'view',
  read: 'view',
  own: 'view',
  team: 'view',
  all: 'view',
  create: 'create',
  make: 'create',
  apply: 'create',
  generate: 'create',
  send: 'create',
  edit: 'edit',
  update: 'edit',
  update_info: 'edit',
  upload_photo: 'edit',
  transfer: 'edit',
  priority: 'edit',
  assign: 'edit',
  delete: 'delete',
  remove: 'delete',
  export: 'export',
  print: 'export',
  download: 'export',
  approve: 'approve',
  'approve.manager': 'approve',
  'approve.hr': 'approve',
  review: 'approve',
  resolve: 'approve',
  verify: 'approve',
  receive: 'approve',
  manage: 'manage',
  'groups.manage': 'manage',
  'devices.manage': 'manage',
  'policy.manage': 'manage',
  configure: 'manage',
  publish: 'manage',
  moderate: 'manage',
  escalate: 'manage',
  reopen: 'manage',
  internal_notes: 'manage',
};

const KEYWORD_ORDER: { key: ActionKey; words: string[] }[] = [
  { key: 'delete', words: ['delete', 'remove', 'archive'] },
  { key: 'export', words: ['export', 'print', 'download'] },
  { key: 'approve', words: ['approve', 'review', 'resolve', 'verify', 'receive'] },
  { key: 'create', words: ['create', 'generate', 'make', 'apply', 'send', 'add'] },
  { key: 'edit', words: ['edit', 'update', 'upload', 'transfer', 'priority', 'assign'] },
  { key: 'manage', words: ['manage', 'configure', 'publish', 'moderate', 'escalate', 'reopen'] },
  { key: 'view', words: ['view', 'history', 'use', 'dashboard', 'read'] },
];

function keywordMatch(text: string): ActionKey | null {
  const lower = text.toLowerCase();
  for (const group of KEYWORD_ORDER) {
    for (const word of group.words) {
      if (lower.includes(word)) return group.key;
    }
  }
  return null;
}

/**
 * Maps each backend permission into exactly one of the seven matrix columns.
 * Uses the structured action first, then the trailing action segment, then the
 * permission code tokens and description keywords.
 */
export function classifyPermission(permission: Pick<PermissionItem, 'action' | 'code' | 'description'>): ActionKey {
  const action = (permission.action || '').toLowerCase().trim();
  const suffix = action.includes('.') ? action.slice(action.lastIndexOf('.') + 1) : action;
  for (const candidate of [action, suffix]) {
    const mapped = ACTION_DICTIONARY[candidate];
    if (mapped) return mapped;
  }
  const tokens = (permission.code || '').toLowerCase().split(/[._]+/).filter(Boolean);
  for (const token of tokens) {
    const mapped = ACTION_DICTIONARY[token];
    if (mapped) return mapped;
  }
  const fromCode = keywordMatch(permission.code || '');
  if (fromCode) return fromCode;
  const fromDescription = keywordMatch(permission.description || '');
  if (fromDescription) return fromDescription;
  return 'view';
}

export function buildModuleGroups(permissions: PermissionItem[]): ModuleGroup[] {
  const groups = new Map<string, ModuleGroup>();
  for (const permission of permissions) {
    const moduleKey = permission.module || 'general';
    let group = groups.get(moduleKey);
    if (!group) {
      group = {
        module: moduleKey,
        meta: moduleMeta(moduleKey),
        columns: { view: [], create: [], edit: [], delete: [], approve: [], export: [], manage: [] },
        allIds: [],
      };
      groups.set(moduleKey, group);
    }
    const column = classifyPermission(permission);
    group.columns[column].push(permission);
    group.allIds.push(permission.id);
  }
  const list = [...groups.values()];
  for (const group of list) {
    for (const key of MATRIX_COLUMNS.map((c) => c.key)) {
      group.columns[key].sort((a, b) => a.code.localeCompare(b.code));
    }
    group.allIds.sort((a, b) => a - b);
  }
  return list.sort((a, b) => a.meta.label.localeCompare(b.meta.label));
}

export type TriState = 'all' | 'some' | 'none';

export function triState(ids: number[], selected: Set<number>): TriState {
  if (ids.length === 0) return 'none';
  let count = 0;
  for (const id of ids) if (selected.has(id)) count += 1;
  if (count === 0) return 'none';
  if (count === ids.length) return 'all';
  return 'some';
}
