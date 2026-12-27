import { useCallback, useEffect, useState } from 'react';
import { api, downloadFile, errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { isNative } from '../lib/native';
import { useToast } from '../contexts/ToastContext';
import { Badge, EmptyState, Field, Modal, PageHeader, Skeleton } from '../components/ui';
import { Icon } from '../components/icons';

interface Backup { name: string; size: number; createdAt: string }
const size = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
const OLD = 30 * 3_600_000;

export default function Backups() {
  useDocumentTitle('Backups');
  const { toast } = useToast();
  const [data, setData] = useState<{ backups: Backup[]; keep: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<Backup | null>(null);
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState('');
  const load = useCallback(async () => {
    try { setData(await api.get('/admin/backups')); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const make = async () => {
    setBusy(true);
    try { await api.post('/admin/backups'); toast('The backup is ready.', 'success'); } catch (err) { toast(errorMessage(err), 'error'); } finally { setBusy(false); await load(); }
  };
  const download = async () => {
    if (!chosen) return;
    setBusy(true); setProblem('');
    try { await downloadFile(`/admin/backups/${chosen.name}/download`, chosen.name, { password }); setChosen(null); } catch (err) { setProblem(errorMessage(err)); } finally { setBusy(false); }
  };
  const newest = data?.backups[0];
  const late = data && (!newest || Date.now() - Date.parse(newest.createdAt) > OLD);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="Backups" description={`A copy of all data is made every night at 3:15. The last ${data?.keep ?? 14} are kept on the server.`}
        actions={<button type="button" className="btn-primary min-h-11" disabled={busy} onClick={() => void make()}>{busy && !chosen ? 'Making the backup…' : 'Make a backup now'}</button>} />
      <p className="card border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"><strong className="font-semibold">Once a week, download one</strong> and keep it on a drive in your office. If the server itself breaks, the copies on it are gone too. The file holds everything about everybody: do not send it by mail or WhatsApp. Photos and papers are not inside it.</p>
      {error && <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>}
      {!data && !error && <div className="card p-4"><Skeleton lines={5} /></div>}
      {late && <p role="alert" className="card p-4 text-sm font-medium text-red-700">There is no backup of the last day. Make one now.</p>}
      {data && (data.backups.length === 0 ? <div className="card"><EmptyState title="No backup yet" description="The first one is made tonight, or now with the button above." /></div> : (
        <ul className="card divide-y divide-ink-100">
          {data.backups.map((b, i) => (
            <li key={b.name} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 basis-40"><span className="block text-base font-medium text-ink-900">{formatDateTime(b.createdAt)}</span><span className="block text-sm text-ink-600">{size(b.size)}</span></span>
              {i === 0 && <Badge tone="success">Newest</Badge>}
              {!isNative && <button type="button" className="btn-secondary min-h-11" onClick={() => { setPassword(''); setProblem(''); setChosen(b); }}><Icon name="download" size={16} /> Download</button>}
            </li>
          ))}
        </ul>
      ))}
      {chosen && (
        <Modal open size="sm" onClose={() => setChosen(null)} title="Download the backup" description={formatDateTime(chosen.createdAt)}>
          <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void download(); }}>
            <Field label="Your password" required><input type="password" className="input" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
            {problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
            <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={() => setChosen(null)}>Back</button><button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Downloading…' : 'Download'}</button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}
