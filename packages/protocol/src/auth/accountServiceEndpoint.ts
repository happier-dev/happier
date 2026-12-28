import { isLoopbackHostname } from '../server/urls/loopbackHostname.js';

/** A sign-in endpoint includes its mount path and excludes credentials, query and fragment. */
export function normalizeAccountServiceEndpoint(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && (url.protocol !== 'http:' || !isLoopbackHostname(url.hostname))) return null;
    if (url.username || url.password || value.includes('?') || value.includes('#')) return null;
    url.search = '';
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/u, '');
    return url.toString().replace(/\/$/u, '');
  } catch {
    return null;
  }
}
