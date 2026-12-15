import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Check, CalendarDays, Sun, Moon, ChevronDown, ArrowRight, ChevronRight, Search, Star, FileText } from 'lucide-react';
import { BseNexusLogo } from './ui/BseNexusLogo';
import { MarketTickerTape } from './ui/MarketTickerTape';
import { CoreCapabilitiesBento } from './landing/CoreCapabilitiesBento';
import { CommunitySocialBanner } from './landing/CommunitySocialBanner';
import { LandingFooterAbout } from './landing/LandingFooterAbout';
import { CompanyLogo, LOGO_SRC, type CompanySymbol } from './landing/CompanyLogos';
import { DIRECTORY_COMPANIES } from '../config/companyDirectory';
import { PlanCard } from './ui/PlanCard';
import { PRO_PLAN_LIST, getPlanDisplay } from '../config/plans';
import { AI_ALLOWANCE_COPY } from '../shared/productFacts';
import { triggerTapHaptic } from '../utils/haptics';

import { formatFullDateTime, parseFilingTimestamp } from '../utils/timeFormat';
import { filingUrl } from '../utils/shareUrls';

interface LandingPageProps {
  onEnterTerminal: (tab?: string) => void;
  onSignIn?: () => void;
  theme: 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
  bseHealth?: { status?: string; latency?: number };
  telegramHealth?: { status?: string };
}

// Local lookup is deliberately bounded to public profiles. No per-keystroke API calls.
function ProfileLookup() {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = needle ? DIRECTORY_COMPANIES.filter(c =>
    [c.name, c.symbol, c.scripCode].some(value => value.toLowerCase().includes(needle))
  ) : DIRECTORY_COMPANIES.filter(c => ['RELIANCE', 'TCS', 'HDFCBANK','INFY'].includes(c.symbol));
  return (
    <section className="nx-lookup" aria-labelledby="lookup-heading">
      <div className="flex items-center justify-between gap-3">
        <h2 id="lookup-heading" className="text-lg font-bold tracking-tight">Company profiles</h2>
        <a href="/companies" className="nx-link">View all <ArrowRight size={15} /></a>
      </div>
      <label className="nx-lookup-field">
        <Search size={18} aria-hidden="true" />
        <input type="search" aria-label="Search company profiles" placeholder="Name, symbol or BSE code"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <div className="nx-lookup-list">
        {matches.map(c => (
          <a key={c.symbol} href={`/company/${c.symbol}`} className="group">
            {Object.hasOwn(LOGO_SRC, c.symbol)
              ? <CompanyLogo symbol={c.symbol as CompanySymbol} size={36} />
              : <span aria-hidden="true" className="nx-initial">{c.name[0]}</span>}
            <span className="flex-1 min-w-0">
              <strong className="block font-semibold">{c.name}</strong>
              <small>{c.listingLabel || `${c.symbol} · BSE ${c.scripCode}`}</small>
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </a>
        ))}
        {!matches.length && <p role="status" className="text-sm py-5">No profile found. <a href="/announcements" className="underline">Search all filings</a></p>}
      </div>
    </section>
  );
}

const FREE_TIER_FEATURES = [
  'Live BSE corporate announcements stream',
  'Upcoming earnings & board meeting calendar',
  'Official exchange PDF viewer & scrip search',
  'Company and category filters',
] as const;

const PRO_TIER_FEATURES = [
  AI_ALLOWANCE_COPY,
  'Reg 33 structured financial table extraction',
  'Impact Radar historical reaction context',
  'Watchlists and priority alerts',
] as const;

let cachedExamplesComponent: React.ComponentType<{ onEnterTerminal: (tab?: string) => void }> | null = null;
let examplesLoadPromise: Promise<React.ComponentType<{ onEnterTerminal: (tab?: string) => void }>> | null = null;

function loadExamplesModule() {
  if (cachedExamplesComponent) return Promise.resolve(cachedExamplesComponent);
  if (!examplesLoadPromise) {
    examplesLoadPromise = import('./landing/LandingExamples')
      .then(mod => {
        cachedExamplesComponent = mod.default;
        return mod.default;
      })
      .catch(err => {
        examplesLoadPromise = null;
        throw err;
      });
  }
  return examplesLoadPromise;
}

// Read one public disclosure only when requested. A dated example never implies feed health.
function FilingPreview() {
  const [entry, setEntry] = useState<{ company: string; title: string; date: string; href: string } | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const pending = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => () => pending.current?.abort(), []);
  async function load() {
    if (pending.current && !pending.current.signal.aborted) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus('loading');
    try {
      const response = await fetch('/api/announcements?limit=1', {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (!response.ok) throw Error('Feed unavailable');
      const rows = await response.json();
      const row = Array.isArray(rows) ? rows[0] : null;
      const id = String(row?.id || row?.newsId || '').trim();
      const symbol = String(row?.symbol || row?.scrip_cd || '').trim();
      const when = parseFilingTimestamp(row?.bseTime);
      const company = typeof row?.companyName === 'string' && row.companyName.trim();
      const title = typeof row?.subject === 'string' && row.subject.trim();
      if (!company || !title || !symbol || !id || !when || when > Date.now() + 120000) throw Error('Incomplete filing');
      if (!controller.signal.aborted) {
        returnFocus.current = document.activeElement === trigger.current;
        setEntry({ company, title, date: formatFullDateTime(when), href: new URL(filingUrl(symbol, id)).pathname });
        setStatus('idle');
      }
    } catch {
      if (!controller.signal.aborted) setStatus('error');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }
  return <div className="mt-2 text-sm" aria-live="polite">
    {entry ? <a ref={link => { if (link && returnFocus.current) { returnFocus.current = false; link.focus(); } }} href={entry.href} className="block rounded-xl border border-slate-300 dark:border-slate-700 p-4 break-words focus-visible:outline-2">
      <span className="text-slate-600 dark:text-slate-300">From the filing feed · {entry.date}</span>
      <strong className="block mt-2">{entry.company}</strong>
      <span className="line-clamp-2">{entry.title}</span>
      <span className="inline-flex items-center gap-1 mt-2 font-semibold">Open filing <ArrowRight size={15} aria-hidden="true" /></span>
    </a> : <>
      {status === 'error' && <p>Preview unavailable. You can still open the terminal.</p>}
      <button ref={trigger} type="button" aria-label={status === 'idle' ? 'Preview a filing from the feed' : undefined} aria-disabled={status === 'loading'} onClick={load}
        className="min-h-11 inline-flex items-center gap-2 font-semibold text-teal-800 dark:text-teal-300">
        {status === 'loading' ? 'Checking the feed…' : status === 'error' ? 'Retry filing preview' : 'Preview a filing'}
        <ArrowRight size={15} aria-hidden="true" />
      </button>
    </>}
  </div>;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  onEnterTerminal,
  onSignIn,
  theme,
  setTheme,
  bseHealth,
}) => {
  const [selectedLandingPlan, setSelectedLandingPlan] = useState<string>('pro_monthly');
  const [showExamples, setShowExamples] = useState(false);
  const [Examples, setExamples] = useState<React.ComponentType<{ onEnterTerminal: (tab?: string) => void }> | null>(
    () => cachedExamplesComponent
  );
  const [exampleError, setExampleError] = useState(false);
  const activePlan = getPlanDisplay(selectedLandingPlan);

  const preloadExamples = useCallback(() => {
    if (Examples) return;
    void loadExamplesModule()
      .then(comp => setExamples(() => comp))
      .catch(() => {});
  }, [Examples]);

  useEffect(() => {
    if (!showExamples || Examples) return;
    let active = true;
    setExampleError(false);
    loadExamplesModule()
      .then(comp => {
        if (active) setExamples(() => comp);
      })
      .catch(() => {
        if (active) setExampleError(true);
      });
    return () => {
      active = false;
    };
  }, [showExamples, Examples]);

  return (
    <div className="nx-public">
      <header className="bg-white dark:bg-slate-950">
        <div className="nx-frame flex items-center gap-2 py-2">
          <a href="/" className="inline-flex items-center gap-2 min-h-11 font-display font-bold text-lg tracking-tight">
            <BseNexusLogo size="sm" /> BSE Nexus
          </a>
          <nav aria-label="Public navigation" className="ml-auto hidden md:flex items-center gap-7 mr-5 text-sm font-medium">
            <a href="/companies">Companies</a>
            <a href="#features">Features</a>
            <a href="#pricing">Plans</a>
            <a href="/plugin">AI Connections</a>
          </nav>
          <button type="button" className="nx-theme md:ml-0 ml-auto" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <button type="button" className="nx-sign" onClick={() => onSignIn ? onSignIn() : onEnterTerminal()}>Sign In</button>
        </div>
        <MarketTickerTape bseLatency={bseHealth?.latency} />
      </header>
      <main>
        <section id="stage-overview" className="nx-frame nx-hero">
          <div className="min-w-0">
            <h1>BSE filings and earnings, <span>in one place</span></h1>
            <p>Read original exchange filings, follow your companies and check the next earnings date.</p>
            <div className="nx-shortcuts">
              <button type="button" className="nx-primary" onClick={() => onEnterTerminal('dashboard')}>
                <FileText size={18} /> Explore filings <ArrowRight size={18} />
              </button>
              <a href="/results-calendar" aria-label="Earnings calendar" onClick={e => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onEnterTerminal('results-calendar');
              }}>
                <CalendarDays size={17} /> Earnings
              </a>
              <button type="button" onClick={() => onEnterTerminal('watchlists')}>
                <Star size={17} /> Watchlist
              </button>
            </div>
            <FilingPreview />
          </div>
          <ProfileLookup />
        </section>
        <div id="stage-preview" className="nx-frame">
          <details onToggle={event => setShowExamples(event.currentTarget.open)}
            className="group rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900">
            <summary onMouseEnter={preloadExamples} onFocus={preloadExamples}
              className="min-h-14 cursor-pointer px-4 sm:px-6 py-3.5 text-sm font-semibold flex items-center justify-between gap-3 list-none [&::-webkit-details-marker]:hidden">
              <span>Preview the calendar and filing analysis</span>
              <ChevronDown size={18} aria-hidden="true" className="shrink-0 group-open:rotate-180" />
            </summary>
            {showExamples &&
              (Examples ? (
                <div className="border-t border-slate-200/80 dark:border-slate-800/80">
                  <Examples onEnterTerminal={onEnterTerminal} />
                </div>
              ) : exampleError ? (
                <div className="p-5 border-t border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-3 text-sm">
                  <span className="text-slate-600 dark:text-slate-300">
                    Preview could not be loaded right now.
                  </span>
                  <button
                    type="button"

                    className="min-h-10 px-4 rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold cursor-pointer"
                    onClick={() => {
                      setExampleError(false);
                      void loadExamplesModule()
                        .then(comp => setExamples(() => comp))
                        .catch(() => setExampleError(true));
                    }}
                  >
                    Retry preview
                  </button>
                </div>
              ) : (
                <div
                  role="status"
                  className="p-6 border-t border-slate-200/80 dark:border-slate-800/80 flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300"
                >
                  <span className="w-4 h-4 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin shrink-0" />
                  <span>Loading preview…</span>
                </div>
              ))}
          </details>
        </div>

        {/* STAGE 03: Core Capabilities Bento Grid */}
        <div id="stage-features" className="scroll-mt-20">
          <CoreCapabilitiesBento onEnterTerminal={onEnterTerminal} />
        </div>

        {/* STAGE 04: Pricing Section */}
        <section
          id="stage-pricing"
          aria-labelledby="pricing-heading"
          className="py-8 sm:py-14 px-3 sm:px-6 max-w-6xl mx-auto scroll-mt-20"
        >
          <div id="pricing" className="mb-6 sm:mb-8">
            <h2
              id="pricing-heading"
              className="mt-1 text-xl sm:text-3xl font-bold text-slate-900 dark:text-white tracking-[-0.025em] font-display"
            >
              Choose a plan
            </h2>
            <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              7-day Pro trial on sign-up. No auto-debit or recurring charge.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
            <div className="lg:col-span-4 rounded-3xl border border-slate-200/90 dark:border-slate-800/90 bg-white/90 dark:bg-slate-900/80 backdrop-blur-md p-5 sm:p-6 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white font-display">
                  Free
                </h3>
                <BseNexusLogo size="xs" />
              </div>
              <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white my-2.5 sm:my-3 font-mono tabular-nums">
                ₹0
              </div>
              <ul className="space-y-2.5 mb-5 sm:mb-6">
                {FREE_TIER_FEATURES.map((f, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2 text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed"
                  >
                    <Check size={14} className="text-emerald-500 mt-0.5 shrink-0" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
              <button
                type="button"

                onClick={() => onEnterTerminal()}
                className="w-full min-h-11 rounded-full border border-slate-300 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 hover:bg-slate-200/80 dark:hover:bg-slate-800 text-xs font-bold text-slate-900 dark:text-white transition-all active:scale-[0.97] cursor-pointer"
              >
                Start Free
              </button>
            </div>

            <div className="lg:col-span-8 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                {PRO_PLAN_LIST.map(plan => (
                  <PlanCard
                    key={plan.id}
                    title={plan.label}
                    price={String(plan.price)}
                    wasPrice={plan.wasPrice ? String(plan.wasPrice) : undefined}
                    priceSuffix={`${plan.days} days`}
                    sub={plan.sub}
                    tag={plan.tag}
                    selectable
                    selected={selectedLandingPlan === plan.id}
                    onSelect={() => {
                      triggerTapHaptic();
                      setSelectedLandingPlan(plan.id);
                    }}
                  />
                ))}
              </div>

              <PlanCard
                title={activePlan.label}
                subtitle="Pro features"
                price={String(activePlan.price)}
                wasPrice={activePlan.wasPrice ? String(activePlan.wasPrice) : undefined}
                priceSuffix={`${activePlan.days} days`}
                sub={activePlan.sub}
                tag={activePlan.tag}
                features={[...PRO_TIER_FEATURES]}
                ctaLabel="Sign in to get started"
                onCta={() => {
                  triggerTapHaptic();
                  onEnterTerminal();
                }}
              />
            </div>
          </div>
        </section>

        <CommunitySocialBanner />
      </main>

      <LandingFooterAbout onEnterTerminal={onEnterTerminal} />
    </div>
  );
};
