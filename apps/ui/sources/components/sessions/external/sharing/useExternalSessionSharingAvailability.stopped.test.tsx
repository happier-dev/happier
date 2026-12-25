import {
    EXTERNAL_SESSION_OPERATION_TIMELINES_V1,
    ExternalSessionOperationProgressV1Schema,
    projectExternalSessionOperationSharedPresentationV1,
} from '@happier-dev/protocol/sessions/external/operationV1';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';

// The Home and the computer's answers are the boundary; everything the share dialog makes of them is real.
const computer = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('@/sync/ops/machineExternalSessions', async (importOriginal) => ({
    ...await importOriginal<object>(),
    machineExternalSessionOperationStatus: computer.status,
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { useExternalSessionSharingAvailability } = await import('./useExternalSessionSharingAvailability');
const serverId = 'srv_sharing_stopped';

beforeEach(async () => {
    await home.reset();
    await home.addHome({ name: 'Home', serverUrl: 'https://sharing-stopped.example.test',
        serverIdentityId: serverId, accountId: 'account-a' });
});
afterEach(async () => { await standardCleanup(); await home.reset(); });

it('gives the reason of a stopped import and its way on, as the Session page does', async () => {
    const progress = ExternalSessionOperationProgressV1Schema.parse({
        v: 1, operationId: 'import-1', revision: 3,
        request: { plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null },
        status: 'awaiting_user_resume', phase: 'staging',
        timeline: EXTERNAL_SESSION_OPERATION_TIMELINES_V1.materialize,
        updatedAtMs: 1_700_000_000_000,
        priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
        checkpoint: { sourcePagesRead: 2, stagedItemCount: 250, importedItemCount: 0,
            requiredItemFailures: { total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false } },
        fence: { kind: 'none' }, retryTargetPhase: 'staging',
        error: { code: 'source_changed', retryable: true, occurredAtMs: 1_700_000_000_000 },
    });
    computer.status.mockResolvedValue({ ok: true, progress });
    storage.getState().applyMachines([createAnsweredMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now() })], true, { sourceServerId: serverId });
    storage.getState().markMachineListSettled(serverId);
    const base = createSessionFixture();
    const session = createSessionFixture({
        currentStorageState: 'machine_only',
        metadata: {
            ...base.metadata!,
            externalSessionV1: { v: 1, agentId: 'codex', machineId: 'machine-1',
                remoteSessionId: 'vendor-session-1', source: { kind: 'codexHome', home: 'user' } },
            externalSessionOperationPresentationV1: projectExternalSessionOperationSharedPresentationV1(progress),
        },
    });
    const hook = await renderHook(() => useExternalSessionSharingAvailability({
        serverId, sessionId: session.id, session, accountScopeKey: 'home:owner',
    }));
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({
            stoppedReason: t('externalSessions.operationErrorSourceChanged'),
            resumeTitle: t('externalSessions.operationActionResume'),
            canResumePartialImport: true, canStartMaterialization: false,
        }));
    } finally {
        await hook.unmount();
    }
});
