import { afterEach, describe, expect, it } from 'vitest';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { captureVoiceAttemptRecoveryTarget } from './voiceAttemptRecoveryTarget';

const initial = storage.getState();
afterEach(() => storage.setState(initial, true));

describe('the computer a call names', () => {
  it('is the person’s own Voice computer in a Session a colleague shared', () => {
    const serverId = getActiveServerSnapshot().serverId || 'home';
    const own = createAnsweredMachineFixture({ id: 'own-machine' });
    storage.setState({
      profileScope: { serverId, accountId: 'me' },
      machines: { [own.id]: own },
      settings: { ...initial.settings, voice: { ...initial.settings.voice, executionMachine: { mode: 'fixed', machineId: own.id, autoMachineId: null } } },
      sessions: { shared: createSessionFixture({ id: 'shared', serverId, accessLevel: 'edit', canApprovePermissions: false,
        metadataLayoutVersion: 1, metadata: {}, ownerMetadataView: null }) },
    });
    expect(captureVoiceAttemptRecoveryTarget(null, { serverId, sessionId: 'shared' })).toMatchObject({ serverId, machineId: 'own-machine' });
  });
});
