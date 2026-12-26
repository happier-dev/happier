import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionActorV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, AccountApiTokensListActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAutomationRunFixture, createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { createAutomationDefinitionFromDetail } from '@/sync/domains/automations/automationDefinitionProjection';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
// The same executor entry that dispatches the scoped Workflow list in the loaded renderer.
await import('@/sync/ops/actions/defaultActionExecutor');
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { useDeploymentActorPresentations } = await import('./useDeploymentActorPresentations');
const { workflowRunRowFromAutomationRun, workflowRunRowFromSummary, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
let previous = storage.getState();

beforeEach(async () => {
    previous = storage.getState();
    await homes.reset();
});
afterEach(async () => {
    await standardCleanup();
    await homes.reset();
    storage.setState(previous);
});

function useActors(scope: ServerAccountScope, actors: readonly (ActionActorV1 | null | undefined)[], active = true) {
    const bindings = useServerCredentialAccountScopeBindings([scope.serverId]);
    return useDeploymentActorPresentations({ scope, actors, active,
        accountLifetime: bindings.get(scope.serverId) ?? null });
}

async function createHome() {
    const serverId = await homes.addHome({ name: 'Deployment actors', serverUrl: 'https://deployment-actors.test', accountId: 'viewer',
        currentAccount: true, accountEncryptionMode: 'plain' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
    const scope = { serverId, accountId: 'viewer' };
    storage.setState({ profileScope: scope, users: {}, workflowRunsById: {}, sessionListRowsByServerId: {} });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    return scope;
}

describe('deployment actor display through the existing scoped owners', () => {
    it('names explicit people through one batched profile read and preserves unknown history', async () => {
        const scope = await createHome();
        const avatarUrl = 'https://deployment-actors.test/ana.png';
        homes.answer(scope.serverId, '/v1/user/profiles', { body: { users: [
            { id: 'ana', name: 'Ana', firstName: '', lastName: null, username: '',
                avatar: { path: '/ana.png', url: avatarUrl }, bio: null, status: 'none', publicKey: null },
        ] } });
        const actors: readonly (ActionActorV1 | null | undefined)[] = [
            { actorKind: 'person', accountId: 'ana' }, { actorKind: 'person', accountId: 'withheld' },
            null, undefined, { actorKind: 'person', accountId: 'ana' },
        ];
        const hook = await renderHook(() => useActors(scope, actors));
        await vi.waitFor(() => expect(hook.getCurrent()[0]).toMatchObject({
            actorKind: 'person', displayName: 'Ana', avatar: { imageUrl: avatarUrl }, onBehalfOf: null,
        }));
        expect(hook.getCurrent()[1]?.displayName).toBe(t('message.accountActorFormerMember'));
        expect(hook.getCurrent().slice(2, 4)).toEqual([
            { actorKind: null, displayName: null, onBehalfOf: null }, { actorKind: null, displayName: null, onBehalfOf: null },
        ]);
        expect(homes.requestsFor('/v1/user/profiles').map(request => request.input)).toEqual([{ ids: ['ana', 'withheld'] }]);
    });

    it('opens the viewer’s MCP connection once for repeated receipts and leaves another person’s connection private', async () => {
        const scope = await createHome();
        const tokenId = '656be187-6b2e-4808-8f2a-a88023020c07';
        const otherTokenId = '064590ef-b2c8-4d38-aed1-ef88ad85f080';
        homes.answer(scope.serverId, '/v1/user/profiles', { body: { users: [] } });
        homes.answer(scope.serverId, `POST ${ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1}`, {
            body: AccountApiTokensListActionOutputV1Schema.parse({ tokens: [{
                tokenId, label: { content: { t: 'plain', v: 'Desk assistant' }, recipientEnvelope: null },
                displayPrefix: 'hap_v1_4c87c5ec', createdAt: new Date(0).toISOString(), lastUsedAt: null, expiresAt: null,
                hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant: API_TOKEN_FULL_GRANT_V1,
                parentTokenId: null, activeChildCount: 0, embedConfig: null,
            }] }),
        });
        const actors: readonly ActionActorV1[] = [
            { actorKind: 'person', accountId: scope.accountId, mcpClientCredentialId: tokenId },
            { actorKind: 'person', accountId: 'ana', mcpClientCredentialId: otherTokenId },
            { actorKind: 'person', accountId: scope.accountId, mcpClientCredentialId: tokenId },
        ];
        const hook = await renderHook(() => useActors(scope, actors));
        await vi.waitFor(() => expect(hook.getCurrent().map(actor => actor.mcpClientName))
            .toEqual(['Desk assistant', undefined, 'Desk assistant']));
        expect(homes.requestsFor(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1).map(request => request.input))
            .toEqual([{ tokenId }]);
    });

    it('names the exact Session Agent and keeps an external on-behalf reference qualified', async () => {
        const scope = await createHome();
        const target = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' });
        const row = createSessionListRenderableSessionFixture({ id: 'agent-session', agentTargetKey: target });
        storage.setState({ sessionListRowsByServerId: { [scope.serverId]: { [row.id]: row } } });
        homes.answer(scope.serverId, '/v1/user/profiles', { body: { users: [
            { id: 'ana', name: 'Ana', firstName: '', lastName: null, username: '', avatar: null, bio: null, status: 'none', publicKey: null },
        ] } });
        const actors: readonly ActionActorV1[] = [
            { actorKind: 'agent', sessionId: row.id, onBehalfOf: { serverId: scope.serverId, accountId: 'ana' } },
            { actorKind: 'agent', sessionId: row.id, onBehalfOf: { serverId: 'external-home', accountId: 'ana' } },
        ];
        const hook = await renderHook(() => useActors(scope, actors));
        await vi.waitFor(() => expect(hook.getCurrent()[0]).toEqual({ actorKind: 'agent', displayName: 'Claude',
            onBehalfOf: { serverId: scope.serverId, accountId: 'ana', displayName: 'Ana' } }));
        expect(hook.getCurrent()[1]).toEqual({ actorKind: 'agent', displayName: 'Claude',
            onBehalfOf: { serverId: 'external-home', accountId: 'ana', displayName: resolveUnknownAccountActorName('value') } });
        expect(homes.requestsFor('/v1/user/profiles').map(request => request.input)).toEqual([{ ids: ['ana'] }]);
        let renders = 0;
        const unsubscribe = hook.subscribe(() => { renders++; });
        await act(async () => { storage.setState(state => ({ sessionListRowsByServerId: {
            ...state.sessionListRowsByServerId,
            [scope.serverId]: { ...state.sessionListRowsByServerId[scope.serverId], unrelated: createSessionListRenderableSessionFixture({ id: 'unrelated' }) },
        } })); });
        expect(renders).toBe(0);
        unsubscribe();
    });

    it('opens the scheduled Runs accepted private titles with one exact batched read and consumes subsequent pushes', async () => {
        const scope = await createHome();
        const runs = ['scheduled-one', 'scheduled-two'].map(id => createWorkflowRunSummaryFixture({ id,
            ownerAccountId: scope.accountId, origin: { kind: 'automation', automationId: 'nightly-automation' } }));
        const stored = await createWorkflowRunListStorageFixture({ runs, definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'approve', document: { text: 'Approve deploy', references: [], attachments: [] } }],
        }), metadata: { title: 'Nightly preview deploy' } });
        const route = '/v3/automations/runs/workflow-storage';
        homes.answer(scope.serverId, `POST ${route}`, { body: stored });
        const actors: readonly ActionActorV1[] = runs.map(run => ({ actorKind: 'workflow', runId: run.id, automationId: 'nightly-automation' }));
        const hook = await renderHook(() => useActors(scope, actors));
        await vi.waitFor(() => expect(hook.getCurrent().map(actor => actor.displayName)).toEqual(['Nightly preview deploy', 'Nightly preview deploy']));
        expect(homes.requestsFor(route).map(request => request.input)).toEqual([expect.objectContaining({ operation: 'list',
            request: expect.objectContaining({ runIds: runs.map(run => run.id) }) })]);
        await act(async () => storage.getState().upsertWorkflowRuns([
            workflowRunRowFromSummary({ ...runs[0]!, revision: 2 }, { kind: 'available', value: { title: 'Updated accepted title' } }),
        ], scope));
        expect(hook.getCurrent().map(actor => actor.displayName)).toEqual(['Updated accepted title', 'Nightly preview deploy']);
        expect(homes.requestsFor(route)).toHaveLength(1);
    });

    it('does no presentation reads while hidden and leaves unavailable agent or workflow names unknown', async () => {
        const scope = await createHome();
        const route = '/v3/automations/runs/workflow-storage';
        homes.answer(scope.serverId, `POST ${route}`, { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
        homes.answer(scope.serverId, '/v1/user/profiles', { status: 503, body: { error: 'unavailable' } });
        const actors: readonly ActionActorV1[] = [
            { actorKind: 'person', accountId: 'ana' }, { actorKind: 'workflow', runId: 'missing-run' },
            { actorKind: 'agent', sessionId: 'unnamed-agent' },
        ];
        storage.setState({ sessionListRowsByServerId: { [scope.serverId]: {
            'unnamed-agent': createSessionListRenderableSessionFixture({ id: 'unnamed-agent' }),
        } } });
        const hook = await renderHook(({ active }) => useActors(scope, actors, active), { initialProps: { active: false } });
        expect(homes.requestsFor(route)).toHaveLength(0);
        expect(homes.requestsFor('/v1/user/profiles')).toHaveLength(0);
        await hook.rerender({ active: true });
        await vi.waitFor(() => expect(hook.getCurrent()[0]?.displayName).toBe(resolveUnknownAccountActorName('value')));
        expect(hook.getCurrent()[1]).toEqual({ actorKind: 'workflow', displayName: null, onBehalfOf: null });
        expect(hook.getCurrent()[2]).toEqual({ actorKind: 'agent', displayName: null, onBehalfOf: null });
        await vi.waitFor(() => expect(homes.requestsFor(route)).toHaveLength(1));
    });

    it('opens the addressed scheduled Action title without a Workflow snapshot or a focused Home title', async () => {
        const scope = await createHome();
        const route = '/v3/automations/runs/workflow-storage';
        homes.answer(scope.serverId, `POST ${route}`, { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
        const automationId = 'nightly-contributed-action';
        const definition = AutomationDefinitionDetailSchema.parse({
            id: automationId, name: 'Automation', description: null, enabled: true,
            targetType: null, existingSessionId: null, templateVersion: 3, lastRunAt: null,
            createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
            executionRecipe: { v: 1, templateVersion: 3, triggerEvidence: null,
                template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} },
                    display: { name: 'Publish nightly preview', description: null } } },
                target: { kind: 'contributedAction', action: { pluginId: 'com.example.deploy', localId: 'publish' } },
            },
        });
        const definitionRoute = '/v3/automations/query';
        homes.answer(scope.serverId, `POST ${definitionRoute}`, { body: { automations: [definition], nextCursor: null } });
        storage.getState().upsertAutomation(createAutomationDefinitionFromDetail(definition));
        const actors: readonly ActionActorV1[] = ['action-one', 'action-two'].map(runId => ({ actorKind: 'workflow', runId, automationId }));
        const automationRuns = ['action-one', 'action-two'].map(id => createAutomationRunFixture({ id, automationId }));
        storage.getState().upsertWorkflowRuns(automationRuns.map(workflowRunRowFromAutomationRun), scope);
        const hook = await renderHook(({ active }) => useActors(scope, actors, active), { initialProps: { active: true } });
        await vi.waitFor(() => expect(hook.getCurrent().map(actor => actor.displayName)).toEqual(['Publish nightly preview', 'Publish nightly preview']));
        expect(automationRuns.map(run => storage.getState().workflowRunsById[workflowRunStoreKey(run.id, scope)]?.automation)).toEqual(automationRuns);
        expect(homes.requestsFor(definitionRoute).map(request => request.serverId)).toEqual([scope.serverId]);
        expect(homes.requestsFor(definitionRoute).map(request => request.input)).toEqual([
            expect.objectContaining({ automationIds: [automationId] }),
        ]);
        expect(homes.requestsFor(`/v3/automations/${automationId}`)).toHaveLength(0);
        await hook.rerender({ active: false });
        await act(async () => {
            const otherServerId = await homes.addHome({ name: 'Other Home', serverUrl: 'https://other-deployment-actors.test', accountId: 'other-viewer' });
            storage.setState({ profileScope: { serverId: otherServerId, accountId: 'other-viewer' },
                automations: { [automationId]: createAutomationDefinitionFromDetail({ ...definition, name: 'Other Home title' }) } });
        });
        await hook.rerender({ active: true });
        await vi.waitFor(() => expect(homes.requestsFor(definitionRoute).map(request => request.serverId)).toEqual([scope.serverId, scope.serverId]));
        expect(hook.getCurrent().map(actor => actor.displayName)).toEqual(['Publish nightly preview', 'Publish nightly preview']);
    });

    it('opens a settled Automation fallback while an unrelated Run title is pending', async () => {
        const scope = await createHome();
        const settled = createWorkflowRunSummaryFixture({ id: 'settled-run', ownerAccountId: scope.accountId,
            origin: { kind: 'automation', automationId: 'settled-automation' } });
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(settled)], scope);
        const cold = createWorkflowRunSummaryFixture({ id: 'cold-run', ownerAccountId: scope.accountId,
            origin: { kind: 'automation', automationId: 'cold-automation' } });
        const stored = await createWorkflowRunListStorageFixture({ runs: [cold], definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'approve', document: { text: 'Approve deploy', references: [], attachments: [] } }],
        }), metadata: { title: 'Cold accepted Run title' } });
        const releaseColdRun = createDeferred<void>();
        const runRoute = '/v3/automations/runs/workflow-storage';
        homes.answer(scope.serverId, `POST ${runRoute}`, { select: async () => {
            await releaseColdRun.promise;
            return { body: stored };
        } });
        const definition = AutomationDefinitionDetailSchema.parse({
            id: 'settled-automation', name: 'Automation', description: null, enabled: true,
            targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null,
            createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
            executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
                template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} },
                    display: { name: 'Settled Automation fallback', description: null } } },
                target: { kind: 'contributedAction', action: { pluginId: 'com.example.deploy', localId: 'publish' } },
            },
        });
        const definitionRoute = '/v3/automations/query';
        homes.answer(scope.serverId, `POST ${definitionRoute}`, { body: { automations: [definition], nextCursor: null } });
        const actors: readonly ActionActorV1[] = [
            { actorKind: 'workflow', runId: settled.id, automationId: 'settled-automation' },
            { actorKind: 'workflow', runId: cold.id, automationId: 'cold-automation' },
        ];
        const hook = await renderHook(() => useActors(scope, actors));
        const definitionRequests = () => homes.requestsFor(definitionRoute).map(request => request.input);
        const exactBatch = [expect.objectContaining({ automationIds: ['settled-automation'] })];
        try {
            await vi.waitFor(() => expect(homes.requestsFor(runRoute)).toHaveLength(1));
            await vi.waitFor(() => expect(hook.getCurrent().map(actor => actor.displayName)).toEqual([
                'Settled Automation fallback', null,
            ]));
            expect(definitionRequests()).toEqual(exactBatch);
            releaseColdRun.resolve();
            await vi.waitFor(() => expect(hook.getCurrent()[1]?.displayName).toBe('Cold accepted Run title'));
            expect(definitionRequests()).toEqual(exactBatch);
        } finally {
            releaseColdRun.resolve();
            await hook.unmount();
        }
    });

    it.each([false, true])('joins a pending Run batch across draw revisions (overlap: %s)', async (overlap) => {
        const scope = await createHome();
        const route = '/v3/automations/runs/workflow-storage';
        const ids = ['window-first', 'window-shared', 'window-other', 'window-return'];
        const runs = ids.map(id => createWorkflowRunSummaryFixture({ id, ownerAccountId: scope.accountId }));
        const firstTitle = 'First window Run';
        const definition = createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'approve', document: { text: 'Approve deploy', references: [], attachments: [] } }],
        });
        // The Run lookup omits the expired first Run, whose Automation can still be named.
        const first = await createWorkflowRunListStorageFixture({ runs: runs.slice(1, 2), definition, metadata: { title: firstTitle } });
        const other = await createWorkflowRunListStorageFixture({ runs: runs.slice(2, 3), definition, metadata: { title: 'Other window Run' } });
        const returning = await createWorkflowRunListStorageFixture({ runs: runs.slice(3), definition, metadata: { title: 'New Run on return' } });
        const releaseFirst = createDeferred<void>();
        homes.answer(scope.serverId, `POST ${route}`, { select: async input => {
            const requested = (input as { request: { runIds: string[] } }).request.runIds;
            if (requested.includes('window-return')) return { body: returning };
            if (requested.includes('window-first')) {
                await releaseFirst.promise;
                return { body: first };
            }
            return { body: other };
        } });
        const definitionRoute = '/v3/automations/query';
        homes.answer(scope.serverId, `POST ${definitionRoute}`, { body: { automations: [], nextCursor: null } });
        const actors = ids.map((runId): ActionActorV1 => ({ actorKind: 'workflow', runId, automationId: `${runId}-fallback` }));
        const windowA = actors.slice(0, 2);
        const windowB = actors.slice(overlap ? 1 : 2, 3);
        const returnWindow = [...windowA, ...actors.slice(3)];
        const hook = await renderHook(({ visible, active }) => useActors(scope, visible, active),
            { initialProps: { visible: windowA, active: true } });
        try {
            await vi.waitFor(() => expect(homes.requestsFor(route)).toHaveLength(1));
            await hook.rerender({ visible: windowB, active: true });
            await vi.waitFor(() => expect(hook.getCurrent().at(-1)?.displayName).toBe('Other window Run'));
            await hook.rerender({ visible: returnWindow, active: true });
            // A cold Run in the returning window makes that revision's exact input observable before A settles.
            await vi.waitFor(() => expect(hook.getCurrent().at(-1)?.displayName).toBe('New Run on return'));
            await hook.rerender({ visible: windowB, active: true });
            expect.soft(homes.requestsFor(route).map(request => request.input)).toEqual([
                expect.objectContaining({ request: expect.objectContaining({ runIds: ids.slice(0, 2) }) }),
                expect.objectContaining({ request: expect.objectContaining({ runIds: ids.slice(2, 3) }) }),
                expect.objectContaining({ request: expect.objectContaining({ runIds: ids.slice(3) }) }),
            ]);
            if (overlap) await hook.rerender({ visible: windowB, active: false });
            releaseFirst.resolve();
            await vi.waitFor(() => expect(storage.getState().workflowRunsById[workflowRunStoreKey('window-shared', scope)]?.summary).toBeDefined());
            expect(homes.requestsFor(definitionRoute)).toHaveLength(0);
            if (overlap) {
                await hook.rerender({ visible: windowB, active: true });
                expect(hook.getCurrent()[0]?.displayName).toBe(firstTitle);
                expect(homes.requestsFor(definitionRoute)).toHaveLength(0);
            }
            await hook.rerender({ visible: windowA, active: true });
            expect(hook.getCurrent().map(actor => actor.displayName)).toEqual([null, firstTitle]);
            await vi.waitFor(() => expect(homes.requestsFor(definitionRoute).map(request => request.input)).toEqual([
                expect.objectContaining({ automationIds: ['window-first-fallback'] }),
            ]));
            // Once an omitted Run settles outside the selection, returning may look it up afresh.
            expect.soft(homes.requestsFor(route)).toHaveLength(4);
        } finally {
            releaseFirst.resolve();
            await hook.unmount();
        }
    });

    it('opens only newly demanded or changed Automation displays across settled draw windows', async () => {
        const scope = await createHome();
        const definitionRoute = '/v3/automations/query';
        const ids = ['automation-a', 'automation-b', 'automation-c', 'automation-d'];
        const definition = (id: string, version: number, title: string) => AutomationDefinitionDetailSchema.parse({
            id, name: 'Automation', description: null, enabled: true, targetType: null,
            existingSessionId: null, templateVersion: version, lastRunAt: null, createdAt: 1, updatedAt: version,
            assignments: [], triggers: [],
            executionRecipe: { v: 1, templateVersion: version, triggerEvidence: null,
                template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} },
                    display: { name: title, description: null } } },
                target: { kind: 'contributedAction', action: { pluginId: 'com.example.deploy', localId: 'publish' } },
            },
        });
        const definitions = new Map(ids.map(id => [id, definition(id, 1, id)]));
        let failing = true;
        homes.answer(scope.serverId, `POST ${definitionRoute}`, { select: input => failing
            ? { status: 503, body: { error: 'storage_unavailable' } }
            : { body: { automations: (input as { automationIds: string[] }).automationIds.map(id => definitions.get(id)), nextCursor: null } },
        });
        const actors = Array.from({ length: 10 }, (_, index): ActionActorV1 => ({
            actorKind: 'workflow', runId: `run-${index}`, automationId: ids[index === 9 ? 3 : index % 3],
        }));
        // All Run inputs are admitted and untitled here. The exact batch tests above cover cold inputs.
        storage.getState().upsertWorkflowRuns(actors.flatMap(actor => actor.actorKind === 'workflow'
            ? [workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: actor.runId, ownerAccountId: scope.accountId,
                origin: { kind: 'automation', automationId: actor.automationId! } }))] : []), scope);
        const hook = await renderHook(({ start }: { start: number }) => useActors(scope, actors.slice(start, start + 4)),
            { initialProps: { start: 0 } });
        const vectors = () => homes.requestsFor(definitionRoute).map(request => request.input);
        try {
            const firstThree = expect.objectContaining({ automationIds: ids.slice(0, 3) });
            await vi.waitFor(() => expect(vectors()).toEqual([firstThree]));
            await act(async () => {});
            expect(hook.getCurrent().map(actor => actor.displayName)).toEqual([null, null, null, null]);
            failing = false;
            await hook.rerender({ start: 3 });
            await vi.waitFor(() => expect(hook.getCurrent().map(actor => actor.displayName)).toEqual([ids[0], ids[1], ids[2], ids[0]]));
            await hook.rerender({ start: 5 });
            expect.soft(vectors()).toEqual([firstThree, firstThree]);
            await hook.rerender({ start: 6 });
            await vi.waitFor(() => expect(hook.getCurrent()[3]?.displayName).toBe(ids[3]));
            expect.soft(vectors().at(-1)).toEqual(expect.objectContaining({ automationIds: [ids[3]] }));
            const updated = definition(ids[0]!, 2, 'Renamed automation');
            await act(async () => {
                definitions.set(updated.id, updated);
                storage.getState().upsertAutomation(createAutomationDefinitionFromDetail(updated));
            });
            await vi.waitFor(() => expect(hook.getCurrent()[0]?.displayName).toBe('Renamed automation'));
            expect.soft(vectors().at(-1)).toEqual(expect.objectContaining({ automationIds: [ids[0]] }));
            await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run-6', ownerAccountId: scope.accountId, revision: 3,
                    origin: { kind: 'automation', automationId: ids[0]! } }),
                { kind: 'available', value: { title: 'Accepted Run title' } })], scope));
            expect(hook.getCurrent()[0]?.displayName).toBe('Accepted Run title');
            expect.soft(vectors()).toHaveLength(4);
        } finally { await hook.unmount(); }
    });

    it('does not call JSON.stringify inside the Zustand selector on unrelated store ticks', async () => {
        const scope = await createHome();
        const route = '/v3/automations/runs/workflow-storage';
        homes.answer(scope.serverId, `POST ${route}`, { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
        const automationId = 'nightly-selector-perf';
        const definition = AutomationDefinitionDetailSchema.parse({
            id: automationId, name: 'Automation', description: null, enabled: true,
            targetType: null, existingSessionId: null, templateVersion: 3, lastRunAt: null,
            createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
            executionRecipe: { v: 1, templateVersion: 3, triggerEvidence: null,
                template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} },
                    display: { name: 'Nightly selector check', description: null } } },
                target: { kind: 'contributedAction', action: { pluginId: 'com.example.deploy', localId: 'publish' } },
            },
        });
        homes.answer(scope.serverId, 'POST /v3/automations/query', { body: { automations: [definition], nextCursor: null } });
        storage.getState().upsertAutomation(createAutomationDefinitionFromDetail(definition));
        const actors: readonly ActionActorV1[] = [{ actorKind: 'workflow', runId: 'run-perf-1', automationId }];
        const hook = await renderHook(() => useActors(scope, actors, true));
        await vi.waitFor(() => expect(hook.getCurrent()[0]?.displayName).toBe('Nightly selector check'));

        let renders = 0;
        const unsubscribe = hook.subscribe(() => { renders++; });
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            for (let tick = 0; tick < 5; tick++) {
                await act(async () => {
                    storage.setState(state => ({
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            [scope.serverId]: {
                                ...state.sessionListRowsByServerId[scope.serverId],
                                [`unrelated-${tick}`]: createSessionListRenderableSessionFixture({ id: `unrelated-${tick}` }),
                            },
                        },
                    }));
                });
            }
            expect(stringifySpy).not.toHaveBeenCalled();
            expect(renders).toBe(0);
        } finally {
            stringifySpy.mockRestore();
            unsubscribe();
        }
    });
});
