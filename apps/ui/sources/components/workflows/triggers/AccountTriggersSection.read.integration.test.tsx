import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { View } from 'react-native';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AutomationDefinitionDetailsRequestSchema, AutomationTriggerDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
    createWorkflowAutomationHttpBoundary,
    createWorkflowAutomationDetailFixture,
    createWorkflowAutomationTriggerDetailFixture,
} from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { summarizeWorkflowTriggerInputsV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/plugin-sdk/events';

// HTTP, credentials, native rendering and Metro loading are external boundaries.
// Account currentness, the Action front door, trigger reads and rendering stay real.
installDisconnectedServerSocketBoundary();
// Runtime consumers load after the boundary so they bind the disconnected socket.
const { AccountTriggersSection, NewAccountTriggerPopover } = await import('./AccountTriggersSection');
const { SubjectTriggersSection, SubjectTriggersSectionContent } = await import('./SubjectTriggersSection');
const { useResourceAutomationsSection } = await import('./useResourceAutomationsSection');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
// Test Renderer cannot lay out the picker viewport. Keep the actual rows and their handlers.
vi.mock('@legendapp/list/react-native', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true,
    }).module);
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});


const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json' },
});
/** The Home's plain-Account HTTP answers; only the Automation read is supplied by the caller. */
function homeRequest(automations: (url: URL, init?: RequestInit) => Promise<Response>) {
    return async (url: unknown, init?: RequestInit) => {
        const requestUrl = new URL(String(url));
        const path = requestUrl.pathname;
        if (path === '/health') return json({});
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            return json({ ...features, capabilities: { ...features.capabilities,
                accountStoredContentCompatibility: { v: 1,
                    minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    declarationTransport: 'http-header-and-socket-auth-v1' },
            } });
        }
        if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v1/account/encryption/currentness') return json({ mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } });
        if (path === '/v2/account/settings') return json({ content: null, version: 0 });
        if (path === '/v1/artifacts') return json([]);
        if (path === '/v3/automations' || path === '/v3/automations/query') return automations(requestUrl, init);
        return json({ error: 'route_not_found' }, 404);
    };
}

const disposals: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const dispose of disposals.splice(0).reverse()) await dispose();
    vi.restoreAllMocks();
});

describe('Account trigger HTTP read failure and recovery', () => {
    it('opens the saved Event editor using the Account currentness witness and skips intake while closed', async () => {
        await loadSyncSingletonForTests();
        const { ModalProvider } = await import('@/modal');
        const { TriggerPopover } = await import('./TriggerPopover');
        const automations = createWorkflowAutomationHttpBoundary();
        const eventRef = { pluginId: 'com.acme.events', localId: 'deployment-failed' };
        for (const [id, sourceInstanceId] of [['automation-a', 'production'], ['automation-b', 'staging']] as const) {
            automations.rows.set(id, {
                id, name: sourceInstanceId, description: null, enabled: true, workflowDefinitionId: null,
                scopeSessionId: null, targetType: null, existingSessionId: null, templateVersion: 1,
                lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
                observationOnly: { kind: 'observationOnly', templateVersion: 1 },
                triggers: [createWorkflowAutomationTriggerDetailFixture(id, {
                    triggerId: AutomationTriggerIdSchema.parse(`event-${id}`),
                    trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId, sourceContractVersion: 1,
                        sourceConfig: {}, displayLabel: sourceInstanceId, filter: null, maximumObservationAgeMs: null,
                        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                            pluginId: eventRef.pluginId, machineId: 'observer', materializationId: 'watcher',
                        } },
                    },
                })],
            });
        }
        const reads: string[] = [];
        const fallback = homeRequest(async () => json({ automations: [], nextCursor: null }));
        const account = await restoreServerAccountForTest({
            serverUrl: `https://event-intake-count-${crypto.randomUUID()}.test`, accountId: 'event-intake-count',
            request: async (url, init) => {
                const parsed = new URL(String(url));
                if (parsed.pathname === '/v1/account/encryption/currentness'
                    || parsed.pathname === '/v3/automations/query'
                    || /^\/v3\/automations\/automation-[ab]$/.test(parsed.pathname)) reads.push(parsed.pathname);
                return await automations.handle(parsed, init) ?? await fallback(url, init);
            },
        });
        disposals.push(() => account.dispose());
        const restorePopover = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopover());
        const anchorRef = React.createRef<View>();
        const view = (open: boolean) => <ModalProvider>{open
            ? <NewAccountTriggerPopover anchorRef={anchorRef} onRequestClose={() => {}} eventSeed={{
                eventRef, sourceInstanceId: 'production', setupInput: {},
            }} />
            : null}</ModalProvider>;
        await flushHookEffects();
        expect(reads).toContain('/v1/account/encryption/currentness');
        const closedReads = reads.length;
        const screen = await renderScreen(view(false));
        disposals.push(() => screen.unmount());
        await flushHookEffects();
        expect(reads).toHaveLength(closedReads);

        await act(async () => screen.update(view(true)));
        await waitForHomeGovernance(() => expect(screen.findByType(TriggerPopover).props.eventEdit)
            .toEqual({ automationId: 'automation-a', triggerId: 'event-automation-a' }));
        const openReads = reads.slice(closedReads);
        expect(openReads.filter(path => path.startsWith('/v3/automations/automation-')).sort())
            .toEqual(['/v3/automations/automation-a', '/v3/automations/automation-b']);
        // Inventory loads first. Opening the saved candidates reuses the Account witness.
        const firstDetailRead = openReads.findIndex(path => path.startsWith('/v3/automations/automation-'));
        expect(openReads.slice(0, firstDetailRead).filter(path => path === '/v1/account/encryption/currentness')).toHaveLength(1);
        expect(openReads.slice(firstDetailRead)).not.toContain('/v1/account/encryption/currentness');

        await act(async () => screen.update(view(false)));
        await flushHookEffects();
        expect(reads.slice(closedReads)).toEqual(openReads);
    });

    it('carries the compact scheduled Builder’s selected machine and its default folder into the editor', async () => {
        await loadSyncSingletonForTests();
        const account = await restoreServerAccountForTest({
            serverUrl: `https://schedule-placement-${crypto.randomUUID()}.test`, accountId: 'schedule-placement',
            request: homeRequest(async () => json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 })),
        });
        disposals.push(() => account.dispose());
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { router } = await import('expo-router');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime === null) throw new Error('Expected the Builder Account lifetime');
        const machine = createMachineFixture({ id: 'schedule-machine', activeAt: Date.now() });
        await publishMachineInventoryForTest(lifetime.scope, [machine]);
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={React.createRef<View>()}
            intent={{ name: 'Scheduled workflow', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: '30 2 * * *', everyMs: null, timezone: 'Europe/Amsterdam' } } }}
            accountLifetime={lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {},
                removeEventListener() {},
                measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        disposals.push(() => screen.unmount());
        await screen.pressByTestIdAsync('workflow-builder-sentence-machine');
        await screen.pressByTestIdAsync(`workflow-builder-sentence-machine-option:${machine.id}`);
        await screen.pressByTestIdAsync('workflow-builder-open-editor');
        const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected the editor handoff');
        const seed = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId), lifetime.scope);
        expect(seed?.project).toEqual({ machineId: machine.id, directory: '~' });
    });

    it('binds a selected Event field in the compact command Builder and carries it into the editor', async () => {
        await loadSyncSingletonForTests();
        const account = await restoreServerAccountForTest({
            serverUrl: `https://sentence-event-${crypto.randomUUID()}.test`, accountId: 'sentence-event',
            request: homeRequest(async () => json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 })),
        });
        disposals.push(() => account.dispose());
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { router } = await import('expo-router');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime === null) throw new Error('Expected the Builder Account lifetime');
        const event = { pluginId: 'com.acme.events', localId: 'deployment-failed' };
        const binding = { kind: 'trigger_event', event, path: ['state'] };
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={React.createRef<View>()}
            intent={{
                name: 'Deployment failed',
                trigger: { kind: 'pluginEvent', enabled: true, eventRef: event, sourceInstanceId: 'environment',
                    sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Deployment failed', filter: null,
                    maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                        pluginId: event.pluginId, machineId: 'machine-a', materializationId: 'watcher',
                    } } },
                payloadSchema: { type: 'object', properties: { state: { type: 'string', title: 'State' } } },
                step: { kind: 'action', id: 'command', actionId: 'machines.command.run', input: {
                    command: { kind: 'literal', value: 'echo receipt' }, stdin: { kind: 'literal', value: '' },
                } },
            }} accountLifetime={lifetime} onRequestClose={() => {}} />);
        disposals.push(() => screen.unmount());
        const picker = screen.findAllByType(DropdownMenu)
            .find(node => node.props.testID === 'workflow-builder-action-command-field-stdin-input-0-value');
        if (picker === undefined) throw new Error('Expected the command value picker');
        const option = JSON.stringify(binding);
        expect(picker.props.items).toContainEqual(expect.objectContaining({ id: option, title: 'Deployment failed · State' }));
        await act(async () => picker.props.onSelect(option));
        await screen.pressByTestIdAsync('workflow-builder-open-editor');
        const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected the editor handoff');
        const seed = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId), lifetime.scope);
        expect(seed?.draft?.blocks).toMatchObject([{ id: 'command', input: { stdin: binding } }]);
    });

    it('keeps a conditional Builder editable through its branch selections and full-editor handoff', async () => {
        await loadSyncSingletonForTests();
        const account = await restoreServerAccountForTest({
            serverUrl: `https://conditional-sentence-${crypto.randomUUID()}.test`, accountId: 'conditional-sentence',
            request: homeRequest(async () => json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 })),
        });
        disposals.push(() => account.dispose());
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
        const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { ScopedAuthoringComposer } = await import('@/components/sessions/authoring/ScopedAuthoringComposer');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { readComposerPresentationSnapshot } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { router } = await import('expo-router');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime === null) throw new Error('Expected the Builder Account lifetime');
        const command = (id: string) => ({ kind: 'action', id, actionId: 'machines.command.run', input: {
            machineId: { kind: 'literal', value: 'machine-a' }, command: { kind: 'literal', value: `echo ${id}` },
        } });
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{
            kind: 'if', id: 'gate', when: { kind: 'exists', value: { kind: 'input', name: 'goal' } },
            then: [{ kind: 'step', id: 'deep', document: { text: 'Review the change', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }], otherwise: [command('quick')],
        }], inputs: [{ name: 'goal', valueType: 'string', required: true }] });
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={React.createRef<View>()}
            intent={{ name: 'Review changes', definition }} accountLifetime={lifetime} onRequestClose={() => {}} />, {
            // Test Renderer supplies host geometry and DOM events used by the real dropdown and step card.
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {},
                removeEventListener() {},
                measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        disposals.push(() => screen.unmount());
        await flushHookEffects();
        expect(screen.findHostByTestId('workflow-builder')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-builder-sentence-if:gate');
        await screen.pressByTestIdAsync('workflow-builder-if-gate-summary');
        await screen.pressByTestIdAsync('workflow-builder-inspector-condition-test-trigger');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-builder-inspector-condition-test-not_exists')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-builder-inspector-condition-test-not_exists');
        await screen.pressByTestIdAsync('workflow-builder-step-io-close');
        expect(screen.findHostByTestId('workflow-builder-step-io-close')).toBeNull();
        for (const id of ['deep', 'quick']) {
            expect(screen.findHostByTestId(`workflow-builder-sentence-step:${id}`)).not.toBeNull();
            await screen.pressByTestIdAsync(`workflow-builder-sentence-step:${id}`);
            await flushHookEffects();
            expect(screen.findHostByTestId(`workflow-builder-sentence-step:${id}`)?.props.accessibilityState?.selected).toBe(true);
            const other = id === 'deep' ? 'quick' : 'deep';
            expect(screen.findHostByTestId(`workflow-builder-sentence-step:${other}`)?.props.accessibilityState?.selected).toBe(false);
        }
        await screen.pressByTestIdAsync('workflow-builder-sentence-step:deep');
        const composer = screen.findByType(ScopedAuthoringComposer);
        const composerRef = (composer.props as React.ComponentProps<typeof ScopedAuthoringComposer>).custody.ref;
        expect(readComposerPresentationSnapshot(composerRef)?.text).toBe('Review the change');
        const editedText = 'Review the change carefully';
        const caret = { start: 7, end: 10 };
        await act(async () => {
            const input = screen.findByType(AgentInput);
            input.props.onChangeText(editedText);
            input.props.inputPersistence.onSelectionChangePersist(caret, editedText.length);
        });
        expect(readComposerPresentationSnapshot(composerRef)).toMatchObject({ text: editedText, selection: caret });
        await screen.pressByTestIdAsync('workflow-builder-sentence-step:quick');
        await screen.pressByTestIdAsync('workflow-builder-sentence-step:deep');
        expect(readComposerPresentationSnapshot(composerRef)).toMatchObject({ text: editedText, selection: caret });
        expect(screen.findByType(AgentInput).props.value).toBe(editedText);
        await screen.pressByTestIdAsync('workflow-builder-open-editor');
        const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected the editor handoff');
        const editedBlocks = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId), lifetime.scope)?.draft?.blocks;
        expect(editedBlocks).toMatchObject([{
            kind: 'if', id: 'gate',
            when: { kind: 'not', condition: { kind: 'exists', value: { kind: 'input', name: 'goal' } } },
            then: [{ kind: 'step', id: 'deep', document: { text: editedText, references: [], attachments: [] } }],
            otherwise: [command('quick')],
        }]);
    });

    it('opens subject starters in place and retains their draft in the full editor without enrolling a trigger', async () => {
        await loadSyncSingletonForTests();
        let writes = 0;
        const account = await restoreServerAccountForTest({
            serverUrl: `https://subject-sentence-${crypto.randomUUID()}.test`, accountId: 'subject-sentence',
            request: homeRequest(async (_url, init) => {
                if (init?.method !== undefined && init.method !== 'GET' && !String(_url).includes('/query')) writes++;
                return json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });
            }),
        });
        disposals.push(() => account.dispose());
        const { router } = await import('expo-router');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>
            <ListPresentationProvider value="page">
            <SubjectTriggersSection subject={{ kind: 'service', machineId: 'machine-a', serviceId: 'web' }} subjectName="Web" />
            </ListPresentationProvider>
        </PluginSurfaceFocusEligibilityProvider>);
        disposals.push(() => screen.unmount());
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-add'), screen.getTextContent()).toBeTruthy());
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        for (const id of ['subject-triggers-add', 'subject-triggers-starter:healthFailed', 'subject-triggers-starter:nightly']) {
            const before = vi.mocked(router.push).mock.calls.length;
            await act(async () => screen.findByTestId(id)!.props.onPress());
            expect(screen.findByTestId('workflow-builder'), screen.getTextContent()).toBeTruthy();
            expect(vi.mocked(router.push).mock.calls).toHaveLength(before);
            expect(writes).toBe(0);
            await act(async () => screen.findByTestId('workflow-builder-open-editor')!.props.onPress());
            expect(vi.mocked(router.push).mock.calls).toHaveLength(before + 1);
            const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
            if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected a sentence route');
            const seed = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId));
            expect(seed).toMatchObject({ name: 'Web', initialView: 'sentence', project: { machineId: 'machine-a', directory: '~' } });
            expect(seed?.definition).toBeUndefined();
            if (id.endsWith('healthFailed')) expect(seed?.incompleteTriggers?.pending).toEqual([
                expect.objectContaining({ eventSeed: expect.objectContaining({ setupInput: expect.objectContaining({
                    serverId: account.serverId,
                    nativeSourceInstanceId: expect.stringMatching(/^health:/),
                }) }) }),
            ]);
            if (id.endsWith('nightly')) expect(seed?.triggers?.rows).toEqual([
                expect.objectContaining({ trigger: expect.objectContaining({ kind: 'schedule', schedule: expect.objectContaining({ scheduleExpr: '0 3 * * *' }) }) }),
            ]);
        }
        expect(writes).toBe(0);
    });
    it.each(['on', 'off', 'unread'] as const)('retries a failed Coming up read with its first page %s', async (firstPage) => {
        const enabled = firstPage === 'on';
        const failingRead = firstPage === 'unread' ? 1 : 2;
        await loadSyncSingletonForTests();
        const { SessionWorkComingUp } = await import('@/components/sessions/work/SessionWorkComingUp');
        const serverId = 'srv_coming-up-page';
        const sessionId = 'coming-up-session';
        const accountId = 'coming-up-account';
        const cursors: Array<string | undefined> = [];
        const scheduleRow = (automationId: string, on: boolean) => {
            const triggerId = `${automationId}-schedule`;
            return {
                automationId, triggerId, workflowDefinitionId: null, relation: 'direct', enabled: on,
                revision: 1, setUpBy: { accountId, displayName: null },
                summary: { kind: 'schedule', triggerId, enabled: on, nextRunAt: null,
                    schedule: { kind: 'interval', everyMs: 86400000, scheduleExpr: null, timezone: null } },
            };
        };
        const account = await restoreServerAccountForTest({
            serverUrl: `https://coming-up-page-${crypto.randomUUID()}.test`, serverIdentityId: serverId, accountId,
            request: homeRequest(async (_url, init) => {
                const query = init?.body ? JSON.parse(String(init.body)) : {};
                if (query.subject?.sessionId !== sessionId) return json({ automations: [], nextCursor: null });
                cursors.push(query.cursor);
                if (cursors.length === failingRead) return json({ error: 'temporarily_unavailable' }, 503);
                return json({ automations: [], skippedNotSharedCount: 0,
                    attached: query.cursor ? [scheduleRow('second', true)] : [scheduleRow('first', firstPage !== 'off')],
                    nextCursor: query.cursor ? null : 'next-page' });
            }),
        });
        disposals.push(() => account.dispose());
        const open = vi.fn();
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>
            <SessionWorkComingUp sessionId={sessionId} serverId={serverId} onOpenAutomations={open} />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            if (firstPage === 'unread') {
                await vi.waitFor(() => expect(screen.findByTestId('session-work-coming-up:retry')).not.toBeNull());
                expect(screen.findByTestId('session-work-coming-up:all')).toBeNull();
                await screen.pressByTestIdAsync('session-work-coming-up:retry');
                await vi.waitFor(() => expect(screen.findByTestId('session-work-coming-up:first')).not.toBeNull());
                expect(screen.findByTestId('session-work-coming-up:all')).not.toBeNull();
                return;
            }
            await vi.waitFor(() => expect(cursors).toEqual([undefined, 'next-page']));
            await vi.waitFor(() => expect(screen.findByTestId('session-work-coming-up:retry')).not.toBeNull());
            if (enabled) await vi.waitFor(() => expect(screen.findByTestId('session-work-coming-up:first')).not.toBeNull());
            else expect(screen.findByTestId('session-work-coming-up:first')).toBeNull();
            // The page that was read holds automations, switched off or not: the full list stays one press away.
            await screen.pressByTestIdAsync('session-work-coming-up:all');
            expect(open).toHaveBeenCalledOnce();
            await screen.pressByTestIdAsync('session-work-coming-up:retry');
            await vi.waitFor(() => expect(screen.findByTestId('session-work-coming-up:second')).not.toBeNull());
            expect(cursors).toEqual([undefined, 'next-page', 'next-page']);
            expect(screen.findByTestId('session-work-coming-up:all')).not.toBeNull();
            expect(screen.findByTestId('session-work-coming-up:retry')).toBeNull();
            if (enabled) await vi.waitFor(() => expect(screen.findByTestId('session-work-coming-up:first')).not.toBeNull());
        } finally {
            await screen.unmount();
        }
    });
    it('Session attachment reads follow the layout presentation owner', async () => {
        await loadSyncSingletonForTests();
        let reads = 0;
        const accountDetailsQuery = JSON.stringify(AutomationDefinitionDetailsRequestSchema.parse({ details: true }));
        const account = await restoreServerAccountForTest({
            serverUrl: `https://session-trigger-demand-${crypto.randomUUID()}.test`,
            serverIdentityId: 'srv_session-trigger-demand', accountId: 'session-trigger-demand',
            request: homeRequest(async (url, init) => {
                if (url.pathname === '/v3/automations/query') {
                    const query = AutomationDefinitionDetailsRequestSchema.safeParse(JSON.parse(String(init?.body)));
                    if (query.success && JSON.stringify(query.data) === accountDetailsQuery) reads++;
                }
                return json({ automations: [], nextCursor: null });
            }),
        });
        disposals.push(() => account.dispose());
        const sessionSection = { subject: { kind: 'session' as const, serverId: 'srv_session-trigger-demand', sessionId: 'demand-session' } };
        function SessionAttachmentRead() {
            useResourceAutomationsSection(sessionSection);
            return null;
        }
        const content = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented}>
            <SessionAttachmentRead />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(content(false));
        await flushHookEffects();
        expect(reads).toBe(0);
        await act(async () => screen.update(content(true)));
        await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
        await screen.unmount();
    });
    async function renderProjectAutomations(options: Readonly<{
        scheduleCount?: number;
        includePullRequests?: boolean;
        attachSchedule?: boolean;
        attachFileSchedule?: boolean;
        repositoryRead?: () => Promise<Response>;
    }> = {}) {
        await loadSyncSingletonForTests();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { readCurrentProjectAccountRows } = await import('@/sync/store/domains/projectAccountRows');
        const { projectWorkspaceRefV1 } = await import('@happier-dev/protocol/workspaces/workspaceRefResolutionV1');
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { WorkflowRepositoryDefinitionGetRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createArtifactStoreBoundary, createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { ModalProvider } = await import('@/modal');
        const automations = createWorkflowAutomationHttpBoundary();
        const workflow = 'repo:.happier/workflows/nightly.yaml';
        const definitionId = '10000000-0000-4000-8000-000000000001';
        const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Review', references: [], attachments: [] } }] });
        const home = { serverUrl: `https://project-triggers-${crypto.randomUUID()}.test`, serverIdentityId: 'srv_project_triggers',
            accountId: 'project-triggers' };
        const project = { id: 'suite-checkout', serverId: home.serverIdentityId, machineId: 'machine-1', rootPath: '/work/suite', createdAtMs: 1 };
        const other = { ...project, id: 'other-checkout', rootPath: '/work/other' };
        function detail(id: string, workflowDefinitionId: string, checkout: typeof project) {
            const row = createWorkflowAutomationDetailFixture({ id, revision: 1, workflowDefinitionId });
            return AutomationDefinitionDetailSchema.parse({ ...row,
                executionRecipe: { v: 2, templateVersion: 1, workflow: { t: 'plain', v: {
                    workspace: { directory: checkout.rootPath, workspaceRefId: checkout.id },
                    executionTarget: { kind: 'session' }, workflowTarget: { workflowDefinitionId,
                        owner: workflowDefinitionId === definitionId ? { kind: 'account', accountId: home.accountId } : null },
                } }, triggerEvidence: null },
            });
        }
        const schedule = (id: string, trigger: string, everyMs: number) => createWorkflowAutomationTriggerDetailFixture(id, {
            triggerId: AutomationTriggerIdSchema.parse(trigger),
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } },
        });
        const suite = { ...detail('suite', workflow, project), triggers: Array.from({ length: options.scheduleCount ?? 5 },
            (_, index) => schedule('suite', `suite-${index + 1}`, 86400000)) };
        automations.rows.set(suite.id, suite);
        automations.rows.set('other', { ...detail('other', workflow, other), triggers: [schedule('other', 'other-1', 86400000)] });
        if (options.includePullRequests) {
            const eventRef = { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 };
            const id = 'pull-requests';
            automations.rows.set(id, { ...detail(id, 'repo:.happier/workflows/preview.yaml', project),
                triggers: [createWorkflowAutomationTriggerDetailFixture(id, {
                    triggerId: AutomationTriggerIdSchema.parse('preview'),
                    trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'github:repository:327',
                        sourceContractVersion: 1, sourceConfig: { v: 1, repository: { repositoryId: '327', nameWithOwner: 'Acme/Widgets' } },
                        displayLabel: 'Acme/Widgets', filter: null, maximumObservationAgeMs: null,
                        observationTransport: { kind: 'checkpointedPull',
                            watcherMaterializationRef: { pluginId: eventRef.pluginId, machineId: 'observer', materializationId: 'preview' } },
                    },
                })],
            });
        }
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => home.accountId, encryptionMode: 'plain' });
        const accountSchedule = { ...detail('saved', definitionId, project), triggers: [schedule('saved', 'saved-1', 3600000)] };
        if (options.attachSchedule) {
            automations.rows.set(accountSchedule.id, accountSchedule);
            artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: definitionId, isDecrypted: true, title: 'Saved Account Workflow',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                rawHeader: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                    metadata: { title: 'Saved Account Workflow' } },
                body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
            }, home.accountId));
        }
        const attach = (row: typeof accountSchedule) => {
            const summary = summarizeWorkflowTriggerInputsV1(row).triggers[0]!;
            return { automationId: row.id, triggerId: summary.triggerId, relation: 'direct', workflowDefinitionId: row.workflowDefinitionId,
                revision: row.triggers[0]!.revision, summary, enabled: summary.enabled,
                setUpBy: { accountId: home.accountId, displayName: null } };
        };
        const attachments = { automations: [], attached: [
            ...(options.attachSchedule ? [attach(accountSchedule)] : []),
            ...(options.attachFileSchedule ? [attach(suite)] : []),
        ], nextCursor: null, skippedNotSharedCount: 0 };
        const repository = await createExternalActionAccountHttpBoundary({ ...home, machineId: 'machine-1',
            actionId: 'workflow.definition.get', tokenEpoch: 0, requesterInvocation: 'optional',
            execute: input => {
                const { workflow } = WorkflowRepositoryDefinitionGetRequestV1Schema.parse(input);
                return { workflow, path: workflow.slice('repo:'.length), digest: 'a'.repeat(64), consent: 'trusted',
                    yaml: 'version: 1\n', document: { kind: 'happier.workflow', version: 1, definition } };
            },
        });
        const fallback = homeRequest(async () => json(attachments));
        const token = createAccountTokenForTests(home.accountId, { currentAccount: true });
        const account = await restoreServerAccountForTest({ ...home, credentials: { token }, request: async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/account/project-rows/list') return json(createPlainProjectAccountRowListFixture({ workspaceRefs: [project, other] }));
            if (parsed.pathname === '/v3/automations/query') {
                const query = JSON.parse(String(init?.body));
                if ('subject' in query) return json(attachments);
                if (query.details === true && options.repositoryRead) return options.repositoryRead();
            }
            // The held Account page and its details answer. This test Home can't serve a redundant single-set read.
            if (parsed.pathname === '/v3/automations/saved' || parsed.pathname === '/v3/automations/suite') {
                return json({ error: 'temporarily_unavailable' }, 503);
            }
            return await automations.handle(parsed, init) ?? await artifacts.handle(parsed.pathname + parsed.search, init)
                ?? await repository.handle(parsed, init) ?? await fallback(url, init);
        } });
        disposals.push(() => account.dispose());
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the Project Account lifetime');
        const { serverId } = lifetime.scope;
        await waitForHomeGovernance(() => {
            expect(readCurrentProjectAccountRows(storage.getState())?.workspaceRefs.map(ref => ref.id).sort()).toEqual([other.id, project.id]);
        });
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
            <SubjectTriggersSection subject={{ kind: 'project', serverId, projectKey: projectWorkspaceRefV1(project).projectKey }}
                accountLifetime={lifetime} subjectName="Suite" presentation="widget" />
        </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
        disposals.push(() => screen.unmount());
        return screen;
    }

    it('shows all five schedules and a pull request trigger for this Project, deduplicating the attached schedule', async () => {
        const { TriggerRow } = await import('./TriggerRow');
        const screen = await renderProjectAutomations({ includePullRequests: true, attachFileSchedule: true });
        await waitForHomeGovernance(() => {
            for (let index = 1; index <= 5; index++) expect(screen.findByTestId(`subject-triggers:suite:suite-${index}`)).not.toBeNull();
        });
        expect(screen.findByTestId('subject-triggers:pull-requests:preview')).not.toBeNull();
        expect(screen.findByTestId('subject-triggers:other:other-1')).toBeNull();
        expect(screen.findAllByType(TriggerRow).filter(row => row.props.testID === 'subject-triggers:suite:suite-1')).toHaveLength(1);
    });

    it('opens both a saved Account schedule attached to the Project and a repository file schedule', async () => {
        const { TriggerPopover } = await import('./TriggerPopover');
        const screen = await renderProjectAutomations({ scheduleCount: 1, attachSchedule: true });
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers:suite:suite-1')).not.toBeNull());
        for (const [id, everyMs] of [['saved:saved-1', 3600000], ['suite:suite-1', 86400000]] as const) {
            await screen.pressByTestIdAsync(`subject-triggers:${id}`);
            await waitForHomeGovernance(() => expect(screen.findAllByType(TriggerPopover).map(node => node.props.initial?.when), id)
                .toMatchObject([{ kind: 'schedule', everyMs }]));
            await act(async () => screen.findByType(TriggerPopover).props.onRequestClose());
        }
    });

    it('keeps the attached Project schedule visible during the repository read and beside its failure', async () => {
        const started = createDeferred<void>();
        const finish = createDeferred<void>();
        const screen = await renderProjectAutomations({ attachSchedule: true, repositoryRead: async () => {
            started.resolve();
            await finish.promise;
            return json({ error: 'temporarily_unavailable' }, 503);
        } });
        await started.promise;
        const attachedId = 'subject-triggers:saved:saved-1';
        await waitForHomeGovernance(() => expect(screen.findByTestId(attachedId)).not.toBeNull());
        expect(screen.findByTestId('subject-triggers-read')).toBeNull();

        await act(async () => finish.resolve());
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-read-action')).not.toBeNull());
        expect(screen.findByTestId(attachedId)).not.toBeNull();
        expect(screen.findByTestId('subject-triggers:suite:suite-1')).toBeNull();
    });

    it('resource attachment reads follow the layout presentation owner without an active prop', async () => {
        await loadSyncSingletonForTests();
        let reads = 0;
        const account = await restoreServerAccountForTest({
            serverUrl: `https://subject-trigger-demand-${crypto.randomUUID()}.test`,
            accountId: 'subject-trigger-demand',
            request: homeRequest(async (url, init) => {
                // Bootstrap's managed-target migration shares this endpoint; only the
                // selected-subject query belongs to the mounted section.
                if (url.pathname === '/v3/automations/query'
                    && 'subject' in JSON.parse(String(init?.body))) reads++;
                return json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });
            }),
        });
        disposals.push(() => account.dispose());
        const subject = { kind: 'machine' as const, machineId: 'demand-machine' };
        const content = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented}>
            <SubjectTriggersSection subject={subject} subjectName="Demand Machine" />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(content(false));
        await flushHookEffects();
        expect(reads).toBe(0);
        await act(async () => screen.update(content(true)));
        await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
        await screen.unmount();
    });
    it.each([
        { surface: 'triggers', failure: 'offline', Component: AccountTriggersSection, readId: 'account-triggers-read', retryId: 'account-triggers-read-retry', sectionId: 'workflows-column:group:triggers' },
        { surface: 'triggers', failure: 'unavailable', Component: AccountTriggersSection, readId: 'account-triggers-read', retryId: 'account-triggers-read-retry', sectionId: 'workflows-column:group:triggers' },
    ] as const)('keeps $surface visible after a $failure read and retries through its Account owner', async ({ failure, Component, readId, retryId, sectionId }) => {
        await loadSyncSingletonForTests();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        let fail = false;
        let gate = createDeferred<void>();
        let reads = 0;
        const account = await restoreServerAccountForTest({
            serverUrl: `https://account-trigger-read-${crypto.randomUUID()}.test`,
            accountId: 'account-trigger-read',
            request: homeRequest(async () => {
                // Only this Account read fails; readiness keeps its own HTTP contract.
                reads++;
                await gate.promise;
                if (fail && failure === 'offline') throw new TypeError('Failed to fetch');
                return fail ? json({ error: 'temporarily_unavailable' }, 503)
                    : json({ automations: [], nextCursor: null });
            }),
        });
        disposals.push(() => account.dispose());
        // Establish an empty successful observation before the offline remount,
        // matching the browser's previously hidden empty Account section.
        const initial = await renderScreen(<Component />);
        await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
        // Empty secondary sections reserve no body while their first read is pending.
        expect(initial.findByTestId(readId)).toBeNull();
        expect(initial.findByTestId(sectionId)).toBeNull();
        await act(async () => gate.resolve());
        await vi.waitFor(() => expect(storage.getState().workflowTriggerSetIdsByQuery[
            'account_inline'
        ]).toEqual([]));
        await vi.waitFor(() => expect(initial.findByTestId(readId)).toBeNull());
        await initial.unmount();

        fail = true;
        gate = createDeferred<void>();
        const beforeRemount = reads;
        const warm = await renderScreen(<Component />);
        await flushHookEffects();
        expect(reads).toBe(beforeRemount);
        expect(warm.findByTestId(sectionId)).toBeNull();
        await warm.unmount();

        // A Home change invalidates the held empty result before this mount.
        await act(async () => publishHomeAccountChange(account.serverId, undefined, { changeKinds: ['automation'] }));
        const screen = await renderScreen(<Component />);
        disposals.push(() => screen.unmount());
        await vi.waitFor(() => expect(reads).toBeGreaterThan(beforeRemount));
        expect(screen.findByTestId(readId)).toBeNull();
        await act(async () => gate.resolve());
        await vi.waitFor(() => expect(screen.findByTestId(retryId)).not.toBeNull());
        expect(screen.getTextContent()).toContain('workflows.triggers.section.accountLoadFailed');
        expect(screen.findByTestId(sectionId)).not.toBeNull();

        fail = false;
        const beforeRetry = reads;
        await screen.pressByTestIdAsync(retryId);
        await vi.waitFor(() => expect(reads).toBeGreaterThan(beforeRetry));
        await flushHookEffects();
        await vi.waitFor(() => expect(screen.findByTestId(readId)).toBeNull());
        expect(screen.findByTestId(sectionId)).toBeNull();
    });
});

describe('Resource Automations section read states', () => {
    it.each([
        { kind: 'github', deployment: 'https://github.com',
            eventRef: { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 },
            sourceInstanceId: 'github:repository:327' },
        { kind: 'bitbucket', deployment: 'https://bitbucket.org',
            eventRef: { pluginId: 'happier.scm.forge.bitbucket', localId: 'automation/pull-request-lifecycle-v1' },
            sourceInstanceId: 'bitbucket:repository:75a04543-c822-4a05-acac-61324246633c' },
    ] as const)('shows exact $kind PR triggers on a linked Session and reopens its toggled lifecycle trigger', async ({
        kind: forgeKind, deployment, eventRef, sourceInstanceId,
    }) => {
        await loadSyncSingletonForTests();
        const { ModalProvider } = await import('@/modal');
        const { TriggerPopover } = await import('./TriggerPopover');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        const automations = createWorkflowAutomationHttpBoundary();
        const accountId = 'linked-pr-triggers';
        const sessionId = 'linked-pr-session';
        const serverId = 'srv_linked-pr-home';
        const repository = { kind: forgeKind, deployment, repository: 'acme/widgets' };
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'action', id: 'notice',
            actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'PR changed' } } }] });
        for (const [id, number, nameWithOwner] of [
            ['selected', 4, 'Acme/Widgets'],
            ['sibling', 5, 'Acme/Widgets'],
            ['repository-wide', null, 'Acme/Widgets'],
            ['other-repository', 4, 'Acme/Other'],
        ] as const) {
            const automationId = `pr-${id}`;
            automations.rows.set(automationId, { ...createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, definition }),
                managedTarget: null, scopeSessionId: sessionId, triggers: [createWorkflowAutomationTriggerDetailFixture(automationId, {
                    triggerId: AutomationTriggerIdSchema.parse(`${id}-event`), trigger: {
                        kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId, sourceContractVersion: 1,
                        sourceConfig: { v: 1, repository: { repositoryId: id === 'other-repository' ? '328' : '327', nameWithOwner } },
                        displayLabel: nameWithOwner, filter: number === null ? null : { v: 1,
                            all: [{ field: '/pullRequest/number', op: 'eq', value: number }] },
                        maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
                            watcherMaterializationRef: { pluginId: eventRef.pluginId, machineId: 'observer', materializationId: 'watcher' } },
                    },
                })],
            });
        }
        for (const [kind, number] of [['prComment', 4], ['ciFailed', 4], ['prComment', 5]] as const) {
            const automationId = `${kind}-${number}`;
            const triggerId = AutomationTriggerIdSchema.parse(`${automationId}-trigger`);
            automations.rows.set(automationId, { ...createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, definition }),
                managedTarget: null, scopeSessionId: sessionId, triggers: [AutomationTriggerDetailSchema.parse({
                    id: triggerId, kind, enabled: true, sourceSessionId: sessionId, revision: 0, createdAt: 1, updatedAt: 1,
                    triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain', binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: kind },
                        definition: { kind, pullRequest: { repository: 'acme/widgets', number } },
                    })),
                })],
            });
        }
        const account = await restoreServerAccountForTest({ serverUrl: `https://linked-pr-${crypto.randomUUID()}.test`,
            serverIdentityId: serverId, accountId, request: async (url, init) => {
                const parsed = new URL(String(url));
                if (parsed.pathname === '/v3/automations/query' && init?.method === 'POST' && JSON.parse(String(init.body)).subject?.kind === 'session') {
                    return json({ automations: [], nextCursor: null, skippedNotSharedCount: 0,
                        attached: [...automations.rows.values()].flatMap(row => summarizeWorkflowTriggerInputsV1(row).triggers.map(summary => ({
                            automationId: row.id, triggerId: summary.triggerId, relation: 'direct', workflowDefinitionId: null,
                            revision: row.triggers[0]!.revision, summary, enabled: summary.enabled,
                            setUpBy: { accountId, displayName: null },
                        }))),
                    });
                }
                return await automations.handle(parsed, init) ?? await homeRequest(async () => json({ automations: [], nextCursor: null }))(url, init);
            },
        });
        disposals.push(() => account.dispose());
        getStorage().getState().applySessions([createSessionFixture({ id: sessionId, serverId, metadataLayoutVersion: 1,
            ownerMetadataView: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: 'machine-1' },
        })]);
        const lifetime = captureActiveServerAccountScopeLifetime();
        const sectionProps = { subject: { kind: 'session' as const, serverId, sessionId }, subjectName: 'Linked Session', accountLifetime: lifetime };
        const scope = { repository, number: 4, lifecycleEvent: eventRef };
        const surface = (prOnly: boolean) => <ModalProvider><PluginSurfaceFocusEligibilityProvider active>
            <ListPresentationProvider value="page"><SubjectTriggersSection {...sectionProps}
                {...(prOnly ? { pullRequestScope: scope } : {})} /></ListPresentationProvider>
        </PluginSurfaceFocusEligibilityProvider></ModalProvider>;
        const screen = await renderScreen(surface(false));
        disposals.push(() => screen.unmount());
        const selected = 'subject-triggers:pr-selected:selected-event';
        const sibling = 'subject-triggers:pr-sibling:sibling-event';
        const repositoryWide = 'subject-triggers:pr-repository-wide:repository-wide-event';
        const otherRepository = 'subject-triggers:pr-other-repository:other-repository-event';
        const siblingComment = 'subject-triggers:prComment-5:prComment-5-trigger';
        await waitForHomeGovernance(() => expect(screen.findByTestId(repositoryWide)).not.toBeNull());
        for (const unrelated of [sibling, repositoryWide, otherRepository, siblingComment]) {
            expect(screen.findByTestId(unrelated)).not.toBeNull();
        }
        await act(async () => screen.update(surface(true)));
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId(selected)).not.toBeNull();
            for (const kind of ['prComment', 'ciFailed']) {
                expect(Boolean(screen.findByTestId(`subject-triggers:${kind}-4:${kind}-4-trigger`))).toBe(forgeKind === 'github');
            }
        });
        for (const unrelated of [sibling, repositoryWide, otherRepository, siblingComment]) {
            expect(screen.findByTestId(unrelated)).toBeNull();
        }
        if (forgeKind === 'github') {
            for (const kind of ['prComment', 'ciFailed']) {
                await screen.pressByTestIdAsync(`subject-triggers:${kind}-4:${kind}-4-trigger`);
                await waitForHomeGovernance(() => {
                    expect(screen.findByTestId('workflows-column-trigger-popover-pull-request')).not.toBeNull();
                    expect(screen.getTextContent()).toContain('#4');
                });
                await act(async () => screen.findByType(TriggerPopover).props.onRequestClose());
            }
        }
        await act(async () => screen.findByTestId(`${selected}-switch`)!.props.onValueChange(false));
        await waitForHomeGovernance(() => expect(automations.rows.get('pr-selected')?.triggers[0]?.enabled).toBe(false));
        expect(automations.rows.get('pr-sibling')?.triggers[0]?.enabled).toBe(true);
        await act(async () => screen.update(<ModalProvider />));
        await act(async () => screen.update(surface(true)));
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${selected}-switch`)?.props.value).toBe(false));
        await screen.pressByTestIdAsync(selected);
        await waitForHomeGovernance(() => expect(screen.findByType(TriggerPopover).props.eventEdit)
            .toEqual({ automationId: 'pr-selected', triggerId: 'selected-event' }));
    });

    it.each(['work-add', 'exact-turn', 'hook-work-add'] as const)('opens %s through the shared Session sentence and retains its typed intake in the full editor', async (source) => {
        await loadSyncSingletonForTests();
        const account = await restoreServerAccountForTest({
            serverUrl: `https://shared-session-entry-${crypto.randomUUID()}.test`,
            serverIdentityId: 'srv_shared-session-home', accountId: 'shared-session-entry',
            request: homeRequest(async () => json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 })),
        });
        disposals.push(() => account.dispose());
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { router } = await import('expo-router');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const subject = { kind: 'session' as const, serverId: 'srv_shared-session-home', sessionId: 'shared-session' };
        const exactTurnPrefill = source === 'exact-turn' ? { sourceSessionId: subject.sessionId,
            sourceServerId: subject.serverId, sourceTurnId: 'observed-turn', events: ['parentTurnCompleted'] as const } : undefined;
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        // Work's + › Add a trigger arrives as the route's one-shot token; the exact turn as its prefill.
        const openNewToken = source === 'exact-turn' ? undefined : 'press-1';
        const sectionProps = { subject, subjectName: 'Shared Session', accountLifetime: lifetime, openNewToken, exactTurnPrefill };
        function MountedSessionIntake() {
            const automations = useResourceAutomationsSection(sectionProps);
            return <SubjectTriggersSectionContent {...sectionProps} automations={automations} />;
        }
        const content = () => <PluginSurfaceFocusEligibilityProvider active>
            <ListPresentationProvider value="page">
                {source === 'work-add' ? <SubjectTriggersSection {...sectionProps} /> : <MountedSessionIntake />}
            </ListPresentationProvider>
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(content());
        disposals.push(() => screen.unmount());
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-builder'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-builder-open-editor');
        const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected shared sentence editor route');
        const seed = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId));
        expect(seed).toMatchObject({ lifetimeSession: { sessionId: subject.sessionId },
            startContext: { session: { subject } }, triggers: { rows: [expect.objectContaining({ trigger: expect.objectContaining({
                kind: 'sessionLifecycle', subject,
                policy: source === 'exact-turn' ? { kind: 'currentTurn', sourceTurnId: 'observed-turn' } : { kind: 'everyMatch' },
            }) })] } });
        if (source === 'exact-turn') {
            await act(async () => screen.update(content()));
            expect(screen.findByTestId('workflow-builder')).toBeNull();
        }
    });

    it('opens Folder Watch setup on the Machine selected by its subject starter', async () => {
        await loadSyncSingletonForTests();
        const account = await restoreServerAccountForTest({
            serverUrl: `https://folder-subject-${crypto.randomUUID()}.test`, accountId: 'folder-subject',
            request: homeRequest(async () => json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 })),
        });
        disposals.push(() => account.dispose());
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>
            <ListPresentationProvider value="page">
                <SubjectTriggersSection subject={{ kind: 'machine', machineId: 'files-machine' }} subjectName="Files" />
            </ListPresentationProvider>
        </PluginSurfaceFocusEligibilityProvider>);
        disposals.push(() => screen.unmount());
        await waitForHomeGovernance(() => expect(screen.findByTestId('subject-triggers-starter:nightly')).not.toBeNull());
        const starter = screen.findByTestId('subject-triggers-starter:folderWatch');
        expect(starter).not.toBeNull();
        const restorePopoverGlobals = withPopoverWebGlobals();
        disposals.unshift(async () => restorePopoverGlobals());
        await act(async () => starter!.props.onPress());
        await screen.pressByTestIdAsync('workflow-builder-open-editor');
        const { router } = await import('expo-router');
        const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected the Folder Watch draft route');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const seed = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId));
        expect(seed?.incompleteTriggers?.pending).toMatchObject([{ eventSeed: {
            eventRef: { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' },
            monitoringMachineId: 'files-machine', setupInput: { v: 1, machineId: 'files-machine' },
        } }]);
    });

    it('keeps its place while the first read is pending and offers Retry in place when it fails', async () => {
        await loadSyncSingletonForTests();
        let fail = true;
        let gate = createDeferred<void>();
        let reads = 0;
        const account = await restoreServerAccountForTest({
            serverUrl: `https://subject-trigger-states-${crypto.randomUUID()}.test`,
            accountId: 'subject-trigger-states',
            request: homeRequest(async (url, init) => {
                if (url.pathname === '/v3/automations/query' && 'subject' in JSON.parse(String(init?.body))) {
                    reads++;
                    await gate.promise;
                    if (fail) return json({ error: 'temporarily_unavailable' }, 503);
                    return json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });
                }
                return json({ automations: [], nextCursor: null });
            }),
        });
        disposals.push(() => account.dispose());
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>
            <ListPresentationProvider value="page">
                <SubjectTriggersSection subject={{ kind: 'machine', machineId: 'machine-states' }} subjectName="Studio" />
            </ListPresentationProvider>
        </PluginSurfaceFocusEligibilityProvider>);
        disposals.push(() => screen.unmount());
        await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
        // Pending: the section is already there, holding placeholder rows rather than appearing later.
        expect(screen.findByTestId('subject-triggers')).not.toBeNull();
        expect(screen.findByTestId('subject-triggers-read')).not.toBeNull();
        expect(screen.findByTestId('subject-triggers-read-retry')).toBeNull();
        await act(async () => gate.resolve());
        await vi.waitFor(() => expect(screen.findByTestId('subject-triggers-read-retry')).not.toBeNull());
        expect(screen.getTextContent()).toContain('workflows.triggers.section.automationsLoadFailed');
        expect(screen.findByTestId('subject-triggers-starter:nightly')).toBeNull();

        fail = false;
        gate = createDeferred<void>();
        gate.resolve();
        const beforeRetry = reads;
        await screen.pressByTestIdAsync('subject-triggers-read-retry');
        await vi.waitFor(() => expect(reads).toBeGreaterThan(beforeRetry));
        await vi.waitFor(() => expect(screen.findByTestId('subject-triggers-starter:nightly')).not.toBeNull());
        expect(screen.findByTestId('subject-triggers-read')).toBeNull();
    });
});

describe('Account triggers while the Account is still being established', () => {
    it('read as loading rather than failed until the Account arrives, then settle without a retry', async () => {
        await loadSyncSingletonForTests();
        // Right after sign-in the app mounts before any Account scope exists: nothing has failed yet.
        const screen = await renderScreen(<AccountTriggersSection first />);
        expect(screen.findByTestId('account-triggers-read')).not.toBeNull();
        expect(screen.findByTestId('account-triggers-read-retry')).toBeNull();
        expect(screen.getTextContent()).not.toContain('workflows.triggers.section.accountLoadFailed');

        const account = await restoreServerAccountForTest({
            serverUrl: `https://account-trigger-hydrating-${crypto.randomUUID()}.test`,
            accountId: 'account-trigger-hydrating',
            request: homeRequest(async () => json({ automations: [], nextCursor: null })),
        });
        disposals.push(() => account.dispose());
        await vi.waitFor(() => expect(screen.findByTestId('account-triggers-read')).toBeNull());
        expect(screen.getTextContent()).not.toContain('workflows.triggers.section.accountLoadFailed');
        await screen.unmount();
    });
});

describe('Account triggers while the Home reconnects', () => {
    it('keeps a settled read failure actionable while reconnecting and retries once the Home answers', async () => {
        await loadSyncSingletonForTests();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        let reads = 0;
        const account = await restoreServerAccountForTest({
            serverUrl: `https://account-trigger-connecting-${crypto.randomUUID()}.test`,
            accountId: 'account-trigger-connecting',
            request: homeRequest(async () => { reads++; return json({ error: 'temporarily_unavailable' }, 503); }),
        });
        disposals.push(() => account.dispose());
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
        disposals.push(async () => { publishAppliedActiveServerRuntimeAvailability(false); });
        const screen = await renderScreen(<AccountTriggersSection first />);
        // The Home is unreachable and the read fails: that is a settled failure with its retry.
        await vi.waitFor(() => expect(screen.findByTestId('account-triggers-read-retry')).not.toBeNull());

        // Reconnecting does not erase an already-settled failure or its recovery control.
        // The owner-level trigger-read suite covers the same retained-failure contract.
        await act(async () => storage.setState({ endpointStatus: 'connecting', socketStatus: 'connecting' }));
        expect(screen.findByTestId('account-triggers-read-retry')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.triggers.section.accountLoadFailed');

        // Once the Home has answered the read is made again, and a failure that persists is reported.
        const beforeSettled = reads;
        await act(async () => storage.setState({ endpointStatus: 'online', socketStatus: 'connected' }));
        await vi.waitFor(() => expect(screen.findByTestId('account-triggers-read-retry')).not.toBeNull());
        expect(reads).toBeGreaterThan(beforeSettled);
        await screen.unmount();
    });
});
