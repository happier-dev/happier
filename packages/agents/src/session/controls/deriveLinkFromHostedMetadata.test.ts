import { describe, expect, it } from 'vitest';

import { deriveLinkFromHostedMetadata } from '../../index.js';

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

  it('does not guess a source for an opaque current descriptor or repair an invalid explicit link', () => {
    const metadata = { machineId: 'machine', claudeSessionId: 'native-id' };
    expect(deriveLinkFromHostedMetadata({ ...metadata, runtimeDescriptorV1: {} })).toBeNull();
    expect(deriveLinkFromHostedMetadata({ ...metadata, externalSessionV1: {} })).toBeNull();
  });
});
