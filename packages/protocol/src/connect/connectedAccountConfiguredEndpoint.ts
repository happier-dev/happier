export function normalizeConnectedAccountConfiguredOrigin(value: string): Readonly<{ origin: string }> {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.origin !== value.replace(/\/+$/, '')) {
    throw new TypeError('Connected-account configured origin must be an exact credential-free HTTPS origin');
  }
  return Object.freeze({ origin: url.origin });
}

export type ConnectedAccountConfiguredEndpoint = Readonly<{
  origin: string;
  base: string;
}>;

/** Normalizes the HTTP(S) authority and preserves the exact case of the service path. */
export function normalizeConnectedAccountConfiguredBase(value: string): ConnectedAccountConfiguredEndpoint {
  const rejected = () => new TypeError(
    'Connected-account configured base must be an exact credential-free HTTP(S) service base',
  );
  const parts = /^(https?:\/\/[^/?#\\]+)(\/[^?#\\]*)?$/i.exec(value);
  if (!parts) throw rejected();

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw rejected();
  }
  const authority = parts[1]!.replace(/[A-Z]/g, character => character.toLowerCase());
  const defaultPort = url.protocol === 'https:' ? '443' : '80';
  const path = url.pathname.replace(/\/+$/, '');
  if (
    url.username !== '' || url.password !== ''
    || (authority !== url.origin && authority !== `${url.origin}:${defaultPort}`)
    || path !== (parts[2] ?? '').replace(/\/+$/, '')
  ) {
    throw rejected();
  }
  return Object.freeze({ origin: url.origin, base: `${url.origin}${path}` });
}
