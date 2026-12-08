import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { MemoryDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import {
    buildWidgetSurfaceArtifactHeaderV1,
    buildWidgetSurfaceArtifactIdV1,
    type WidgetAreaLayoutV1,
    type WidgetSurfaceRefV1,
} from '@happier-dev/protocol/widgets';

import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('@/sync/ops/actions/defaultActionExecutor');
const { storage } = await import('@/sync/domains/state/storage');
const { resolveServerProfileScopeIdForIdentifier, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const {
    publishAppliedActiveServerRuntimeAvailability,
    publishAppliedActiveServerSnapshot,
} = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { useMemoryDocument } = await import('@/components/memory/useMemoryDocument');
const { useArtifactAudience } = await import('@/components/artifacts/useArtifactAudience');
const { useProjectDashboardDocument } = await import('@/components/widgets/area/useProjectDashboardDocument');

const ACCOUNT_ID = 'artifact-dedup-owner';

async function setupHome(name: string, serverUrl: string): Promise<string> {
    const serverId = await harness.addHome({
        name,
        serverUrl,
        accountId: ACCOUNT_ID,
        currentAccount: true,
        accountEncryptionMode: 'plain',
    });
    await setActiveServerId(serverId, { scope: 'device' });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: ACCOUNT_ID };
    await storage.getState().activateSettingsScope(scope, []);
    storage.getState().activateProfileScope(scope, []);
    storage.setState({ isDataReady: true });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    publishAppliedActiveServerRuntimeAvailability(true);
    return serverId;
}

function storePlainArtifact(serverId: string, id: string, title: string, header: Record<string, unknown>, body: unknown): void {
    const row = createPlainArtifactHttpFixture({
        id,
        title,
        isDecrypted: true,
        header,
        body: JSON.stringify(body),
        ownerAccountId: ACCOUNT_ID,
        access: 'owner',
        storageMode: 'plain',
        headerVersion: 1,
        bodyVersion: 1,
        seq: 1,
        createdAt: 1,
        updatedAt: 2,
    }, ACCOUNT_ID);
    harness.artifacts(serverId).replaceStoredRow(row);
}

describe('focused-Home artifact wake deduplication across direct artifact hooks', () => {
    beforeEach(async () => {
        standardCleanup();
        await harness.reset();
    });

    afterEach(() => standardCleanup());

    it('useMemoryDocument fetches once (not 2x) on focused-Home socket+feed edit and still refreshes on secondary socket', async () => {
        const serverId = await setupHome('Memory Home', 'https://memory-dedup.example');
        const artifactId = 'mem-doc-1';
        storePlainArtifact(
            serverId,
            artifactId,
            'Project Memory',
            { v: 1, kind: 'memory_doc.v1', title: 'Project Memory' },
            MemoryDocBodyV1Schema.parse({ v: 1, index: [], topics: [] }),
        );

        const ref = { kind: 'doc' as const, artifactId, serverId };
        const hook = await renderHook(() => useMemoryDocument({ ref, serverId }));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().status).toBe('ready');
                expect(hook.getCurrent().view?.title).toBe('Project Memory');
            });
            const artifactPath = `/v1/artifacts/${artifactId}`;
            const baseline = harness.requestsFor(artifactPath).length;

            // Focused Home emits socket push (changesCatchUp: true) BEFORE classified feed page.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    source: 'socket',
                    changesCatchUp: true,
                    changeKinds: ['artifact'],
                });
            });
            await flushHookEffects();
            expect(harness.requestsFor(artifactPath)).toHaveLength(baseline);

            // Classified feed page triggers the single authoritative refresh.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    feedPageConsumed: true,
                    changeKinds: ['artifact'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(artifactPath)).toHaveLength(baseline + 1);
            });

            // Secondary Home socket push (without changesCatchUp) still refreshes immediately.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    source: 'socket',
                    changeKinds: ['artifact'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(artifactPath)).toHaveLength(baseline + 2);
            });
        } finally {
            await hook.unmount();
        }
    });

    it('useArtifactAudience reads grants once (not 2x) on focused-Home socket+feed edit and still refreshes on secondary socket', async () => {
        const serverId = await setupHome('Audience Home', 'https://audience-dedup.example');
        const artifactId = 'aud-doc-1';
        storePlainArtifact(
            serverId,
            artifactId,
            'Audience Doc',
            { v: 1, kind: 'prompt_doc.v2', title: 'Audience Doc' },
            { v: 1, markdown: 'hello' },
        );
        const grantsPath = `/v1/artifacts/${artifactId}/access/grants`;

        const resource = {
            artifactId,
            access: 'owner' as const,
            ownerAccountId: ACCOUNT_ID,
            publicAudience: 'none' as const,
        };
        const hook = await renderHook(() => useArtifactAudience(resource, serverId));
        try {
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(grantsPath)).toHaveLength(1);
                expect(hook.getCurrent()).not.toBeNull();
            });

            // Focused Home pre-feed socket push must NOT re-read grants.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    source: 'socket',
                    changesCatchUp: true,
                    changeKinds: ['artifact'],
                });
            });
            await flushHookEffects();
            expect(harness.requestsFor(grantsPath)).toHaveLength(1);

            // Classified feed page performs the single refresh.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    feedPageConsumed: true,
                    changeKinds: ['artifact'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(grantsPath)).toHaveLength(2);
            });

            // Secondary Home socket push (no changesCatchUp) still refreshes.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    source: 'socket',
                    changeKinds: ['artifact'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(grantsPath)).toHaveLength(3);
            });
        } finally {
            await hook.unmount();
        }
    });

    it('useProjectDashboardDocument reads once (not 2x) on focused-Home socket+feed edit and still refreshes on secondary socket', async () => {
        const serverId = await setupHome('Dashboard Home', 'https://dashboard-dedup.example');
        const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId);
        const surface: WidgetSurfaceRefV1 = {
            serverId: scopeServerId,
            accountId: ACCOUNT_ID,
            owner: { kind: 'project', projectId: 'proj-1', layoutId: 'overview' },
        };
        const artifactId = buildWidgetSurfaceArtifactIdV1(surface);
        const layout: WidgetAreaLayoutV1 = {
            v: 1,
            name: 'Overview',
            surface,
            items: [],
        };
        storePlainArtifact(
            serverId,
            artifactId,
            'Overview',
            buildWidgetSurfaceArtifactHeaderV1(layout),
            layout,
        );

        const reference = { artifactId, serverId };
        const hook = await renderHook(() => useProjectDashboardDocument(reference, serverId));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().loaded).toBe(true);
                expect(hook.getCurrent().document?.name).toBe('Overview');
            });
            const artifactPath = `/v1/artifacts/${artifactId}`;
            const baseline = harness.requestsFor(artifactPath).length;

            // Focused Home pre-feed socket push must NOT trigger a duplicate fetch.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    source: 'socket',
                    changesCatchUp: true,
                    changeKinds: ['artifact'],
                });
            });
            await flushHookEffects();
            expect(harness.requestsFor(artifactPath)).toHaveLength(baseline);

            // Classified feed page performs the single refresh.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    feedPageConsumed: true,
                    changeKinds: ['artifact'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(artifactPath)).toHaveLength(baseline + 1);
            });

            // Secondary Home socket push (no changesCatchUp) still refreshes.
            await act(async () => {
                publishHomeAccountChange(serverId, [artifactId], {
                    source: 'socket',
                    changeKinds: ['artifact'],
                });
            });
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(artifactPath)).toHaveLength(baseline + 2);
            });
        } finally {
            await hook.unmount();
        }
    });
});
