import { describe, expect, it } from 'vitest';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountPortableReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ProviderUsageParseResultV1Schema } from '@happier-dev/protocol/providers/contributions';

import {
  ingestPluginManifestV2,
  PLUGIN_CONTRIBUTION_CATALOG_V2,
  PluginManifestV2Schema,
} from '@happier-dev/protocol';

import { PLUGIN_MANIFEST, activate } from './manifest.js';

describe('OpenRouter plugin manifest', () => {
  it('registers the request-cost decoder only for the documented Chat transport', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      expect(PLUGIN_MANIFEST.contributes.providers[0]!.requestCost)
        .toEqual({ endpointTemplateIds: ['openrouter-openai-chat'] });
      expect(kit.registration('providers', 'openrouter')?.requestCostParser?.({ cost: 0.12,
        cost_details: { upstream_inference_cost: 9 } })).toBe(0.12);
    } finally { await kit.dispose(); }
  });
  it('registers the shareable inference key with only the OpenRouter probe network permission', async () => {
    await expect(import('./manifest.js').then((module) => PluginManifestV2Schema.parse(module.PLUGIN_MANIFEST))).resolves.toMatchObject({
      id: 'happier.provider.openrouter',
      hostAccess: { required: [{ capability: 'network', scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://openrouter.ai' }], methods: ['GET'] } }], optional: [] },
      contributes: {
        providers: [{ id: 'openrouter' }],
        connectedAccountDescriptors: [{ id: 'openrouter-api-key', authentication: { modes: [{ id: 'token', directExport: expect.any(Object) }] } }],
      },
    });
  });

  it('stages an inference key and materializes it only for the OpenRouter Authorization header', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const token = 'fixture-inference-key';
    const service = { pluginId: PLUGIN_MANIFEST.id, localId: 'openrouter-api-key' };
    const credentials = new Map<string, string>();
    const requests: string[] = [];
    let response: unknown = { data: { usage: 0, is_management_key: true } };
    const http = createPluginHttpFixture({ async request(input) {
      expect(input).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}` } });
      requests.push(input.url);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(response)) };
    } });
    // The test substitutes vendor HTTP and attempt credential persistence.
    const services = new Proxy({} as ConnectedAccountAuthenticationContext['services'], {
      get(_target, key) { if (key === 'http') return http; throw new Error('Unexpected service'); },
    });
    const context = {
      plugin: { id: service.pluginId, version: PLUGIN_MANIFEST.version },
      contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
      surface: 'ui', invokedAtMs: 1, signal: new AbortController().signal, service, services,
      attempt: { kind: 'connect', attemptId: 'attempt' },
      configuration: { target: { kind: 'attempt', service, attemptId: 'attempt', modeId: 'token' },
        revision: '1', values: {}, async getSecret() { return null; } },
      attemptCredentials: {
        async get(key: string) { return credentials.get(key) ?? null; },
        async set(key: string, value: string) { credentials.set(key, value); },
        async delete(key: string) { credentials.delete(key); },
      },
    } satisfies ConnectedAccountAuthenticationContext;
    try {
      const registration = kit.registration('connectedAccountDescriptors', service.localId);
      const mode = registration?.authentication.modes.token;
      if (mode?.kind !== 'manual' || !registration?.materialize) throw new Error('Missing registered inference key runtime');
      await expect(mode.complete({ fields: { token } }, context)).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'openrouter_inference_key_required' },
      });
      expect(credentials.size).toBe(0);
      response = { data: { usage: 0, is_management_key: false } };
      await expect(mode.complete({ fields: { token } }, context)).resolves.toMatchObject({ status: 'connected' });

      const account = { service, accountId: 'fixture' };
      const readContext = { ...context, account, credentials: context.attemptCredentials,
        configuration: { ...context.configuration, target: { kind: 'account', account, modeId: 'token' } },
      } satisfies ConnectedAccountPortableReadContext;
      await expect(registration.materialize({ kind: 'httpHeaders', origin: 'https://openrouter.ai',
        headerNames: ['authorization'] }, readContext)).resolves.toEqual({ kind: 'httpHeaders', headers: { authorization: `Bearer ${token}` } });
      await expect(registration.materialize({ kind: 'httpHeaders', origin: 'https://foreign.example',
        headerNames: ['authorization'] }, readContext)).rejects.toMatchObject({ code: 'credential_unavailable' });
      expect(requests).toEqual(['https://openrouter.ai/api/v1/key', 'https://openrouter.ai/api/v1/key']);
    } finally { await kit.dispose(); }
  });

  it('uses only the strict data-only root and survives bundled or installed ingestion', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toEqual(
      ingestPluginManifestV2(JSON.stringify(PLUGIN_MANIFEST)),
    );
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST).ok).toBe(true);
  });

  it('binds both real usage sources to parsers that produce admitted Q1 money facts', async () => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const parsers = kit.registration('providers', 'openrouter')?.usageParsers;
      for (const source of PLUGIN_MANIFEST.contributes.providers[0]!.usageSources!) {
        const body = source.billingCredential ? { data: { total_credits: 10, total_usage: 12 } }
          : { data: { usage_daily: 1, usage_weekly: 2, usage_monthly: 3, usage: 4, limit: null, limit_remaining: null } };
        const result = ProviderUsageParseResultV1Schema.parse(parsers?.[source.parser]?.(body));
        expect(result.meters.length).toBeGreaterThan(0);
        expect(result.meters.every(meter => meter.unit === 'usd')).toBe(true);
      }
    } finally { await kit.dispose(); }
  });

  it('activates declared usage parsers through the Provider family', () => {
    const providerFamily = PLUGIN_CONTRIBUTION_CATALOG_V2.find((entry) => entry.manifestKey === 'providers');
    expect(providerFamily).toMatchObject({
      identityKind: 'delegatedDomain',
      disposition: 'delegated',
      activationDemand: 'conditional',
      allowedRuntimeRegistration: 'providers',
    });
    expect(providerFamily?.projectIntrospection(PLUGIN_MANIFEST.contributes.providers[0])).toMatchObject({
      localId: null,
      registration: 'required',
    });
  });
});
