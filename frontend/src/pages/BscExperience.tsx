import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

const API_BASE = (import.meta.env.VITE_API_BASE ?? '/api').replace(/\/+$/, '');
const StoreScene3D = lazy(() => import('../components/public/StoreScene3D'));

interface BrandInfo { tagline: string; legacy: string; about: string }
interface StoreInfo {
  id: number; code: string; name: string; city: string | null; state: string | null; address: string | null;
  tagline: string | null; description: string | null; phone: string | null; email: string | null; hours: string | null;
  mapsUrl: string; heroImageUrl: string | null;
}
interface Category { slug: string; name: string; description: string }
interface DirectoryFloor { id: number; name: string; code: string; sections: { id: number; name: string; code: string }[] }
interface Landing {
  kind: 'experience' | 'custom';
  redirectUrl?: string;
  qr: {
    id: number; code: string; label: string; destinationType: string; landingPage: string; storeCode: string | null;
    animationEnabled: boolean; socialEnabled: boolean;
  };
  brand: BrandInfo;
  social: Record<string, string>;
  socialEnabled: boolean;
  animationEnabled: boolean;
  landingPage: string;
  storeCode: string | null;
  store: StoreInfo | null;
  stores: StoreInfo[];
  directory: { location: StoreInfo; floors: DirectoryFloor[]; scope: { locationId: number; floorId: number | null; sectionId: number | null } } | null;
  campaign: { id: number; name: string; description: string | null } | null;
  campaigns: { id: number; name: string; slug: string; description: string | null; storeCode: string | null; status: string }[];
  categories: Category[];
}

const PAGE_TITLES: Record<string, string> = {
  '': 'Complete Family Store', home: 'Complete Family Store', collections: 'Collections', '3d': '3D Store Experience',
  about: 'About BSC', stores: 'Store Locations', follow: 'Follow BSC',
};
const NAV = [
  { key: '', label: 'Home' }, { key: 'collections', label: 'Collections' }, { key: '3d', label: '3D Store' },
  { key: 'about', label: 'About' }, { key: 'stores', label: 'Stores' }, { key: 'follow', label: 'Follow' },
];
const ACCENTS = ['#722f37', '#365b60', '#8a6a3f', '#263d4a', '#5d6f5a', '#7b4b45', '#3f5c6b', '#8a784f', '#6b4d57', '#48615f'];
const SOCIAL_META: Record<string, { label: string; hint: string }> = {
  instagram: { label: 'Instagram', hint: 'Collections, designs and store stories' },
  facebook: { label: 'Facebook', hint: 'Store updates and celebrations' },
  youtube: { label: 'YouTube', hint: 'Videos and collection showcases' },
};

function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'));
  } catch { return false; }
}

class SceneBoundary extends Component<{ children: ReactNode; onReset: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) {
      return (
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-2xl border border-[#d8cdbd] bg-white p-8 text-center">
          <p className="font-serif text-xl text-[#263d4a]">3D view is unavailable on this device</p>
          <p className="max-w-md text-sm text-[#52656c]">You can still explore every collection with the accessible collection browser below.</p>
          <button type="button" onClick={() => { this.setState({ failed: false }); this.props.onReset(); }} className="rounded-full border border-[#365b60] px-5 py-2 text-sm font-semibold text-[#365b60]">Try 3D again</button>
        </div>
      );
    }
    return this.props.children;
  }
}

function Wordmark({ light = false, compact = false }: { light?: boolean; compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-3">
      <img src="/bsc-logo.jpg" alt="BSC Textiles logo" className={`${compact ? 'h-9 w-9' : 'h-12 w-12'} rounded-xl object-cover shadow-md ring-1 ring-black/10`} width={48} height={48} />
      <span className="leading-tight">
        <span className={`block font-serif text-lg font-bold tracking-[0.12em] ${light ? 'text-[#f8f5ef]' : 'text-[#263d4a]'}`}>BSC TEXTILES</span>
        {!compact && <span className={`block text-[10px] font-medium uppercase tracking-[0.26em] ${light ? 'text-[#dce8e8]' : 'text-[#5c757c]'}`}>Complete Family Store</span>}
      </span>
    </span>
  );
}

function CategoryArt({ category, index, large = false }: { category: Category; index: number; large?: boolean }) {
  const accent = ACCENTS[index % ACCENTS.length];
  return (
    <div
      className={`relative flex w-full flex-col justify-end overflow-hidden rounded-2xl p-5 text-white ${large ? 'min-h-[260px] sm:min-h-[320px]' : 'min-h-[190px]'}`}
      style={{
        backgroundColor: accent,
        backgroundImage: `repeating-linear-gradient(45deg, rgba(255,255,255,0.12) 0 2px, transparent 2px 16px), repeating-linear-gradient(-45deg, rgba(0,0,0,0.12) 0 2px, transparent 2px 16px), linear-gradient(145deg, ${accent} 0%, #1d2f39 100%)`,
      }}
      role="img"
      aria-label={`${category.name} collection`}
    >
      <span className="absolute right-4 top-4 rounded-full border border-white/30 bg-black/15 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.2em]">BSC Collection</span>
      <div className="absolute inset-x-5 top-6 h-px bg-gradient-to-r from-[#e8d2a6]/80 to-transparent" />
      <h3 className={`font-serif font-semibold leading-tight ${large ? 'text-4xl' : 'text-2xl'}`}>{category.name}</h3>
      <p className="mt-2 max-w-md text-sm text-white/80">{category.description}</p>
    </div>
  );
}

export default function BscExperience() {
  const { code = '', page = '', slug = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<Landing | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [redirecting, setRedirecting] = useState(false);
  const [intro, setIntro] = useState<'brand' | 'store' | 'done'>(() => {
    const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const direct = Boolean(page);
    let seen = false;
    try { seen = Boolean(sessionStorage.getItem(`bsc_intro_seen_${code}`)); } catch { /* private mode */ }
    return reduced || direct || seen ? 'done' : 'brand';
  });
  const [showFollow, setShowFollow] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [sceneKey, setSceneKey] = useState(0);
  const webgl = useMemo(() => (typeof window !== 'undefined' ? hasWebGL() : false), []);
  const mainRef = useRef<HTMLDivElement>(null);

  // Fetch QR landing configuration and record the scan server-side.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    fetch(`${API_BASE}/qr/landing/${encodeURIComponent(code)}`)
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'This QR code could not be opened.');
        return payload as Landing;
      })
      .then((payload) => {
        if (cancelled) return;
        if (payload.kind === 'custom' && payload.redirectUrl) {
          setRedirecting(true);
          dataRedirect(payload.redirectUrl);
          return;
        }
        setData(payload);
      })
      .catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'This QR code could not be opened.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [code]);

  function dataRedirect(url: string) {
    if (/^https:\/\//i.test(url) || (import.meta.env.DEV && /^http:\/\/localhost/i.test(url))) {
      window.location.replace(url);
    } else {
      setError('This QR code has an invalid destination.');
    }
  }

  const finishIntro = useCallback(() => {
    setIntro('done');
    try { sessionStorage.setItem(`bsc_intro_seen_${code}`, '1'); } catch { /* private mode */ }
    const followKey = `bsc_follow_dismissed_${code}`;
    let dismissed = false;
    try { dismissed = sessionStorage.getItem(followKey) === '1'; } catch { /* private mode */ }
    if (data && data.socialEnabled && !dismissed) setShowFollow(true);
    if (data && !page && data.landingPage && data.landingPage !== 'home') {
      navigate(`/qr/${code}/${data.landingPage}`, { replace: true });
    }
  }, [code, data, navigate, page]);

  // Intro scene timing. Direct links, reduced motion and disabled animation skip it.
  useEffect(() => {
    if (!data || intro === 'done') return;
    if (!data.animationEnabled || data.qr.destinationType === 'custom') { setIntro('done'); return; }
    const timer = window.setTimeout(() => {
      if (intro === 'brand') setIntro('store');
      else finishIntro();
    }, intro === 'brand' ? 3400 : 3600);
    return () => window.clearTimeout(timer);
  }, [data, intro, finishIntro]);

  const closeFollow = useCallback(() => {
    setShowFollow(false);
    try { sessionStorage.setItem(`bsc_follow_dismissed_${code}`, '1'); } catch { /* private mode */ }
  }, [code]);

  useEffect(() => {
    if (!showFollow) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeFollow(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showFollow, closeFollow]);

  useEffect(() => {
    setMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [page, slug]);

  // Metadata and structured data for direct links and search engines.
  useEffect(() => {
    if (!data || data.kind !== 'experience') return;
    const pageTitle = page === 'collections' && slug
      ? (data.categories.find((c) => c.slug === slug)?.name ?? 'Collection')
      : page === 'stores' && slug
        ? (data.stores.find((s) => s.code.toUpperCase() === slug.toUpperCase())?.name ?? 'Store')
        : (PAGE_TITLES[page] ?? 'Complete Family Store');
    const title = `BSC Textiles — ${pageTitle} | Complete Family Store`;
    document.title = title;
    const description = `${data.brand.legacy}. ${data.brand.tagline}. Explore collections and stores across Karnataka.`;
    let meta = document.querySelector('meta[name="description"]');
    if (!meta) { meta = document.createElement('meta'); meta.setAttribute('name', 'description'); document.head.appendChild(meta); }
    const previousMeta = meta.getAttribute('content');
    meta.setAttribute('content', description);
    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) { canonical = document.createElement('link'); canonical.setAttribute('rel', 'canonical'); document.head.appendChild(canonical); }
    const previousCanonical = canonical.getAttribute('href');
    canonical.setAttribute('href', `${window.location.origin}/qr/${encodeURIComponent(code)}`);
    let ld = document.getElementById('bsc-jsonld');
    if (!ld) { ld = document.createElement('script'); ld.id = 'bsc-jsonld'; ld.setAttribute('type', 'application/ld+json'); document.head.appendChild(ld); }
    ld.textContent = JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Organization', name: 'BSC Textiles', slogan: data.brand.tagline,
      foundingDate: '1938', description: data.brand.about,
      location: data.stores.map((s) => ({
        '@type': 'Store', name: `${s.name} — BSC Textiles`,
        address: { '@type': 'PostalAddress', streetAddress: s.address ?? undefined, addressLocality: s.city ?? undefined, addressRegion: s.state ?? 'Karnataka', addressCountry: 'IN' },
        telephone: s.phone ?? undefined, email: s.email ?? undefined, openingHours: s.hours ?? undefined, hasMap: s.mapsUrl,
      })),
    });
    return () => {
      if (previousMeta !== null) meta?.setAttribute('content', previousMeta);
      if (previousCanonical !== null) canonical?.setAttribute('href', previousCanonical);
      ld?.remove();
    };
  }, [data, page, slug, code]);

  const categories = data?.categories ?? [];
  const sceneCategories = useMemo(() => categories.map((c) => ({ slug: c.slug, name: c.name })), [categories]);
  const socialEntries = useMemo(() => Object.entries(data?.social ?? {}).filter(([, url]) => Boolean(url)), [data]);
  const qrPath = useCallback((segment = '') => `/qr/${encodeURIComponent(code)}${segment ? `/${segment}` : ''}`, [code]);

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-5 bg-[#f8f5ef] px-6 text-center">
        <img src="/bsc-logo.jpg" alt="BSC Textiles" className="h-20 w-20 animate-pulse rounded-2xl shadow-lg" />
        <p className="font-serif text-2xl font-semibold text-[#263d4a]">BSC Textiles</p>
        <p className="text-sm text-[#5c757c]">Preparing your store experience…</p>
        <div className="h-1 w-40 overflow-hidden rounded-full bg-[#e8e2d6]"><div className="h-full w-1/2 animate-[bsc-shimmer_1.2s_ease-in-out_infinite] rounded-full bg-[#722f37]" /></div>
        <style>{`@keyframes bsc-shimmer{0%{transform:translateX(-100%)}100%{transform:translateX(220%)}}`}</style>
      </div>
    );
  }

  if (redirecting) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#f8f5ef] px-6 text-center">
        <img src="/bsc-logo.jpg" alt="BSC Textiles" className="h-16 w-16 rounded-2xl shadow-md" />
        <p className="font-serif text-xl text-[#263d4a]">Opening your BSC destination…</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f8f5ef] px-5 py-12">
        <div className="w-full max-w-md rounded-3xl border border-[#e0d6c7] bg-white p-8 text-center shadow-xl">
          <img src="/bsc-logo.jpg" alt="BSC Textiles" className="mx-auto h-16 w-16 rounded-2xl shadow-md" />
          <h1 className="mt-5 font-serif text-2xl font-semibold text-[#263d4a]">QR code unavailable</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#52656c]">{error || 'This QR code could not be opened.'}</p>
          <p className="mt-4 rounded-xl bg-[#f8f5ef] p-3 text-xs text-[#6b777b]">Please ask the BSC store team for a current QR code, or visit one of our stores in Belagavi, Davanagere or Shivamogga.</p>
          <a href="/" className="mt-6 inline-flex rounded-full bg-[#263d4a] px-6 py-2.5 text-sm font-semibold text-[#f8f5ef]">BSC Home</a>
        </div>
      </div>
    );
  }

  if (data.kind === 'custom') return null;

  const activePage = page || 'home';
  const activeCategory = slug ? categories.find((c) => c.slug === slug) : null;
  const activeStore = slug ? data.stores.find((s) => s.code.toUpperCase() === slug.toUpperCase()) : null;
  const isCinematicPlaying = intro !== 'done';

  return (
    <div className="bsc-site min-h-screen bg-[#f8f5ef] text-[#263d4a]" style={{ fontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif" }}>
      <style>{`
        .bsc-site .font-serif { font-family: Georgia, 'Times New Roman', serif; }
        .bsc-site { --ivory:#F8F5EF; --beige:#E8E2D6; --soft-teal:#DCE8E8; --muted-teal:#365B60; --slate:#263D4A; --burgundy:#722F37; }
        @keyframes bscLogoIn { 0% { opacity:0; transform: perspective(900px) rotateY(-75deg) rotateX(12deg) scale(.72); filter:blur(8px); } 60% { opacity:1; filter:blur(0); } 100% { opacity:1; transform: perspective(900px) rotateY(0deg) rotateX(0deg) scale(1); } }
        @keyframes bscRise { from { opacity:0; transform: translateY(18px); } to { opacity:1; transform: translateY(0); } }
        @keyframes bscGlow { 0%,100% { opacity:.45; transform: scale(1); } 50% { opacity:.8; transform: scale(1.12); } }
        @keyframes bscDoorL { from { transform: perspective(1100px) rotateY(0deg); } to { transform: perspective(1100px) rotateY(-78deg); } }
        @keyframes bscDoorR { from { transform: perspective(1100px) rotateY(0deg); } to { transform: perspective(1100px) rotateY(78deg); } }
        @keyframes bscWalkIn { from { transform: scale(1); } to { transform: scale(1.32); } }
        @keyframes bscFadeUp { from { opacity:0; transform: translateY(14px); } to { opacity:1; transform: translateY(0); } }
        .bsc-brand-logo { animation: bscLogoIn 1.1s cubic-bezier(.2,.8,.2,1) both; }
        .bsc-enter { animation: bscRise .8s cubic-bezier(.2,.8,.2,1) both; }
        .bsc-page-enter { animation: bscFadeUp .38s ease-out both; }
        .bsc-fabric-panel { background-image: repeating-linear-gradient(45deg, rgba(255,255,255,.09) 0 2px, transparent 2px 18px), repeating-linear-gradient(-45deg, rgba(0,0,0,.08) 0 2px, transparent 2px 18px); }
        @media (prefers-reduced-motion: reduce) {
          .bsc-site *, .bsc-site *::before, .bsc-site *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; scroll-behavior:auto !important; }
        }
      `}</style>

      {/* ---------------------------- Cinematic opening ---------------------------- */}
      {isCinematicPlaying && (
        <div className="fixed inset-0 z-[100] overflow-hidden bg-[#0d1b22]" role="dialog" aria-modal="true" aria-label="BSC Textiles brand introduction">
          <button
            type="button"
            onClick={finishIntro}
            className="absolute right-4 top-4 z-20 rounded-full border border-white/30 bg-black/30 px-5 py-2 text-xs font-semibold tracking-wider text-[#f8f5ef] backdrop-blur transition hover:bg-black/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e8d2a6]"
          >
            Skip intro →
          </button>
          <p className="absolute left-5 top-5 z-20 text-[10px] font-semibold uppercase tracking-[0.28em] text-[#dce8e8]/70">BSC Textiles · Est. 1938</p>

          {intro === 'brand' && (
            <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-5 text-center" style={{ background: 'radial-gradient(circle at 50% 38%, #243e48 0%, #122730 46%, #081217 100%)' }}>
              <div className="pointer-events-none absolute left-1/2 top-1/2 h-[70vmin] w-[70vmin] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#c9a66b]/20 blur-3xl" style={{ animation: 'bscGlow 2.4s ease-in-out infinite' }} />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-[#f8f5ef]/10 to-transparent" />
              <div className="relative" style={{ perspective: '1000px' }}>
                <div className="absolute inset-0 -z-10 mx-auto h-full w-full rounded-[2rem] bg-[#c9a66b]/25 blur-2xl" />
                <img
                  src="/bsc-logo.jpg"
                  alt="BSC Textiles original logo"
                  className="bsc-brand-logo mx-auto h-32 w-32 rounded-[1.75rem] object-cover shadow-[0_30px_80px_rgba(0,0,0,0.55)] ring-1 ring-[#e8d2a6]/50 sm:h-40 sm:w-40"
                />
              </div>
              <p className="bsc-enter mt-8 text-[11px] font-semibold uppercase tracking-[0.38em] text-[#d9c08f]" style={{ animationDelay: '.55s' }}>Since 1938</p>
              <h1 className="bsc-enter mt-3 font-serif text-4xl font-semibold tracking-[0.08em] text-[#f8f5ef] sm:text-6xl" style={{ animationDelay: '.75s' }}>BSC TEXTILES</h1>
              <p className="bsc-enter mt-3 text-sm font-medium uppercase tracking-[0.3em] text-[#dce8e8] sm:text-base" style={{ animationDelay: '.95s' }}>{data.brand.tagline}</p>
              <div className="bsc-enter mt-7 h-px w-24 bg-gradient-to-r from-transparent via-[#d9c08f] to-transparent" style={{ animationDelay: '1.1s' }} />
              <p className="bsc-enter mt-6 font-serif text-lg italic text-[#e8e2d6] sm:text-xl" style={{ animationDelay: '1.25s' }}>{data.brand.legacy}</p>
              <p className="bsc-enter mt-2 text-xs uppercase tracking-[0.24em] text-[#b9c9cc]" style={{ animationDelay: '1.4s' }}>Three Stores Across Karnataka</p>
            </div>
          )}

          {intro === 'store' && (
            <div className="relative flex h-full w-full items-center justify-center overflow-hidden" style={{ background: 'linear-gradient(180deg, #081217 0%, #243e48 34%, #d9cdb9 72%, #f8f5ef 100%)' }}>
              <div className="absolute inset-0" style={{ animation: 'bscWalkIn 3.6s cubic-bezier(.35,.1,.35,1) both' }}>
                <div className="absolute left-1/2 top-[13%] w-[86%] max-w-2xl -translate-x-1/2 rounded-lg border border-[#d9c08f]/50 bg-gradient-to-r from-[#263d4a] to-[#365b60] px-4 py-3 text-center shadow-2xl">
                  <p className="font-serif text-xl font-bold tracking-[0.18em] text-[#f8f5ef] sm:text-2xl">BSC TEXTILES</p>
                  <p className="mt-0.5 text-[9px] uppercase tracking-[0.3em] text-[#e8d2a6]">Complete Family Store · Since 1938</p>
                </div>
                <div className="absolute bottom-0 left-1/2 top-[27%] w-[78%] max-w-xl -translate-x-1/2 overflow-hidden rounded-t-2xl border-x-8 border-t-8 border-[#b69662] bg-gradient-to-b from-[#fdfaf3] via-[#f4ead8] to-[#cbb693] shadow-[0_-20px_70px_rgba(0,0,0,0.3)]">
                  <div className="absolute inset-0 flex items-center justify-center gap-4 px-8 opacity-90">
                    {['#722f37', '#8a6a3f', '#365b60', '#7b4b45', '#263d4a'].map((color, i) => (
                      <div key={color} className="flex-1 rounded-t-full shadow-inner" style={{ height: `${120 + (i % 3) * 35}px`, backgroundColor: color, backgroundImage: 'repeating-linear-gradient(90deg, rgba(255,255,255,.12) 0 3px, transparent 3px 12px)' }} />
                    ))}
                  </div>
                  <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#b69662]/50 to-transparent" />
                  <div className="absolute inset-y-0 left-0 w-1/2 origin-left border-r border-[#d9c08f]/60 bg-gradient-to-r from-[#365b60] to-[#263d4a] shadow-2xl" style={{ animation: 'bscDoorL 1.6s cubic-bezier(.25,.8,.25,1) .45s both' }}>
                    <div className="absolute inset-5 rounded border border-[#dce8e8]/25 bg-[#dce8e8]/10" />
                  </div>
                  <div className="absolute inset-y-0 right-0 w-1/2 origin-right border-l border-[#d9c08f]/60 bg-gradient-to-l from-[#365b60] to-[#263d4a] shadow-2xl" style={{ animation: 'bscDoorR 1.6s cubic-bezier(.25,.8,.25,1) .45s both' }}>
                    <div className="absolute inset-5 rounded border border-[#dce8e8]/25 bg-[#dce8e8]/10" />
                  </div>
                </div>
              </div>
              <div className="absolute bottom-10 left-0 right-0 z-10 px-6 text-center">
                <p className="bsc-enter font-serif text-2xl text-[#263d4a]" style={{ animationDelay: '1.2s' }}>Step inside our world of fabrics</p>
                <p className="bsc-enter mt-2 text-xs font-semibold uppercase tracking-[0.24em] text-[#365b60]" style={{ animationDelay: '1.45s' }}>
                  {data.store ? `${data.store.name} · ${data.store.city ?? 'Karnataka'}` : 'Three Stores Across Karnataka'}
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ------------------------------- Follow invitation ------------------------------- */}
      {showFollow && !isCinematicPlaying && (
        <div className="fixed inset-0 z-[90] flex items-end justify-center bg-[#122029]/70 p-3 backdrop-blur-sm sm:items-center sm:p-5" role="dialog" aria-modal="true" aria-labelledby="bsc-follow-title" onClick={closeFollow}>
          <div className="w-full max-w-lg rounded-3xl border border-[#e0d6c7] bg-[#f8f5ef] p-6 shadow-2xl sm:p-8" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-[#722f37]">Welcome to BSC Textiles</p>
                <h2 id="bsc-follow-title" className="mt-2 font-serif text-2xl font-semibold text-[#263d4a]">Be part of the BSC family</h2>
              </div>
              <button type="button" onClick={closeFollow} aria-label="Close follow invitation" className="rounded-full p-2 text-[#52656c] hover:bg-[#e8e2d6]">✕</button>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[#52656c]">Follow us to explore our latest collections, designs, special occasions and store updates.</p>
            {socialEntries.length > 0 ? (
              <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
                {socialEntries.map(([key, url]) => (
                  <a key={key} href={url} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between rounded-xl border border-[#d8cdbd] bg-white px-4 py-3 text-sm font-semibold text-[#263d4a] transition hover:border-[#365b60] hover:bg-[#dce8e8]/50">
                    <span>{SOCIAL_META[key]?.label ?? key}<span className="block text-[11px] font-normal text-[#6b777b]">{SOCIAL_META[key]?.hint ?? 'Official BSC channel'}</span></span>
                    <span aria-hidden="true">↗</span>
                  </a>
                ))}
              </div>
            ) : (
              <p className="mt-5 rounded-xl border border-[#d8cdbd] bg-white p-4 text-sm text-[#52656c]">Our official social channels will be listed here once published. You can explore the full website now.</p>
            )}
            <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
              {socialEntries.length > 0 && (
                <a href={socialEntries[0][1]} target="_blank" rel="noopener noreferrer" onClick={closeFollow} className="flex-1 rounded-full bg-[#722f37] px-5 py-3 text-center text-sm font-semibold text-[#f8f5ef] transition hover:bg-[#5b252c]">Follow BSC</a>
              )}
              <button type="button" onClick={closeFollow} className={`flex-1 rounded-full px-5 py-3 text-sm font-semibold transition ${socialEntries.length > 0 ? 'border border-[#365b60] text-[#365b60] hover:bg-[#dce8e8]' : 'bg-[#263d4a] text-[#f8f5ef] hover:bg-[#365b60]'}`}>Explore Website</button>
            </div>
            <p className="mt-3 text-center text-[11px] text-[#748186]">Following is optional. We never follow accounts or collect personal details automatically.</p>
          </div>
        </div>
      )}

      {/* ------------------------------------ Header ------------------------------------ */}
      <header className="sticky top-0 z-50 border-b border-[#e4dccf] bg-[#f8f5ef]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to={qrPath()} aria-label="BSC Textiles home" className="shrink-0"><Wordmark compact /></Link>
          <nav aria-label="Main navigation" className="hidden items-center gap-1 lg:flex">
            {NAV.map((item) => {
              const active = activePage === (item.key || 'home');
              return (
                <Link key={item.key} to={qrPath(item.key)} className={`rounded-full px-4 py-2 text-[13px] font-semibold transition ${active ? 'bg-[#263d4a] text-[#f8f5ef]' : 'text-[#365b60] hover:bg-[#e8e2d6]'}`}>{item.label}</Link>
              );
            })}
          </nav>
          <div className="flex items-center gap-2">
            <Link to={qrPath('stores')} className="hidden rounded-full bg-[#722f37] px-4 py-2 text-xs font-semibold text-[#f8f5ef] transition hover:bg-[#5b252c] sm:inline-flex">Visit a Store</Link>
            <button type="button" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)} className="rounded-lg border border-[#d8cdbd] p-2 text-[#263d4a] lg:hidden">
              <span className="block h-0.5 w-5 bg-current" /><span className="mt-1 block h-0.5 w-5 bg-current" /><span className="mt-1 block h-0.5 w-5 bg-current" />
            </button>
          </div>
        </div>
        {menuOpen && (
          <nav aria-label="Mobile navigation" className="border-t border-[#e4dccf] bg-[#f8f5ef] px-4 py-3 lg:hidden">
            <div className="mx-auto grid max-w-6xl grid-cols-2 gap-2">
              {NAV.map((item) => {
                const active = activePage === (item.key || 'home');
                return <Link key={item.key} to={qrPath(item.key)} onClick={() => setMenuOpen(false)} className={`rounded-xl px-4 py-3 text-sm font-semibold ${active ? 'bg-[#263d4a] text-[#f8f5ef]' : 'bg-white text-[#365b60]'}`}>{item.label}</Link>;
              })}
              <Link to={qrPath('stores')} onClick={() => setMenuOpen(false)} className="col-span-2 rounded-xl bg-[#722f37] px-4 py-3 text-center text-sm font-semibold text-[#f8f5ef]">Visit a Store</Link>
            </div>
          </nav>
        )}
      </header>

      {data.campaign && activePage === 'home' && (
        <div className="bg-[#722f37] px-4 py-2.5 text-center text-xs font-medium text-[#f8f5ef] sm:text-sm">
          <span className="font-semibold">{data.campaign.name}</span>{data.campaign.description ? ` — ${data.campaign.description}` : ''}
        </div>
      )}

      {/* ------------------------------------- Main ------------------------------------- */}
      <main ref={mainRef} key={`${activePage}-${slug}`} className="bsc-page-enter">
        {/* HOME */}
        {activePage === 'home' && (
          <>
            <section className="relative overflow-hidden border-b border-[#e4dccf] bg-gradient-to-br from-[#f8f5ef] via-[#f8f5ef] to-[#dce8e8]">
              <div className="pointer-events-none absolute -right-24 top-10 h-72 w-72 rounded-full bg-[#e8e2d6]/80 blur-3xl" />
              <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-4 py-14 sm:px-6 sm:py-20 lg:grid-cols-[1.05fr_.95fr]">
                <div>
                  {data.store && <p className="mb-4 inline-flex rounded-full border border-[#c9d7d6] bg-white/70 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#365b60]">Welcome to {data.store.name}</p>}
                  <p className="text-[11px] font-semibold uppercase tracking-[0.32em] text-[#722f37]">Est. 1938 · Karnataka</p>
                  <h1 className="mt-4 font-serif text-4xl font-semibold leading-[1.08] text-[#263d4a] sm:text-5xl lg:text-6xl">
                    BSC Textiles<br /><span className="text-[#722f37]">Complete Family Store</span>
                  </h1>
                  <p className="mt-5 max-w-xl text-base leading-relaxed text-[#52656c] sm:text-lg">{data.brand.about}</p>
                  <div className="mt-8 flex flex-wrap gap-3">
                    <Link to={qrPath('collections')} className="rounded-full bg-[#263d4a] px-6 py-3 text-sm font-semibold text-[#f8f5ef] shadow-lg shadow-[#263d4a]/15 transition hover:bg-[#365b60]">Explore Collections</Link>
                    <Link to={qrPath('3d')} className="rounded-full border border-[#365b60] bg-white/60 px-6 py-3 text-sm font-semibold text-[#365b60] transition hover:bg-[#dce8e8]">Enter 3D Store</Link>
                    <Link to={qrPath('stores')} className="rounded-full px-4 py-3 text-sm font-semibold text-[#722f37] underline decoration-[#722f37]/30 underline-offset-4 hover:decoration-[#722f37]">Find a Store</Link>
                  </div>
                  <dl className="mt-10 grid max-w-lg grid-cols-3 gap-3">
                    {[['88', 'Years of Legacy'], ['1938', 'Since'], ['3', 'Stores in Karnataka']].map(([value, label]) => (
                      <div key={label} className="rounded-2xl border border-[#e0d6c7] bg-white/70 p-4">
                        <dt className="font-serif text-2xl font-semibold text-[#722f37] sm:text-3xl">{value}</dt>
                        <dd className="mt-1 text-[11px] font-medium uppercase tracking-wide text-[#61747a]">{label}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <div className="relative mx-auto w-full max-w-md">
                  <div className="bsc-fabric-panel relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-[#365b60] to-[#263d4a] p-7 text-[#f8f5ef] shadow-2xl shadow-[#263d4a]/25">
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.22em] text-[#dce8e8]/80"><span>BSC Textiles</span><span>Est. 1938</span></div>
                    <img src="/bsc-logo.jpg" alt="BSC Textiles logo" className="mx-auto mt-9 h-36 w-36 rounded-3xl object-cover shadow-2xl ring-1 ring-[#e8d2a6]/50" />
                    <div className="mt-9 text-center">
                      <p className="font-serif text-2xl font-semibold">{data.brand.tagline}</p>
                      <p className="mt-1 text-sm italic text-[#dce8e8]">{data.brand.legacy}</p>
                    </div>
                    <div className="mt-8 grid grid-cols-3 gap-2 text-center text-[10px] font-semibold uppercase tracking-wide text-[#f8f5ef]/85">
                      {['Sarees & Fabrics', 'Family Wear', 'Bridal & Wedding'].map((t) => <span key={t} className="rounded-xl border border-white/15 bg-white/5 px-2 py-3">{t}</span>)}
                    </div>
                  </div>
                  <div className="absolute -bottom-5 -left-4 hidden rounded-2xl border border-[#e0d6c7] bg-[#f8f5ef] px-5 py-3 shadow-xl sm:block">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">Trusted by families</p>
                    <p className="mt-0.5 font-serif text-lg text-[#263d4a]">Belagavi · Davanagere · Shivamogga</p>
                  </div>
                </div>
              </div>
            </section>

            <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#722f37]">Our Collections</p>
                  <h2 className="mt-2 font-serif text-3xl font-semibold text-[#263d4a] sm:text-4xl">Something for every family moment</h2>
                </div>
                <Link to={qrPath('collections')} className="text-sm font-semibold text-[#365b60] underline underline-offset-4">View all {categories.length} collections →</Link>
              </div>
              <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {categories.slice(0, 6).map((category, index) => (
                  <Link key={category.slug} to={qrPath(`collections/${category.slug}`)} className="group block overflow-hidden rounded-2xl transition duration-300 hover:-translate-y-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365b60]">
                    <CategoryArt category={category} index={index} />
                    <span className="flex items-center justify-between bg-white px-4 py-3 text-xs font-semibold text-[#365b60]">View collection <span aria-hidden="true" className="transition group-hover:translate-x-1">→</span></span>
                  </Link>
                ))}
              </div>
            </section>

            <section className="bg-[#e8e2d6]/55 px-4 py-14 sm:px-6 sm:py-20">
              <div className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-[1fr_1.1fr]">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#365b60]">The 3D Store</p>
                  <h2 className="mt-2 font-serif text-3xl font-semibold text-[#263d4a] sm:text-4xl">Walk through BSC from your phone</h2>
                  <p className="mt-3 text-sm leading-relaxed text-[#52656c]">Step through the doors and browse every collection in an interactive 3D store. Rotate, zoom and pick a collection to open it. Prefer buttons? Every collection is also available in the regular menu.</p>
                  <Link to={qrPath('3d')} className="mt-6 inline-flex rounded-full bg-[#722f37] px-6 py-3 text-sm font-semibold text-[#f8f5ef] transition hover:bg-[#5b252c]">Launch 3D Store Experience</Link>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {['Rotate the store', 'Zoom into displays', 'Select collections', 'Open category pages', 'Works on mobile', 'Accessible 2D menu'].map((feature) => (
                    <div key={feature} className="rounded-2xl border border-[#e0d6c7] bg-[#f8f5ef] p-4 text-sm font-medium text-[#365b60]">{feature}</div>
                  ))}
                </div>
              </div>
            </section>

            {data.stores.length > 0 && (
              <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
                <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#722f37]">Visit Us</p>
                <h2 className="mt-2 font-serif text-3xl font-semibold text-[#263d4a] sm:text-4xl">Three stores across Karnataka</h2>
                <div className="mt-8 grid gap-4 md:grid-cols-3">
                  {data.stores.map((store) => (
                    <article key={store.code} className="flex flex-col rounded-2xl border border-[#e0d6c7] bg-white p-6 shadow-sm">
                      <span className="w-fit rounded-full bg-[#dce8e8] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[#365b60]">{store.code}</span>
                      <h3 className="mt-3 font-serif text-2xl font-semibold text-[#263d4a]">{store.name}</h3>
                      <p className="mt-1 text-sm text-[#6b777b]">{[store.city, store.state].filter(Boolean).join(', ')}</p>
                      {store.address && <p className="mt-3 text-sm leading-relaxed text-[#52656c]">{store.address}</p>}
                      {store.hours && <p className="mt-2 text-xs text-[#61747a]"><span className="font-semibold text-[#365b60]">Hours:</span> {store.hours}</p>}
                      <div className="mt-auto flex flex-wrap gap-2 pt-5">
                        <Link to={qrPath(`stores/${store.code}`)} className="rounded-full bg-[#263d4a] px-4 py-2 text-xs font-semibold text-[#f8f5ef]">View Store</Link>
                        <a href={store.mapsUrl} target="_blank" rel="noopener noreferrer" className="rounded-full border border-[#365b60] px-4 py-2 text-xs font-semibold text-[#365b60]">Get Directions</a>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* COLLECTIONS */}
        {activePage === 'collections' && !slug && (
          <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#722f37]">Collections</p>
            <h1 className="mt-2 font-serif text-4xl font-semibold text-[#263d4a] sm:text-5xl">Explore the BSC collection</h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[#52656c]">Choose a collection to view its details, or open the interactive 3D store to select a display directly. For current stock and fabric choices, visit or contact your nearest BSC store.</p>
            <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {categories.map((category, index) => (
                <Link key={category.slug} to={qrPath(`collections/${category.slug}`)} className="group block overflow-hidden rounded-2xl transition duration-300 hover:-translate-y-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365b60]">
                  <CategoryArt category={category} index={index} />
                  <span className="flex items-center justify-between bg-white px-4 py-3 text-xs font-semibold text-[#365b60]">Explore collection <span aria-hidden="true" className="transition group-hover:translate-x-1">→</span></span>
                </Link>
              ))}
            </div>
            <div className="mt-10 rounded-2xl border border-[#d8cdbd] bg-[#dce8e8]/50 p-6 sm:flex sm:items-center sm:justify-between sm:gap-6">
              <div>
                <h2 className="font-serif text-2xl text-[#263d4a]">Browse collections in 3D</h2>
                <p className="mt-1 text-sm text-[#52656c]">Open the interactive store and tap a collection display.</p>
              </div>
              <Link to={qrPath('3d')} className="mt-4 inline-flex shrink-0 rounded-full bg-[#263d4a] px-5 py-2.5 text-sm font-semibold text-[#f8f5ef] sm:mt-0">Open 3D Store</Link>
            </div>
          </section>
        )}

        {/* COLLECTION DETAIL */}
        {activePage === 'collections' && slug && (
          <section className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
            {activeCategory ? (
              <>
                <nav aria-label="Breadcrumb" className="text-xs text-[#6b777b]"><Link to={qrPath('collections')} className="font-semibold text-[#365b60] underline underline-offset-4">Collections</Link> <span aria-hidden="true">/</span> {activeCategory.name}</nav>
                <div className="mt-5">
                  <CategoryArt category={{ ...activeCategory, description: '' }} index={categories.findIndex((c) => c.slug === activeCategory.slug)} large />
                </div>
                <div className="mt-7 grid gap-8 lg:grid-cols-[1.3fr_.7fr]">
                  <div>
                    <h1 className="font-serif text-4xl font-semibold text-[#263d4a]">{activeCategory.name}</h1>
                    <p className="mt-3 text-base leading-relaxed text-[#52656c]">{activeCategory.description}</p>
                    <p className="mt-4 text-sm leading-relaxed text-[#61747a]">Visit a BSC store to see the live range, feel the fabrics and get personal assistance from our team. For made-to-measure and wedding requirements, speak with the store directly.</p>
                    <div className="mt-7 flex flex-wrap gap-3">
                      <Link to={qrPath(`stores${data.storeCode ? `/${data.storeCode}` : ''}`)} className="rounded-full bg-[#263d4a] px-6 py-3 text-sm font-semibold text-[#f8f5ef]">Find this at a Store</Link>
                      <Link to={qrPath('3d')} className="rounded-full border border-[#365b60] px-6 py-3 text-sm font-semibold text-[#365b60]">Open in 3D Store</Link>
                    </div>
                  </div>
                  <aside className="rounded-2xl border border-[#e0d6c7] bg-white p-5">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">More collections</p>
                    <ul className="mt-3 space-y-1">
                      {categories.filter((c) => c.slug !== activeCategory.slug).slice(0, 5).map((c) => (
                        <li key={c.slug}><Link to={qrPath(`collections/${c.slug}`)} className="flex items-center justify-between rounded-lg px-2 py-2 text-sm text-[#365b60] hover:bg-[#f8f5ef]">{c.name}<span aria-hidden="true">→</span></Link></li>
                      ))}
                    </ul>
                    <Link to={qrPath('collections')} className="mt-4 inline-block text-xs font-semibold text-[#722f37] underline underline-offset-4">View all collections</Link>
                  </aside>
                </div>
              </>
            ) : (
              <NotFound title="Collection not found" message="This collection does not exist. Browse all BSC collections instead." home={qrPath('collections')} homeLabel="All Collections" />
            )}
          </section>
        )}

        {/* 3D STORE EXPERIENCE */}
        {activePage === '3d' && (
          <section className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#722f37]">Interactive Store</p>
            <h1 className="mt-2 font-serif text-4xl font-semibold text-[#263d4a] sm:text-5xl">Explore BSC in 3D</h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[#52656c]">
              {webgl ? 'Drag to rotate the store, scroll or pinch to zoom, and tap a collection display to open it. Double-tap or reset the view to return to the entrance.' : 'Interactive 3D is not supported by this browser. Use the collection browser below to explore every section.'}
            </p>
            {data.store && <p className="mt-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#365b60]">Viewing: {data.store.name}</p>}

            <div className="mt-6">
              {webgl && !sceneFailed ? (
                <SceneBoundary onReset={() => { setSceneFailed(false); setSceneKey((k) => k + 1); }}>
                  <Suspense fallback={
                    <div className="flex h-[52vh] min-h-[340px] flex-col items-center justify-center gap-3 rounded-2xl border border-[#d8cdbd] bg-[#f2ede3]">
                      <div className="h-9 w-9 animate-spin rounded-full border-2 border-[#365b60] border-t-transparent" />
                      <p className="text-sm text-[#52656c]">Loading the 3D store…</p>
                    </div>
                  }>
                    <StoreScene3D
                      key={sceneKey}
                      categories={sceneCategories}
                      storeName={data.store?.name}
                      onSelect={(selectedSlug) => navigate(qrPath(`collections/${selectedSlug}`))}
                      onError={() => setSceneFailed(true)}
                    />
                  </Suspense>
                </SceneBoundary>
              ) : (
                <div className="rounded-2xl border border-[#d8cdbd] bg-white p-6">
                  <div className="rounded-xl bg-[#f8f5ef] p-5 text-center">
                    <p className="font-serif text-xl text-[#263d4a]">2D store navigation is ready</p>
                    <p className="mx-auto mt-2 max-w-lg text-sm text-[#52656c]">This device or browser cannot show the interactive 3D scene. Pick a collection below — every collection page works with full navigation.</p>
                  </div>
                </div>
              )}
            </div>

            {webgl && !sceneFailed && (
              <p className="mt-2 text-[11px] text-[#748186]">Tip: the 3D scene uses drawn fabric textures and the BSC identity; it does not show unapproved product photos. Your device may reduce frame rate to save battery.</p>
            )}

            <div className="mt-10">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-serif text-2xl font-semibold text-[#263d4a]">Select a collection</h2>
                <button type="button" onClick={() => setSceneKey((k) => k + 1)} disabled={!webgl || sceneFailed} className="rounded-full border border-[#d8cdbd] px-4 py-2 text-xs font-semibold text-[#365b60] disabled:opacity-40">Reset view</button>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
                {categories.map((category, index) => (
                  <Link key={category.slug} to={qrPath(`collections/${category.slug}`)} className="rounded-xl border border-[#e0d6c7] bg-white px-4 py-3 text-sm font-semibold text-[#263d4a] shadow-sm transition hover:-translate-y-0.5 hover:border-[#365b60] hover:bg-[#dce8e8]/40">
                    <span className="mb-1 block h-1 w-7 rounded-full" style={{ backgroundColor: ACCENTS[index % ACCENTS.length] }} />
                    {category.name}
                  </Link>
                ))}
              </div>
            </div>
            {data.directory && data.directory.floors.length > 0 && (
              <div className="mt-10 rounded-2xl border border-[#e0d6c7] bg-white p-6">
                <h2 className="font-serif text-2xl font-semibold text-[#263d4a]">{data.directory.location.name} floor guide</h2>
                <p className="mt-1 text-sm text-[#6b777b]">Store layout from the BSC directory.</p>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  {data.directory.floors.map((floor) => (
                    <div key={floor.id} className="rounded-xl bg-[#f8f5ef] p-4">
                      <p className="text-sm font-semibold text-[#263d4a]">{floor.name}</p>
                      {floor.sections.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {floor.sections.map((section) => <span key={section.id} className="rounded-full bg-[#dce8e8] px-2.5 py-1 text-[11px] font-medium text-[#365b60]">{section.name}</span>)}
                        </div>
                      ) : <p className="mt-1 text-xs text-[#748186]">Sections will be listed here soon.</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* ABOUT */}
        {activePage === 'about' && (
          <section className="mx-auto max-w-5xl px-4 py-12 sm:px-6 sm:py-16">
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#722f37]">About BSC</p>
            <h1 className="mt-2 font-serif text-4xl font-semibold text-[#263d4a] sm:text-5xl">A family legacy since 1938</h1>
            <div className="mt-8 grid gap-8 lg:grid-cols-[1.2fr_.8fr]">
              <div className="space-y-4 text-base leading-relaxed text-[#52656c]">
                <p>{data.brand.about}</p>
                <p>What began as a textile store has grown into a complete family shopping destination. Today BSC Textiles serves families through three stores across Karnataka — in Belagavi, Davanagere and Shivamogga.</p>
                <p>From pure silk sarees and bridal collections to men's wear, kids' wear, custom tailoring, luxury fabrics and home furnishing, every collection is chosen with the same care that has defined BSC for generations.</p>
                <blockquote className="rounded-2xl border-l-4 border-[#722f37] bg-white p-5 font-serif text-xl italic text-[#263d4a]">“{data.brand.legacy}.”</blockquote>
              </div>
              <aside className="space-y-4">
                <div className="bsc-fabric-panel rounded-2xl bg-gradient-to-br from-[#263d4a] to-[#365b60] p-6 text-[#f8f5ef]">
                  <img src="/bsc-logo.jpg" alt="BSC Textiles logo" className="h-16 w-16 rounded-2xl shadow-lg" />
                  <p className="mt-4 font-serif text-2xl font-semibold">BSC Textiles</p>
                  <p className="text-xs uppercase tracking-[0.24em] text-[#dce8e8]">{data.brand.tagline}</p>
                </div>
                {[['Founded', '1938'], ['Legacy', '88 Years'], ['Stores', 'Belagavi · Davanagere · Shivamogga']].map(([label, value]) => (
                  <div key={label} className="rounded-2xl border border-[#e0d6c7] bg-white p-4">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">{label}</p>
                    <p className="mt-1 text-sm font-semibold text-[#263d4a]">{value}</p>
                  </div>
                ))}
              </aside>
            </div>
            <div className="mt-10 flex flex-wrap gap-3">
              <Link to={qrPath('collections')} className="rounded-full bg-[#263d4a] px-6 py-3 text-sm font-semibold text-[#f8f5ef]">Explore Collections</Link>
              <Link to={qrPath('3d')} className="rounded-full border border-[#365b60] px-6 py-3 text-sm font-semibold text-[#365b60]">Enter 3D Store</Link>
              <Link to={qrPath('stores')} className="rounded-full border border-[#365b60] px-6 py-3 text-sm font-semibold text-[#365b60]">View Stores</Link>
            </div>
          </section>
        )}

        {/* STORE DETAIL */}
        {activePage === 'stores' && slug && (
          <section className="mx-auto max-w-4xl px-4 py-10 sm:px-6 sm:py-14">
            {activeStore ? (
              <>
                <nav aria-label="Breadcrumb" className="text-xs text-[#6b777b]"><Link to={qrPath('stores')} className="font-semibold text-[#365b60] underline underline-offset-4">Stores</Link> <span aria-hidden="true">/</span> {activeStore.name}</nav>
                <div className="mt-5 overflow-hidden rounded-3xl border border-[#e0d6c7] bg-white shadow-sm">
                  <div className="bsc-fabric-panel bg-gradient-to-br from-[#263d4a] to-[#365b60] p-7 text-[#f8f5ef] sm:p-9">
                    <span className="rounded-full border border-[#e8d2a6]/40 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.2em] text-[#e8d2a6]">Store {activeStore.code}</span>
                    <h1 className="mt-4 font-serif text-4xl font-semibold sm:text-5xl">{activeStore.name}</h1>
                    <p className="mt-2 text-sm uppercase tracking-[0.22em] text-[#dce8e8]">{[activeStore.city, activeStore.state].filter(Boolean).join(', ')}</p>
                    {activeStore.tagline && <p className="mt-4 max-w-lg text-base italic text-[#f8f5ef]/90">{activeStore.tagline}</p>}
                  </div>
                  <div className="grid gap-6 p-6 sm:p-8 lg:grid-cols-[1.2fr_.8fr]">
                    <div id="contact" className="space-y-4">
                      {activeStore.description && <p className="text-sm leading-relaxed text-[#52656c]">{activeStore.description}</p>}
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">Store address</p>
                        {activeStore.address ? <p className="mt-1 text-sm leading-relaxed text-[#263d4a]">{activeStore.address}, {[activeStore.city, activeStore.state].filter(Boolean).join(', ')}</p> : <p className="mt-1 text-sm leading-relaxed text-[#52656c]">{activeStore.name}, {[activeStore.city, activeStore.state].filter(Boolean).join(', ')}. Full street address is not published online yet.</p>}
                      </div>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">Phone</p>
                          {activeStore.phone ? <a href={`tel:${activeStore.phone.replace(/\s+/g, '')}`} className="mt-1 block text-sm font-semibold text-[#365b60] underline underline-offset-4">{activeStore.phone}</a> : <p className="mt-1 text-sm text-[#6b777b]">Not published online yet.</p>}
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">Email</p>
                          {activeStore.email ? <a href={`mailto:${activeStore.email}`} className="mt-1 block break-all text-sm font-semibold text-[#365b60] underline underline-offset-4">{activeStore.email}</a> : <p className="mt-1 text-sm text-[#6b777b]">Not published online yet.</p>}
                        </div>
                        <div className="sm:col-span-2">
                          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">Store timings</p>
                          {activeStore.hours ? <p className="mt-1 text-sm text-[#263d4a]">{activeStore.hours}</p> : <p className="mt-1 text-sm text-[#6b777b]">Timings are not published online yet. Please contact the store before travelling.</p>}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2.5 pt-2">
                        <a href={activeStore.mapsUrl} target="_blank" rel="noopener noreferrer" className="rounded-full bg-[#263d4a] px-5 py-2.5 text-sm font-semibold text-[#f8f5ef]">Get Directions</a>
                        {activeStore.phone && <a href={`tel:${activeStore.phone.replace(/\s+/g, '')}`} className="rounded-full border border-[#365b60] px-5 py-2.5 text-sm font-semibold text-[#365b60]">Call Store</a>}
                        {activeStore.email && <a href={`mailto:${activeStore.email}`} className="rounded-full border border-[#365b60] px-5 py-2.5 text-sm font-semibold text-[#365b60]">Contact Us</a>}
                      </div>
                    </div>
                    <aside className="rounded-2xl bg-[#f8f5ef] p-5">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#722f37]">Explore BSC</p>
                      <div className="mt-3 grid gap-2">
                        <Link to={qrPath('collections')} className="rounded-xl bg-white px-4 py-3 text-sm font-semibold text-[#365b60] hover:bg-[#dce8e8]">View Collections →</Link>
                        <Link to={qrPath('3d')} className="rounded-xl bg-white px-4 py-3 text-sm font-semibold text-[#365b60] hover:bg-[#dce8e8]">3D Store Experience →</Link>
                        <Link to={qrPath('stores')} className="rounded-xl bg-white px-4 py-3 text-sm font-semibold text-[#365b60] hover:bg-[#dce8e8]">All Store Locations →</Link>
                      </div>
                      <p className="mt-4 text-[11px] leading-relaxed text-[#748186]">Store details shown here are managed by BSC Textiles administration. If something looks missing, please contact the store team.</p>
                    </aside>
                  </div>
                </div>
              </>
            ) : (
              <NotFound title="Store not found" message="This store could not be found. View all BSC Textiles store locations instead." home={qrPath('stores')} homeLabel="All Stores" />
            )}
          </section>
        )}

        {/* STORES LIST */}
        {activePage === 'stores' && !slug && (
          <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-[#722f37]">Store Locations</p>
            <h1 className="mt-2 font-serif text-4xl font-semibold text-[#263d4a] sm:text-5xl">Visit us across Karnataka</h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[#52656c]">Three BSC Textiles stores, one family legacy. Select a store for its details and directions.</p>
            {data.directory && (
              <div className="mt-6 inline-flex flex-wrap items-center gap-2 rounded-2xl border border-[#d8cdbd] bg-[#dce8e8]/50 px-4 py-3 text-xs text-[#365b60]">
                <span className="font-semibold uppercase tracking-[0.16em]">You scanned:</span>
                <span>{data.directory.location.name}</span>
                {data.qr.label && <span className="rounded-full bg-white px-2.5 py-1 font-semibold">{data.qr.label}</span>}
              </div>
            )}
            <div className="mt-8 space-y-4">
              {data.stores.length === 0 && <p className="rounded-2xl border border-[#e0d6c7] bg-white p-6 text-sm text-[#52656c]">Store locations are being updated. Please check back soon.</p>}
              {data.stores.map((store) => (
                <article key={store.code} className="rounded-2xl border border-[#e0d6c7] bg-white p-6 shadow-sm sm:p-7">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <span className="w-fit rounded-full bg-[#dce8e8] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[#365b60]">{store.code}</span>
                      <h2 className="mt-3 font-serif text-3xl font-semibold text-[#263d4a]">{store.name}</h2>
                      <p className="mt-1 text-sm text-[#6b777b]">{[store.city, store.state].filter(Boolean).join(', ')}</p>
                      {store.address && <p className="mt-2 max-w-xl text-sm leading-relaxed text-[#52656c]">{store.address}</p>}
                      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-[#61747a]">
                        {store.hours && <span><span className="font-semibold text-[#365b60]">Hours:</span> {store.hours}</span>}
                        {store.phone && <span><span className="font-semibold text-[#365b60]">Phone:</span> {store.phone}</span>}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Link to={qrPath(`stores/${store.code}`)} className="rounded-full bg-[#263d4a] px-5 py-2.5 text-sm font-semibold text-[#f8f5ef]">View Store</Link>
                      <a href={store.mapsUrl} target="_blank" rel="noopener noreferrer" className="rounded-full border border-[#365b60] px-5 py-2.5 text-sm font-semibold text-[#365b60]">Get Directions</a>
                      {store.phone && <a href={`tel:${store.phone.replace(/\s+/g, '')}`} className="rounded-full border border-[#365b60] px-5 py-2.5 text-sm font-semibold text-[#365b60]">Call Store</a>}
                      {store.email ? (
                        <a href={`mailto:${store.email}`} className="rounded-full border border-[#365b60] px-5 py-2.5 text-sm font-semibold text-[#365b60]">Contact Us</a>
                      ) : (
                        <Link to={qrPath(`stores/${store.code}`)} className="rounded-full border border-[#365b60] px-5 py-2.5 text-sm font-semibold text-[#365b60]">Contact Us</Link>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* FOLLOW */}
        {activePage === 'follow' && (
          <section className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
            <div className="overflow-hidden rounded-3xl border border-[#e0d6c7] bg-white shadow-sm">
              <div className="bsc-fabric-panel bg-gradient-to-br from-[#263d4a] via-[#365b60] to-[#722f37] p-8 text-center text-[#f8f5ef] sm:p-12">
                <img src="/bsc-logo.jpg" alt="BSC Textiles logo" className="mx-auto h-20 w-20 rounded-2xl shadow-2xl ring-1 ring-[#e8d2a6]/40" />
                <p className="mt-5 text-[10px] font-semibold uppercase tracking-[0.3em] text-[#e8d2a6]">Welcome to BSC Textiles</p>
                <h1 className="mt-2 font-serif text-3xl font-semibold sm:text-4xl">Be part of the BSC family</h1>
                <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-[#e8e2d6]">Follow us to explore our latest collections, designs, special occasions and store updates.</p>
              </div>
              <div className="p-6 sm:p-10">
                {socialEntries.length > 0 ? (
                  <div className="grid gap-3 sm:grid-cols-3">
                    {socialEntries.map(([key, url]) => (
                      <a key={key} href={url} target="_blank" rel="noopener noreferrer" className="rounded-2xl border border-[#e0d6c7] bg-[#f8f5ef] p-5 transition hover:-translate-y-0.5 hover:border-[#365b60]">
                        <p className="font-serif text-xl font-semibold text-[#263d4a]">{SOCIAL_META[key]?.label ?? key}</p>
                        <p className="mt-1 text-xs text-[#6b777b]">{SOCIAL_META[key]?.hint ?? 'Official BSC channel'}</p>
                        <p className="mt-4 text-xs font-semibold text-[#722f37]">Open official page ↗</p>
                      </a>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-[#e0d6c7] bg-[#f8f5ef] p-6 text-center">
                    <p className="font-serif text-xl text-[#263d4a]">Official social channels coming soon</p>
                    <p className="mx-auto mt-2 max-w-md text-sm text-[#52656c]">BSC Textiles has not published its official social links here yet. In the meantime, explore our collections and stores online.</p>
                  </div>
                )}
                <div className="mt-7 flex flex-wrap justify-center gap-3">
                  <Link to={qrPath('collections')} className="rounded-full bg-[#263d4a] px-6 py-3 text-sm font-semibold text-[#f8f5ef]">Explore Collections</Link>
                  <Link to={qrPath('3d')} className="rounded-full border border-[#365b60] px-6 py-3 text-sm font-semibold text-[#365b60]">Enter 3D Store</Link>
                  <Link to={qrPath()} className="rounded-full px-6 py-3 text-sm font-semibold text-[#722f37] underline underline-offset-4">Back to Home</Link>
                </div>
                <p className="mt-5 text-center text-[11px] text-[#748186]">Following is always optional. We never follow accounts, send messages or collect personal details automatically.</p>
              </div>
            </div>
          </section>
        )}

        {/* UNKNOWN PAGE */}
        {!['home', 'collections', '3d', 'about', 'stores', 'follow'].includes(activePage) && (
          <NotFound title="Page not found" message="This BSC page does not exist. Return to the homepage to continue exploring." home={qrPath()} homeLabel="Back to Home" />
        )}
      </main>

      {/* ------------------------------------ Footer ------------------------------------ */}
      <footer className="mt-8 bg-[#263d4a] px-4 py-12 text-[#dce8e8] sm:px-6">
        <div className="mx-auto grid max-w-6xl gap-8 md:grid-cols-[1.3fr_.7fr_.7fr]">
          <div>
            <Wordmark light />
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-[#b9c9cc]">{data.brand.legacy}. {data.brand.tagline} with three stores across Karnataka.</p>
            {socialEntries.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {socialEntries.map(([key, url]) => (
                  <a key={key} href={url} target="_blank" rel="noopener noreferrer" className="rounded-full border border-[#dce8e8]/25 px-4 py-2 text-xs font-semibold text-[#f8f5ef] hover:bg-white/10">{SOCIAL_META[key]?.label ?? key} ↗</a>
                ))}
              </div>
            )}
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-[#e8d2a6]">Explore</p>
            <ul className="mt-3 space-y-2 text-sm">
              {NAV.map((item) => <li key={item.key}><Link to={qrPath(item.key)} className="text-[#dce8e8] hover:text-white hover:underline">{item.label}</Link></li>)}
            </ul>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-[#e8d2a6]">Stores</p>
            <ul className="mt-3 space-y-2 text-sm">
              {data.stores.map((store) => (
                <li key={store.code}><Link to={qrPath(`stores/${store.code}`)} className="text-[#dce8e8] hover:text-white hover:underline">{store.name}{store.city ? ` · ${store.city}` : ''}</Link></li>
              ))}
              <li><Link to={qrPath('stores')} className="font-semibold text-[#f8f5ef] hover:underline">All store details →</Link></li>
            </ul>
          </div>
        </div>
        <div className="mx-auto mt-10 flex max-w-6xl flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-6 text-[11px] text-[#9fb3b7]">
          <p>© {new Date().getFullYear()} BSC Textiles — Complete Family Store. Since 1938.</p>
          <div className="flex items-center gap-4">
            <Link to={qrPath('about')} className="hover:text-white">About</Link>
            <button type="button" onClick={() => { closeFollow(); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className="hover:text-white">Back to top ↑</button>
          </div>
        </div>
      </footer>
    </div>
  );
}

function NotFound({ title, message, home, homeLabel }: { title: string; message: string; home: string; homeLabel: string }) {
  return (
    <div className="flex min-h-[45vh] flex-col items-center justify-center px-4 py-12 text-center">
      <img src="/bsc-logo.jpg" alt="BSC Textiles" className="h-16 w-16 rounded-2xl shadow-md" />
      <h1 className="mt-5 font-serif text-3xl font-semibold text-[#263d4a]">{title}</h1>
      <p className="mt-2 max-w-md text-sm text-[#52656c]">{message}</p>
      <Link to={home} className="mt-6 rounded-full bg-[#263d4a] px-6 py-3 text-sm font-semibold text-[#f8f5ef]">{homeLabel}</Link>
    </div>
  );
}
