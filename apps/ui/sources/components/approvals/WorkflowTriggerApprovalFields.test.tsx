import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
    WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_REMOVE_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID,
} from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => { await standardCleanup(); await disposeHome?.(); disposeHome = undefined; });

const definitionId = '00000000-0000-4000-8000-000000000274';
const command = (id: string, value: string) => ({ kind: 'action' as const, id, actionId: 'machines.command.run' as const,
    input: { command: { kind: 'literal' as const, value } } });

async function renderRequest(actionId: import('./approvalFieldRows').ApprovalFieldsRequest['actionId'], actionArgs: import('./approvalFieldRows').ApprovalFieldsRequest['actionArgs']) {
    const accountId = 'trigger-approval-account';
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const restored = await restoreServerAccountForTest({
        serverUrl: 'https://trigger-approval.example.test', accountId,
        request: async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            // The saved trigger below is held already; its list has nothing newer.
            if (path === '/v3/automations/query') return new Response('', { status: 503 });
            return await artifacts.handle(path + url.search, init) ?? createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('@/sync/sync');
    const { storage } = await import('@/sync/domains/state/storage');
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
    const { describeApprovalRequestFields } = await import('./approvalFieldValues');
    await sync.awaitBootstrapForegroundAcquisition();
    await createWorkflowDefinition({ definitionId, metadata: { title: 'Nightly cleanup' },
        definition: createWorkflowDefinitionFixture({ blocks: [command('build', 'make clean build'), command('prune', 'docker image prune --force')] }) });
    await act(async () => { storage.getState().upsertWorkflowTriggerSet({ queryKey: 'account_all', set: WorkflowTriggerSetV1Schema.parse({
        automationId: 'automation-nightly', revision: 1, enabled: true, health: 'available', scopeSessionId: null,
        target: { kind: 'workflow', ref: definitionId }, triggers: [],
    }) }); });
    const request = { actionId, actionArgs, status: 'open' as const, preview: undefined };
    return renderScreen(<ActionApprovalFieldsCard presentation={describeApprovalRequestFields(request)} request={request} collapsed
        serverId={restored.serverId} />);
}

it.each([
    ['a saved trigger', WORKFLOW_TRIGGER_UPDATE_ACTION_ID, { automationId: 'automation-nightly', triggerId: 'trigger-nightly', expectedRevision: 1,
        patch: { actionApproval: 'automatic' } }],
    ['a new trigger', WORKFLOW_TRIGGER_ADD_ACTION_ID, { workflow: definitionId, project: { machineId: 'machine-1', directory: '/repo' },
        actionApproval: 'automatic', trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 3 * * *', everyMs: null, timezone: 'UTC' } } }],
    ['a saved trigger started now', WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, { automationId: 'automation-nightly' }],
] as const)('names the Workflow and each command before %s may run them', async (_case, actionId, actionArgs) => {
    const card = await renderRequest(actionId, actionArgs);
    // Folded, as the prompt in a Session shows it: this is what the person says yes to.
    await vi.waitFor(() => {
        const text = card.getTextContent();
        expect(text).toContain('Nightly cleanup');
        expect(text).toContain('make clean build');
        expect(text).toContain('docker image prune --force');
    }, { timeout: 10_000 });
});

it('names the Workflow whose saved triggers a request removes', async () => {
    const card = await renderRequest(WORKFLOW_TRIGGER_REMOVE_ACTION_ID, { automationId: 'automation-nightly' });
    await vi.waitFor(() => expect(card.getTextContent()).toContain('Nightly cleanup'), { timeout: 10_000 });
    expect(card.getTextContent()).not.toContain('make clean build');
});

it('does not list the steps when the trigger keeps asking', async () => {
    const card = await renderRequest(WORKFLOW_TRIGGER_UPDATE_ACTION_ID, { automationId: 'automation-nightly', triggerId: 'trigger-nightly',
        expectedRevision: 1, patch: { actionApproval: 'ask' } });
    expect(card.getTextContent()).not.toContain('make clean build');
});
