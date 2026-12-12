import { describe, expect, it } from 'vitest';

import { resolveCodexExternalSessionLinkIdentity } from './identity.js';

describe('Codex external-session link identity', () => {
  it('keeps the recorded rollout identity when the agent descriptor still names the previous thread and home', () => {
    const source = {
      kind: 'codexHome', home: 'user', homePath: '/tmp/isolated-codex',
      rolloutPath: '/tmp/isolated-codex/sessions/current.jsonl',
    } as const;
    const result = resolveCodexExternalSessionLinkIdentity({
      remoteSessionId: 'current-thread',
      source,
      runtimeDescriptor: {
        v: 1, agentId: 'codex',
        agent: { backendMode: 'appServer', providerSessionId: 'previous-thread', home: 'user', homePath: '/tmp/previous-codex' },
      },
    });
    expect(result).toMatchObject({
      remoteSessionId: 'current-thread',
      source,
      runtimeDescriptor: { agent: { providerSessionId: 'current-thread', home: 'user', homePath: source.homePath } },
    });
  });

  it('resolves canonical runtime descriptor affinity', () => {
    const result = resolveCodexExternalSessionLinkIdentity({
      remoteSessionId: 'fallback-thread',
      source: {
        kind: 'codexHome',
        home: 'user',
        homePath: '/tmp/user-codex-home',
      },
      runtimeDescriptor: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'thread-from-runtime',
          home: 'connectedService',
          connectedServiceId: 'openai-codex',
          connectedServiceProfileId: 'profile-1',
          homePath: '/tmp/connected-codex-home',
        },
      },
      metadata: {
        codexBackendMode: 'acp',
      },
    });

    expect(result).toMatchObject({
      remoteSessionId: 'thread-from-runtime',
      source: {
        kind: 'codexHome',
        home: 'connectedService',
        connectedServiceId: 'openai-codex',
        connectedServiceProfileId: 'profile-1',
        homePath: '/tmp/connected-codex-home',
      },
      vendorMetadata: {
        codexBackendMode: 'appServer',
      },
      externalSessionMetadata: {
        codexBackendMode: 'appServer',
      },
      runtimeDescriptor: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'thread-from-runtime',
          home: 'connectedService',
          connectedServiceId: 'openai-codex',
          connectedServiceProfileId: 'profile-1',
          homePath: '/tmp/connected-codex-home',
        },
      },
    });
  });
});
