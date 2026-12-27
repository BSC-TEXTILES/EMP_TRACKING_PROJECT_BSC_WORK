import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../lib/api';
import { formatDate, todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Block, EodWork, Facts, type EodFigures } from '../components/EodFigures';
import { Badge, Card, Field, PageHeader, Skeleton, Tabs } from '../components/ui';

type TabKey = 'generate' | 'history';

interface CollectedPayload extends EodFigures {
  departmentInfo: { storeName: string; businessDate: string; departmentName: string; sectionId: number | null; sectionName: string };
  attendance: Record<'totalStaff' | 'present' | 'absent' | 'halfDay' | 'leave' | 'weeklyOff' | 'notMarked', number> & { away: { name: string; mark: string }[] };
  validation: { isValid: boolean; warnings: string[] };
}

const AWAY: [string, string][] = [['absent', 'Absent'], ['half', 'Half day'], ['leave', 'Leave'], ['off', 'Off'], ['notMarked', 'Not marked']];

interface EodHistoryItem {
  id: number;
  eodNo: string;
  businessDate: string;
  locationName: string;
  departmentName: string;
  sectionName: string | null;
  supervisorId: number;
  supervisorName: string;
  status: string;
  isLocked: boolean;
  revisionNo: number;
  supervisorRemarks: string | null;
  submittedAt: string | null;
  reviewedByName: string | null;
}

interface OrgOption { id: number; name: string; locationId?: number | null; departmentId?: number | null }

export default function DepartmentEod() {
  useDocumentTitle('Department EOD Report');
  const { user, has } = useAuth();
  const { toast } = useToast();

  const canReview =
    user?.roleSlug === 'super_admin' ||
    has('reports.review') ||
    ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager'].includes(user?.roleSlug ?? '') ||
    (user?.roleLevel ?? 0) >= 45;

  // My Section links here with the head's own store, department and section already chosen.
  const [params] = useSearchParams();
  const preset = params.get('departmentId') && params.get('locationId') ? params : null;
  const [tab, setTab] = useState<TabKey>(() => (params.get('tab') === 'history' ? 'history' : 'generate'));
  const [date, setDate] = useState(() => preset?.get('date') || todayDateString());
  const [locationId, setLocationId] = useState(() => preset?.get('locationId') ?? '');
  const [departmentId, setDepartmentId] = useState(() => preset?.get('departmentId') ?? '');
  const [sectionId, setSectionId] = useState(() => preset?.get('sectionId') ?? '');

  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [sections, setSections] = useState<OrgOption[]>([]);

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [collected, setCollected] = useState<CollectedPayload | null>(null);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [remarks, setRemarks] = useState('');
  const [exceptionReason, setExceptionReason] = useState('');

  const [history, setHistory] = useState<EodHistoryItem[]>([]);
  const [histFrom, setHistFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 14);
    return d.toISOString().slice(0, 10);
  });
  const [histTo, setHistTo] = useState(() => todayDateString());
  const [histStatus, setHistStatus] = useState('');
  const [histLocation, setHistLocation] = useState('');
  const [histDepartment, setHistDepartment] = useState('');

  useEffect(() => {
    Promise.all([
      api.get<{ locations: OrgOption[] }>('/store-org/locations'),
      api.get<{ departments: OrgOption[] }>('/store-org/departments'),
      api.get<{ sections: OrgOption[] }>('/store-org/sections'),
    ])
      .then(([l, d, s]) => {
        setLocations(l.locations);
        setDepartments(d.departments);
        setSections(s.sections);
        if (l.locations.length > 0) {
          const lid = String(l.locations[0].id);
          if (preset) return;
          setLocationId(lid);
          const firstDept = d.departments.find((x) => !x.locationId || String(x.locationId) === lid);
          if (firstDept) setDepartmentId(String(firstDept.id));
        }
      })
      .catch(() => {});
  }, []);

  const handleCollectAndDraft = useCallback(async () => {
    if (!locationId || !departmentId) return;
    setLoading(true);
    try {
      const res = await api.post<{ id: number; eodNo: string; data: CollectedPayload }>('/department-eod/generate', {
        businessDate: date,
        locationId: Number(locationId),
        departmentId: Number(departmentId),
        sectionId: sectionId ? Number(sectionId) : null,
        supervisorRemarks: remarks || null,
      });
      setDraftId(res.id);
      setCollected(res.data);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setLoading(false);
    }
  }, [date, locationId, departmentId, sectionId, remarks, toast]);

  const loadHistory = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from: histFrom, to: histTo });
      if (histLocation) qs.set('locationId', histLocation);
      if (histDepartment) qs.set('departmentId', histDepartment);
      if (histStatus) qs.set('status', histStatus);
      const res = await api.get<{ reports: EodHistoryItem[] }>(`/department-eod/history?${qs.toString()}`);
      setHistory(res.reports);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [histFrom, histTo, histLocation, histDepartment, histStatus, toast]);

  useEffect(() => {
    if (tab === 'history') void loadHistory();
  }, [tab, loadHistory]);

  const handleDownloadPdf = async (id: number) => {
    try {
      await downloadFile(`/department-eod/${id}/pdf`, `bsc-eod-report-${id}.pdf`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const review = async (id: number, status: string, note: string | null, done: string) => {
    try {
      await api.post(`/department-eod/${id}/review`, { status, note });
      toast(done, 'success');
      await loadHistory();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };
  const statusBadge = (status: string) => (
    <Badge tone={status === 'approved' ? 'success' : status === 'rejected' ? 'danger' : status === 'submitted' || status === 'under_review' ? 'brand' : 'warning'}>{status.replace(/_/g, ' ')}</Badge>
  );
  const actions = (h: EodHistoryItem) => (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn-secondary" onClick={() => void handleDownloadPdf(h.id)}>
        PDF
      </button>
      {canReview && (h.supervisorId !== user?.id || (user?.roleLevel ?? 0) >= 45) && (h.status === 'submitted' || h.status === 'under_review') && (
        <>
          <button
            type="button"
            className="btn-secondary text-emerald-700"
            onClick={() => void review(h.id, 'approved', null, 'EOD approved.')}
          >
            Approve
          </button>
          <button
            type="button"
            className="btn-secondary text-amber-700"
            onClick={() => void review(h.id, 'revision_requested', 'Please update and resubmit', 'Revision requested (unlocked).')}
          >
            Request Revision
          </button>
        </>
      )}
    </div>
  );

  return (
    <div className="touch space-y-5">
      <PageHeader
        title="Department EOD Report"
        description="One report for the day from what is already saved: attendance, stock, SOPs, tasks, issues and queries. Generate it, add your remarks and submit."
        actions={
          <button type="button" className="btn-secondary print:hidden" onClick={() => window.print()}>
            Print View
          </button>
        }
      />

      <Tabs
        tabs={[
          { value: 'generate', label: 'Generate EOD Report' },
          { value: 'history', label: 'Report History', count: history.length || undefined },
        ]}
        value={tab}
        onChange={(v) => setTab(v as TabKey)}
      />

      {tab === 'generate' && (
        <div className="space-y-4">
          <Card className="card-pad grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Business Date" required>
              <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Store Location" required>
              <select className="input" value={locationId} onChange={(e) => { setLocationId(e.target.value); setDepartmentId(''); setSectionId(''); }}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
            <Field label="Department" required>
              <select className="input" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setSectionId(''); }}>
                <option value="" disabled>Select department</option>
                {departments.filter((d) => !locationId || !d.locationId || String(d.locationId) === locationId).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Section (optional)">
              <select className="input" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                <option value="">All sections</option>
                {sections.filter((s) => !departmentId || String(s.departmentId) === departmentId).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </Field>
            <button type="button" className="btn-primary" disabled={loading || !locationId || !departmentId} onClick={() => void handleCollectAndDraft()}>
              {loading ? 'Collecting…' : 'Generate EOD Report'}
            </button>
          </Card>

          {loading && <Card className="card-pad"><Skeleton className="h-32 w-full" /></Card>}

          {collected && (
            <div className="space-y-4">
              <Card className="card-pad space-y-5">
                <div>
                  <h2 className="text-base font-semibold text-ink-900">{collected.departmentInfo.departmentName}{collected.departmentInfo.sectionId ? `, ${collected.departmentInfo.sectionName}` : ''}</h2>
                  <p className="text-sm text-ink-600">{collected.departmentInfo.storeName}, {formatDate(collected.departmentInfo.businessDate)}</p>
                </div>
                <Block title="Attendance">
                  <Facts items={[
                    ['Employees', collected.attendance.totalStaff], ['Present', collected.attendance.present], ['Half day', collected.attendance.halfDay], ['Absent', collected.attendance.absent],
                    ['Leave', collected.attendance.leave], ['Off', collected.attendance.weeklyOff], ['Not marked', collected.attendance.notMarked],
                  ]} />
                  <dl className="mt-3 space-y-1 text-sm">
                    {AWAY.map(([mark, label]) => [label, collected.attendance.away.filter((p) => p.mark === mark).map((p) => p.name).join(', ')]).filter(([, names]) => names).map(([label, names]) => (
                      <div key={label} className="[overflow-wrap:anywhere]"><dt className="inline font-medium text-ink-900">{label}: </dt><dd className="inline text-ink-700">{names}</dd></div>
                    ))}
                  </dl>
                </Block>
                <EodWork data={collected} />
              </Card>

              {!collected.validation.isValid && (
                <Card className="card-pad border-amber-300 bg-amber-50 text-sm text-amber-800">
                  <h2 className="font-semibold">Still open</h2>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {collected.validation.warnings.map((w) => <li key={w}>{w}</li>)}
                  </ul>
                </Card>
              )}

              <Card className="card-pad space-y-3">
                <Field label="Remarks" required>
                  <textarea className="input min-h-20" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="How was the day?" required />
                </Field>
                {!collected.validation.isValid && (
                  <Field label="Why is some work still open?" required>
                    <input className="input" value={exceptionReason} onChange={(e) => setExceptionReason(e.target.value)} />
                  </Field>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || !draftId || !remarks.trim() || (!collected.validation.isValid && !exceptionReason.trim())}
                    onClick={async () => {
                      if (!draftId) return;
                      setBusy(true);
                      try {
                        await api.post(`/department-eod/${draftId}/submit`, {
                          supervisorRemarks: remarks,
                          exceptionReason: exceptionReason || null,
                        });
                        toast('Report sent.', 'success');
                        setTab('history');
                      } catch (err) {
                        toast(errorMessage(err), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {busy ? 'Sending…' : 'Send report'}
                  </button>
                </div>
              </Card>
            </div>
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="space-y-4">
          <Card className="card-pad flex flex-wrap items-end gap-3">
            <Field label="From">
              <input type="date" className="input" value={histFrom} onChange={(e) => setHistFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input type="date" className="input" value={histTo} onChange={(e) => setHistTo(e.target.value)} />
            </Field>
            <Field label="Store">
              <select className="input" value={histLocation} onChange={(e) => { setHistLocation(e.target.value); setHistDepartment(''); }}>
                <option value="">All my stores</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
            <Field label="Department">
              <select className="input" value={histDepartment} onChange={(e) => setHistDepartment(e.target.value)}>
                <option value="">All departments</option>
                {departments.filter((d) => !histLocation || !d.locationId || String(d.locationId) === histLocation).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </Field>
            <Field label="Status">
              <select className="input" value={histStatus} onChange={(e) => setHistStatus(e.target.value)}>
                <option value="">All Statuses</option>
                <option value="draft">Draft</option>
                <option value="submitted">Submitted</option>
                <option value="under_review">Under Review</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="revision_requested">Revision Requested</option>
              </select>
            </Field>
            <button type="button" className="btn-primary" onClick={() => void loadHistory()}>
              Filter
            </button>
          </Card>

          <Card className="overflow-x-auto">
            <ul className="divide-y divide-ink-100 sm:hidden">
              {history.map((h) => (
                <li key={h.id} className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 text-sm font-medium text-ink-900">{h.departmentName}{h.sectionName ? ` · ${h.sectionName}` : ''}</p>
                    {statusBadge(h.status)}
                  </div>
                  <p className="text-xs text-ink-600">{formatDate(h.businessDate)} · {h.locationName} · {h.supervisorName}</p>
                  {actions(h)}
                </li>
              ))}
            </ul>
            <table className="table-base hidden sm:table">
              <thead>
                <tr>
                  <th>Report No</th>
                  <th>Date</th>
                  <th>Store / Dept</th>
                  <th>Supervisor</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="font-mono text-xs">{h.eodNo} (v{h.revisionNo})</td>
                    <td>{formatDate(h.businessDate)}</td>
                    <td>
                      <div className="font-medium">{h.departmentName}{h.sectionName ? ` · ${h.sectionName}` : ''}</div>
                      <div className="text-xs text-ink-500">{h.locationName}</div>
                    </td>
                    <td>{h.supervisorName}</td>
                    <td>
                      {statusBadge(h.status)}
                    </td>
                    <td className="text-xs">{actions(h)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {history.length === 0 && <p className="p-5 text-sm text-ink-500">No EOD reports found.</p>}
          </Card>
        </div>
      )}
    </div>
  );
}
