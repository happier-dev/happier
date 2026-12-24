import { describe, expect, it } from 'vitest';

import { createSessionStateFieldMetadataUpdater } from './publishField.js';
import {
  readRuntimeDescriptorSessionState,
  writeRuntimeDescriptorSessionState,
} from './runtimeDescriptor.js';
import { writeProviderSessionIdSessionState } from './providerSessionId.js';

describe('runtimeDescriptor session-state binding', () => {
  it('keeps the recorded native source across a same-Session descriptor update and drops it on native identity change', () => {
    const descriptor = { v: 1, agentId: 'claude', agent: { backendMode: 'agentSdk' } } as const;
    const metadata = writeProviderSessionIdSessionState(
      { machineId: 'owning-machine', runtimeDescriptorV1: descriptor, claudeSessionId: 'original' },
      {
        metadataKey: 'claudeSessionId', value: 'original',
        nativeExternalTranscriptSource: { kind: 'claudeConfig', configDir: '/isolated/.claude', projectId: '-repo' },
      },
    );
    const refreshed = writeRuntimeDescriptorSessionState(metadata, {
      ...descriptor, agent: { ...descriptor.agent, codeModeActive: true },
    });
    expect(readRuntimeDescriptorSessionState(refreshed).value).toMatchObject({
      agent: { codeModeActive: true },
      nativeExternalTranscriptSource: { machineId: 'owning-machine', remoteSessionId: 'original',
        source: { configDir: '/isolated/.claude', projectId: '-repo' } },
    });
    const restarted = writeProviderSessionIdSessionState(refreshed, { metadataKey: 'claudeSessionId', value: 'replacement' });
    expect(readRuntimeDescriptorSessionState(restarted).value?.nativeExternalTranscriptSource).toBeUndefined();
  });

  it.each(['externalSessionV1', 'directSessionV1'] as const)('lets go of a stored %s only when the conversation it names is no longer this runner\'s', (key) => {
    const source = { kind: 'claudeConfig', configDir: '/isolated/.claude', projectId: '-repo' } as const;
    const link = { v: 1, [key === 'externalSessionV1' ? 'agentId' : 'providerId']: 'claude', machineId: 'machine', source, linkedAtMs: 1 };
    const write = (metadata: Record<string, unknown>, value: string) => writeProviderSessionIdSessionState(
      metadata, { metadataKey: 'claudeSessionId', value, nativeExternalTranscriptSource: source });
    const running = write({ machineId: 'machine', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }, 'before-clear');

    const opened = { ...running, [key]: { ...link, remoteSessionId: 'before-clear' } };
    expect(write(opened, 'before-clear')).toHaveProperty(key);
    expect(write(opened, 'after-clear')).not.toHaveProperty(key);
    // A link to another conversation is not this runner's to remove.
    expect(write({ ...running, [key]: { ...link, remoteSessionId: 'other' } }, 'after-clear')).toHaveProperty(key);
  });

  it('reads canonical runtimeDescriptorV1 before the legacy agentRuntimeDescriptorV1 fallback', () => {
    expect(readRuntimeDescriptorSessionState({
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'canonical-thread',
        },
      },
      agentRuntimeDescriptorV1: {
        v: 1,
        agentId: 'opencode',
        provider: {
          backendMode: 'server',
          providerSessionId: 'legacy-session',
        },
      },
    })).toEqual({
      value: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'canonical-thread',
        },
      },
      updatedAt: null,
    });
  });

  it('falls back to legacy agentRuntimeDescriptorV1 reads but replaces it on canonical writes', () => {
    const legacyDescriptor = {
      v: 1,
      agentId: 'pi',
      provider: {
        resumeStrategy: 'sessionFileBySessionId',
        providerSessionId: 'pi-session',
      },
    } as const;

    expect(readRuntimeDescriptorSessionState({
      agentRuntimeDescriptorV1: legacyDescriptor,
    })).toEqual({
      value: {
        v: 1,
        agentId: 'pi',
        agent: {
          resumeStrategy: 'sessionFileBySessionId',
          providerSessionId: 'pi-session',
        },
      },
      updatedAt: null,
    });

    expect(writeRuntimeDescriptorSessionState({
      path: '/tmp/project',
      agentRuntimeDescriptorV1: legacyDescriptor,
    }, {
      v: 1,
      agentId: 'opencode',
      agent: {
        backendMode: 'server',
        providerSessionId: 'oc-session',
      },
    })).toEqual({
      path: '/tmp/project',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'opencode',
        agent: {
          backendMode: 'server',
          providerSessionId: 'oc-session',
        },
      },
    });
  });

  it('clears canonical and legacy descriptor metadata through the binding', () => {
    expect(writeRuntimeDescriptorSessionState({
      path: '/tmp/project',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: { backendMode: 'appServer' },
      },
      agentRuntimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: { backendMode: 'acp' },
      },
    }, null)).toEqual({
      path: '/tmp/project',
    });
  });

  it('clears a descriptor through the generic session-state metadata updater', () => {
    const updater = createSessionStateFieldMetadataUpdater('identity.runtimeDescriptor', null);

    expect(updater({
      path: '/tmp/project',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: { backendMode: 'appServer' },
      },
      agentRuntimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: { backendMode: 'acp' },
      },
    })).toEqual({
      path: '/tmp/project',
    });
  });
});
