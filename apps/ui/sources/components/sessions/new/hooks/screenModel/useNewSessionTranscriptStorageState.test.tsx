import { describe, expect, it } from 'vitest';

import { createMachineFixture, createMachineMetadataFixture, renderHook } from '@/dev/testkit';

import { useNewSessionTranscriptStorageState } from './useNewSessionTranscriptStorageState';

const separateUsers: Parameters<typeof createMachineMetadataFixture>[0] = { platform: 'linux', agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } };
const asTheOwner = { platform: 'linux', agentIsolation: { enabled: false } };

describe('useNewSessionTranscriptStorageState', () => {
    it.each([
        ['a shared computer where Agents run as a separate user', { isShared: true, metadata: separateUsers }, 'separateUser', 'persisted'],
        ['a shared computer where Agents run as its owner', { isShared: true, metadata: asTheOwner }, null, 'direct'],
        ['your own computer with separate users', { isShared: false, metadata: separateUsers }, null, 'direct'],
    ] as const)('offers Direct by who can read the conversation: %s', async (_case, machine, directUnavailable, transcriptStorage) => {
        const hook = await renderHook(() => useNewSessionTranscriptStorageState({
            hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: null,
            profileMap: new Map(), selectedProfileId: null,
            newSessionDefaultPersistenceModeV1: 'direct', newSessionDefaultPersistenceModeByTargetKeyV1: {},
            resolvedBackendTargets: [], agentType: 'claude', selectedMachineId: 'machine-1', computerStays: true,
            machine: createMachineFixture({ ...machine, metadata: createMachineMetadataFixture(machine.metadata) }),
            backendTarget: { kind: 'backend', backendId: 'claude' }, externalSessionsFeatureEnabled: true,
        }));
        expect(hook.getCurrent()).toMatchObject({ directUnavailable, transcriptStorage, requestedTranscriptStorage: 'direct' });
    });
});
