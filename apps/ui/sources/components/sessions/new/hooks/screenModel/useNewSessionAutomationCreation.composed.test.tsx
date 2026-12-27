import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { buildNewSessionAuthoringDraftFromTempData } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { renderHook } from '@/dev/testkit';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import type { NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

// Only HTTP and device credentials are boundaries: the composer document, the Action
// front door, the Workflow owner and its schedule owner are the real ones.
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getWorkflowDefinition, updateWorkflowDefinition, listWorkflowDefinitions } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { createNewSessionPromptStore } = await import('./newSessionPromptStore');
const { useNewSessionAutomationCreation } = await import('./useNewSessionAutomationCreation');
const { useNewSessionComposerDocument } = await import('./useNewSessionComposerDocument');

const definitionId = '22222222-2222-4222-8222-222222222222';
const automation: NewSessionAutomationDraft = {
    creationMode: 'composer', pendingAutomationId: definitionId, enabled: true, name: '', description: '',
    triggers: [{ clientId: definitionId, definition: { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'UTC' } } }],
};
const placement = { folderId: 'schedule-project-nested-section', tagIds: ['schedule-project-tag'] };
const longLine = 'Read every new note in the project folder, compare it with the notes of the day before, and write a short list of what changed and who has to answer.';
let serverId: string;
let automations = createWorkflowAutomationHttpBoundary();
const previous = storage.getState();
const applied = getAppliedActiveServerSnapshot();
const available = isAppliedActiveServerRuntimeAvailable();

beforeEach(async () => {
    await home.reset();
    automations = createWorkflowAutomationHttpBoundary();
    serverId = await home.addHome({ name: 'Schedule Home', serverUrl: 'https://schedule-create.test', accountId: 'schedule-owner' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId: 'schedule-owner' } });
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
    home.answer(serverId, 'POST /v1/machines/read-batch', { body: { results: [{ machineId: 'machine-1', status: 'found',
        machine: { ...createPlainMachineRowFixture({ id: 'machine-1', accountId: 'schedule-owner' }), accessClass: 'full' } }] } });
    home.answer(serverId, 'POST /v3/automations', { select: async (_input, request) => {
        const response = await automations.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected the Home Automation persistence boundary');
        return { status: response.status, body: await response.json() as unknown };
    } });
});
afterEach(async () => { await home.reset(); storage.setState(previous); publishAppliedActiveServerSnapshot(applied, available); });

async function renderComposer(prompt: string, placementUnavailableReason?: string, initialDraft = automation) {
    const promptStore = createNewSessionPromptStore(prompt);
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    expect(accountLifetime).not.toBeNull();
    const canSubmitRef = { current: true };
    const attachments = [] as const;
    const attachmentEntries = {};
    const router = { push: vi.fn() };
    const buildAuthoringDraft = () => buildNewSessionAuthoringDraftFromTempData({
        prompt: promptStore.getPrompt(), directory: '/workspace', organizationPlacement: placement,
        executionTarget: { kind: 'machine', target: { serverId, machineId: 'machine-1' } },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    });
    const hook = await renderHook(() => {
        const [draft, setDraft] = React.useState(initialDraft);
        const composerDocument = useNewSessionComposerDocument({ promptStore, persistedAttachments: attachments,
            composerAttachmentEntriesById: attachmentEntries, scopeKey: 'schedule-owner', canSubmitRef, isSubmitting: false });
        const creation = useNewSessionAutomationCreation({ availability: 'available', draft, setDraft, accountLifetime,
            buildAuthoringDraft, placementUnavailableReason, readComposer: composerDocument.readCurrentDocumentSnapshot, composerDocument, router });
        return { ...creation, draft };
    });
    return { hook, router, write: async (text: string) => { await act(async () => { promptStore.setPrompt(text); }); await hook.rerender(); },
        create: async () => { await act(async () => { await hook.getCurrent().automationSubmit?.submit(); }); } };
}
const refuseSchedule = () => automations.respondWith((method) => method === 'POST'
    ? Response.json({ error: 'automation_scheduler_unavailable' }, { status: 503 }) : undefined);
const savedPrompt = async () => JSON.stringify((await getWorkflowDefinition({ definitionId })).definition.blocks);

describe('Create automation from the New Session composer', () => {
    it('creates a scheduled Workflow with the nested Section, Tags and a long prompt', async () => {
        const { hook, create } = await renderComposer(`${longLine}\nThen stop.`);
        await create();
        expect(hook.getCurrent().status).toMatchObject({ kind: 'created' });
        const saved = await getWorkflowDefinition({ definitionId });
        expect(saved.definition.defaults?.organizationPlacement).toEqual(placement);
        expect(saved.metadata.title.length).toBeLessThanOrEqual(128);
        expect(longLine.startsWith(`${saved.metadata.title} `)).toBe(true);
        expect(await savedPrompt()).toContain(JSON.stringify(`${longLine}\nThen stop.`));
        expect([...automations.rows.values()]).toMatchObject([{ workflowDefinitionId: definitionId, enabled: true,
            triggers: [{ id: definitionId }] }]);
        await hook.unmount();
    });

    it('surfaces the unavailable Section from the composer for both automation entry points', async () => {
        const message = 'Section unavailable on this Home';
        const { hook, router, create } = await renderComposer('Check the inbox', message);
        try {
            expect(hook.getCurrent().controls.openEditor(automation.triggers)).toMatchObject({
                kind: 'incomplete', reason: 'organization_unavailable', message,
            });
            expect(router.push).not.toHaveBeenCalled();
            await create();
            expect(hook.getCurrent().status).toMatchObject({ kind: 'failed', message });
            expect(automations.rows.size).toBe(0);
        } finally { await hook.unmount(); }
    });

    it('continues with the Workflow it already saved when the schedule failed and the prompt changed since', async () => {
        const { hook, write, create } = await renderComposer('Check the inbox');
        refuseSchedule();
        await create();
        expect(hook.getCurrent().status).toMatchObject({ kind: 'failed' });
        for (const prompt of ['Check the inbox twice', 'Check the inbox and the outbox']) {
            await write(prompt);
            await create();
            expect(hook.getCurrent().status).toMatchObject({ kind: 'failed' });
            expect(await savedPrompt()).toContain(prompt);
        }
        automations.respondWith(undefined);
        await write('Check everything');
        await create();
        expect(hook.getCurrent().status).toMatchObject({ kind: 'created' });
        expect(await savedPrompt()).toContain('Check everything');
        expect([...automations.rows.values()]).toMatchObject([{ workflowDefinitionId: definitionId, enabled: true }]);
        await hook.unmount();
    });

    it('reopens the same saved Workflow after removing its first schedule', async () => {
        await prepareSessionDraftPersistenceStorage();
        const secondSchedule = { clientId: '33333333-3333-4333-8333-333333333333', definition: { kind: 'schedule' as const, enabled: true,
            schedule: { kind: 'cron' as const, scheduleExpr: '0 11 * * 2', everyMs: null, timezone: 'UTC' } } };
        const startingDraft = { ...automation, triggers: [...automation.triggers, secondSchedule] };
        const first = await renderComposer('Check the inbox', undefined, startingDraft);
        refuseSchedule();
        await first.create();
        expect(first.hook.getCurrent().status).toMatchObject({ kind: 'failed' });
        const scope = captureActiveServerAccountScopeLifetime()!.scope;
        const address = { scope, draftId: 'schedule-composer-reopen' };
        await act(async () => { first.hook.getCurrent().controls.replaceTriggers?.([secondSchedule]); });
        writeNewSessionDraftToRepository({ ...address, draft: {
            input: 'Check the inbox', selectedMachineId: 'machine-1', selectedPath: '/workspace', selectedProfileId: null,
            selectedSecretId: null, agentType: 'claude', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
            automationDraft: first.hook.getCurrent().draft,
        } });
        await first.hook.unmount();

        automations.respondWith(undefined);
        const saved = readNewSessionDraftFromRepository(address);
        if (!saved?.automationDraft) throw new Error('Expected the saved schedules');
        const resumed = await renderComposer(saved.input, undefined, saved.automationDraft);
        try {
            await resumed.create();
            expect(resumed.hook.getCurrent().status).toMatchObject({ kind: 'created' });
            expect((await listWorkflowDefinitions({ definitionIds: [definitionId, secondSchedule.clientId] })).definitions).toHaveLength(1);
            expect([...automations.rows.values()]).toMatchObject([{ workflowDefinitionId: definitionId,
                triggers: [{ id: secondSchedule.clientId }] }]);
        } finally { await resumed.hook.unmount(); }
    });

    it('leaves the saved Workflow alone when somebody edited it in between', async () => {
        const { hook, write, create } = await renderComposer('Check the inbox');
        refuseSchedule();
        await create();
        const saved = await getWorkflowDefinition({ definitionId });
        await updateWorkflowDefinition({ definitionId, expectedRevision: saved.revision, definition: saved.definition,
            metadata: { title: 'Named in the editor' } });
        automations.respondWith(undefined);
        await write('Check everything');
        await create();
        expect(hook.getCurrent().status).toMatchObject({ kind: 'failed' });
        expect((await getWorkflowDefinition({ definitionId })).metadata.title).toBe('Named in the editor');
        expect(automations.rows.size).toBe(0);
        await hook.unmount();
    });
});
