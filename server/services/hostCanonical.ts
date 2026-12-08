import type { RequestHandler } from 'express';

const CANONICAL_ORIGIN = 'https://bsenexus.in';
const WWW_HOSTS = new Set(['www.bsenexus.in']);

// Protected API, auth, OAuth/MCP connector, webhook and health routes must not
// be blindly redirected so token exchanges, webhooks and connector handshakes
// never break or lose method/header semantics.
const PROTECTED_PATH_PREFIXES = [
  '/api/',
  '/auth/',
  '/oauth/',
  '/mcp',
  '/register',
  '/token',
  '/revoke',
  '/.well-known/',
  '/health',
  '/healthz',
];

function extractNormalizedHost(rawHost: string | string[] | undefined): string {
  const first = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  if (!first || typeof first !== 'string') return '';
  const primary = first.split(',')[0].trim().toLowerCase();
  // Strip optional :port (e.g. www.bsenexus.in:443)
  return primary.replace(/:\d+$/, '');
}

function isProtectedPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return PROTECTED_PATH_PREFIXES.some((prefix) => {
    if (prefix.endsWith('/')) {
      const bare = prefix.slice(0, -1);
      return lower === bare || lower.startsWith(prefix);
    }
    return lower === prefix || lower.startsWith(`${prefix}/`);
  });
}

/**
 * Computes a safe, single-hop, path- and query-preserving canonical redirect URL
 * from `www.bsenexus.in` to `https://bsenexus.in`.
 *
 * Returns `null` if no redirect should occur (non-www host, non-GET/HEAD method,
 * protected auth/API/connector route, or malformed target).
 */
export function buildCanonicalHostRedirect(
  rawHost: string | string[] | undefined,
  rawOriginalUrl: string,
  method: string
): string | null {
  const normalizedMethod = String(method || '').toUpperCase();
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
    return null;
  }

  const host = extractNormalizedHost(rawHost);
  if (!WWW_HOSTS.has(host)) {
    return null;
  }

  // Strip control characters (prevents header/CRLF injection)
  const sanitized = String(rawOriginalUrl || '/').replace(/[\r\n\u0000-\u001f\u007f]/g, '');
  const qIndex = sanitized.indexOf('?');
  const rawPath = qIndex >= 0 ? sanitized.slice(0, qIndex) : sanitized;
  const rawQuery = qIndex >= 0 ? sanitized.slice(qIndex + 1) : '';

  // Collapse leading slashes so `//evil.com/path` cannot become a protocol-relative URL.
  const collapsedLeading = rawPath.replace(/^\/+/, '/');
  const safePath = collapsedLeading.startsWith('/') ? collapsedLeading : `/${collapsedLeading}`;

  if (isProtectedPath(safePath)) {
    return null;
  }

  try {
    const target = new URL(safePath, CANONICAL_ORIGIN);
    if (target.origin !== CANONICAL_ORIGIN) {
      return null;
    }

    if (rawQuery) {
      const incoming = new URLSearchParams(rawQuery);
      const safeParams = new URLSearchParams();
      incoming.forEach((value, key) => {
        if (!key || key.length > 100 || value.length > 500) return;
        // Never carry obvious open-redirect parameters across a host hop
        if (/^(?:next|redirect|redirect_uri|return_to|returnUrl|url)$/i.test(key) && /^https?:\/\/|^\/\//i.test(value.trim())) {
          return;
        }
        safeParams.append(key, value);
      });
      const qs = safeParams.toString();
      if (qs) {
        target.search = `?${qs}`;
      }
    }

    return target.toString();
  } catch {
    return `${CANONICAL_ORIGIN}/`;
  }
}

/**
 * Express middleware enforcing single-hop 301 consolidation from `www.bsenexus.in`
 * to `https://bsenexus.in` across public GET/HEAD routes.
 */
export const canonicalHostRedirectMiddleware: RequestHandler = (req, res, next) => {
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const target = buildCanonicalHostRedirect(hostHeader, req.originalUrl || req.url || '/', req.method);
  if (!target) {
    return next();
  }

  res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400');
  res.setHeader('Vary', 'Host');
  return res.redirect(301, target);
};
