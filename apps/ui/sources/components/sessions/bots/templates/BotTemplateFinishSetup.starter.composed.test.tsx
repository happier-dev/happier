import * as React from 'react';
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { readBundledBotTemplate, listBundledBotTemplates } from '@happier-dev/plugins-bot-templates/catalog';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { projectBotTemplateInitialTriggersV1 } from '@happier-dev/protocol/bots/templates/templateSetupV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { act, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { storage, useStorage } from '@/sync/domains/state/storage';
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

type FirstInput = 'waiting' | 'taken' | 'withdrawn';
async function openStarter(withAnotherSchedule = false, firstInput?: FirstInput, interrupt = false, encryptedRelease?: 'unchanged' | 'changed') {
    const { source } = listBundledBotTemplates().find(entry => entry.identity.name === 'Morning summary')!;
    const { release: bundled } = readBundledBotTemplate(source)!;
    const starter = bundled.content.pausedWorkflows?.find(step => step.kind === 'inline');
    if (!starter || starter.trigger.kind !== 'schedule') throw new Error('Expected the bundled scheduled starter');
    const automations = createWorkflowAutomationHttpBoundary();
    const otherSchedule = { kind: 'interval' as const, everyMs: 1800000, scheduleExpr: null, timezone: null };
    const otherStarter = { ...starter, key: 'other-starter', trigger: { ...starter.trigger, schedule: firstInput ? starter.trigger.schedule : otherSchedule } };
    const release = withAnotherSchedule ? { ...bundled, content: { ...bundled.content,
        pausedWorkflows: firstInput ? [otherStarter, starter] : [otherStarter, ...bundled.content.pausedWorkflows!] } } : bundled;
    if (withAnotherSchedule && !firstInput) {
        const other = createWorkflowAutomationDetailFixture({ id: otherAutomationId, revision: 1, definition: starter.definition, triggerId: otherTriggerId });
        automations.rows.set(otherAutomationId, AutomationDefinitionDetailSchema.parse({ ...other, scopeSessionId: sessionId,
            triggers: [{ ...other.triggers[0], schedule: otherSchedule, enabled: false }] }));
    }
    const initial = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, definition: starter.definition, triggerId });
    if (!firstInput) automations.rows.set(automationId, AutomationDefinitionDetailSchema.parse({ ...initial, scopeSessionId: sessionId,
        triggers: [{ ...initial.triggers[0], schedule: starter.trigger.schedule, enabled: false }] }));
    if (interrupt) automations.respondWith(method => method === 'POST' && automations.rows.size === 1
        ? Response.json({ error: 'automation_stored_content_unavailable' }, { status: 409 }) : undefined);
    const firstInputLocalId = 'first-authored-input';
    let delivery = firstInput;
    let receiptReads = 0;
    const metadata = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
    const readBatch = createSessionReadBatchFetchBoundary(async (url, init) => metadata.handle(url, init));
    const secret = encryptedRelease ? new Uint8Array(32).fill(54) : undefined;
    const restoreLoader = await installRealActionExecutorModuleLoader();
    const home = await createPlainArtifactHomeFixture('https://starter-setup.test', {
        currentAccount: true, serverFeatures: createRootLayoutFeaturesResponse(),
        ...(secret ? {
            credentials: { token: createAccountTokenForTests('artifact-account', { currentAccount: true }),
                secret: encodeBase64(secret, 'base64url') },
            answerAccountMode: () => Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret })),
        } : {}),
        handleRequest: async (path, init) => {
            const url = new URL(path, 'https://starter-setup.test');
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => id === 'machine-1'
                    ? createPlainMachineRowFixture({ id, accountId: 'artifact-account',
                        machine: createMachineFixture({ id, accessClass: 'full', activeAt: Date.now() }) }) : null);
            }
            if (url.pathname === `/v2/sessions/${sessionId}/messages/by-local-id/${firstInputLocalId}`) {
                if (url.searchParams.get('include') !== SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1) throw new Error('Expected the retained input');
                receiptReads += 1;
                if (delivery === 'withdrawn') return Response.json({ error: 'Message not found' }, { status: 404 });
                return Response.json({ message: { localId: firstInputLocalId, messageRole: 'user',
                    ...(delivery === 'taken' ? { turnStartWitnessId: 'first-turn' } : {}) } });
            }
            if (firstInput && url.pathname === '/v2/sessions/read-batch') return await readBatch(url.href, init) ?? null;
            return await automations.handle(url, init) ?? (firstInput ? metadata.handle(url, init) : null);
        },
    });
    const acceptedBase = { serverId: home.home.id, artifactId: 'accepted-morning-summary' };
    const initialTriggersDigest = computeCanonicalDomainSeparatedDigest('happier:bot-template:starter-setup:v1', [
        createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(projectBotTemplateInitialTriggersV1(release.content.pausedWorkflows))),
    ]);
    const storedRelease = encryptedRelease === 'changed' ? { ...release, content: { ...release.content,
        pausedWorkflows: release.content.pausedWorkflows?.map(workflow => workflow.key !== starter.key ? workflow : {
            ...starter, definition: { ...starter.definition, blocks: starter.definition.blocks.map(block => block.kind === 'step'
                ? { ...block, document: { ...block.document, text: 'Write a different summary.' } } : block) },
        }) } } : release;
    const header = { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released',
        title: release.content.identity.name, description: '', version: release.version, changelog: '' } as const;
    const body = JSON.stringify({ v: 1, state: 'released', release: storedRelease });
    const row = createPlainArtifactHttpFixture({ id: acceptedBase.artifactId, isDecrypted: true,
        title: header.title, header, headerVersion: 1, bodyVersion: 1, body, seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account');
    if (secret) {
        const writer = await Encryption.create(secret);
        const dataKey = new Uint8Array(32).fill(63);
        const artifact = new ArtifactEncryption(dataKey);
        home.boundary.replaceStoredRow({ ...row, encryptionMode: 'e2ee',
            dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })),
            header: await artifact.encryptHeader(header), body: await artifact.encryptBody({ body }),
        });
    } else {
        home.boundary.replaceStoredRow(row);
    }
    const original = createSessionFixture({ id: sessionId, serverId: home.home.id });
    const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, path: '/repo', bot: { kind: 'bot' },
        work: { templateInstance: { v: 1, source, acceptedVersion: release.version, acceptedBase,
            installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } },
            installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true,
            ...(firstInput ? { starterSetup: { firstInputLocalId, initialTriggersDigest } } : {}) } } } });
    storage.getState().applySessions([session]);
    const observed: Extract<BotFinishSetupItem, { kind: 'starterAutomation' }>[] = [];
    const edit = vi.fn();
    function MountedSetup() {
        const currentSession = useStorage(state => state.sessions[sessionId]) ?? session;
        return <BotTemplateFinishSetup session={currentSession} serverId={home.home.id} onOpenAutomations={edit}
        renderSetup={({ steps }) => {
            for (const step of steps) {
                if (step.kind === 'starterAutomation' && (firstInput || step.key === starter.key)) observed.push(step);
            }
            return null;
        }} />;
    }
    const open = () => renderScreen(<MountedSetup />);
    let screen = await open();
    return {
        automations, edit, receiptReads: () => receiptReads, current: () => observed.at(-1),
        rows: () => [...new Map(observed.map(row => [row.key, row])).values()], schedule: starter.trigger.schedule,
        async reopen() { await screen.unmount(); screen = await open(); },
        async takeInput() {
            delivery = 'taken';
            const currentSession = storage.getState().sessions[sessionId] ?? session;
            await act(async () => storage.getState().applySessions([
                { ...currentSession, pendingVersion: (currentSession.pendingVersion ?? 0) + 1 },
            ]));
        },
        async dispose() { await screen.unmount(); try { await home.dispose(); } finally { restoreLoader(); } },
    };
}

const storedTrigger = (fixture: Awaited<ReturnType<typeof openStarter>>) => fixture.automations.rows.get(automationId)?.triggers[0];

describe('conversation starter Automation', () => {
    it('saves two paused starters with identical definitions when the Bot opens after the first message was taken', async () => {
        const fixture = await openStarter(true, 'taken');
        try {
            await vi.waitFor(() => expect(fixture.automations.rows.size).toBe(2));
            await vi.waitFor(() => {
                expect(fixture.rows()).toHaveLength(2);
                expect(fixture.rows().every(row => row.automation && row.turnOn)).toBe(true);
            });
            await fixture.reopen();
            await vi.waitFor(() => expect(fixture.rows().every(row => row.automation && row.turnOn)).toBe(true));
            expect(fixture.automations.creates).toHaveLength(2);
            const triggers = [...fixture.automations.rows.values()].flatMap(row => row.triggers);
            expect(new Set(triggers.map(trigger => trigger.id)).size).toBe(2);
            expect(triggers.map(trigger => trigger.enabled)).toEqual([false, false]);
        } finally { await fixture.dispose(); }
    });

    it.each(['unchanged', 'changed'] as const)('checks the %s same-version copy on an encrypted Account before writing starters', async copy => {
        const fixture = await openStarter(true, 'taken', false, copy);
        try {
            if (copy === 'changed') {
                await vi.waitFor(() => {
                    expect(fixture.rows()).toHaveLength(2);
                    expect(fixture.rows().map(row => row.status)).toEqual(['unavailable', 'unavailable']);
                });
                expect(fixture.automations.creates).toHaveLength(0);
                expect(fixture.automations.rows.size).toBe(0);
            } else {
                await vi.waitFor(() => expect(fixture.automations.rows.size).toBe(2));
                expect(fixture.automations.creates).toHaveLength(2);
                expect([...fixture.automations.rows.values()].flatMap(row => row.triggers.map(trigger => trigger.enabled))).toEqual([false, false]);
            }
        } finally { await fixture.dispose(); }
    });

    it.each(['waiting', 'withdrawn'] as const)('leaves both starters unfinished when the first input is %s', async state => {
        const fixture = await openStarter(true, state);
        try {
            await vi.waitFor(() => expect(fixture.receiptReads()).toBeGreaterThan(0));
            expect(fixture.rows()).toHaveLength(2);
            expect(fixture.rows().every(row => !row.automation && !row.turnOn && row.status !== 'complete')).toBe(true);
            expect(fixture.automations.rows.size).toBe(0);
        } finally { await fixture.dispose(); }
    });

    it('finishes from the delivery update while setup is open', async () => {
        const fixture = await openStarter(true, 'waiting');
        try {
            await vi.waitFor(() => expect(fixture.receiptReads()).toBeGreaterThan(0));
            expect(fixture.automations.rows.size).toBe(0);
            await fixture.takeInput();
            await vi.waitFor(() => expect(fixture.automations.rows.size).toBe(2));
            expect([...fixture.automations.rows.values()].flatMap(row => row.triggers.map(trigger => trigger.enabled))).toEqual([false, false]);
        } finally { await fixture.dispose(); }
    });

    it('resumes finishing after one starter was saved and the App closed', async () => {
        const fixture = await openStarter(true, 'taken', true);
        try {
            await vi.waitFor(() => expect(fixture.current()?.status).toBe('unavailable'));
            const initial = [...fixture.automations.rows.keys()];
            expect(initial).toHaveLength(1);
            fixture.automations.respondWith(undefined);
            await fixture.reopen();
            await vi.waitFor(() => expect(fixture.automations.rows.size).toBe(2));
            expect([...fixture.automations.rows.keys()]).toEqual([initial[0], expect.any(String)]);
            expect(fixture.automations.creates.filter(write => write.automationId === initial[0])).toHaveLength(1);
            expect([...fixture.automations.rows.values()].flatMap(row => row.triggers.map(trigger => trigger.enabled))).toEqual([false, false]);
        } finally { await fixture.dispose(); }
    });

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
