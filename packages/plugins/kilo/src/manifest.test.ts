import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { projectConnectedAccountLendableMaterialV1, resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { ProviderUsageParseResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';

import { KILO_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';
import * as daemonEntry from './activate.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('Kilo plugin manifest', () => {
  it('uses the strict target manifest and declares its custom ACP handoff', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    expect(PLUGIN_MANIFEST).not.toHaveProperty('uses');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('permissions');
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activationEvents');
    expect(PLUGIN_MANIFEST).toMatchObject({ entrypoints: { daemon: './.happier-plugin-build/daemon.js' } });
    expect(PLUGIN_MANIFEST).not.toHaveProperty('activation');
    expect(PLUGIN_MANIFEST).toMatchObject({
      hostAccess: {
        required: [{
          id: 'kilo-workspace', capability: 'filesystem',
          scope: { locations: [{ root: 'workspace' }], access: ['read'] },
        }, {
          id: 'kilo-process',
          capability: 'process',
          scope: {
            executables: [{ kind: 'systemTool', id: 'kilo-cli' }],
            envKeys: expect.arrayContaining(['KILO_PERMISSION']),
          },
        }, {
          id: 'kilo-cloud-issuer', capability: 'network',
          scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://kilo.ai' }], methods: ['POST'] },
        }, {
          id: 'kilo-cloud-models', capability: 'network',
          scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://ai-gateway.kilo.ai' }], methods: ['GET'] },
        }],
        optional: [],
      },
      contributes: {
        agents: [{
          id: 'kilo', title: 'Kilo', primary: 'sessions',
          runtime: { kind: 'custom' },
          surfaces: { externalSession: { sources: [{ sourceKind: 'kiloStorage', contentSearch: true }] } },
          capabilities: {
            skills: {
              delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
              nativeRoots: {
                user: [['.agents', 'skills'], ['.claude', 'skills'], ['.kilo', 'skills']],
                project: [['.agents', 'skills'], ['.claude', 'skills'], ['.kilo', 'skills'], ['.kilocode', 'skills']],
              },
            },
            sessions: { open: ['create', 'resume', 'fork'], delivery: ['newTurn', 'followUp'], cancel: true },
          },
        }],
        systemTools: [{ id: 'kilo-cli', executableNames: ['kilo'] }],
        settings: [KILO_AGENT_SETTINGS_CONTRIBUTION],
      },
    });
  });

  it('lets a pasted Kilo API key be used for a Session on another person\'s Machine', () => {
    const mode = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.flatMap(({ authentication }) => authentication?.modes ?? []).find(({ id }) => id === 'token');
    if (!mode) throw new Error('Kilo API key mode is not declared');
    const credential = { v: 1 as const, values: { token: 'fake-kilo-key' } };
    expect(projectConnectedAccountLendableMaterialV1({ ...resolveConnectedAccountExportDeclarationV1(mode, 'token'), credential, nowMs: 1 }))
      .toEqual({ ok: true, credential });
  });

  it('exposes Kilo Gateway Chat, Responses and Messages on the same origin with the same bearer', () => {
    const [gateway] = PLUGIN_MANIFEST.contributes.providers;
    expect(gateway.endpointTemplates.map(({ protocol, baseUrl }) => ({ protocol, baseUrl }))).toEqual([
      { protocol: 'openai-chat', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
      { protocol: 'openai-responses', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
      { protocol: 'anthropic', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
    ]);
    expect(gateway.credential).toMatchObject({ required: false, transports: [{
      protocols: ['openai-chat', 'openai-responses', 'anthropic'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
    }] });
  });

  it('uses the Kilo profile billing origin to report an exact credit balance', async () => {
    const [gateway] = PLUGIN_MANIFEST.contributes.providers;
    const source = gateway.usageSources?.[0];
    expect(source).toMatchObject({ path: '/api/profile/balance', billingCredential: {
      origin: 'https://api.kilo.ai', slotId: 'billingKey', forwardPublicHeaders: ['x-kilocode-organizationid'],
      destination: { kind: 'httpHeader', format: 'bearer' },
    } });
    if (!source) throw new Error('Missing Kilo credit balance source');
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: daemonEntry });
    try {
      const parser = kit.registration('providers', 'kilo-gateway')?.usageParsers?.[source.parser];
      expect(ProviderUsageParseResultV1Schema.parse(parser?.({ balance: -0.5 })).meters).toMatchObject([
        { meterId: 'account-credits', remaining: -0.5, used: null, limit: null, unit: 'usd', currency: 'USD', confidence: 'exact' },
      ]);
      expect(parser?.({})).toEqual({ meters: [] });
      expect(() => parser?.({ balance: '12' })).toThrow(TypeError);
    } finally { await kit.dispose(); }
  });
});
