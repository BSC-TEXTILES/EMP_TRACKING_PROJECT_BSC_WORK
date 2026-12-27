import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, SectionHeader, Skeleton } from './ui';

interface Status { enabled: boolean; emailEnabled: boolean; totpEnabled: boolean; required: boolean; recoveryCodesRemaining: number }
type Step =
  | { at: 'password'; for: 'app' | 'codes' | 'off' }
  | { at: 'scan'; qr: string; secret: string; otpauthUrl: string }
  | { at: 'codes'; codes: string[] };

/** A second lock on the account: after the password, a code from an app on the phone. */
export function SignInCode() {
  const { refresh } = useAuth();
  const { toast } = useToast();
  const { hash } = useLocation();
  const [status, setStatus] = useState<Status | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get<Status>('/mfa').then(setStatus).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (hash === '#sign-in-code' && status) document.getElementById('sign-in-code')?.scrollIntoView({ block: 'center' }); }, [hash, status]);

  const open = (next: Step) => { setPassword(''); setCode(''); setError(''); setStep(next); };
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  };
  const submitPassword = () => run(async () => {
    if (step?.at !== 'password') return;
    if (step.for === 'app') open({ at: 'scan', ...(await api.post<{ qr: string; secret: string; otpauthUrl: string }>('/mfa/totp/setup', { password })) });
    else if (step.for === 'codes') { open({ at: 'codes', codes: (await api.post<{ recoveryCodes: string[] }>('/mfa/recovery-codes', { password })).recoveryCodes }); void load(); }
    else {
      await api.post('/mfa/disable', { method: 'totp', password, code: code.trim(), codeMethod: code.trim().length === 6 ? 'totp' : 'recovery' });
      toast('Turned off. You sign in with the password only.', 'success');
      setStep(null); void load(); void refresh().catch(() => undefined);
    }
  });
  const confirm = () => run(async () => {
    const { recoveryCodes } = await api.post<{ recoveryCodes: string[] }>('/mfa/totp/confirm', { code: code.replace(/\s/g, '') });
    void load(); void refresh().catch(() => undefined);
    if (recoveryCodes.length > 0) open({ at: 'codes', codes: recoveryCodes });
    else { setStep(null); toast('Turned on. Next time you sign in we ask for the code.', 'success'); }
  });

  const problem = error && <p role="alert" className="text-sm text-red-700">{error}</p>;
  return (
    <Card className="card-pad scroll-mt-24">
      <div id="sign-in-code"><SectionHeader title="Code from your phone at sign-in" description="After the password we ask for a 6-digit code from an app on your phone. Somebody who only knows your password cannot get in." /></div>
      {!status ? <div className="mt-3"><Skeleton lines={2} /></div> : (
        <div className="touch mt-3 flex flex-wrap items-center gap-3">
          <Badge tone={status.totpEnabled ? 'success' : 'warning'}>{status.totpEnabled ? 'On' : 'Off'}</Badge>
          {status.totpEnabled ? (
            <>
              <span className="text-sm text-ink-700">{status.recoveryCodesRemaining} spare codes left</span>
              <button type="button" className="btn-secondary" onClick={() => open({ at: 'password', for: 'codes' })}>New spare codes</button>
              <button type="button" className="btn-secondary" onClick={() => open({ at: 'password', for: 'off' })}>Turn off</button>
            </>
          ) : <button type="button" className="btn-primary" onClick={() => open({ at: 'password', for: 'app' })}>Turn on</button>}
        </div>
      )}
      {step?.at === 'password' && (
        <Modal open size="sm" onClose={() => setStep(null)} title={step.for === 'app' ? 'First, your password' : step.for === 'codes' ? 'New spare codes' : 'Turn off the code?'}
          description={step.for === 'codes' ? 'The old spare codes stop working.' : step.for === 'app' ? 'So that nobody else can set this up on your open screen.' : undefined}>
          <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void submitPassword(); }}>
            <Field label="Your password" required><input type="password" className="input" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
            {step.for === 'off' && <Field label="Code from the app, or a spare code" required><input className="input" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></Field>}
            {problem}
            <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={() => setStep(null)}>Back</button><button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Please wait…' : 'Continue'}</button></div>
          </form>
        </Modal>
      )}
      {step?.at === 'scan' && (
        <Modal open size="sm" onClose={() => setStep(null)} title="Add this account to the app">
          <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
            <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-800">
              <li>Install <strong className="font-semibold">Google Authenticator</strong> on your phone.</li>
              <li>In the app tap + and scan this picture.</li>
              <li>Type the 6 digits the app shows.</li>
            </ol>
            <img src={step.qr} alt="Picture to scan with the authenticator app" width={200} height={200} className="mx-auto rounded-lg border border-ink-200 bg-white p-2" />
            <p className="text-center text-xs text-ink-600">On this phone? <a className="font-medium text-brand-700 underline" href={step.otpauthUrl}>Open the app</a>, or type this key: <span className="break-all font-mono">{step.secret}</span></p>
            <Field label="6-digit code" required><input className="input text-center text-lg tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
            {problem}
            <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={() => setStep(null)}>Cancel</button><button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Turn on'}</button></div>
          </form>
        </Modal>
      )}
      {step?.at === 'codes' && (
        <Modal open size="sm" onClose={() => setStep(null)} title="Write down your spare codes" description="If the phone is lost, each code lets you in once. They are shown only now. Keep the paper in a safe place, not on the phone.">
          <div className="touch space-y-4">
            <ul className="grid grid-cols-2 gap-2 text-center font-mono text-sm text-ink-900">{step.codes.map((c) => <li key={c} className="rounded-md bg-ink-100 px-2 py-2">{c}</li>)}</ul>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => void navigator.clipboard?.writeText(step.codes.join('\n')).then(() => toast('Copied.', 'success')).catch(() => undefined)}>Copy</button>
              <button type="button" className="btn-primary" onClick={() => setStep(null)}>I wrote them down</button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}
