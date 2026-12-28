import { GuestCliIdentityV1Schema } from '@happier-dev/protocol/features/payload/capabilities/guestCliIdentityV1';
import { MACHINE_DAEMON_PUBLIC_RELEASE_CHANNEL_LABELS } from '@happier-dev/protocol/machines/ownership/daemonOwnership';
import { listPublicReleaseRingLabels, PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';
import { describe, expect, it } from 'vitest';

import { parseRelayRuntimeTaskParams } from './relayRuntimeKinds.js';

describe('parseRelayRuntimeTaskParams', () => {
  it('normalizes channel publicdev to dev (systemTasks channels are labels)', () => {
    const parsed = parseRelayRuntimeTaskParams({
      target: { kind: 'local' },
      channel: 'publicdev',
    });

    expect(parsed.channel).toBe('dev');
  });

  it.each(['stable', 'dev', 'alpha'] as const)('preserves %s for the Home installer', channel => {
    expect(parseRelayRuntimeTaskParams({ target: { kind: 'local' }, channel }).channel).toBe(channel);
  });

  it('lets Homes and computers name every published channel', () => {
    expect(MACHINE_DAEMON_PUBLIC_RELEASE_CHANNEL_LABELS).toEqual(listPublicReleaseRingLabels());
    for (const channel of PUBLIC_RELEASE_RING_IDS) {
      expect(GuestCliIdentityV1Schema.safeParse({ source: 'public-release', line: '0.3', channel }).success).toBe(true);
    }
  });

  it('rejects Personal Home purpose over SSH instead of silently installing a generic relay', () => {
    expect(() => parseRelayRuntimeTaskParams({
      target: {
        kind: 'ssh',
        ssh: { target: 'home.example.test', auth: 'agent' },
      },
      purpose: {
        kind: 'personal-home',
        canonicalServerUrl: 'http://127.0.0.1:43123',
      },
    })).toThrow(/Personal Home.*SSH/u);
  });
});
