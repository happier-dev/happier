import * as React from 'react';
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { readBundledBotTemplate, listBundledBotTemplates } from '@happier-dev/plugins-bot-templates/catalog';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { act, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { storage } from '@/sync/domains/state/storage';
import { BotTemplateFinishSetup, type BotFinishSetupItem } from './BotTemplateFinishSetup';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const sessionId = 'morning-summary-bot';
const automationId = 'morning-summary-starter';
const triggerId = '00000000-0000-4000-8000-000000000001';
const otherAutomationId = 'other-morning-summary-starter';
const otherTriggerId = '00000000-0000-4000-8000-000000000002';

async function openStarter(withAnotherSchedule = false) {
    const { source } = listBundledBotTemplates().find(entry => entry.identity.name === 'Morning summary')!;
    const { release: bundled } = readBundledBotTemplate(source)!;
    const starter = bundled.content.pausedWorkflows?.find(step => step.kind === 'inline');
    if (!starter || starter.trigger.kind !== 'schedule') throw new Error('Expected the bundled scheduled starter');
    const automations = createWorkflowAutomationHttpBoundary();
    const otherSchedule = { kind: 'interval' as const, everyMs: 1800000, scheduleExpr: null, timezone: null };
    const otherStarter = { ...starter, key: 'other-starter', trigger: { ...starter.trigger, schedule: otherSchedule } };
    const release = withAnotherSchedule ? { ...bundled, content: { ...bundled.content,
        pausedWorkflows: [otherStarter, ...bundled.content.pausedWorkflows!] } } : bundled;
    if (withAnotherSchedule) {
        const other = createWorkflowAutomationDetailFixture({ id: otherAutomationId, revision: 1, definition: starter.definition, triggerId: otherTriggerId });
        automations.rows.set(otherAutomationId, AutomationDefinitionDetailSchema.parse({ ...other, scopeSessionId: sessionId,
            triggers: [{ ...other.triggers[0], schedule: otherSchedule, enabled: false }] }));
    }
    const initial = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, definition: starter.definition, triggerId });
    automations.rows.set(automationId, AutomationDefinitionDetailSchema.parse({ ...initial, scopeSessionId: sessionId,
        triggers: [{ ...initial.triggers[0], schedule: starter.trigger.schedule, enabled: false }] }));
    const restoreLoader = await installRealActionExecutorModuleLoader();
    const home = await createPlainArtifactHomeFixture('https://starter-setup.test', {
        currentAccount: true, serverFeatures: createRootLayoutFeaturesResponse(),
        handleRequest: async (path, init) => {
            const url = new URL(path, 'https://starter-setup.test');
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => id === 'machine-1'
                    ? createPlainMachineRowFixture({ id, accountId: 'artifact-account',
                        machine: createMachineFixture({ id, accessClass: 'full', activeAt: Date.now() }) }) : null);
            }
            return await automations.handle(url, init) ?? null;
        },
    });
    const acceptedBase = { serverId: home.home.id, artifactId: 'accepted-morning-summary' };
    home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: acceptedBase.artifactId, isDecrypted: true,
        title: release.content.identity.name, header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released',
            title: release.content.identity.name, description: '', version: release.version, changelog: '' }, headerVersion: 1, bodyVersion: 1,
        body: JSON.stringify({ v: 1, state: 'released', release }), seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
    const original = createSessionFixture({ id: sessionId, serverId: home.home.id });
    const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, path: '/repo', bot: { kind: 'bot' },
        work: { templateInstance: { v: 1, source, acceptedVersion: release.version, acceptedBase,
            installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } },
            installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true } } } });
    storage.getState().applySessions([session]);
    const observed: Extract<BotFinishSetupItem, { kind: 'starterAutomation' }>[] = [];
    const edit = vi.fn();
    const screen = await renderScreen(<BotTemplateFinishSetup session={session} serverId={home.home.id} onOpenAutomations={edit}
        renderSetup={({ steps }) => {
            const row = steps.find(step => step.kind === 'starterAutomation' && step.key === starter.key);
            if (row?.kind === 'starterAutomation') observed.push(row);
            return null;
        }} />);
    return {
        automations, edit, current: () => observed.at(-1), schedule: starter.trigger.schedule,
        async dispose() { await screen.unmount(); try { await home.dispose(); } finally { restoreLoader(); } },
    };
}

const storedTrigger = (fixture: Awaited<ReturnType<typeof openStarter>>) => fixture.automations.rows.get(automationId)?.triggers[0];

describe('conversation starter Automation', () => {
    it('turns on only the selected schedule when pressed twice for the same workflow definition', async () => {
        const fixture = await openStarter(true);
        try {
            await vi.waitFor(() => expect(fixture.current()).toMatchObject({ status: 'open', automation: { automationId } }));
            fixture.current()?.open?.();
            expect(fixture.edit).toHaveBeenCalledOnce();
            const turnOn = fixture.current()?.turnOn;
            expect(turnOn).toBeTypeOf('function');
            expect(fixture.current()?.schedule).toEqual(fixture.schedule);
            const results: Awaited<ReturnType<NonNullable<typeof turnOn>>>[] = [];
            await act(async () => { results.push(...await Promise.all([turnOn!(), turnOn!()])); });
            expect(results).toContainEqual(expect.objectContaining({ kind: 'written' }));
            expect([...fixture.automations.rows.keys()]).toEqual([otherAutomationId, automationId]);
            expect(fixture.automations.rows.get(automationId)?.templateVersion).toBe(2);
            expect(fixture.automations.rows.get(otherAutomationId)?.triggers).toMatchObject([
                { id: otherTriggerId, kind: 'schedule', enabled: false },
            ]);
            expect(fixture.automations.rows.get(automationId)?.triggers).toMatchObject([
                { id: triggerId, kind: 'schedule', enabled: true, schedule: fixture.schedule },
            ]);
            await vi.waitFor(() => expect(fixture.current()?.status).toBe('complete'));
            expect(fixture.current()?.turnOn).toBeUndefined();
        } finally { await fixture.dispose(); }
    });

    it('keeps the starter off and passes the Automation owner refusal through', async () => {
        const fixture = await openStarter();
        try {
            await vi.waitFor(() => expect(fixture.current()).toMatchObject({ status: 'open', automation: { automationId } }));
            fixture.automations.respondWith(method => method === 'PUT'
                ? Response.json({ error: 'automation_stored_content_unavailable' }, { status: 409 }) : undefined);
            const turnOn = fixture.current()?.turnOn;
            expect(turnOn).toBeTypeOf('function');
            let result: Awaited<ReturnType<NonNullable<typeof turnOn>>> | undefined;
            await act(async () => { result = await turnOn!(); });
            expect(result).toMatchObject({ kind: 'refused', failure: { rawCode: 'content_unavailable',
                failureCause: { phase: 'workflow.trigger.update', httpStatus: 409 } } });
            expect(storedTrigger(fixture)?.enabled).toBe(false);
            expect(fixture.current()?.status).toBe('open');
        } finally { await fixture.dispose(); }
    });
});
