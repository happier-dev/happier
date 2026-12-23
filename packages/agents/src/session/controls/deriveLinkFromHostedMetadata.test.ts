import { describe, expect, it } from 'vitest';
import { EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';

import { deriveLinkFromHostedMetadata, resolveNativeResumeFileHintFromSessionMetadata } from '../../index.js';

describe('deriveLinkFromHostedMetadata', () => {
  it('recovers the released native transcript address without altering the native id', () => {
    expect(deriveLinkFromHostedMetadata({
      machineId: 'machine',
      claudeSessionId: ' native-id ',
    })).toEqual({
      v: 1, agentId: 'claude', machineId: 'machine', remoteSessionId: ' native-id ',
      source: { kind: 'claudeConfig' },
    });
    expect(deriveLinkFromHostedMetadata({
      machineId: 'machine', opencodeSessionId: 'open-id', path: '/repo',
    })).toMatchObject({ source: { kind: 'opencodeServer', directory: '/repo' } });
  });

  it('reopens the exact native address of a stored conversion Link', () => {
    const externalSessionV1 = {
      v: 1, agentId: 'claude', machineId: 'machine', remoteSessionId: 'native-id', linkedAtMs: 42,
      source: { kind: 'claudeConfig', configDir: '/native/config', projectId: 'checkout' },
    };
    const metadata = { flavor: 'claude', machineId: 'machine', claudeSessionId: 'native-id', externalSessionV1 };
    const options = { requireExactSource: true };
    const forkV1 = {
      v: 1, parentSessionId: 'source', parentCutoffSeqInclusive: 0, createdAtMs: 42,
      strategy: EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY,
    };
    expect(deriveLinkFromHostedMetadata({ ...metadata, forkV1 }, options),
      'a converted Link must retain its exact native address').toEqual(externalSessionV1);
    expect(deriveLinkFromHostedMetadata(metadata, options)).toBeNull();
    expect(deriveLinkFromHostedMetadata({ ...metadata, forkV1, claudeSessionId: 'another-id' }, options)).toBeNull();
  });

  it('does not guess a source for an opaque current descriptor or repair an invalid explicit link', () => {
    const metadata = { machineId: 'machine', claudeSessionId: 'native-id' };
    expect(deriveLinkFromHostedMetadata({ ...metadata, runtimeDescriptorV1: {} })).toBeNull();
    expect(deriveLinkFromHostedMetadata({ ...metadata, externalSessionV1: {} })).toBeNull();
  });
});

describe('resolveNativeResumeFileHintFromSessionMetadata', () => {
  const recorded = (agentId: string, idField: string, source: Record<string, unknown>) => ({
    machineId: 'machine', [idField]: 'native-id',
    runtimeDescriptorV1: { v: 1, agentId, agent: {},
      nativeExternalTranscriptSource: { machineId: 'machine', remoteSessionId: 'native-id', source } },
  });
  const codex = recorded('codex', 'codexSessionId', { kind: 'codexHome', home: 'user', homePath: '/home/u/.codex', rolloutPath: '/home/u/.codex/sessions/r.jsonl' });

  it('reads the exact file each Agent recorded for this conversation', () => {
    expect(resolveNativeResumeFileHintFromSessionMetadata('codex', codex)).toBe('/home/u/.codex/sessions/r.jsonl');
    expect(resolveNativeResumeFileHintFromSessionMetadata('pi', recorded('pi', 'piSessionId',
      { kind: 'piAgentDir', agentDir: '/home/u/.pi', sessionFile: '/home/u/.pi/sessions/s.jsonl' }))).toBe('/home/u/.pi/sessions/s.jsonl');
    expect(resolveNativeResumeFileHintFromSessionMetadata('claude', { claudeSessionId: 'c', claudeTranscriptPath: '/c.jsonl' })).toBe('/c.jsonl');
  });

  it('offers no file recorded for another conversation, Machine or Agent', () => {
    expect(resolveNativeResumeFileHintFromSessionMetadata('codex', { ...codex, codexSessionId: 'newer-id' })).toBeNull();
    expect(resolveNativeResumeFileHintFromSessionMetadata('codex', { ...codex, machineId: 'other-machine' })).toBeNull();
    expect(resolveNativeResumeFileHintFromSessionMetadata('pi', codex)).toBeNull();
  });
});
