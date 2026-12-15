import { BseNexusLogo } from './ui/BseNexusLogo';
import React, { useState, useEffect } from 'react';
import { ArrowRight, Building2, Search, ExternalLink, ChevronRight, TrendingUp, ShieldCheck, Zap } from 'lucide-react';
import { SocialIconsRow } from './ui/SocialLinks';
import { useFeedDensity } from '../hooks/useFeedDensity';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { DIRECTORY_COMPANIES, directoryDescription } from '../config/companyDirectory';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Retained export name for existing consumers; the shared list controls count and order.
export { DIRECTORY_COMPANIES as BSE_26_COMPANIES } from '../config/companyDirectory';
export type { ListedCompany } from '../config/companyDirectory';

interface CompaniesPageProps {
  onEnterTerminal: (tab?: string) => void;
}

export const CompaniesPage: React.FC<CompaniesPageProps> = ({ onEnterTerminal }) => {
  // Shared feed density (Settings screen) — visibly resizes company cards.
  const [density] = useFeedDensity();
  const coCardPad = density === 'comfortable' ? 'p-5 sm:p-6' : density === 'dense' ? 'p-3 sm:p-4' : 'p-4 sm:p-5';
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedSector, setSelectedSector] = useState<string>('ALL');

  useEffect(() => {
    document.title = 'Companies & Exchanges — Profiles, Results & Filings | Bsenexus';
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) {
      metaDesc.setAttribute('content', directoryDescription());
    }
    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', 'https://bsenexus.in/companies');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  const group = (sector: string) => sector.split(' / ')[0].split(' & ')[0];
  const sectors = [...new Set(DIRECTORY_COMPANIES.map(c => group(c.sector)))].sort();
  const query = searchTerm.trim().toLowerCase();
  const filteredCompanies = DIRECTORY_COMPANIES.filter(c =>
    (selectedSector === 'ALL' || group(c.sector) === selectedSector) &&
    [c.name, c.symbol, c.scripCode, c.sector, c.listingLabel].some(value => value?.toLowerCase().includes(query))
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-white flex flex-col selection:bg-emerald-500 selection:text-white">
      {/* Top Header Navigation */}
      <header className="sticky top-0 z-40 bg-white/90 dark:bg-[#0F172A]/90 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 min-h-16 flex items-center justify-between">
          <div className="flex items-center gap-6">
            <a 
              href="/" 
              onClick={(e) => {
                e.preventDefault();
                onEnterTerminal('home');
              }}
              className="flex items-center gap-2 group text-decoration-none"
            >
              <BseNexusLogo className="w-8 h-8 transition-transform group-hover:scale-105" />
              <span className="font-black text-lg tracking-tight text-slate-900 dark:text-white">
                BSE Nexus
              </span>
            </a>

            <nav className="hidden lg:flex items-center gap-4 text-xs font-semibold text-slate-600 dark:text-slate-300">
              <a href="/announcements" onClick={(e) => { e.preventDefault(); onEnterTerminal('dashboard'); }} className="hover:text-emerald-500 transition-colors">Filings</a>
              <a href="/results-calendar" onClick={(e) => { e.preventDefault(); onEnterTerminal('results-calendar'); }} className="hover:text-emerald-500 transition-colors">Results Calendar</a>
              <a href="/companies" className="text-emerald-600 dark:text-emerald-400 font-bold">Companies</a>
              <a href="/guides" className="hover:text-emerald-500 transition-colors">Guides</a>
              <a href="/pricing" className="hover:text-emerald-500 transition-colors">Pricing</a>
              <a href="/faq" className="hover:text-emerald-500 transition-colors">FAQ</a>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => onEnterTerminal('dashboard')}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-xs font-bold rounded-lg transition-all shadow-sm flex items-center gap-1.5 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5 fill-white" />
              <span>Open filings</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Page Content */}
      <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full">
        <div className="mx-auto max-w-4xl">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Company and exchange profiles</h1>
          <div className="mt-5 grid gap-2 sm:grid-cols-[1fr_15rem]">
            <label className="flex min-h-12 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 focus-within:ring-2 focus-within:ring-teal-600 dark:border-slate-700 dark:bg-slate-900">
              <Search size={18} aria-hidden="true" />
              <input type="search" aria-label="Search profiles" placeholder="Company, code or symbol" className="w-full min-w-0 bg-transparent outline-none"
                value={searchTerm} onChange={event => setSearchTerm(event.target.value)} />
            </label>
            <select aria-label="Filter by sector" value={selectedSector} onChange={event => setSelectedSector(event.target.value)}
              className="min-h-12 min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-900">
              <option value="ALL">All sectors</option>
              {sectors.map(sector => <option key={sector}>{sector}</option>)}
            </select>
          </div>
          <div className="my-1 flex min-h-11 items-center justify-between text-sm text-slate-600 dark:text-slate-300">
            <span role="status">{filteredCompanies.length} of {DIRECTORY_COMPANIES.length} profiles</span>
            {(searchTerm || selectedSector !== 'ALL') && <button type="button" className="min-h-11 font-semibold underline"
              onClick={() => { setSearchTerm(''); setSelectedSector('ALL'); }}>Clear filters</button>}
          </div>
          <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
            {filteredCompanies.map(company => (
              <a key={company.symbol} href={`/company/${company.symbol}`} className={cn('flex items-center gap-3 hover:bg-slate-100/70 dark:hover:bg-slate-800 first:rounded-t-2xl last:rounded-b-2xl', coCardPad)}>
                <div className="min-w-0 flex-1">
                  <h2 className="font-semibold leading-snug">{company.name}</h2>
                  <p className="mt-1 text-[13px] text-slate-600 dark:text-slate-300">
                    {company.listingLabel || `${company.symbol} · BSE ${company.scripCode}`} · {company.sector}
                  </p>
                </div>
                <ChevronRight size={18} className="shrink-0 text-slate-500" aria-hidden="true" />
              </a>
            ))}
            {!filteredCompanies.length && <p className="p-6 text-sm">No matching profile. Try the company name or code.</p>}
          </div>
          <p className="py-5 text-sm">Looking for another company? <a href="/announcements" className="font-bold underline">Search filings</a></p>
        </div>
      </main>

      {/* Global Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] py-8 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <BseNexusLogo className="w-6 h-6" />
            <span className="font-bold text-slate-800 dark:text-slate-200">Bsenexus</span>
            <span>&copy; {new Date().getFullYear()} — India's Premier Corporate Disclosures Intelligence Platform</span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 text-xs font-medium">
            <a href="/" onClick={(e) => { e.preventDefault(); onEnterTerminal('home'); }} className="hover:text-emerald-500">Home</a>
            <a href="/announcements" onClick={(e) => { e.preventDefault(); onEnterTerminal('dashboard'); }} className="hover:text-emerald-500">Announcements</a>
            <a href="/results-calendar" onClick={(e) => { e.preventDefault(); onEnterTerminal('results-calendar'); }} className="hover:text-emerald-500">Results Calendar</a>
            <a href="/companies" className="text-emerald-600 dark:text-emerald-400 font-bold">Companies</a>
            <a href="/guides" className="hover:text-emerald-500">Guides</a>
            <a href="/about" className="hover:text-emerald-500">About</a>
            <a href="/contact" className="hover:text-emerald-500">Contact</a>
            <a href="/disclaimer" className="hover:text-emerald-500">Disclaimer</a>
            <a href="/privacy-policy" className="hover:text-emerald-500">Privacy</a>
            <a href="/terms" className="hover:text-emerald-500">Terms</a>
            <a href="/sitemap.xml" target="_blank" rel="noopener noreferrer" className="hover:text-emerald-500">Sitemap</a>
          </div>
        </div>
        <div className="mt-4 flex justify-center">
          <SocialIconsRow size={18} />
        </div>
      </footer>
    </div>
  );
};
