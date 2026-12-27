import { useAuth } from '../contexts/AuthContext';
import { chooseLanguage, language } from '../lib/language';
import { cx } from '../lib/format';

/** Each language is written in its own letters, so it is found by who cannot read the other. */
export function LanguageSwitch({ className }: { className?: string }) {
  const { user } = useAuth();
  const now = language();
  return (
    <div role="group" aria-label="Language / ಭಾಷೆ" translate="no" className={cx('grid grid-cols-2 gap-2', className)}>
      {([['kn', 'ಕನ್ನಡ'], ['en', 'English']] as const).map(([value, label]) => (
        <button key={value} type="button" lang={value} aria-pressed={now === value} onClick={() => { if (now !== value) void chooseLanguage(value, Boolean(user)); }}
          className={cx('min-h-11 rounded-lg border px-3 text-sm font-medium', now === value ? 'border-brand-700 bg-brand-50 text-brand-800' : 'border-ink-300 bg-surface text-ink-700')}>{label}</button>
      ))}
    </div>
  );
}
