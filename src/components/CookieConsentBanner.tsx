import React, { useState, useEffect } from 'react';
import { Settings, X } from 'lucide-react';
import { getCookieConsent, saveCookieConsent, CookieConsentPreferences } from '../utils/cookieConsent';

interface CookieConsentBannerProps {
  onOpenPrivacyPolicy?: () => void;
  onOpenCookiePolicy?: () => void;
}

export function CookieConsentBanner({ onOpenPrivacyPolicy, onOpenCookiePolicy }: CookieConsentBannerProps) {
  const [showBanner, setShowBanner] = useState(false);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const preferencesDialog = React.useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!showCustomModal) return;
    const dialog = preferencesDialog.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [showCustomModal]);
  const [preferences, setPreferences] = useState<CookieConsentPreferences>({
    essential: true,
    preferences: true,
    analytics: false,
    timestamp: Date.now(),
    version: '1.0'
  });

  useEffect(() => {
    const existing = getCookieConsent();
    if (!existing) {
      // Delay slightly for smooth page entry
      const timer = setTimeout(() => setShowBanner(true), 800);
      return () => clearTimeout(timer);
    } else {
      setPreferences(existing);
    }

    const handleOpenSettings = () => {
      setShowCustomModal(true);
      setShowBanner(true);
    };

    window.addEventListener('open-cookie-settings', handleOpenSettings);
    return () => window.removeEventListener('open-cookie-settings', handleOpenSettings);
  }, []);

  const handleAcceptAll = () => {
    saveCookieConsent({ preferences: true, analytics: true });
    setShowBanner(false);
    setShowCustomModal(false);
  };

  const handleEssentialOnly = () => {
    saveCookieConsent({ preferences: false, analytics: false });
    setShowBanner(false);
    setShowCustomModal(false);
  };

  const handleSaveCustom = () => {
    saveCookieConsent(preferences);
    setShowBanner(false);
    setShowCustomModal(false);
  };

  if (!showBanner) return null;

  return (
    <>
      {/* Non-intrusive floating banner */}
      <aside 
        aria-label="Cookie and Privacy Consent Banner"
        role="region"
        className="terminal-cookie-banner fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-xl z-50 animate-in fade-in slide-in-from-bottom-5 duration-300 pointer-events-auto"
      >
        <div className="max-h-[60dvh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3 text-xs text-slate-800 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
          <p className="leading-relaxed"><strong>Cookie choices.</strong> Essential storage supports sign-in. You can also allow preferences and reliability analytics.</p>
          <div className="flex flex-wrap items-center justify-between gap-x-2 font-medium underline underline-offset-2">
            <button className="min-h-11" type="button" onClick={onOpenPrivacyPolicy}>Privacy Policy</button>
            <button className="min-h-11" type="button" onClick={onOpenCookiePolicy}>Cookie Policy</button>
            <button className="min-h-11" type="button" onClick={() => setShowCustomModal(true)}>Customize</button>
          </div>
          <div className="grid grid-cols-2 gap-2 font-semibold">
            <button type="button" onClick={handleEssentialOnly} className="min-h-11 rounded-xl border border-slate-300 dark:border-slate-600">Essential Only</button>
            <button type="button" onClick={handleAcceptAll} className="min-h-11 rounded-xl bg-teal-800 text-white">Accept All</button>
          </div>
        </div>
      </aside>

      {showCustomModal && (
        <dialog ref={preferencesDialog} className="m-auto max-h-[85dvh] w-[92vw] max-w-md overflow-y-auto rounded-3xl bg-white text-slate-900 shadow-2xl backdrop:bg-black/60 dark:bg-slate-900 dark:text-white"
          onCancel={() => setShowCustomModal(false)} aria-labelledby="cookie-preferences-title">
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-900/50">
              <div className="flex items-center gap-2">
                <Settings size={16} className="text-indigo-600 dark:text-indigo-400" />
                <h3 id="cookie-preferences-title" className="text-sm font-bold text-slate-900 dark:text-white">
                  Cookie &amp; Storage Preferences
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                aria-label="Close preferences"
                className="size-11 grid place-items-center rounded-lg text-slate-500 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {/* Essential Item */}
              <div className="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                    <span>Strictly Essential (Required)</span>
                    <span className="text-[10px] bg-slate-200 dark:bg-slate-700 px-1.5 py-0.2 rounded font-mono text-slate-700 dark:text-slate-300">Always Active</span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Required for authentication tokens, local watchlist sync, and basic application security.
                  </p>
                </div>
                <input 
                  type="checkbox" 
                  checked 
                  disabled 
                  aria-label="Essential storage (Always active)" 
                  className="rounded text-indigo-600 cursor-not-allowed mt-1" 
                />
              </div>

              {/* Functional Preferences */}
              <div className="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800">
                <div className="space-y-0.5">
                  <div className="font-bold text-slate-900 dark:text-white">
                    Functional &amp; UI Preferences
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Remembers your dark/light theme, audio bell toggles, and customized table column views.
                  </p>
                </div>
                <input 
                  type="checkbox" 
                  checked={preferences.preferences}
                  onChange={(e) => setPreferences(prev => ({ ...prev, preferences: e.target.checked }))}
                  aria-label="Functional and theme preferences"
                  className="rounded text-indigo-600 cursor-pointer mt-1" 
                />
              </div>

              {/* Performance & Error Telemetry */}
              <div className="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800">
                <div className="space-y-0.5">
                  <div className="font-bold text-slate-900 dark:text-white">
                    Anonymous Reliability Telemetry
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Helps diagnose API timeouts and connection dropouts anonymously. No personal browsing activity tracked.
                  </p>
                </div>
                <input 
                  type="checkbox" 
                  checked={preferences.analytics}
                  onChange={(e) => setPreferences(prev => ({ ...prev, analytics: e.target.checked }))}
                  aria-label="Anonymous error telemetry"
                  className="rounded text-indigo-600 cursor-pointer mt-1" 
                />
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex items-center justify-between">
              <button
                type="button"
                onClick={handleEssentialOnly}
                className="min-h-11 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline cursor-pointer"
              >
                Reject Non-Essential
              </button>
              
              <button
                type="button"
                onClick={handleSaveCustom}
                className="px-4 min-h-11 bg-teal-800 hover:bg-teal-900 text-white font-bold rounded-xl text-xs transition-colors cursor-pointer shadow-xs"
              >
                Save Preferences
              </button>
            </div>
        </dialog>
      )}
    </>
  );
}
