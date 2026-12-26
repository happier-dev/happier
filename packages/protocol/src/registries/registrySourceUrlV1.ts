import { isCatalogWebUrlV1 } from '../marketplace/catalogWebUrlV1.js';

export function normalizeRegistrySourceUrlV1(raw: string): string {
  const url = new URL(raw.trim());
  if (!isCatalogWebUrlV1(url)) throw new Error('invalid_source');
  url.hash = ''; url.hostname = url.hostname.toLowerCase();
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (url.hostname === 'github.com') url.pathname = url.pathname.replace(/\.git$/, '');
  return url.toString().replace(/\/$/, '');
}
