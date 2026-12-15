import React, { useState } from 'react';
import {
  ChevronDown,
  CheckCircle2,
} from 'lucide-react';
import { BseNexusLogo } from '../ui/BseNexusLogo';
import { triggerTapHaptic } from '../../utils/haptics';
import { APP_VERSION, APP_VERSION_LABEL } from '../../version';

interface LandingFooterAboutProps {
  onEnterTerminal: (tab?: string) => void;
}

interface FaqItem {
  q: string;
  a: string;
}

const FAQS: FaqItem[] = [
  {
    q: 'How does BSE Nexus track corporate announcements and results?',
    a: 'BSE Nexus connects directly to official exchange regulatory repositories. Announcements, board outcomes, and PDF disclosures are indexed by exact scrip code so you can read the source filing immediately.',
  },
  {
    q: 'Does it work smoothly on both mobile phones and desktops?',
    a: 'Yes. BSE Nexus is designed mobile-first for quick phone reading on the go and expands into a multi-column research terminal on tablets and desktops, with optional Telegram alerts.',
  },
  {
    q: 'How do the AI Earnings and PDF summaries work?',
    a: 'Open a supported filing and request a summary. Check figures such as revenue and profit against the linked PDF.',
  },
  {
    q: 'Can I track only specific companies in my portfolio?',
    a: 'Use a watchlist to filter your filings and earnings calendar. Alert options depend on your plan.',
  },
  {
    q: 'Is BSE Nexus a SEBI-registered advisory service?',
    a: 'No. BSE Nexus is an exchange disclosure and financial research platform. We do not provide stock tips, price targets, buy/sell calls, or investment advice.',
  },
];

export function LandingFooterAbout({ onEnterTerminal }: LandingFooterAboutProps) {
  const [openFaq, setOpenFaq] = useState<number | null>(null);

  const toggleFaq = (idx: number) => {
    triggerTapHaptic();
    setOpenFaq(prev => (prev === idx ? null : idx));
  };

  return (
    <footer className="relative z-10 bg-slate-100/80 dark:bg-slate-950/90 border-t border-slate-200/90 dark:border-slate-800/90 pt-8 sm:pt-14 pb-8 transition-colors">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8 sm:space-y-12">
        {/* ================= FREQUENTLY ASKED QUESTIONS ================= */}
        <div className="max-w-3xl mx-auto">
          <div className="text-center mb-5 sm:mb-7">
            <h3 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight font-display">
              Frequently Asked Questions
            </h3>
          </div>

          <div className="space-y-2">
            {FAQS.map((faq, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div
                  key={idx}
                  className={`rounded-2xl bg-white/95 dark:bg-slate-900/80 border overflow-hidden transition-all duration-200 ${
                    isOpen
                      ? 'border-emerald-500/40 dark:border-emerald-400/40 shadow-sm'
                      : 'border-slate-200/85 dark:border-slate-800/85'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleFaq(idx)}
                    className="w-full px-3.5 py-3 sm:px-4 sm:py-3.5 text-left flex items-center justify-between gap-2.5 font-bold text-slate-900 dark:text-white text-[13.5px] sm:text-sm hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer"
                    aria-expanded={isOpen}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="leading-snug">{faq.q}</span>
                    </div>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform duration-200 shrink-0 ${
                        isOpen ? 'rotate-180 text-emerald-500' : ''
                      }`}
                    />
                  </button>

                  {isOpen && (
                    <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed font-normal border-t border-slate-100 dark:border-slate-800/60 pt-2.5">
                      {faq.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <section id="about" aria-labelledby="about-bsenexus-heading" className="max-w-4xl mx-auto text-center">
          <h3 id="about-bsenexus-heading" className="font-bold mb-2">About Bsenexus</h3>
          <p className="text-sm text-slate-600 dark:text-slate-300">BSE Nexus brings exchange disclosures, company watchlists and source documents together. Check the original filing before relying on an AI summary.</p>
        </section>

        {/* ================= REGULATORY SEBI DISCLAIMER ================= */}
        <div className="max-w-4xl mx-auto text-center space-y-1.5 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed px-2">
          <p className="font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <span>Important information</span>
          </p>
          <p>
            BSE Nexus is an independent market data aggregation tool and is NOT registered with SEBI as an Investment Adviser or Research Analyst. All corporate filings, quarterly metrics, and summaries are sourced from official exchange disclosures solely for informational and research purposes.
          </p>
        </div>

        {/* ================= FINAL FOOTER BAR ================= */}
        <div className="pt-6 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-2.5">
            <BseNexusLogo size="sm" />
            <span className="font-medium text-slate-700 dark:text-slate-300">
              © {new Date().getFullYear()} BSE Nexus. All rights reserved.
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-4 sm:gap-6 font-semibold text-slate-600 dark:text-slate-400">
            <a
              href="/plugin"
              className="hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              AI Connections
            </a>
            <button
              type="button"
              onClick={() => onEnterTerminal('dashboard')}
              className="hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
            >
              Filings
            </button>
            <button
              type="button"
              onClick={() => onEnterTerminal('results-calendar')}
              className="hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
            >
              Results Calendar
            </button>
          </div>
        </div>
        <details className="mt-4 text-center text-xs text-slate-600 dark:text-slate-400">
          <summary className="mx-auto w-fit cursor-pointer px-2 py-1">v{APP_VERSION}</summary>
          <p>{APP_VERSION_LABEL}</p>
        </details>
      </div>
    </footer>
  );
}
