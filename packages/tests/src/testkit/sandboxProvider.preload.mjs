const realFetch = globalThis.fetch;
const standIn = process.env.HAPPIER_E2E_SANDBOX_PROVIDER_ORIGIN;

// Only the providers' sockets are replaced; the journey's own stand-in answers them.
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!standIn || !(url.hostname.endsWith('.e2b.app') || url.hostname === 'api.hetzner.cloud')) return realFetch(input, init);
  const headers = new Headers(init?.headers);
  headers.set('x-sandbox-provider-host', url.hostname);
  const response = await realFetch(new URL(url.pathname + url.search, standIn), { ...init, headers });
  // The Home refuses an answer that comes from another address than it asked.
  return Object.defineProperty(response, 'url', { value: url.href });
};
