import { readFile } from 'node:fs/promises';
import { request } from 'node:https';

import type { fetchJson } from '../http';
import type { createStrictHomeGatewayFixture } from './strictHomeGateway';

type Gateway = Awaited<ReturnType<typeof createStrictHomeGatewayFixture>>;

export async function connectToStrictHomeGateway(
  gateway: Gateway,
  origin: keyof Gateway['origins'],
  identity?: keyof Gateway['identities'],
) {
  const credentials = identity === undefined ? undefined : gateway.identities[identity];
  if (identity !== undefined && !credentials) throw new Error(`Strict Home QA identity is unavailable: ${identity}`);
  const tls = {
    ca: await readFile(gateway.serverCaPath),
    ...(credentials && {
      cert: await readFile(credentials.chainPath),
      key: await readFile(credentials.keyPath),
    }),
  };
  const endpoint = gateway.origins[origin];
  async function send(url: string, init?: Parameters<typeof fetchJson>[1]): Promise<Response> {
    if (new URL(url).origin !== endpoint) throw new Error('Strict Home QA credentials are scoped to one origin');
    const { timeoutMs = 15_000, ...options } = init ?? {};
    const input = new Request(url, options);
    const signal = timeoutMs === null ? input.signal : AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
    const body = input.body === null ? undefined : Buffer.from(await input.arrayBuffer());
    return await new Promise<Response>((resolve, reject) => {
      const req = request(url, {
        ...tls,
        signal,
        method: input.method,
        headers: {
          ...Object.fromEntries(input.headers),
          ...(body && { 'Content-Length': body.length }),
        },
      }, async (response) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of response) chunks.push(Buffer.from(chunk));
          const headers = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            for (const part of typeof value === 'string' ? [value] : value ?? []) headers.append(key, part);
          }
          resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: response.statusCode, headers }));
        } catch (error) {
          reject(error);
        }
      });
      req.once('error', reject);
      req.end(body);
    });
  }
  const requestJson: typeof fetchJson = async <T>(url: string, init?: Parameters<typeof fetchJson>[1]) => {
    const response = await send(url, init);
    return { status: response.status, headers: response.headers, data: await response.json() as T };
  };
  return { tls, send, requestJson };
}
