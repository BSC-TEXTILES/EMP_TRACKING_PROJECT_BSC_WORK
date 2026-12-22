import { useCallback, useEffect, useState } from 'react';
import { api, downloadFile, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, PageHeader, Skeleton, Tabs } from '../components/ui';

type TabKey = 'share' | 'recipients' | 'deliveries';

interface RecipientItem {
  id: number;
  locationId: number | null;
  locationName: string;
  roleType: string;
  recipientName: string;
  phoneNumber: string;
}

interface DeliveryItem {
  id: number;
  reportType: string;
  shareMode: string;
  reportId: number | null;
  businessDate: string;
  locationId: number;
  locationName: string;
  recipientName: string;
  phoneNumber: string;
  providerMessageId: string | null;
  status: string;
  failureReason: string | null;
  retryCount: number;
  sentByName: string;
  sentAt: string;
  securePdfToken: string | null;
}

interface EodOption {
  id: number;
  eodNo: string;
  departmentName: string;
  locationName: string;
  status: string;
}

interface OrgOption { id: number; name: string; code: string }

export default function WhatsAppEodSharing() {
  useDocumentTitle('WhatsApp EOD Sharing');
  const { toast } = useToast();

  const [tab, setTab] = useState<TabKey>('share');
  const [date, setDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [reportType, setReportType] = useState<'consolidated' | 'department'>('consolidated');
  const [shareMode, setShareMode] = useState<'pdf_and_summary' | 'summary_only'>('pdf_and_summary');
  const [selectedEodId, setSelectedEodId] = useState('');
  const [selectedRecipients, setSelectedRecipients] = useState<number[]>([]);
  const [forceResend, setForceResend] = useState(false);

  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [recipients, setRecipients] = useState<RecipientItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [eods, setEods] = useState<EodOption[]>([]);
  const [previewText, setPreviewText] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = locationId ? `?locationId=${locationId}` : '';
      const [locRes, recRes, delRes, eodRes] = await Promise.all([
        api.get<{ locations: OrgOption[] }>('/store-org/locations'),
        api.get<{ recipients: RecipientItem[] }>(`/whatsapp-eod/recipients${qs}`),
        api.get<{ deliveries: DeliveryItem[] }>(`/whatsapp-eod/deliveries${qs}`),
        api.get<{ reports: EodOption[] }>(`/department-eod/history?from=${date}&to=${date}${locationId ? `&locationId=${locationId}` : ''}`),
      ]);
      setLocations(locRes.locations);
      setRecipients(recRes.recipients);
      setDeliveries(delRes.deliveries);
      setEods(eodRes.reports.filter((r) => ['submitted', 'under_review', 'approved'].includes(r.status)));
      if (!locationId && locRes.locations.length > 0) {
        setLocationId(String(locRes.locations[0].id));
      }
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setLoading(false);
    }
  }, [locationId, date, toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleShare = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const payload =
        reportType === 'consolidated'
          ? await api.post<{ results: Array<{ status: string; failureReason: string | null }>; messagePreview: string }>(
              '/whatsapp-eod/share/consolidated',
              {
                businessDate: date,
                locationId: Number(locationId),
                shareMode,
                recipientIds: selectedRecipients.length ? selectedRecipients : undefined,
                forceResend,
              },
            )
          : await api.post<{ results: Array<{ status: string; failureReason: string | null }>; messagePreview: string }>(
              '/whatsapp-eod/share/department',
              {
                eodId: Number(selectedEodId),
                shareMode,
                recipientIds: selectedRecipients.length ? selectedRecipients : undefined,
                forceResend,
              },
            );
      setPreviewText(payload.messagePreview);
      const failedCount = payload.results.filter((r) => r.status === 'failed').length;
      if (failedCount > 0) {
        toast(`Logged ${payload.results.length} delivery(ies), ${failedCount} failed (check Delivery Tracking for retry or manual PDF).`, 'warning');
      } else {
        toast(`Shared via WhatsApp to ${payload.results.length} recipient(s).`, 'success');
      }
      await loadAll();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const downloadManualPdf = async () => {
    const path =
      reportType === 'consolidated'
        ? `/consolidated-eod/pdf?date=${date}&locationId=${locationId}`
        : `/department-eod/${selectedEodId}/pdf`;
    try {
      await downloadFile(path, `bsc-eod-${date}.pdf`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="WhatsApp Business EOD Sharing"
        description="Share approved department or consolidated store EOD summaries and PDFs via official WhatsApp Business Cloud API."
        actions={
          <div className="flex flex-wrap gap-2">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Business Date" />
            <select className="input w-44" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.code})</option>)}
            </select>
          </div>
        }
      />

      <Tabs
        tabs={[
          { value: 'share', label: 'Share EOD Report' },
          { value: 'recipients', label: 'Recipients', count: recipients.length },
          { value: 'deliveries', label: 'Delivery Tracking', count: deliveries.length },
        ]}
        value={tab}
        onChange={(v) => setTab(v as TabKey)}
      />

      {loading ? (
        <Card className="card-pad"><Skeleton className="h-32 w-full" /></Card>
      ) : (
        <>
          {tab === 'share' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="card-pad">
                <form onSubmit={handleShare} className="space-y-3">
                  <Field label="Report Type" required>
                    <select className="input" value={reportType} onChange={(e) => setReportType(e.target.value as typeof reportType)}>
                      <option value="consolidated">Consolidated Store EOD</option>
                      <option value="department">Department EOD</option>
                    </select>
                  </Field>

                  {reportType === 'department' && (
                    <Field label="Submitted / Approved Department EOD" required>
                      <select className="input" value={selectedEodId} onChange={(e) => setSelectedEodId(e.target.value)} required>
                        <option value="" disabled>Select EOD report</option>
                        {eods.map((e) => (
                          <option key={e.id} value={e.id}>{e.eodNo} — {e.departmentName} ({e.status})</option>
                        ))}
                      </select>
                    </Field>
                  )}

                  <Field label="Share Mode" required>
                    <select className="input" value={shareMode} onChange={(e) => setShareMode(e.target.value as typeof shareMode)}>
                      <option value="pdf_and_summary">Summary + EOD PDF Attachment</option>
                      <option value="summary_only">Summary Text Only</option>
                    </select>
                  </Field>

                  <Field label="Recipients (leave unchecked to send to all active store recipients)">
                    <div className="max-h-40 overflow-y-auto space-y-1 rounded border border-ink-200 p-2 text-xs">
                      {recipients.map((r) => (
                        <label key={r.id} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={selectedRecipients.includes(r.id)}
                            onChange={(e) =>
                              setSelectedRecipients((prev) =>
                                e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                              )
                            }
                          />
                          <span>{r.recipientName} ({r.phoneNumber}) — {r.roleType.replace(/_/g, ' ')}</span>
                        </label>
                      ))}
                      {recipients.length === 0 && <span className="text-ink-500">No recipients configured yet.</span>}
                    </div>
                  </Field>

                  <label className="flex items-center gap-2 text-xs text-ink-700">
                    <input type="checkbox" checked={forceResend} onChange={(e) => setForceResend(e.target.checked)} />
                    Allow resend if already sent today
                  </label>

                  <div className="flex flex-wrap gap-2 pt-2">
                    <button type="submit" className="btn-primary" disabled={busy || !locationId || (reportType === 'department' && !selectedEodId)}>
                      {busy ? 'Sending…' : 'Send via WhatsApp'}
                    </button>
                    <button type="button" className="btn-secondary" onClick={() => void downloadManualPdf()}>
                      Download PDF Manually
                    </button>
                  </div>
                </form>
              </Card>

              <Card className="card-pad space-y-2">
                <h3 className="text-sm font-semibold text-ink-900">WhatsApp Message Preview</h3>
                <pre className="whitespace-pre-wrap rounded bg-ink-50 p-3 text-xs font-mono text-ink-800">
                  {previewText || 'Click "Send via WhatsApp" to dispatch and preview the formatted BSC Textiles EOD message.'}
                </pre>
              </Card>
            </div>
          )}

          {tab === 'recipients' && (
            <div className="space-y-4">
              <Card className="card-pad">
                <h3 className="mb-3 text-sm font-semibold text-ink-900">Add Reporting Recipient</h3>
                <form
                  className="grid items-end gap-3 sm:grid-cols-5"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    const fd = new FormData(form);
                    setBusy(true);
                    try {
                      await api.post('/whatsapp-eod/recipients', {
                        locationId: fd.get('locationId') ? Number(fd.get('locationId')) : null,
                        roleType: String(fd.get('roleType')),
                        recipientName: String(fd.get('recipientName')),
                        phoneNumber: String(fd.get('phoneNumber')),
                      });
                      form.reset();
                      toast('Recipient added.', 'success');
                      await loadAll();
                    } catch (err) {
                      toast(errorMessage(err), 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Field label="Store">
                    <select name="locationId" className="input" defaultValue={locationId}>
                      <option value="">All Stores</option>
                      {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Role Type" required>
                    <select name="roleType" className="input" defaultValue="store_manager">
                      <option value="store_manager">Store Manager</option>
                      <option value="assistant_store_manager">Assistant Store Manager</option>
                      <option value="floor_operations_manager">Floor Operations Manager</option>
                      <option value="senior_management">Senior Management</option>
                      <option value="authorized_contact">Authorized Contact</option>
                    </select>
                  </Field>
                  <Field label="Name" required>
                    <input name="recipientName" className="input" required minLength={2} />
                  </Field>
                  <Field label="WhatsApp Phone (+91...)" required>
                    <input name="phoneNumber" className="input" required placeholder="+919845012345" />
                  </Field>
                  <button type="submit" className="btn-primary" disabled={busy}>Add Recipient</button>
                </form>
              </Card>

              <Card className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Phone</th>
                      <th>Role</th>
                      <th>Store</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recipients.map((r) => (
                      <tr key={r.id}>
                        <td className="font-medium">{r.recipientName}</td>
                        <td className="font-mono text-xs">{r.phoneNumber}</td>
                        <td className="text-xs">{r.roleType.replace(/_/g, ' ')}</td>
                        <td>{r.locationName}</td>
                        <td>
                          <button
                            type="button"
                            className="text-xs text-red-600 hover:underline"
                            onClick={async () => {
                              await api.del(`/whatsapp-eod/recipients/${r.id}`);
                              toast('Recipient removed.', 'info');
                              await loadAll();
                            }}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          )}

          {tab === 'deliveries' && (
            <Card className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Date / Store</th>
                    <th>Type</th>
                    <th>Recipient</th>
                    <th>Message ID</th>
                    <th>Status / Failure</th>
                    <th>Retries</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id}>
                      <td className="text-xs">
                        <div>{d.businessDate}</div>
                        <div className="text-ink-500">{d.locationName}</div>
                      </td>
                      <td className="text-xs">{d.reportType.replace('_', ' ')}</td>
                      <td className="text-xs">
                        <div className="font-medium">{d.recipientName}</div>
                        <div className="text-ink-500">{d.phoneNumber}</div>
                      </td>
                      <td className="font-mono text-xs">{d.providerMessageId ?? '—'}</td>
                      <td className="text-xs">
                        <Badge tone={d.status === 'sent' || d.status === 'delivered' ? 'success' : d.status === 'failed' ? 'danger' : 'warning'}>
                          {d.status}
                        </Badge>
                        {d.failureReason && <div className="mt-1 text-red-600 max-w-xs">{d.failureReason}</div>}
                      </td>
                      <td>{d.retryCount}</td>
                      <td className="text-xs">
                        <div className="flex gap-2">
                          {d.status === 'failed' && (
                            <button
                              type="button"
                              className="text-brand-700 hover:underline"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  const res = await api.post<{ status: string; failureReason: string | null }>(`/whatsapp-eod/deliveries/${d.id}/retry`, {});
                                  toast(`Retry result: ${res.status}`, res.status === 'sent' ? 'success' : 'warning');
                                  await loadAll();
                                } catch (err) {
                                  toast(errorMessage(err), 'error');
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Retry
                            </button>
                          )}
                          {d.securePdfToken && (
                            <a
                              href={`/api/whatsapp-eod/secure-pdf/${d.securePdfToken}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-ink-700 hover:underline"
                            >
                              PDF
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {deliveries.length === 0 && <p className="p-5 text-sm text-ink-500">No WhatsApp delivery logs yet.</p>}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
