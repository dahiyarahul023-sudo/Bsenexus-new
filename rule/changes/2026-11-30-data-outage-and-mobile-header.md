# Mobile header and recovery during read failures

- Start: `d1d2369ca40ccd230ae61d7139d017daaa61318d`.
- Calendar preserves available entries during incomplete archive or result-evidence reads. The archive and outcome readers stop immediately on HTTP 402 and retain the existing bounded retry path for transient failures.
- Watchlist company counts stop polling in hidden views. An unavailable count leaves a direct filing action and one list-level retry. The count endpoint reports an error when the entire batch is unavailable.
- The public Radar feed can return its last successful snapshot from this process for up to 24 hours. It keeps the original check timestamp and reports the failed refresh. Private tracking reads and writes stay on their existing routes. ADR retains validated last-known quotes locally with their original session dates and can retry a failed archive read.
- On phones the Search, Notifications, Settings and Profile buttons are aligned on 44px touch targets. Existing accessible names, desktop navigation and sign-in entry points are preserved.
- The impact map covers the application entry points, shared CSS, public data handlers and tests. No schema or deployment changes are included.
- Local verification: 1,036 offline application tests, generated map checks and the production build passed. Chromium exercised mobile control alignment at 360px and 390px, failed filing counts followed by direct filing navigation and retry, and the existing Radar and mobile flows with synthetic providers.
