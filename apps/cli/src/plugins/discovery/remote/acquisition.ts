import { awaitPluginAcquisition, createPluginAcquisitionLifetime } from '@/plugins/distribution/acquisitionLifetime';
import { loadUndici } from '@/utils/loadUndici';

/**
 * The one download path for remote plugin material. The person named the address
 * and nothing secret travels with the request, so the transport follows its
 * redirects wherever they lead, a company's own network included.
 *
 * The npm registry client keeps its own transport because it streams through
 * `node:https` with registry auth headers and signature material.
 */
export type OpenedRemoteAcquisition = Readonly<{
  response: Response;
  signal?: AbortSignal;
  /** Releases the connection pool; call it once the body is consumed. */
  dispose(): Promise<void>;
}>;

function assertRemoteAcquisitionUrl(rawUrl: string, errorLabel: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${errorLabel} requires an absolute URL`);
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    || parsed.username || parsed.password || parsed.hash || !parsed.hostname) {
    throw new Error(`${errorLabel} requires a credential-free HTTP(S) URL`);
  }
  return parsed;
}

export async function openRemoteAcquisition(params: Readonly<{
  url: string;
  headers: Readonly<Record<string, string>>;
  timeoutMs?: number | null;
  signal?: AbortSignal;
  errorLabel: string;
  /** Caller-supplied HTTP transport in place of the connection this owner would open. */
  fetchImpl?: typeof fetch;
}>): Promise<OpenedRemoteAcquisition> {
  const lifetime = createPluginAcquisitionLifetime(params);
  const { signal } = lifetime;
  let closeTransport = async (): Promise<void> => undefined;
  try {
    const url = assertRemoteAcquisitionUrl(params.url, params.errorLabel).toString();
    signal?.throwIfAborted();
    const request = { headers: params.headers, signal, redirect: 'follow' as const };
    let response: Response;
    if (params.fetchImpl) {
      response = await awaitPluginAcquisition(params.fetchImpl(url, request), signal);
    } else {
      const { Agent, fetch: undiciFetch } = await awaitPluginAcquisition(loadUndici(), signal);
      signal?.throwIfAborted();
      const dispatcher = new Agent({ connect: { timeout: 0 }, headersTimeout: 0, bodyTimeout: 0 });
      closeTransport = async () => await dispatcher.close();
      response = await undiciFetch(url, { ...request, dispatcher }) as unknown as Response;
    }
    return { response, signal, dispose: async () => {
      lifetime.dispose();
      await closeTransport();
    } };
  } catch (error) {
    lifetime.dispose();
    await closeTransport().catch(() => undefined);
    throw error;
  }
}
