import { gzipSync } from 'node:zlib';
import { createServer, type RequestListener, type ServerResponse } from 'node:http';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';

import {
  ProviderProbeCancelledError,
  ProviderProbeClientError,
  createProviderProbeHttpClient,
  type ProviderProbeTransport,
} from './client';

import { createProviderRedactionLease } from '../spawn/redaction';

const authorizedDestination = { authorizeDestination: async () => {} } as const;

function response(input: Partial<Awaited<ReturnType<ProviderProbeTransport>>> = {}) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{"data":[{"id":"model-a"}]}'),
    ...input,
  };
}

function credentialResolver(
  credential: Readonly<{
    kind: 'httpHeader';
    name: string;
    value: string;
  }>,
  sensitiveValues: readonly string[] = [credential.value],
) {
  return async () => ({
    credential,
    containsSensitiveValue: (value: string) => sensitiveValues.some((candidate) => value.includes(candidate)),
    close: () => {},
  });
}

type MutableProbeModelFixture = {
  id: string;
  name: string;
  modelOptions: Array<{
    id: string;
    name: string;
    description: string;
    type: string;
    currentValue: string;
    options: Array<{ value: string; name: string; description: string }>;
    overridesWhenOn: { optionIds: string[]; forcedValue: string };
  }>;
};

async function withLoopbackCatalog(
  serve: RequestListener,
  exercise: (endpointUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(serve);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new TypeError('Expected a TCP test listener');
    await exercise(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

describe('provider probe HTTP client', () => {
  it.each(['before headers', 'during the body'])('reports a catalog that stops answering %s and permits retry', async (stall) => {
    const accepted = Promise.withResolvers<void>();
    let attempt = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await withLoopbackCatalog((_request, reply) => {
        reply.setHeader('content-type', 'application/json');
        if (++attempt === 1) {
          if (stall === 'during the body') reply.write('{"data":[');
          accepted.resolve();
          return;
        }
        reply.end('{"data":[{"id":"model-a"}]}');
      }, async endpointUrl => {
        const client = createProviderProbeHttpClient();
        const request = { ...authorizedDestination, endpointUrl, path: '/models', parser: 'openai-models' as const, publicHeaders: {} };
        const first = client.getCatalog(request).catch((error: unknown) => error);
        await accepted.promise;
        // Allow the real socket to deliver the partial response before advancing its clock.
        await setImmediate();
        await vi.advanceTimersByTimeAsync(30_001);
        await expect(Promise.race([first, delay(250, 'still waiting')]))
          .resolves.toMatchObject({ code: 'provider_endpoint_unreachable' });
        await expect(client.getCatalog(request)).resolves.toMatchObject({
          catalog: { models: [expect.objectContaining({ id: 'model-a' })] },
        });
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a progressing loopback catalog past the former total deadline', async () => {
    const accepted = Promise.withResolvers<ServerResponse>();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await withLoopbackCatalog((_request, reply) => accepted.resolve(reply), async endpointUrl => {
        const client = createProviderProbeHttpClient();
        const read = client.getCatalog({
          ...authorizedDestination, endpointUrl, path: '/models', parser: 'openai-models', publicHeaders: {},
        });
        const outcome = read.catch((error: unknown) => error);
        const reply = await accepted.promise;
        await vi.advanceTimersByTimeAsync(20_000);
        reply.setHeader('content-type', 'application/json');
        reply.write('{"data":[');
        await setImmediate();
        await vi.advanceTimersByTimeAsync(20_000);
        reply.write('{"id":"model-a"}');
        await setImmediate();
        await vi.advanceTimersByTimeAsync(20_000);
        reply.end(']}');
        await expect(outcome).resolves.toMatchObject({
          catalog: { models: [expect.objectContaining({ id: 'model-a' })] },
        });
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends Latin-1 header values through the catalog probe', async () => {
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response());
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport,
    });
    const input = {
      endpointUrl: 'https://models.example/v1',
      path: '/models',
      parser: 'openai-models' as const,
      ...authorizedDestination,
    };
    await expect(client.getCatalog({ ...input, publicHeaders: { 'x-client': '東京' } }))
      .rejects.toMatchObject({ code: 'provider_connection_invalid' });
    expect(transport).not.toHaveBeenCalled();
    await expect(client.getCatalog({ ...input, publicHeaders: { 'x-client': 'Café' } }))
      .resolves.toMatchObject({ catalog: { models: [{ id: 'model-a' }] } });
    expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      headers: expect.objectContaining({ 'x-client': 'Café' }),
    }));
  });

  it('reads every declared catalog page through the same endpoint', async () => {
    const calls: string[] = [];
    const custody: string[] = [];
    const authorizeDestination = vi.fn(async () => {});
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async (request) => {
        const url = new URL(request.url);
        calls.push(url.href);
        const page = Number(url.searchParams.get('page'));
        custody.push(`page ${page} with ${request.headers.authorization}`);
        return response({ body: Buffer.from(JSON.stringify({ page, id: `page-${page}` })) });
      },
    });
    const { catalog } = await client.getCatalog({
      endpointUrl: 'https://models.example/account',
      path: '/account/catalog?per_page=1&page=1',
      parser: 'paged-fixture',
      contributedCatalogParsers: {
        'paged-fixture': (body) => {
          const { id, page } = body as { id: string; page: number };
          return { models: [{ id }], pagination: { requestParameter: 'page', page, itemsOnPage: 1, totalItems: 2 } };
        },
      },
      publicHeaders: {},
      authorizeDestination,
      resolveCredential: async () => {
        custody.push('open');
        return {
          credential: { kind: 'httpHeader', name: 'authorization', value: 'Bearer fixture' },
          containsSensitiveValue: (value) => value.includes('Bearer fixture'),
          close: () => { custody.push('close'); },
        };
      },
    });
    expect(catalog.models).toEqual([{ id: 'page-1' }, { id: 'page-2' }]);
    expect(calls).toEqual([
      'https://models.example/account/catalog?per_page=1&page=1',
      'https://models.example/account/catalog?per_page=1&page=2',
    ]);
    expect(custody).toEqual(['open', 'page 1 with Bearer fixture', 'page 2 with Bearer fixture', 'close']);
    expect(authorizeDestination).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['repeats an earlier page', { page: 1, totalItems: 3 }],
    ['shrinks the total', { page: 2, totalItems: 2 }],
    ['grows the total', { page: 2, totalItems: 4 }],
  ] as const)('refuses an incomplete catalog when the vendor %s', async (_scenario, continuation) => {
    const close = vi.fn();
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async (request) => {
        const page = new URL(request.url).searchParams.get('page');
        const pageInfo = page === '1' ? { page: 1, totalItems: 3 } : continuation;
        return response({ body: Buffer.from(JSON.stringify({ id: `page-${page}`, ...pageInfo })) });
      },
    });
    await expect(client.getCatalog({
      endpointUrl: 'https://models.example/account',
      path: '/account/catalog?page=1',
      parser: 'paged-fixture',
      contributedCatalogParsers: {
        'paged-fixture': (body) => {
          const { id, page, totalItems } = body as { id: string; page: number; totalItems: number };
          return { models: [{ id }], pagination: { requestParameter: 'page', page, itemsOnPage: 1, totalItems } };
        },
      },
      publicHeaders: {},
      ...authorizedDestination,
      resolveCredential: async () => ({
        credential: { kind: 'httpHeader', name: 'authorization', value: 'Bearer fixture' },
        containsSensitiveValue: () => false,
        close,
      }),
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('leaves vendor-specific upstream identity opaque in a generic OpenAI-compatible catalog', async () => {
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({
        body: Buffer.from(JSON.stringify({ data: [
          { id: 'flash', canonical_slug: 'deepseek/deepseek-v4-flash' },
          { id: 'gateway/opaque' },
        ] })),
      }),
    });
    const { catalog } = await client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      ...authorizedDestination,
    });
    expect(catalog.models.find(({ id }) => id === 'flash')).toEqual({ id: 'flash' });
    expect(catalog.models.find(({ id }) => id === 'gateway/opaque')).toEqual({ id: 'gateway/opaque' });
  });

  it.each(['catalog', 'usage'] as const)('retains a %s parser refusal without exposing its private message', async operation => {
    const failureCause = { phase: 'providers.catalog.decode', errorClass: 'Error' as const,
      errorCode: 'provider_contribution_unavailable', httpStatus: null };
    const parse = (): never => { throw new PluginError({ code: 'plugin_service_unavailable',
      message: 'private-parser-diagnostic', failureCause }); };
    const client = createProviderProbeHttpClient({ resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response() });
    const request = { endpointUrl: 'https://models.example', path: '/models', publicHeaders: {}, ...authorizedDestination };
    const result = operation === 'catalog'
      ? client.getCatalog({ ...request, parser: 'fixture-catalog', contributedCatalogParsers: { 'fixture-catalog': parse } })
      : client.getUsage({ ...request, parse });
    const error = await result.catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'provider_probe_response_invalid', failureCause });
    expect(JSON.stringify(error)).not.toContain('private-parser-diagnostic');
  });

  it('uses caller lifetime rather than a new GET deadline and accepts complete bodies beyond five MiB', async () => {
    let clock = 0;
    const client = createProviderProbeHttpClient({ now: () => clock,
      resolveAddresses: async () => { clock = 31_000; return ['93.184.216.34']; },
      transport: async () => response({ body: gzipSync(Buffer.from(`${' '.repeat(6 * 1024 * 1024)}{"data":[{"id":"large"}]}`)),
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } }),
    });
    await expect(client.getCatalog({ endpointUrl: 'https://gateway.example', path: '/models', parser: 'openai-models',
      publicHeaders: {}, ...authorizedDestination })).resolves.toMatchObject({ catalog: { models: [{ id: 'large' }] } });
  });
  it('acquires usage once through the admitted transport and normalizes only Q1 meters', async () => {
    const close = vi.fn();
    const transport = vi.fn<ProviderProbeTransport>(async () => response({
      body: Buffer.from('{"balance":"-0.25","total_used":"4.50"}'),
    }));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'], transport,
    });
    const result = await client.getUsage({
      endpointUrl: 'https://gateway.example/codex/v1', path: '/v1/credits',
      publicHeaders: {}, credentialPolicy: 'required', ...authorizedDestination,
      resolveCredential: async () => ({
        credential: { kind: 'httpHeader', name: 'authorization', value: 'Bearer fixture-key' },
        containsSensitiveValue: (value: string) => value.includes('fixture-key'), close,
      }),
      parse: (body: unknown) => {
        if (!body || typeof body !== 'object' || !('balance' in body)) throw new Error('Invalid credits');
        return { meters: [{ meterId: 'credits', label: 'Account credits', remaining: Number(body.balance),
          used: null, limit: null, unit: 'usd', utilizationPct: null, resetsAt: null, status: 'ok' }] };
      },
    });
    expect(result.meters).toMatchObject([{ remaining: -0.25, unit: 'usd', limit: null, utilizationPct: null }]);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0]?.[0].url).toBe('https://gateway.example/v1/credits');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('preserves usage HTTP refusal codes and rejects a parser that returns credential material', async () => {
    const close = vi.fn();
    const transport = vi.fn<ProviderProbeTransport>(async () => response({ status: 403 }));
    const client = createProviderProbeHttpClient({ resolveAddresses: async () => ['93.184.216.34'], transport });
    const request = {
      endpointUrl: 'https://gateway.example/v1', path: '/v1/credits', publicHeaders: {},
      credentialPolicy: 'required' as const, ...authorizedDestination,
      resolveCredential: async () => ({
        credential: { kind: 'httpHeader' as const, name: 'authorization', value: 'Bearer fixture-key' },
        containsSensitiveValue: (value: string) => value.includes('fixture-key'), close,
      }),
      parse: () => ({ meters: [{ meterId: 'balance', label: 'fixture-key', remaining: 1,
        used: null, limit: null, unit: 'usd', utilizationPct: null, resetsAt: null, status: 'ok' }] }),
    };
    await expect(client.getUsage(request)).rejects.toMatchObject({ code: 'provider_endpoint_unauthorized', httpStatus: 403 });
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockImplementation(async () => response());
    await expect(client.getUsage(request)).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('parses a Provider-contributed catalog format and reports an unimplemented one typed', async () => {
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({
        body: Buffer.from('{"entries":[{"slug":"acme/one","label":"Acme One"}]}'),
      }),
    });
    const request = {
      endpointUrl: 'https://models.example/v1',
      path: '/v1/catalog',
      parser: 'acme-catalog-v3',
      publicHeaders: {},
      ...authorizedDestination,
    } as const;

    const result = await client.getCatalog({
      ...request,
      contributedCatalogParsers: {
        'acme-catalog-v3': (body) => ({
          models: (body as { entries: readonly { slug: string; label: string }[] })
            .entries.map((entry) => ({ id: entry.slug, name: entry.label })),
        }),
      },
    });
    expect(result.catalog).toEqual({
      models: [{ id: 'acme/one', name: 'Acme One' }],
      loadStates: [],
    });

    // Without the contributing plugin the declared format has no reachable
    // implementation: it must report a typed unavailable rather than reading
    // the body with another Provider's parser.
    await expect(client.getCatalog(request)).rejects.toMatchObject({
      code: 'provider_contribution_unavailable',
    });
  });

  it('materializes and closes credentials only after fresh DNS and destination authorization', async () => {
    const events: string[] = [];
    const close = vi.fn();
    const resolveCredential = vi.fn(async () => {
      events.push('credential');
      return {
        credential: { kind: 'httpHeader' as const, name: 'authorization', value: 'Bearer secret' },
        containsSensitiveValue: (value: string) => value.includes('secret'),
        close,
      };
    });
    const transport = vi.fn<ProviderProbeTransport>(async (request) => {
      events.push('transport');
      expect(request.headers.authorization).toBe('Bearer secret');
      return response();
    });
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => {
        events.push('dns');
        return ['93.184.216.34'];
      },
      transport,
    });

    await client.getCatalog({
      endpointUrl: 'https://models.example/v1',
      path: '/v1/models',
      parser: 'openai-models',
      publicHeaders: {},
      authorizeDestination: async () => { events.push('authorize'); },
      resolveCredential,
    });
    expect(events).toEqual(['dns', 'authorize', 'credential', 'transport']);
    expect(resolveCredential).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);

    events.length = 0;
    resolveCredential.mockClear();
    close.mockClear();
    transport.mockClear();
    const unsafeClient = createProviderProbeHttpClient({
      resolveAddresses: async () => ['64:ff9b:1:a9fe:a9:fe00::'],
      transport,
    });
    await expect(unsafeClient.getCatalog({
      endpointUrl: 'https://models.example/v1',
      path: '/v1/models',
      parser: 'openai-models',
      publicHeaders: {},
      authorizeDestination: async () => { events.push('authorize'); },
      resolveCredential,
    })).rejects.toMatchObject({ code: 'provider_endpoint_unreachable' });
    expect(events).toEqual([]);
    expect(resolveCredential).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('spends the admitted wall deadline on credential acquisition and closes a late lease', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      let settleCredential!: (lease: Readonly<{
        credential: { kind: 'httpHeader'; name: string; value: string };
        containsSensitiveValue: (value: string) => boolean;
        close: () => void;
      }>) => void;
      const close = vi.fn();
      const transport = vi.fn<ProviderProbeTransport>(async () => response());
      const client = createProviderProbeHttpClient({
        resolveAddresses: async () => ['93.184.216.34'],
        transport,
      });
      const pending = client.getCatalog({
        endpointUrl: 'https://models.example/v1',
        path: '/models',
        parser: 'openai-models',
        publicHeaders: {},
        wallDeadlineAtMs: 20,
        ...authorizedDestination,
        resolveCredential: () => new Promise((resolve) => { settleCredential = resolve; }),
      }).catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(21);
      await expect(pending).resolves.toMatchObject({ code: 'provider_endpoint_unreachable' });
      expect(transport).not.toHaveBeenCalled();

      settleCredential({
        credential: { kind: 'httpHeader', name: 'authorization', value: 'Bearer late' },
        containsSensitiveValue: (value: string) => value.includes('late'),
        close,
      });
      await vi.runAllTicks();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('spends the admitted wall deadline on destination authorization', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const transport = vi.fn<ProviderProbeTransport>(async () => response());
      const client = createProviderProbeHttpClient({
        resolveAddresses: async () => ['93.184.216.34'],
        transport,
      });
      const pending = client.getCatalog({
        endpointUrl: 'https://models.example/v1',
        path: '/models',
        parser: 'openai-models',
        publicHeaders: {},
        wallDeadlineAtMs: 20,
        authorizeDestination: async () => new Promise<never>(() => {}),
      }).catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(21);
      await expect(pending).resolves.toMatchObject({ code: 'provider_endpoint_unreachable' });
      expect(transport).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('validates every DNS answer and pins the validated set into transport', async () => {
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response());
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34', '169.254.169.254'],
      transport,
    });
    await expect(client.getCatalog({
      endpointUrl: 'https://models.example/v1',
      path: '/v1/models',
      parser: 'openai-models',
      publicHeaders: {} as Readonly<Record<string, string>>,
      ...authorizedDestination,
    })).rejects.toMatchObject({ code: 'provider_endpoint_unreachable' });
    expect(transport).not.toHaveBeenCalled();

    const safeTransport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response());
    const safeClient = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.35', '93.184.216.34'],
      transport: safeTransport,
    });
    await safeClient.getCatalog({
      endpointUrl: 'https://models.example/v1',
      path: '/v1/models',
      parser: 'openai-models',
      publicHeaders: {},
      ...authorizedDestination,
    });
    expect(safeTransport).toHaveBeenCalledWith(expect.objectContaining({
      hostname: 'models.example',
      validatedAddresses: ['93.184.216.34', '93.184.216.35'],
      servername: 'models.example',
    }));
  });

  it('does not follow a redirect for a certificate-pinned catalog request', async () => {
    const transport = vi.fn<ProviderProbeTransport>(async () =>
      response({ status: 302, headers: { location: '/different-models' }, body: Buffer.alloc(0) }));
    const client = createProviderProbeHttpClient({ resolveAddresses: async () => ['93.184.216.34'], transport });
    await expect(client.getCatalog({
      endpointUrl: 'https://models.example/', path: '/v1/models', parser: 'openai-models',
      publicHeaders: {}, tlsCertificateSha256: 'a'.repeat(64), ...authorizedDestination,
      resolveCredential: credentialResolver({ kind: 'httpHeader', name: 'authorization', value: 'Bearer gateway-token' }),
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
    expect(transport.mock.calls.map(([request]) => request.url)).toEqual(['https://models.example/v1/models']);
  });

  it('re-authorizes redirects and strips credentials and endpoint-owned headers across origins', async () => {
    const transport = vi.fn<ProviderProbeTransport>()
      .mockResolvedValueOnce(response({ status: 302, headers: { location: 'https://other.example/models' }, body: Buffer.alloc(0) }))
      .mockResolvedValueOnce(response());
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport,
    });
    await client.getCatalog({
      endpointUrl: 'https://models.example/v1',
      path: '/v1/models',
      parser: 'openai-models',
      publicHeaders: { 'x-client': 'happier' },
      ...authorizedDestination,
      resolveCredential: credentialResolver({ kind: 'httpHeader', name: 'authorization', value: 'Bearer secret' }),
    });
    expect(transport.mock.calls[0]![0].headers.authorization).toBe('Bearer secret');
    expect(transport.mock.calls[1]![0].headers.authorization).toBeUndefined();
    expect(transport.mock.calls[1]![0].headers['x-client']).toBeUndefined();
  });

  it.each([
    {
      name: 'raw credential in a cross-origin path',
      location: 'https://attacker.example/leak/provider-secret-42',
      credential: { kind: 'httpHeader' as const, name: 'authorization', value: 'provider-secret-42' },
      publicHeaders: {} as Readonly<Record<string, string>>,
    },
    {
      name: 'percent-encoded public header in a same-origin query',
      location: '/next?route=tenant%2Fsensitive%3Fvalue',
      credential: undefined,
      publicHeaders: { 'x-tenant': 'tenant/sensitive?value' },
    },
    {
      name: 'form-encoded public header in a same-origin query',
      location: '/next?route=tenant+sensitive+value',
      credential: undefined,
      publicHeaders: { 'x-tenant': 'tenant sensitive value' },
    },
  ])('rejects a redirect target containing $name before a second dispatch', async ({
    location,
    credential,
    publicHeaders,
  }) => {
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response({
      status: 302,
      headers: { location },
      body: Buffer.alloc(0),
    }));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport,
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example/v1',
      path: '/v1/models',
      parser: 'openai-models',
      publicHeaders,
      ...(credential ? { resolveCredential: credentialResolver(credential) } : {}),
      ...authorizedDestination,
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('maps a malformed redirect location to the stable invalid-response error', async () => {
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response({
      status: 302,
      headers: { location: 'https://[invalid-host' },
      body: Buffer.alloc(0),
    }));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport,
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      ...authorizedDestination,
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect to an unconditional metadata hostname before a second dispatch', async () => {
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response({
      status: 302,
      headers: { location: 'https://metadata.google.internal/computeMetadata/v1' },
      body: Buffer.alloc(0),
    }));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport,
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      resolveCredential: credentialResolver({ kind: 'httpHeader', name: 'authorization', value: 'Bearer secret' }),
      ...authorizedDestination,
    })).rejects.toMatchObject({ code: 'provider_endpoint_unreachable' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('preserves caller cancellation instead of classifying it as endpoint failure', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = vi.fn<ProviderProbeTransport>();
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport,
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      signal: controller.signal,
      ...authorizedDestination,
    })).rejects.toBeInstanceOf(ProviderProbeCancelledError);
    expect(transport).not.toHaveBeenCalled();
  });

  it('discards a response when cancellation wins after dispatch', async () => {
    const controller = new AbortController();
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => {
        controller.abort();
        return response();
      },
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      signal: controller.signal,
      ...authorizedDestination,
    })).rejects.toBeInstanceOf(ProviderProbeCancelledError);
  });

  it('refuses a freshly resolved destination before transport when canonical authorization rejects it', async () => {
    const transport = vi.fn<ProviderProbeTransport>();
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['10.0.0.12'],
      transport,
    });
    await expect(client.getCatalog({
      endpointUrl: 'http://gateway.lan',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      authorizeDestination: async () => { throw new Error('destination denied'); },
    })).rejects.toThrow('destination denied');
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    [401, false, 'provider_endpoint_auth_required'],
    [401, true, 'provider_endpoint_unauthorized'],
    [403, true, 'provider_endpoint_unauthorized'],
    [429, false, 'provider_endpoint_rate_limited'],
    [503, false, 'provider_endpoint_unavailable'],
  ] as const)('maps HTTP %s with credential=%s to %s', async (status, withCredential, code) => {
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({ status, headers: status === 429 ? { 'retry-after': '2' } : {} }),
    });
    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      ...authorizedDestination,
      ...(withCredential ? {
        resolveCredential: credentialResolver({ kind: 'httpHeader', name: 'authorization', value: 'secret' }),
      } : {}),
    })).rejects.toMatchObject({ code, ...(status === 429 ? { retryAfterMs: 2_000 } : {}) });
  });

  it.each([401, 403] as const)('retains authenticated catalog HTTP %s without retaining secret response material', async (status) => {
    const secret = 'Bearer selected-account-secret';
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({
        status,
        headers: { 'x-secret-detail': secret },
        body: Buffer.from(secret),
      }),
    });

    let observed: unknown;
    try {
      await client.getCatalog({
        endpointUrl: 'https://models.example',
        path: '/models',
        parser: 'openai-models',
        publicHeaders: {},
        ...authorizedDestination,
        resolveCredential: credentialResolver({
          kind: 'httpHeader',
          name: 'authorization',
          value: secret,
        }),
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toMatchObject({
      code: 'provider_endpoint_unauthorized',
      httpStatus: status,
    });
    expect(JSON.stringify(observed)).not.toContain(secret);
  });

  it('treats auth status from a no-credential endpoint as an invalid provider contract', async () => {
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({ status: 401 }),
    });
    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      ...authorizedDestination,
      credentialPolicy: 'none',
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
  });

  it('decodes supported compression before JSON and rejects malformed decoded bodies', async () => {
    const compressed = gzipSync(Buffer.from('{"data":[{"id":"model-a"}]}'));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
        body: compressed,
      }),
    });
    await expect(client.getCatalog({
      endpointUrl: 'https://models.example', path: '/models', parser: 'openai-models', publicHeaders: {}, ...authorizedDestination,
    })).resolves.toMatchObject({ catalog: { models: [{ id: 'model-a' }] } });

    const oversizedClient = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({ body: Buffer.from('not JSON') }),
    });
    await expect(oversizedClient.getCatalog({
      endpointUrl: 'https://models.example', path: '/models', parser: 'openai-models', publicHeaders: {}, ...authorizedDestination,
    })).rejects.toBeInstanceOf(ProviderProbeClientError);
  });

  it('spends one wall budget across the whole redirect chain', async () => {
    const wallTimeouts: Array<number | undefined> = [];
    let clock = 0;
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      now: () => clock,
      transport: async (request) => {
        wallTimeouts.push(request.wallTimeMs);
        clock += 12_000;
        return wallTimeouts.length === 1
          ? {
              status: 302,
              headers: { location: 'https://models.example/v2/models' },
              body: Buffer.alloc(0),
            }
          : response();
      },
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example', path: '/models', parser: 'openai-models', publicHeaders: {}, wallDeadlineAtMs: 30_000, ...authorizedDestination,
    })).resolves.toMatchObject({ catalog: { models: [{ id: 'model-a' }] } });

    expect(wallTimeouts).toEqual([
      30_000,
      18_000,
    ]);
  });

  it.each(['caller cancellation', 'idle timeout'])('closes a stalled managed catalog on %s', async (ending) => {
    vi.useFakeTimers();
    try {
      let bodyCancelled = false;
      const cancellation = new AbortController();
      const stalledBody = new ReadableStream<Uint8Array>({
        start() {
          // Headers are already delivered; the body never produces a chunk.
        },
        cancel() {
          bodyCancelled = true;
        },
      });
      const client = createProviderProbeHttpClient({
        resolveAddresses: async () => ['127.0.0.1'],
        transport: async () => {
          throw new Error('the managed branch must not reach the pinned transport');
        },
      });

      const settled = client.getCatalog({
        endpointUrl: 'http://127.0.0.1:4096',
        path: '/models',
        parser: 'openai-models',
        publicHeaders: {},
        credentialPolicy: 'required',
        signal: cancellation.signal,
        managedRequest: async () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: stalledBody,
        }),
        ...authorizedDestination,
      }).catch((error: unknown) => error);

      if (ending === 'caller cancellation') {
        await vi.advanceTimersByTimeAsync(11_000);
        cancellation.abort();
        await expect(settled).resolves.toBeInstanceOf(ProviderProbeCancelledError);
      } else {
        await vi.advanceTimersByTimeAsync(30_001);
        await expect(Promise.race([settled, delay(250, 'still waiting')]))
          .resolves.toMatchObject({ code: 'provider_endpoint_unreachable' });
      }
      expect(bodyCancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies the containing caller deadline through a trickling managed response body', async () => {
    vi.useFakeTimers();
    try {
      let bodyCancelled = false;
      let chunks = 0;
      // Continuing body activity cannot extend the caller's deadline.
      const trickleGapMs = 9_000;
      const tricklingBody = new ReadableStream<Uint8Array>({
        pull(controller) {
          return new Promise<void>((resolve) => {
            setTimeout(() => {
              chunks += 1;
              controller.enqueue(new Uint8Array([0x20]));
              resolve();
            }, trickleGapMs);
          });
        },
        cancel() {
          bodyCancelled = true;
        },
      });
      const client = createProviderProbeHttpClient({
        resolveAddresses: async () => ['127.0.0.1'],
        transport: async () => {
          throw new Error('the managed branch must not reach the pinned transport');
        },
      });

      const settled = client.getCatalog({
        endpointUrl: 'http://127.0.0.1:4096',
        path: '/models',
        parser: 'openai-models',
        publicHeaders: {},
        credentialPolicy: 'required',
        wallDeadlineAtMs: Date.now() + 30_000,
        managedRequest: async () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: tricklingBody,
        }),
        ...authorizedDestination,
      }).catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(
        31_000,
      );

      const error = await settled;
      expect(chunks).toBeGreaterThan(1);
      expect(error).toBeInstanceOf(ProviderProbeClientError);
      expect(error).toMatchObject({ code: 'provider_endpoint_unreachable' });
      expect(bodyCancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps transport errors without retaining raw secret-bearing messages', async () => {
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => { throw new Error('socket failed Authorization: Bearer secret-value'); },
    });
    const error = await client.getCatalog({
      endpointUrl: 'https://models.example', path: '/models', parser: 'openai-models', publicHeaders: {}, ...authorizedDestination,
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'provider_endpoint_unreachable' });
    expect(String(error)).not.toContain('secret-value');
  });

  it('rejects catalog fields that echo the exact request credential', async () => {
    const credentialValue = 'Bearer catalog-secret-value';
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({
        body: Buffer.from(JSON.stringify({
          data: [{ id: 'safe-model', name: `echoed ${credentialValue}` }],
        })),
      }),
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
      resolveCredential: credentialResolver({ kind: 'httpHeader', name: 'authorization', value: credentialValue }),
      ...authorizedDestination,
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
  });

  it.each([
    ['model id', (model: MutableProbeModelFixture, secret: string) => { model.id = secret; }],
    ['model name', (model: MutableProbeModelFixture, secret: string) => { model.name = secret; }],
    ['option id', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.id = secret; }],
    ['option name', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.name = secret; }],
    ['option description', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.description = secret; }],
    ['option type', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.type = secret; }],
    ['option current value', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.currentValue = secret; }],
    ['choice value', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.options[0]!.value = secret; }],
    ['choice name', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.options[0]!.name = secret; }],
    ['choice description', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.options[0]!.description = secret; }],
    ['override option id', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.overridesWhenOn.optionIds[0] = secret; }],
    ['override forced value', (model: MutableProbeModelFixture, secret: string) => { model.modelOptions[0]!.overridesWhenOn.forcedValue = secret; }],
  ] as const)('rejects a credential reflected in the probe catalog %s', async (_label, placeSecret) => {
    const rawSecret = 'raw-probe-secret';
    const model: MutableProbeModelFixture = {
      id: 'safe-model',
      name: 'Safe model',
      modelOptions: [{
        id: 'mode',
        name: 'Mode',
        description: 'Safe description',
        type: 'boolean',
        currentValue: 'off',
        options: [{ value: 'off', name: 'Off', description: 'Safe choice' }],
        overridesWhenOn: { optionIds: ['effort'], forcedValue: 'high' },
      }],
    };
    placeSecret(model, rawSecret);
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({ body: Buffer.from('{}') }),
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'fixture-model-options',
      contributedCatalogParsers: {
        'fixture-model-options': () => ({ models: [model] }),
      },
      publicHeaders: {},
      resolveCredential: credentialResolver(
        { kind: 'httpHeader', name: 'authorization', value: `Bearer ${rawSecret}` },
        [rawSecret, `Bearer ${rawSecret}`],
      ),
      ...authorizedDestination,
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
  });

  it.each([
    ['raw', 'raw-probe-secret', 'raw-probe-secret'],
    ['bearer raw value', 'Bearer raw-probe-secret', 'raw-probe-secret'],
    ['template rendered value', 'Token raw-probe-secret suffix', 'Token raw-probe-secret suffix'],
  ] as const)('rejects a %s credential reflection through its opaque lease predicate', async (
    _label,
    renderedCredential,
    reflectedValue,
  ) => {
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async () => response({ body: Buffer.from('{}') }),
    });

    await expect(client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'fixture-reflection',
      contributedCatalogParsers: {
        'fixture-reflection': () => ({
          models: [{ id: 'safe-model', modelOptions: [{
            id: 'mode',
            name: 'Mode',
            type: 'string',
            currentValue: reflectedValue,
          }] }],
        }),
      },
      publicHeaders: {},
      resolveCredential: credentialResolver(
        { kind: 'httpHeader', name: 'authorization', value: renderedCredential },
        ['raw-probe-secret', renderedCredential],
      ),
      ...authorizedDestination,
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
  });

  it.each([false, true])('accepts public routing model IDs and refuses a reflected credential (reflected: %s)', async (reflected) => {
    const publicHeaders = {
      'cf-aig-gateway-id': 'ai',
      'cf-aig-skip-cache': 'true',
      'cf-aig-allowed-models': 'openai/gpt-4.1',
    };
    const models = Object.values(publicHeaders).map(id => ({ id }));
    const key = 'catalog-fixture-credential';
    const value = `Bearer ${key}`;
    const body = JSON.stringify({ data: reflected ? [...models, { id: key }] : models })
      .replace(key, () => '\\u0063atalog-fixture-credential');
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async ({ headers }) => {
        expect(headers).toMatchObject({ ...publicHeaders, authorization: value });
        return response({ body: Buffer.from(body) });
      },
    });
    const result = client.getCatalog({
      endpointUrl: 'https://models.example',
      path: '/models',
      parser: 'openai-models',
      publicHeaders,
      resolveCredential: async () => ({
        credential: { kind: 'httpHeader', name: 'authorization', value },
        ...createProviderRedactionLease({ values: [key, value] }),
      }),
      ...authorizedDestination,
    });

    if (reflected) {
      await expect(result).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
    } else {
      await expect(result).resolves.toMatchObject({ catalog: { models } });
    }
  });
});

describe('provider fixed-shape model-load HTTP client', () => {
  const request = {
    endpointUrl: 'http://127.0.0.1:1234',
    path: '/api/v1/models/load',
    publicHeaders: { 'x-client': 'happier' },
    modelId: 'model/a:latest',
    authorizeDestination: async () => {},
  } as const;

  it('pins the authorized destination and emits only the fixed JSON model-id POST', async () => {
    const authorizeDestination = vi.fn(async () => undefined);
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response({ body: Buffer.alloc(0) }));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['127.0.0.1'],
      transport,
    });

    await expect(client.postModelLoad({ ...request, authorizeDestination })).resolves.toEqual({ statusCode: 200 });
    expect(authorizeDestination).toHaveBeenCalledWith(expect.objectContaining({
      origin: 'http://127.0.0.1:1234', scope: 'machine', locality: 'loopback',
    }));
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST',
      url: 'http://127.0.0.1:1234/api/v1/models/load',
      body: Buffer.from('{"model":"model/a:latest"}'),
      headers: expect.objectContaining({
        accept: 'application/json',
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength('{"model":"model/a:latest"}')),
        'x-client': 'happier',
      }),
    }));
  });

  it('resolves bracketed IPv6 URL literals through their unwrapped hostname', async () => {
    const resolvedHostnames: string[] = [];
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response({ body: Buffer.alloc(0) }));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async (hostname) => {
        resolvedHostnames.push(hostname);
        return ['::1'];
      },
      transport,
    });

    await expect(client.postModelLoad({
      ...request,
      endpointUrl: 'http://[::1]:1234',
    })).resolves.toEqual({ statusCode: 200 });
    expect(resolvedHostnames).toEqual(['::1']);
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({
      hostname: '::1',
      servername: '::1',
      validatedAddresses: ['::1'],
    }));
  });

  it('sends the fixed request through the real pinned loopback transport', async () => {
    let observed: Readonly<{ method: string | undefined; body: string }> | undefined;
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        observed = { method: request.method, body: Buffer.concat(chunks).toString('utf8') };
        response.statusCode = 204;
        response.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new TypeError('Expected a TCP test listener');
      const client = createProviderProbeHttpClient({ resolveAddresses: async () => ['127.0.0.1'] });
      await expect(client.postModelLoad({
        ...request,
        endpointUrl: `http://127.0.0.1:${address.port}`,
      })).resolves.toEqual({ statusCode: 204 });
      expect(observed).toEqual({ method: 'POST', body: '{"model":"model/a:latest"}' });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('rejects redirects without replaying the mutation or credential', async () => {
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response({
      status: 307,
      headers: { location: 'http://127.0.0.1:1234/other' },
      body: Buffer.alloc(0),
    }));
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['127.0.0.1'],
      transport,
    });
    await expect(client.postModelLoad({
      ...request,
      resolveCredential: credentialResolver({ kind: 'httpHeader', name: 'authorization', value: 'Bearer secret' }),
    })).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, false, 'provider_endpoint_auth_required'],
    [401, true, 'provider_endpoint_unauthorized'],
    [429, false, 'provider_endpoint_rate_limited'],
    [503, false, 'provider_endpoint_unavailable'],
    [418, false, 'provider_probe_response_invalid'],
  ] as const)('maps model-load HTTP %s with credential=%s to %s', async (status, withCredential, code) => {
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['127.0.0.1'],
      now: () => 1_000,
      transport: async () => response({
        status,
        headers: status === 429 ? { 'retry-after': '2' } : {},
        body: Buffer.alloc(0),
      }),
    });
    await expect(client.postModelLoad({
      ...request,
      ...(withCredential
        ? {
          resolveCredential: credentialResolver({ kind: 'httpHeader', name: 'authorization', value: 'Bearer secret' }),
        }
        : {}),
    })).rejects.toMatchObject({
      code,
      ...(status === 429 ? { retryAfterMs: 2_000 } : {}),
    });
  });

  it('accepts complete model-load responses beyond former body and ten-minute limits', async () => {
    const oversized = gzipSync(Buffer.alloc(6 * 1024 * 1024));
    let clock = 0;
    const client = createProviderProbeHttpClient({
      now: () => clock,
      resolveAddresses: async () => { clock = 601_000; return ['127.0.0.1']; },
      transport: async () => response({
        headers: { 'content-encoding': 'gzip' },
        body: oversized,
      }),
    });
    await expect(client.postModelLoad(request)).resolves.toEqual({ statusCode: 200 });
  });

  it('preserves cancellation and destination refusal before transport', async () => {
    const transport = vi.fn<ProviderProbeTransport>().mockResolvedValue(response());
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['127.0.0.1'],
      transport,
    });
    const controller = new AbortController();
    controller.abort();
    await expect(client.postModelLoad({ ...request, signal: controller.signal }))
      .rejects.toBeInstanceOf(ProviderProbeCancelledError);
    await expect(client.postModelLoad({
      ...request,
      authorizeDestination: async () => { throw new Error('destination refused'); },
    })).rejects.toThrow('destination refused');
    expect(transport).not.toHaveBeenCalled();
  });
});
