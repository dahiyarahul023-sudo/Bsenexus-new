import React from 'react';
import { ArrowUpRight, Bell, CalendarDays, FileText, Sparkles, Star, Newspaper } from 'lucide-react';

const tools = [
  { tab: 'dashboard', label: 'Filings', icon: FileText, detail: 'Read the original BSE disclosure and its PDF.' },
  { tab: 'results-calendar', label: 'Earnings', icon: CalendarDays, detail: 'Check meeting dates and declared results.' },
  { tab: 'watchlists', label: 'Watchlist', icon: Star, detail: 'Follow disclosures for your companies.' },
  { tab: 'news', label: 'Market news', icon: Newspaper, detail: 'Compare headlines by publisher or company.' },
  { tab: 'settings', label: 'Alerts', icon: Bell, detail: 'Choose how to receive filing updates.' },
  { tab: 'plugin', label: 'AI Connections', icon: Sparkles, detail: 'Choose what a connected assistant can access.' },
];

export function CoreCapabilitiesBento({ onEnterTerminal }: { onEnterTerminal: (tab?: string) => void }) {
  return (
    <section id="features" aria-labelledby="capabilities-heading" className="nx-frame py-10 sm:py-14">
      <h2 id="capabilities-heading" className="font-display text-2xl font-bold tracking-tight mb-4">Research tools</h2>
      <div className="nx-tools grid sm:grid-cols-2 lg:grid-cols-3">
        {tools.map(({tab, icon: Icon, label, detail}) => (
          <button key={tab} type="button" onClick={() => onEnterTerminal(tab)}>
            <Icon size={20} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <strong>{label}</strong>
              <span className="block text-sm mt-1 text-slate-600 dark:text-slate-300">{detail}</span>
            </span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  );
}
