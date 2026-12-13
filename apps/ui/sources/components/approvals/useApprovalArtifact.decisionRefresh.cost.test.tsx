import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useApprovalArtifact } = await import('./useApprovalArtifact');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');

const ACCOUNT_ID = 'account-1';
const HOME_IDENTITY = 'srv_home-cost';

async function addHome(): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home Cost',
        serverUrl: 'https://approval-cost.example',
        accountId: ACCOUNT_ID,
        teamsEnabled: true,
        serverIdentityId: HOME_IDENTITY,
    });
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { storage } = await import('@/sync/domains/state/storage');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: ACCOUNT_ID };
    await storage.getState().activateSettingsScope(scope, []);
    storage.getState().activateProfileScope(scope, []);
    return serverId;
}

async function createOpenApproval(serverId: string): Promise<string> {
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { captureActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const request = ApprovalRequestV2Schema.parse({
        v: 2,
        status: 'open',
        createdAtMs: 1,
        updatedAtMs: 1,
        createdBy: { surface: 'system' },
        requestedSurface: 'ui',
        executionOriginV1: {
            v: 1,
            authority: 'present_user',
            surface: 'ui',
            caller: { kind: 'host' },
            serverId: resolveServerProfileScopeIdForIdentifier(serverId),
            serverIdentityId: HOME_IDENTITY,
            accountId: ACCOUNT_ID,
            actionId: 'teams.update',
            requestId: 'req-cost-1',
        },
        actionId: 'teams.update',
        actionArgs: { v: 1, teamId: 'team-1', name: 'Renamed' },
        summary: 'Rename Team',
    });
    const context = await captureActionAccountContext(serverId, new AbortController().signal);
    try {
        return await context.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request));
    } finally {
        context.dispose();
    }
}

describe('useApprovalArtifact decision refresh cost contract', () => {
    beforeEach(async () => {
        standardCleanup();
        await harness.reset();
    });

    afterEach(() => standardCleanup());

    it.each(['exact', 'another Home', 'another Account', 'another Artifact'] as const)('uses the first-load roster seed only for an exact match (%s)', async (match) => {
        const serverId = await addHome();
        const artifactId = await createOpenApproval(serverId);
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const grantsPath = `/v1/artifacts/${artifactId}/access/grants`;
        const roster = ArtifactAccessGrantsListResponseV1Schema.parse({
            artifactId, ownerAccountId: ACCOUNT_ID, access: 'owner', grants: [],
        });
        const seedArtifactId = match === 'another Artifact' ? 'different-approval' : artifactId;
        const input = {
            artifactId,
            serverId,
            includeAccountActorRoster: true,
            initialAccessGrants: {
                scope: {
                    serverId: match === 'another Home' ? 'different-home' : resolveServerProfileScopeIdForIdentifier(serverId),
                    accountId: match === 'another Account' ? 'different-account' : ACCOUNT_ID,
                },
                accessGrants: { ...roster, artifactId: seedArtifactId, writtenByOthers: true },
            },
        };
        harness.answer(serverId, grantsPath, { body: roster });
        const hook = await renderHook(() => useApprovalArtifact(input));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().artifact?.id).toBe(artifactId);
                expect(hook.getCurrent().accessGrants).not.toBeNull();
            });
            expect(harness.requestsFor(grantsPath)).toHaveLength(match === 'exact' ? 0 : 1);
            expect(hook.getCurrent().accessGrants?.writtenByOthers === true).toBe(match === 'exact');
            if (match === 'exact') {
                await act(async () => { await hook.getCurrent().refresh(); });
                expect(harness.requestsFor(grantsPath)).toHaveLength(1);
                expect(hook.getCurrent().accessGrants).toEqual(roster);
            }
        } finally {
            await hook.unmount();
        }
    });

    it('joins an in-flight post-decision refresh instead of aborting and doubling HTTP reads, and reuses loaded access grants', async () => {
        const serverId = await addHome();
        const artifactId = await createOpenApproval(serverId);
        const artifactPath = `/v1/artifacts/${artifactId}`;
        const grantsPath = `/v1/artifacts/${artifactId}/access/grants`;

        harness.answer(serverId, grantsPath, {
            body: {
                artifactId,
                ownerAccountId: ACCOUNT_ID,
                access: 'owner',
                grants: [],
            },
        });

        const hook = await renderHook(() => useApprovalArtifact({
            artifactId,
            serverId,
            includeAccountActorRoster: true,
        }));

        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().artifact?.id).toBe(artifactId);
                expect(hook.getCurrent().accessGrants).not.toBeNull();
            });
            const artifactReadsAfterMount = harness.requestsFor(artifactPath).length;
            const grantReadsAfterMount = harness.requestsFor(grantsPath).length;
            expect(artifactReadsAfterMount).toBe(1);
            expect(grantReadsAfterMount).toBe(1);

            // Hold the post-decision artifact GET in flight so we also prove joinInFlight does not abort + restart it.
            let releasePostDecisionRead!: () => void;
            let readReachedServer!: () => void;
            const reached = new Promise<void>((resolve) => { readReachedServer = resolve; });
            const held = new Promise<void>((resolve) => { releasePostDecisionRead = resolve; });
            harness.answer(serverId, artifactPath, {
                select: async () => {
                    readReachedServer();
                    await held;
                    const response = await harness.artifacts(serverId).handle(artifactPath, { method: 'GET' });
                    if (!response) throw new Error('Expected stored approval response');
                    return { body: await response.json() };
                },
            });

            // Simulate the decision flow: useApprovalDecisionHandler emits publishHomeAccountChange
            // and useApprovalReview awaits refresh({ joinInFlight: true, reuseLoadedAccessGrants: true }) while that read is in flight.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], { changeKinds: ['artifact'] });
                await reached;
                const joined = hook.getCurrent().refresh({ joinInFlight: true, reuseLoadedAccessGrants: true });
                releasePostDecisionRead();
                await joined;
            });

            // Joining the in-flight refresh must issue exactly 1 artifact read (not 2 with an aborted duplicate)
            // and 0 extra access/grants reads since the roster is already loaded for this artifact scope.
            expect(harness.requestsFor(artifactPath).length - artifactReadsAfterMount).toBe(1);
            expect(harness.requestsFor(grantsPath).length - grantReadsAfterMount).toBe(0);

            // Explicit full refresh (e.g., reconnect/manual reload) still re-fetches access grants.
            harness.answer(serverId, artifactPath, {
                select: async () => {
                    const response = await harness.artifacts(serverId).handle(artifactPath, { method: 'GET' });
                    if (!response) throw new Error('Expected stored approval response');
                    return { body: await response.json() };
                },
            });
            await act(async () => {
                await hook.getCurrent().refresh();
            });
            expect(harness.requestsFor(grantsPath).length - grantReadsAfterMount).toBe(1);
        } finally {
            await hook.unmount();
        }
    });
});
