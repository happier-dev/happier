import { isCatalogWebUrlV1 } from '../marketplace/catalogWebUrlV1.js';

export function normalizeRegistrySourceUrlV1(raw: string): string {
  const url = new URL(raw.trim());
  if (!isCatalogWebUrlV1(url)) throw new Error('invalid_source');
  url.hash = ''; url.hostname = url.hostname.toLowerCase();
  // A repository or a skills.sh page is the same with or without a final slash; a web catalog may answer only one of the two addresses.
  if (url.hostname === 'github.com' || url.hostname === 'skills.sh' || /\.git\/+$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/+$/, '');
  if (url.hostname === 'github.com') url.pathname = url.pathname.replace(/\.git$/, '');
  return url.pathname === '/' && !url.search ? url.toString().replace(/\/$/, '') : url.toString();
}
