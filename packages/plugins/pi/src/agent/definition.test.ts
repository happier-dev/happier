import { describe, expect, it } from 'vitest';

import { AGENT_DEFINITION } from './definition.js';
import { PI_DIRECT_AUTH_ENV_KEYS } from './launchEnvironment.js';
import { PLUGIN_MANIFEST } from '../manifest.js';

describe('Pi AGENT_DEFINITION', () => {
  it('projects the consumed default-off host compaction capability from one definition', () => {
    expect(AGENT_DEFINITION.core.sessionCapabilities).toMatchObject({ compaction: {
      events: true, manual: true, idle: { mode: 'host', defaultEnabled: false, defaultMinContextTokens: 100000 },
    } });
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.capabilities.sessions?.compaction)
      .toEqual(AGENT_DEFINITION.core.sessionCapabilities.compaction);
  });
  it('declares native-extension Happier tool delivery', () => {
    expect(AGENT_DEFINITION.core.tools).toEqual({ delivery: 'native_extension', support: 'experimental', noTools: false,
      mcpToolControl: { off: 'hidden', approval: 'host' } });
  });
  it('probes every direct Pi provider credential, but excludes launch configuration that signs nobody in', () => {
    const agent = PLUGIN_MANIFEST.contributes.agents[0];
    const probed: readonly string[] = agent?.cli?.auth.environmentVariables ?? [];
    expect(new Set(PI_DIRECT_AUTH_ENV_KEYS.filter(name => !probed.includes(name))))
      .toEqual(new Set(['KIMI_CODE_BASE_URL', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_GENAI_USE_VERTEXAI']));
    expect(PLUGIN_MANIFEST.hostAccess?.required).toEqual(expect.arrayContaining([expect.objectContaining({
      capability: 'process', scope: expect.objectContaining({ envKeys: expect.arrayContaining(['GOOGLE_GENAI_USE_VERTEXAI']) }),
    })]));
    // A picked sign-in still removes the exported ones.
    expect(agent?.providerRequirements?.authIsolation.optionalOwnedEnvKeys).toEqual(PI_DIRECT_AUTH_ENV_KEYS);
    expect(AGENT_DEFINITION).not.toHaveProperty('authProbeConfig');
  });

  it('keeps launch authority in the canonical plugin registration', () => {
    expect(AGENT_DEFINITION).not.toHaveProperty('runtimeContributions');
    expect(PLUGIN_MANIFEST.contributes.agents[0]).toMatchObject({
      connectedAccounts: expect.any(Array),
    });
  });

  it('does not advertise a usage-limit readiness probe without provider truth', () => {
    expect(AGENT_DEFINITION.core.sessionCapabilities.usageLimitRecovery).toEqual({
      checkNow: 'unsupported',
    });
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.capabilities.sessions)
      .not.toHaveProperty('usageLimitRecovery');
  });
});
