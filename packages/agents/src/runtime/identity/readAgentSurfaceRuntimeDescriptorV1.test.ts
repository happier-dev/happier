import { describe, expect, it } from 'vitest';

import {
  readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata,
  readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata,
} from './readAgentSurfaceRuntimeDescriptorV1.js';

describe('readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata', () => {
  it('re-envelopes the declared predecessor OpenCode fields through the generated reader', () => {
    expect(readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata({
      flavor: 'opencode',
      opencodeBackendMode: 'server',
      opencodeSessionId: ' opencode-legacy-1 ',
      opencodeServerBaseUrl: 'http://127.0.0.1:49196/path?ignored=true',
      opencodeServerBaseUrlExplicit: true,
    })).toEqual({
      v: 1,
      agentId: 'opencode',
      agent: {
        backendMode: 'server',
        providerSessionId: ' opencode-legacy-1 ',
        serverBaseUrl: 'http://127.0.0.1:49196/path',
        serverBaseUrlExplicit: true,
      },
    });
  });

  it('uses the existing canonical runtime descriptor unchanged before consulting legacy fields', () => {
    const runtimeDescriptorV1 = {
      v: 1 as const,
      agentId: 'opencode',
      agent: {
        backendMode: 'acp',
        providerSessionId: 'canonical-session',
      },
    };

    expect(readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata({
      flavor: 'opencode',
      runtimeDescriptorV1,
      opencodeBackendMode: 'server',
      opencodeSessionId: 'legacy-session',
    })).toEqual(runtimeDescriptorV1);
  });

  it('does not run a canonical descriptor through the bundled legacy reader', () => {
    const runtimeDescriptorV1 = {
      v: 1 as const,
      agentId: 'codex',
      agent: {
        backendMode: 'future-codex-mode',
        providerSessionId: 'canonical-session',
        externallyAuthoredField: 'preserve-me',
      },
    };

    expect(readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata({
      runtimeDescriptorV1,
      codexBackendMode: 'appServer',
      codexSessionId: 'legacy-session',
    })).toEqual(runtimeDescriptorV1);
  });
});

describe('readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata', () => {
  it('passes Pi its resume descriptor without its host-owned external transcript source', () => {
    const descriptor = { v: 1, agentId: 'pi', agent: { resumeStrategy: 'sessionFileAbsolutePreferred',
      providerSessionId: 'pi-native', sessionFile: '/isolated/sessions/pi-native.jsonl' } } as const;
    const metadata = { runtimeDescriptorV1: { ...descriptor, nativeExternalTranscriptSource: {
      machineId: 'retained-owner', remoteSessionId: 'pi-native', source: { kind: 'piAgentDir', sessionFile: descriptor.agent.sessionFile },
    } } };
    expect(readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata(metadata)).toEqual(descriptor);
    expect(readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata('pi', metadata)).toEqual(descriptor);
  });

  it('accepts the bundled qualified alias and refuses a different publisher with the same local id', () => {
    const runtimeDescriptorV1 = { v: 1, agentId: 'happier.agent.cursor/cursor', agent: { backendMode: 'cloud' } };

    expect(readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata('cursor', { runtimeDescriptorV1 }))
      .toEqual({ ...runtimeDescriptorV1, agentId: 'cursor' });
    expect(readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata('another.publisher/cursor', { runtimeDescriptorV1 }))
      .toBeNull();
  });

  it('reads predecessor OpenCode metadata for either bundled routing spelling', () => {
    const metadata = { flavor: 'opencode', opencodeBackendMode: 'server', opencodeSessionId: 'retained' };
    const read = readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata;

    expect(read('happier.agent.opencode/opencode', metadata)).toMatchObject({
      agentId: 'opencode',
      agent: { backendMode: 'server', providerSessionId: 'retained' },
    });
    expect(read('another.publisher/opencode', metadata)).toBeNull();
  });
});
