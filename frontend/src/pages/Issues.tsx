import { PageHeader, StatCard, Tabs } from '../components/ui';
import { useEffect, useState, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { api, errorMessage } from '../lib/api';
import { Icon } from '../components/icons';
import { cx } from '../lib/format';
import type { IssueItem } from '../lib/types';
import { IssueCards } from './issues/IssueCards';
import { IssueDetailModal } from './issues/IssueDetailModal';
import { RaiseIssueModal } from './issues/RaiseIssueModal';
import { EscalationRulesModal } from './issues/EscalationRulesModal';
import { EditIssueModal } from './issues/EditIssueModal';
import { DeleteIssueModal } from './issues/DeleteIssueModal';

export default function Issues() {
  const { user, has } = useAuth();
  const toast = useToast();

  const isSuperAdmin = user?.roleSlug === 'super_admin' || (user?.roleLevel ?? 0) >= 90;
  const isManager = Boolean((user?.roleLevel ?? 0) >= 50 || user?.permissions?.includes('issues.view.team') || isSuperAdmin);

  // Filter and tab states
  const [activeTab, setActiveTab] = useState<'my_issues' | 'assigned_to_me' | 'team_issues' | 'escalated' | 'all'>('my_issues');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState<number | ''>('');
  const [locations, setLocations] = useState<{ id: number; name: string; code: string }[]>([]);

  // Data states
  const [issues, setIssues] = useState<IssueItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);

  // Metrics summary
  const [summary, setSummary] = useState({
    myOpen: 0,
    assignedPending: 0,
    assignedInProgress: 0,
    escalated: 0,
    overdue: 0,
    resolvedToday: 0,
  });

  // Modals
  const [raiseModalOpen, setRaiseModalOpen] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [selectedIssueId, setSelectedIssueId] = useState<number | null>(null);
  const [editIssue, setEditIssue] = useState<IssueItem | null>(null);
  const [deleteConfirmIssue, setDeleteConfirmIssue] = useState<IssueItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Check URL query parameters for deep linking (e.g. ?id=123)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const idParam = params.get('id');
    if (idParam) {
      const parsed = parseInt(idParam, 10);
      if (!Number.isNaN(parsed)) setSelectedIssueId(parsed);
    }
  }, []);

  // Fetch locations
  useEffect(() => {
    api.get<{ locations: any[] }>('/employees/locations')
      .then((res) => setLocations(res.locations ?? []))
      .catch(() => undefined);
  }, []);

  const fetchSummary = async () => {
    try {
      const res = await api.get<any>('/issues/summary');
      setSummary(res);
    } catch {
      // non-blocking
    }
  };

  const fetchIssues = async () => {
    setLoading(true);
    try {
      const queryParams = new URLSearchParams();
      queryParams.set('tab', activeTab);
      queryParams.set('page', String(page));
      queryParams.set('pageSize', '24');
      if (search.trim()) queryParams.set('search', search.trim());
      if (statusFilter) queryParams.set('status', statusFilter);
      if (priorityFilter) queryParams.set('priority', priorityFilter);
      if (categoryFilter) queryParams.set('category', categoryFilter);
      if (locationFilter) queryParams.set('locationId', String(locationFilter));

      const res = await api.get<{ items: IssueItem[]; total: number }>(`/issues?${queryParams.toString()}`);
      setIssues(res.items ?? []);
      setTotal(res.total ?? 0);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchIssues();
    void fetchSummary();
  }, [activeTab, page, statusFilter, priorityFilter, categoryFilter, locationFilter]);

  // Realtime Socket listeners
  useSocketEvent('issue:created', () => {
    void fetchIssues();
    void fetchSummary();
  });
  useSocketEvent('issue:updated', () => {
    void fetchIssues();
    void fetchSummary();
  });
  useSocketEvent('issue:escalated', () => {
    void fetchIssues();
    void fetchSummary();
  });
  useSocketEvent('issue:deleted', (data: any) => {
    void fetchIssues();
    void fetchSummary();
    if (selectedIssueId && data?.issueId === selectedIssueId) {
      setSelectedIssueId(null);
    }
  });

  const handleDeleteIssue = async () => {
    if (!deleteConfirmIssue) return;
    setDeleteBusy(true);
    try {
      await api.del(`/issues/${deleteConfirmIssue.id}`);
      toast.success(`Issue ${deleteConfirmIssue.issue_no} deleted successfully.`);
      if (selectedIssueId === deleteConfirmIssue.id) {
        setSelectedIssueId(null);
      }
      setDeleteConfirmIssue(null);
      void fetchIssues();
      void fetchSummary();
    } catch (caught) {
      toast.error(errorMessage(caught));
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    void fetchIssues();
  };

  const handleAcknowledge = async (id: number) => {
    try {
      await api.post(`/issues/${id}/acknowledge`, {});
      toast.success('Issue acknowledged.');
      void fetchIssues();
      void fetchSummary();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleQuickEscalate = (id: number) => {
    setSelectedIssueId(id);
  };

  return (
    <div className="space-y-5">
      {/* --------------------------------- Top Header */}
      <PageHeader title="Issue Management & Automatic Escalation" description="Report operational problems, follow their deadlines, and see which ones moved up to a higher level." actions={
          <>
            <button
              type="button"
              onClick={() => {
                void fetchIssues();
                void fetchSummary();
                toast.success('Issues synchronized.');
              }}
              className="btn-secondary btn-sm inline-flex items-center gap-1.5"
            >
              <Icon name="refresh" size={14} />
              <span>Refresh</span>
            </button>

            {isSuperAdmin && (
              <button
                type="button"
                onClick={() => setRulesModalOpen(true)}
                className="btn-secondary btn-sm inline-flex items-center gap-1.5 text-ink-700"
              >
                <Icon name="settings" size={14} />
                <span>SLA Rules</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setRaiseModalOpen(true)}
              className="btn-primary btn-sm inline-flex items-center gap-1.5 shadow-sm"
            >
              <Icon name="plus" size={14} />
              <span>Raise Issue</span>
            </button>
          </>
        } />

      {/* --------------------------------- Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="My Open" value={summary.myOpen} hint="Raised by you" active={activeTab === 'my_issues' && !statusFilter}
          onClick={() => { setActiveTab('my_issues'); setStatusFilter(''); }} />
        <StatCard label="Awaiting Ack" value={summary.assignedPending} hint="Assigned pending ack" tone="warning" active={activeTab === 'assigned_to_me' && statusFilter === 'pending'}
          onClick={() => { setActiveTab('assigned_to_me'); setStatusFilter('pending'); }} />
        <StatCard label="In Progress" value={summary.assignedInProgress} hint="Active investigation" active={activeTab === 'assigned_to_me' && statusFilter === 'in_progress'}
          onClick={() => { setActiveTab('assigned_to_me'); setStatusFilter('in_progress'); }} />
        <StatCard label="Escalated" value={summary.escalated} hint="Higher authority review" active={activeTab === 'escalated'}
          onClick={() => { setActiveTab('escalated'); setStatusFilter(''); }} />
        <StatCard label="Overdue / SLA" value={summary.overdue} hint="Breached deadlines" tone="danger" active={priorityFilter === 'critical'}
          onClick={() => { setActiveTab('all'); setStatusFilter(''); setPriorityFilter('critical'); }} />
        <StatCard label="Resolved Today" value={summary.resolvedToday} hint="Closed operations" tone="success" active={statusFilter === 'resolved'}
          onClick={() => { setActiveTab('all'); setStatusFilter('resolved'); setPriorityFilter(''); }} />
      </div>

      {/* --------------------------------- Scope Tabs & Filters Container */}
      <div className="card space-y-3.5 p-4">
        {/* Navigation Tabs */}
        <div className="flex items-center justify-between border-b border-ink-100 pb-3 flex-wrap gap-2">
          <Tabs ariaLabel="Which issues" className="border-b-0" value={activeTab} onChange={(id) => { setActiveTab(id as typeof activeTab); setPage(1); }}
            tabs={[
              { value: 'my_issues', label: 'My raised issues' },
              { value: 'assigned_to_me', label: 'Assigned to me' },
              ...(isManager ? [{ value: 'team_issues', label: 'Team issues' }] : []),
              { value: 'escalated', label: 'Escalations' },
              ...(isManager ? [{ value: 'all', label: 'All store issues' }] : []),
            ]} />

          <span className="text-xs font-bold text-ink-500">
            {total} {total === 1 ? 'Issue' : 'Issues'} Found
          </span>
        </div>

        {/* Filters Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {/* Search */}
          <form onSubmit={handleSearchSubmit} className="lg:col-span-2 relative">
            <Icon name="search" size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              placeholder="Search reference #, title, reporter, or description…"
              className="input pl-8 py-1.5 text-xs"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </form>

          {/* Priority */}
          <div>
            <select
              className="input py-1.5 text-xs font-medium"
              value={priorityFilter}
              onChange={(e) => {
                setPriorityFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All Priorities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>

          {/* Status */}
          <div>
            <select
              className="input py-1.5 text-xs font-medium"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="in_progress">In Progress</option>
              <option value="escalated">Escalated</option>
              <option value="on_hold">On Hold</option>
              <option value="resolved">Resolved</option>
              <option value="reopened">Reopened</option>
              <option value="closed">Closed</option>
            </select>
          </div>

          {/* Store Location */}
          <div>
            <select
              className="input py-1.5 text-xs font-medium"
              value={locationFilter}
              onChange={(e) => {
                setLocationFilter(e.target.value ? Number(e.target.value) : '');
                setPage(1);
              }}
            >
              <option value="">All Store Locations</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.code} · {loc.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* --------------------------------- Issue Cards */}
      {loading ? (
        <div className="py-20 text-center text-sm text-ink-500 rounded-xl bg-white border border-ink-200">
          Loading operational issues…
        </div>
      ) : (
        <IssueCards
          issues={issues}
          currentUserId={user?.id}
          isManagerOrAdmin={isManager}
          onOpen={(id) => setSelectedIssueId(id)}
          onAcknowledge={handleAcknowledge}
          onEscalate={handleQuickEscalate}
          onEdit={(issue) => setEditIssue(issue)}
          onDelete={(issue) => setDeleteConfirmIssue(issue)}
        />
      )}

      {/* --------------------------------- Modals */}
      <RaiseIssueModal
        open={raiseModalOpen}
        onClose={() => setRaiseModalOpen(false)}
        onCreated={(newId) => {
          void fetchIssues();
          void fetchSummary();
          setSelectedIssueId(newId);
        }}
      />

      <IssueDetailModal
        issueId={selectedIssueId}
        open={!!selectedIssueId}
        onClose={() => setSelectedIssueId(null)}
        onUpdated={() => {
          void fetchIssues();
          void fetchSummary();
        }}
      />

      <EditIssueModal
        issue={editIssue}
        open={Boolean(editIssue)}
        onClose={() => setEditIssue(null)}
        onSaved={() => {
          void fetchIssues();
          void fetchSummary();
        }}
      />

      <DeleteIssueModal
        issue={deleteConfirmIssue}
        open={Boolean(deleteConfirmIssue)}
        busy={deleteBusy}
        onClose={() => setDeleteConfirmIssue(null)}
        onConfirm={handleDeleteIssue}
      />

      <EscalationRulesModal
        open={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
      />
    </div>
  );
}
