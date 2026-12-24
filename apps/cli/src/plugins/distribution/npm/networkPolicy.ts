/** A registry may have no certificate, as one on this computer or a company network often has not. */
export function assertNpmRegistryUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid npm registry URL'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Npm registry requests require HTTP or HTTPS');
  if (url.username || url.password) throw new Error('Npm registry URL credentials are forbidden');
  return url;
}
