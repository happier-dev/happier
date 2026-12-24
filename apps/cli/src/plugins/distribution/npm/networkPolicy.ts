export function assertSafeNpmHttpsUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid npm registry URL'); }
  if (url.protocol !== 'https:') throw new Error('Npm registry requests require HTTPS');
  if (url.username || url.password) throw new Error('Npm registry URL credentials are forbidden');
  return url;
}
