import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { MemoryDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { buildWidgetDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import {
    buildWidgetSurfaceArtifactHeaderV1,
    buildWidgetSurfaceArtifactIdV1,
    WidgetDefinitionV1Schema,
    type WidgetAreaLayoutV1,
    type WidgetDefinitionRefV1,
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
import { renderScreen } from '@/dev/testkit/render/renderScreen';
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
const { useWidgetDefinitionOthersCanWrite } = await import('@/components/widgets/surface/useWidgetDefinitionOthersCanWrite');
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
        header: { ...header, title },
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
            header: { v: 1, kind: 'prompt_doc.v2', title: 'Audience Doc' },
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

    it('defers a covered widget roster read and shows the updated grant on reveal', async () => {
        const serverId = await setupHome('Widget Home', 'https://widget-grant-cover.example');
        const definition = WidgetDefinitionV1Schema.parse({
            v: 1, id: 'widget-grant-cover', name: 'Shared widget',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
            inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
            provenance: { source: { kind: 'authored' } },
            body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<main>Shared widget</main>'),
                requestedCapabilities: { network: 'open', hostMethods: ['context'], actions: [] } },
        });
        const artifactId = definition.id;
        const reference: WidgetDefinitionRefV1 = { kind: 'artifact', artifactId };
        const header = buildWidgetDefinitionArtifactHeaderV1(definition);
        storePlainArtifact(serverId, artifactId, definition.name, header, definition);
        storage.getState().updateArtifact({
            id: artifactId, title: definition.name, header: { ...header, title: definition.name }, rawHeader: header,
            body: JSON.stringify(definition), isDecrypted: true, ownerAccountId: ACCOUNT_ID, access: 'owner',
            publicAudience: 'none', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 2,
        });

        const grantsPath = `/v1/artifacts/${artifactId}/access/grants`;
        function answerRoster(accessLevel: 'edit' | 'view') {
            harness.answer(serverId, `GET ${grantsPath}`, {
                body: ArtifactAccessGrantsListResponseV1Schema.parse({
                    artifactId, ownerAccountId: ACCOUNT_ID, access: 'owner', writtenByOthers: false,
                    grants: [{ principal: { kind: 'team', teamId: 'studio' }, accessLevel,
                        createdByAccountId: ACCOUNT_ID, createdAt: 1, display: { name: 'Studio' } }],
                }),
            });
        }
        answerRoster('edit');
        let othersCanWrite: boolean | undefined;
        function Widget() {
            othersCanWrite = useWidgetDefinitionOthersCanWrite(reference, definition);
            return null;
        }
        const scene = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            <Widget />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(scene(true));
        try {
            await waitForHomeGovernance(() => {
                expect(othersCanWrite).toBe(true);
                expect(harness.requestsFor(grantsPath)).toHaveLength(1);
            });
            await screen.update(scene(false));
            await act(async () => {
                answerRoster('view');
                publishHomeAccountChange(serverId, [artifactId], { feedPageConsumed: true, changeKinds: ['artifact'] });
            });
            await flushHookEffects();
            expect(harness.requestsFor(grantsPath), 'reads while the widget is covered').toHaveLength(1);
            await screen.update(scene(true));
            await waitForHomeGovernance(() => {
                expect(othersCanWrite).toBe(false);
                expect(harness.requestsFor(grantsPath)).toHaveLength(2);
            });
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { change: 'grant', initiallyHasEditor: false, writtenByOthers: false, expected: true },
        { change: 'revoke', initiallyHasEditor: true, writtenByOthers: false, expected: false },
        { change: 'revoke after an editor wrote', initiallyHasEditor: true, writtenByOthers: true, expected: true },
        { change: 'a revoke while the grant read is pending', initiallyHasEditor: false, writtenByOthers: false, expected: false, superseded: true },
    ])('updates both open widget copies after $change without re-entering loading', async ({ initiallyHasEditor, writtenByOthers, expected, superseded }) => {
        const serverId = await setupHome('Widget Home', 'https://widget-grant-wake.example');
        const definition = WidgetDefinitionV1Schema.parse({
            v: 1, id: 'widget-grant-wake', name: 'Shared widget',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
            inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
            provenance: { source: { kind: 'authored' } },
            body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<main>Shared widget</main>'),
                requestedCapabilities: { network: 'open', hostMethods: ['context'], actions: [] } },
        });
        const artifactId = definition.id;
        const header = buildWidgetDefinitionArtifactHeaderV1(definition);
        const reference: WidgetDefinitionRefV1 = { kind: 'artifact', artifactId };
        storePlainArtifact(serverId, artifactId, definition.name, header, definition);
        // Model the already-open definition published by useArtifactBody.
        storage.getState().updateArtifact({
            id: artifactId, title: definition.name, header: { ...header, title: definition.name }, rawHeader: header, body: JSON.stringify(definition),
            isDecrypted: true, ownerAccountId: ACCOUNT_ID, access: 'owner', publicAudience: 'none', storageMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
        });

        const grantsPath = `/v1/artifacts/${artifactId}/access/grants`;
        const roster = (hasEditor: boolean) => ArtifactAccessGrantsListResponseV1Schema.parse({
            artifactId, ownerAccountId: ACCOUNT_ID, access: 'owner', writtenByOthers,
            grants: hasEditor ? [{ principal: { kind: 'team', teamId: 'studio' }, accessLevel: 'edit',
                createdByAccountId: ACCOUNT_ID, createdAt: 1, display: { name: 'Studio' } }] : [],
        });
        harness.answer(serverId, `GET ${grantsPath}`, { body: roster(initiallyHasEditor) });
        const observed: [Array<boolean | undefined>, Array<boolean | undefined>] = [[], []];
        function WidgetCopy({ index }: { index: 0 | 1 }) {
            observed[index].push(useWidgetDefinitionOthersCanWrite(reference, definition));
            return null;
        }
        const screen = await renderScreen(<><WidgetCopy index={0} /><WidgetCopy index={1} /></>);
        const current = () => observed.map(values => values.at(-1));
        let releaseRoster!: () => void;
        const heldRoster = new Promise<void>(resolve => { releaseRoster = resolve; });
        try {
            const initial = [initiallyHasEditor, initiallyHasEditor];
            await waitForHomeGovernance(() => expect(current()).toEqual(initial));
            const settledAt = observed.map(values => values.length);
            expect(harness.requestsFor(grantsPath)).toHaveLength(1);
            await act(async () => {
                publishHomeAccountChange(serverId, ['unrelated-artifact'], { feedPageConsumed: true, changeKinds: ['artifact'] });
            });
            await flushHookEffects();
            expect(harness.requestsFor(grantsPath)).toHaveLength(1);

            await act(async () => {
                harness.answer(serverId, `GET ${grantsPath}`, { select: async () => {
                    await heldRoster;
                    return { body: roster(!initiallyHasEditor) };
                } });
                publishHomeAccountChange(serverId, [artifactId], { feedPageConsumed: true, changeKinds: ['artifact'] });
            });
            await waitForHomeGovernance(() => expect(harness.requestsFor(grantsPath), 'reads after the matching wake').toHaveLength(2));
            expect(current()).toEqual(initial);
            if (superseded) {
                await act(async () => {
                    harness.answer(serverId, `GET ${grantsPath}`, { body: roster(false) });
                    publishHomeAccountChange(serverId, [artifactId], { feedPageConsumed: true, changeKinds: ['artifact'] });
                });
                await waitForHomeGovernance(() => expect(harness.requestsFor(grantsPath), 'reads after the newer wake').toHaveLength(3));
            }
            await act(async () => { releaseRoster(); });
            await flushHookEffects();
            await waitForHomeGovernance(() => expect(current()).toEqual([expected, expected]));
            expect(harness.requestsFor(grantsPath)).toHaveLength(superseded ? 3 : 2);
            const updates = observed.flatMap((values, index) => values.slice(settledAt[index]));
            expect(updates).not.toContain(undefined);
            if (superseded) expect(updates).not.toContain(true);
        } finally {
            releaseRoster();
            await screen.unmount();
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
