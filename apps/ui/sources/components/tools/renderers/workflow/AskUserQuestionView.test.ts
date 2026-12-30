import '@/agents/registry/registryUiBehavior';
import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { ToolCall } from "@happier-dev/session-core/messages";
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { listPendingRequestListsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { createSessionFixture, makeToolCall, makeToolViewProps } from '@/dev/testkit';
import {
    changeTextTestInstance,
    createDeferred,
    findTestInstanceByTypeContainingText,
    pressTestInstanceAsync,
    createTestSessionTranscriptSource,
    renderScreen as renderAppScreen,
    renderWithSessionTranscriptSource,
    standardCleanup,
} from '@/dev/testkit';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    clearProjectedAgentUiBehaviorDescriptors,
} from '@/agents/registry/agentUiBehaviorProjection';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineFixture, createRootLayoutFeaturesResponse } from '@/dev/testkit';
import { PluginProjectionV2Schema, DaemonContributionRegistryProjectionDescribeResponseSchema, DaemonPluginSettingsGetRequestSchema, DaemonPluginSettingsSetRequestSchema, DaemonPluginSettingsGetResponseSchema, DaemonPluginSettingsSetResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginAccountSettingsMutationRequestV1Schema, PluginAccountSettingsReadResponseV1Schema, PluginAccountSettingsMutationResponseV1Schema } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentsListActionOutputV1Schema, PluginAvailabilityMaterializationsReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { HappyError } from '@/utils/errors/errors';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { InlineQuestionSet, QuestionSendGroup, useInlineQuestionSendGroup } from './QuestionSendGroup';
import { PresentedQuestionRequest } from './useQuestionForm';
import { isComposerTrayQuestion } from './askUserQuestionCardState';
import { listPendingUserActionRequests } from '@/utils/sessions/sessionUtils';
import { deriveTranscriptInteractionFromSession, type TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';


Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const sessionDeny = vi.fn();
const sendMessage = vi.fn();
const sessionAllowWithAnswers = vi.fn();
type QuestionRpcFailure = Readonly<{ name: 'PluginError'; code: string; message: string; retryable: boolean }>
    | Readonly<{ ok: false; errorCode: string; requestId: string }>;
let questionRpcFailure: QuestionRpcFailure | null = null;
let retainQuestionAnswer = false;
let retainedQuestionAcknowledgement: ReturnType<typeof createDeferred<void>> | undefined;
const retainedQuestionFrames: unknown[] = [];
let readTestInteraction: () => TranscriptInteraction = () => ({ canSendMessages: true, canApprovePermissions: true });
const questionRpcRequests: unknown[] = [];
const readRequestOutcome = vi.fn<(requestId: string) => Promise<'pending' | 'settled'>>();
const pluginSettingsRecords = new Map<string, { revision: number; values: Record<string, unknown> }>();
const daemonSettingRequests: unknown[] = [];
const daemonProjectionRequests: unknown[] = [];
let daemonSettingValues: Record<string, unknown> = {};
let daemonSessionAttachSupported = true;
let supportsAnswersInPermission = true;
let activeAskUserQuestionRequest: { tool: string; kind?: 'user_action'; source?: string; turnId?: string } | null = null;
let activeAskUserQuestionRequestId = 'toolu_1';
const askUserQuestionSessionState = vi.hoisted(() => ({
    current: null as Record<string, unknown> | null,
}));
function readSessionFixture() {
    const session = createSessionFixture({
        id: 's1', serverId: account.serverId, active: true,
        metadata: {
            path: '/repo', host: 'tester.local',
            terminal: { mode: 'zellij', controlServiceabilityV1: { v: 1, attachmentId: 'question-attachment', state: 'servable', observedAt: 1 } },
            machineId: 'machine-1',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
        },
        agentState: {
            capabilities: { askUserQuestionAnswersInPermission: supportsAnswersInPermission },
            requests: activeAskUserQuestionRequest
                ? { [activeAskUserQuestionRequestId]: {
                    ...activeAskUserQuestionRequest, arguments: {}, createdAt: 1,
                } } : {},
        },
        ...askUserQuestionSessionState.current,
    });
    const owner = readSessionOwnerMetadataView(session);
    if (owner && !owner.terminal) {
        const key = session.metadataLayoutVersion === 1 ? 'ownerMetadataView' : 'metadata';
        session[key] = { ...owner, path: owner.path || '/repo', terminal: { mode: 'zellij', controlServiceabilityV1: {
            v: 1, attachmentId: 'question-attachment', state: 'servable', observedAt: 1,
        } } };
    }
    return session;
}

async function renderScreen(element: React.ReactElement) {
    const props = element.props as Readonly<{ serverId?: string; session?: ReturnType<typeof createSessionFixture> }>;
    const read = () => props.session ?? readSessionFixture();
    await act(async () => {
        storage.setState({ sessions: { s1: readSessionFixture() } });
        const machine = storage.getState().machines['machine-1'];
        if (!machine?.metadata) throw new Error('Question machine fixture must carry admitted metadata');
        // The Account harness already hydrated this row through the real reader.
        // Retain its transport facts when varying the attached-terminal boundary.
        storage.getState().applyMachines([{ ...machine,
            metadata: { ...machine.metadata, daemonTerminalSessionAttachSupported: daemonSessionAttachSupported },
        }], true, { sourceServerId: account.serverId });
        const metadata = readSessionOwnerMetadataView(read());
        if (metadata?.machineId && read().serverId === account.serverId) {
            const projection = await loadDaemonMergedProjectionCacheEntry({ sections: 'complete', machineId: metadata.machineId, serverId: read().serverId });
            expect(projection?.kind, JSON.stringify({
                reason: projection?.kind === 'error' ? projection.reason : null,
                requests: daemonProjectionRequests,
            })).toBe('ready');
        }
    });
    const source = createTestSessionTranscriptSource({
        sessionId: 's1', serverId: props.serverId ?? read().serverId ?? null,
        interaction: readTestInteraction(),
        actions: {
            answerUserAction: (params) => sessionAllowWithAnswers(params),
            respondToPermission: (params) => sessionDeny(params),
            abort: async () => {}, submitMessage: (params) => sendMessage(params),
            readRequestOutcome: (requestId) => readRequestOutcome(requestId),
        },
        navigate: () => {},
    });
    const wrap = (child: React.ReactElement) => React.createElement(ModalProvider, {
        children: React.createElement(AppPaneProvider, { children: child }),
    });
    const screen = await renderWithSessionTranscriptSource(wrap(element), {
        ...source,
        useAgentState: () => read().agentState,
        useArchivedAt: () => read().archivedAt ?? null,
        usePendingRequests: () => listPendingRequestListsFromSession(read(), []),
        useMetadata: () => readSessionOwnerMetadataView(read()),
    });
    const update = screen.update;
    return Object.assign(screen, { update: (next: React.ReactElement) => update(wrap(next)) });
}
function createQuestionDaemonProjection() {
    const identities = {
        claude: { pluginId: 'happier.agent.claude', localId: 'claude' },
        'acme.review': { pluginId: 'acme.review', localId: 'review' },
    };
    const fields = {
        'happier.agent.claude': [
            { id: 'claudeUnifiedTerminalWorkspaceTrust', allowedValues: ['ask_every_time', 'always_trust_happier_workspaces', 'always_reject_happier_workspaces'] },
            { id: 'claudeUnifiedTerminalResumeChoice', allowedValues: ['ask_every_time', 'resume_from_summary', 'resume_full_session'] },
        ],
        'acme.review': [{ id: 'reviewScopePreference', allowedValues: ['ask_every_time', 'always_include'] }],
    };
    return PluginProjectionV2Schema.parse({
        v: 2, generation: 1,
        installedPackagesById: Object.fromEntries(Object.keys(fields).map(pluginId => [
            pluginId, { id: pluginId, displayName: pluginId, enabled: true, source: { kind: 'local', locator: '/plugins' } },
        ])),
        agentsById: Object.fromEntries(Object.entries(identities).map(([id, identity]) => [id, { id, identity }])),
        settingsById: Object.fromEntries(Object.values(identities).map(identity => [
            `${identity.pluginId}.settings`, {
                id: `${identity.pluginId}.settings`, pluginId: identity.pluginId, version: 1, title: 'Remembered choices',
                scope: { kind: 'account' }, presentation: { sections: [], subagentSections: [] },
                target: { kind: 'agent', agent: identity },
                fields: fields[identity.pluginId as keyof typeof fields].map(field => ({
                    id: field.id, kind: 'settings.field', version: '1.0.0', displayKey: field.id,
                    valueType: 'string', valueSchema: { type: 'string', enum: field.allowedValues }, control: 'select',
                    secretCustody: null, redaction: 'none',
                })),
            },
        ])),
    });
}
let daemonProjection = createQuestionDaemonProjection();

vi.mock('react-native', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    // RN Web observes empty-string View children before React's host renderer drops them.
    return (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ View });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { DEFAULT_THEME_STYLE_SCALES } = await import('@/theme/themeStyleScales');
    return createUnistylesMock({ theme: { radius: DEFAULT_THEME_STYLE_SCALES.borderRadius } });
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));
// The app owns errors and modal lifetime beneath Radix's DOM boundary.
vi.mock('@/components/ui/popover/Popover', async original =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(original));
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

// Load the real owner after boundary setup so cold module evaluation is outside a test and its act lifetime.
const account = createProviderSettingsAccountHarness();
const homes = account.home;
installDisconnectedServerSocketBoundary((socket) => {
    configureConnectedServerSocketBoundary(socket);
    socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, raw: unknown) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) {
            throw new Error('Malformed question daemon RPC');
        }
        const method = raw.method.slice(raw.method.indexOf(':') + 1);
        if (method === RPC_METHODS.SESSION_USER_ACTION_ANSWER) {
            questionRpcRequests.push(raw.params);
            if (retainQuestionAnswer && 'pendingAnswerLocalId' in raw && typeof raw.pendingAnswerLocalId === 'string') {
                retainedQuestionFrames.push(raw);
                await retainedQuestionAcknowledgement?.promise;
                return { ok: true, pendingAnswerLocalId: raw.pendingAnswerLocalId };
            }
            return { ok: true, result: questionRpcFailure };
        }
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            daemonProjectionRequests.push(raw.params);
            return { ok: true, result: DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: daemonProjection }) };
        }
        if (method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET) {
            const request = DaemonPluginSettingsGetRequestSchema.parse(raw.params);
            return { ok: true, result: DaemonPluginSettingsGetResponseSchema.parse({
                protocolVersion: 1, pluginId: request.pluginId, scope: request.scope,
                revision: 'revision-1', values: daemonSettingValues, redactedKeys: [],
            }) };
        }
        if (method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET) {
            const request = DaemonPluginSettingsSetRequestSchema.parse(raw.params);
            daemonSettingRequests.push(request);
            if (request.mutation.kind !== 'set') throw new Error('Expected a remembered setting value');
            daemonSettingValues = { ...daemonSettingValues, [request.fieldId]: request.mutation.value };
            return { ok: true, result: DaemonPluginSettingsSetResponseSchema.parse({
                status: 'applied', snapshot: {
                    protocolVersion: 1, pluginId: request.pluginId, scope: request.scope,
                    revision: 'revision-2', values: daemonSettingValues, redactedKeys: [],
                },
            }) };
        }
        return { ok: false, error: 'RPC method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
    });
});
const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { WebAlertModal } = await import('@/modal/components/WebAlertModal');
const { readSessionTerminalMode } = await import('@/components/sessions/terminal/sessionTerminalMode');
const { loadDaemonMergedProjectionCacheEntry, clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjection');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const initialStorageState = storage.getState();
const initialAppliedSnapshot = getAppliedActiveServerSnapshot();
const initialAppliedRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
const { AskUserQuestionView, projectAskUserQuestionDisplayText } = await import('./AskUserQuestionView');

describe('AskUserQuestionView', () => {
    type Screen = Awaited<ReturnType<typeof renderScreen>>;

    /** The Home serves the asking Session: an answer reads it before it is sent, to wake a stopped Machine. */
    function serveQuestionSession() {
        homes.answer(account.serverId, 'GET /v2/sessions/s1', {
            select: () => ({ body: createPlainSessionByIdResponseFixture(readSessionFixture()) }),
        });
    }

    function expectNoAlert(screen: Screen) {
        expect(screen.findAllByType(WebAlertModal)).toHaveLength(0);
    }

    function expectAlert(screen: Screen, message: string) {
        expect(screen.findAllByType(WebAlertModal).map(node => node.props.config))
            .toEqual([expect.objectContaining({ type: 'alert', title: 'common.error', message })]);
        expect(screen.getTextContent()).toContain(message);
        expect(screen.findAllHostsByTestId('web-modal-button-0')).toHaveLength(1);
    }

    afterEach(async () => {
        standardCleanup();
        await act(async () => {
            await account.reset();
            storage.setState(initialStorageState, true);
            publishAppliedActiveServerSnapshot(initialAppliedSnapshot, initialAppliedRuntimeAvailable);
        });
    });

    function makeTool(overrides: Partial<ToolCall> = {}): ToolCall {
        return makeToolCall({
            name: 'AskUserQuestion',
            state: 'running',
            input: {
                questions: [
                    {
                        header: 'Q1',
                        question: 'Pick one',
                        multiSelect: false,
                        options: [{ label: 'A', description: '' }, { label: 'B', description: '' }],
                    },
                ],
            },
            completedAt: null,
            permission: { id: 'toolu_1', status: 'pending' },
            ...overrides,
        });
    }

    it.each([undefined, '', 'Updates the deployment target.'])(
        'renders an optional option description without raw View text (%j)', async description => {
            const errors = vi.spyOn(console, 'error');
            try {
                const tool = makeTool({ input: { questions: [{
                    question: 'Pick a deployment target', multiSelect: false,
                    options: [{ label: 'Staging', ...(description === undefined ? {} : { description }) }],
                }] } });
                const screen = await renderScreen(React.createElement(AskUserQuestionView, makeToolViewProps(tool, { sessionId: 's1' })));
                expect(screen.findHostByTestId('ask-user-question.option:0:0')).toBeTruthy();
                expect(screen.getTextContent()).toContain('Staging');
                if (description) expect(screen.getTextContent()).toContain(description);
                expect(errors.mock.calls.filter(args => String(args[0]).startsWith('Unexpected text node:'))).toEqual([]);
            } finally { errors.mockRestore(); }
        },
    );

    it('names the authenticated person in the completed question answer byline', async () => {
        const viewer = storage.getState().profileScope;
        expect(viewer?.accountId).toBeTruthy();
        const tool = makeTool({ state: 'completed', result: { status: 'answered', answers: { 'Pick one': ['B'] } },
            permission: { id: 'toolu_1', status: 'approved', answeredBy: { kind: 'person', accountId: viewer!.accountId } } });
        const screen = await renderScreen(React.createElement(AskUserQuestionView, makeToolViewProps(tool, { sessionId: 's1' })));
        expect(screen.getTextContent()).toContain('workflows.run.answeredByYou');
        expect(screen.getTextContent()).toContain('B');
    });

    it('shows serialized structured answers on the completed question card', async () => {
        const tool = makeTool({
            state: 'completed',
            result: JSON.stringify({ status: 'answered', answers: { 'Pick one': ['B'] }, hidden: 'private needle' }),
        });
        const screen = await renderScreen(React.createElement(AskUserQuestionView, makeToolViewProps(tool, { sessionId: 's1' })));

        expect(screen.getTextContent()).toContain('B');
        expect(screen.getTextContent()).not.toContain('Q1 : -');
        expect(projectAskUserQuestionDisplayText(tool)).toEqual([
            { id: 'tool-question-0-answer-label', text: 'Pick one', format: 'plain', kind: 'toolBody' },
            { id: 'tool-question-0-answer', text: 'B', format: 'plain', kind: 'toolBody' },
        ]);
    });

    it('dismisses the exact pending question through the user-action decision and keeps its prompt visible', async () => {
        const screen = await renderScreen(React.createElement(AskUserQuestionView, makeToolViewProps(makeTool(), { sessionId: 's1' })));

        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.dismiss' }), 'dismiss question');

        expect(sessionAllowWithAnswers).toHaveBeenCalledExactlyOnceWith({ id: 'toolu_1', requestCreatedAt: 1, decision: 'reject' });
        expect(sendMessage).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('tools.askUserQuestion.dismissed');
        expect(screen.getTextContent()).toContain('Pick one');
        expect(screen.findAllByProps({ testID: 'ask-user-question.submit' })).toHaveLength(0);
    });

    it('renders a settled declined question without a fabricated blank answer', async () => {
        const tool = makeTool({ state: 'completed', result: { status: 'declined' }, permission: { id: 'toolu_1', status: 'denied' } });
        const screen = await renderScreen(React.createElement(AskUserQuestionView, makeToolViewProps(tool, { sessionId: 's1' })));

        expect(screen.getTextContent()).toContain('tools.askUserQuestion.dismissed');
        expect(screen.getTextContent()).toContain('Pick one');
        expect(projectAskUserQuestionDisplayText(tool)).toEqual([
            { id: 'tool-question-0-prompt', text: 'Pick one', format: 'plain', kind: 'toolBody' },
        ]);
    });

    function makeFreeformTool(overrides: Partial<ToolCall> = {}): ToolCall {
        return makeToolCall({
            name: 'AskUserQuestion',
            state: 'running',
            input: {
                questions: [
                    {
                        header: 'Q1',
                        question: 'Which file should I inspect?',
                        multiSelect: false,
                        options: [],
                    },
                ],
            },
            completedAt: null,
            permission: { id: 'toolu_1', status: 'pending' },
            ...overrides,
        });
    }

    function publishReviewAskUserQuestionDescriptor(allowedValues: readonly string[], scope: 'account' | 'daemon' = 'account') {
        daemonProjection.agentsById['acme.review']!.ui = {
            behavior: {
                askUserQuestion: {
                    dialogs: [{
                        dialogId: 'review_scope',
                        settingMutation: {
                            settingId: { scope, localId: 'reviewScopePreference' },
                            allowedValues: [...allowedValues],
                        },
                    }],
                },
            },
            session: {}, message: {}, components: { slots: [] },
        };
    }

    function publishAttachedTerminalAskUserQuestionDescriptor() {
        daemonProjection.installedPackagesById['acme.terminal'] = {
            id: 'acme.terminal', displayName: 'Terminal Agent', enabled: true,
            source: { kind: 'local', locator: '/plugins/terminal' },
        };
        daemonProjection.agentsById['acme.terminal'] = {
            id: 'acme.terminal', identity: { pluginId: 'acme.terminal', localId: 'terminal' },
            providerOwnedEnvironmentKeys: [],
            ui: {
                behavior: {
                    attachedSessionTerminal: { supported: true },
                    askUserQuestion: {
                        dialogs: [{
                            dialogId: 'unrecognized_confirmation',
                            terminalNotice: {
                                headerKey: 'tools.askUserQuestion.attachedTerminalNotice.header',
                                questionKey: 'tools.askUserQuestion.attachedTerminalNotice.question',
                            },
                            terminalSecondaryAction: {
                                kind: 'openAttachedTerminal',
                                labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
                                descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
                            },
                        }],
                    },
                },
                session: {}, message: {}, components: { slots: [] },
            },
        };
    }

    function makeSuggestionsWithFreeformTool(overrides: Partial<ToolCall> = {}): ToolCall {
        return makeToolCall({
            name: 'AskUserQuestion',
            state: 'running',
            input: {
                questions: [
                    {
                        header: 'Q1',
                        question: 'What are you trying to achieve?',
                        multiSelect: false,
                        options: [{ label: 'Option A', description: '' }, { label: 'Option B', description: '' }],
                        freeform: { placeholder: 'Other (type below)', description: 'Type a different goal.' },
                    },
                ],
            },
            completedAt: null,
            permission: { id: 'toolu_1', status: 'pending' },
            ...overrides,
        });
    }

    async function renderView(tool: ToolCall, overrides: Record<string, unknown> = {}): Promise<Screen> {
        return renderScreen(React.createElement(
            AskUserQuestionView,
            makeToolViewProps(tool, { sessionId: 's1', ...overrides }),
        ));
    }

    it('shows a question when an empty transcript request gains its options', async () => {
        const screen = await renderView(makeTool({ input: { questions: [] } }));
        expect(screen.findAllByProps({ testID: 'ask-user-question' })).toHaveLength(0);

        await screen.update(React.createElement(AskUserQuestionView, makeToolViewProps(makeTool(), { sessionId: 's1' })));

        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'Pick one')).toBeTruthy();
    });

    function findPressableByLabel(screen: Screen, label: string) {
        return findTestInstanceByTypeContainingText(screen, 'TouchableOpacity', label)
            ?? screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('ask-user-question.option:')
                && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
    }

    /** A choice's announced state, read where the control projects it for assistive tech. */
    function choiceState(screen: Screen, testID: string) {
        const node = screen.findAll(candidate => candidate.props.testID === testID && candidate.props.accessibilityState !== undefined)[0];
        const state = node?.props.accessibilityState as { checked?: unknown; disabled?: unknown } | undefined;
        return state ? { checked: state.checked, disabled: state.disabled } : undefined;
    }

    async function pressPressableByLabel(screen: Screen, label: string) {
        const target = findPressableByLabel(screen, label);
        expect(target).toBeTruthy();
        await pressTestInstanceAsync(target, label);
    }

    async function chooseOptionAndSubmit(screen: Screen, optionLabel: string) {
        await pressPressableByLabel(screen, optionLabel);
        await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');
    }

    async function fillFreeformAndSubmit(screen: Screen, answer: string) {
        const input = screen.findByProps({ testID: 'ask-user-question.freeform:0' });
        expect(input).toBeTruthy();
        await act(async () => {
            changeTextTestInstance(input, answer, 'ask-user-question freeform input');
        });

        const submit = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submit).toBeTruthy();
        expect(submit!.props.disabled).toBe(false);
        await pressTestInstanceAsync(submit, 'tools.askUserQuestion.submit');
    }

    // The tray's prompt card demand-loads the tool body and its whole renderer registry. A cold worker measured 56 s
    // for that first load (12-13, nl1), longer than a test waits; load it once here so tray tests start from a loaded body.
    beforeAll(async () => {
        await import('@/components/tools/shell/views/ToolInlineBody');
    }, 300_000);

    beforeEach(async () => {
        await account.reset();
        daemonProjection = createQuestionDaemonProjection();
        clearDaemonMergedProjectionCacheForTests();
        await account.restore({ serverIdentityId: 'srv_server_a', features: createRootLayoutFeaturesResponse({ features: { terminal: { embeddedPty: { enabled: true } } } }), machines: [createMachineFixture({ id: 'machine-1', activeAt: Date.now() })] });
        pluginSettingsRecords.clear();
        daemonSettingRequests.length = 0;
        daemonProjectionRequests.length = 0;
        daemonSettingValues = {};
        for (const pluginId of ['happier.agent.claude', 'acme.review']) {
            pluginSettingsRecords.set(pluginId, { revision: 1, values: {} });
            const path = `/v1/account/plugin-settings/${encodeURIComponent(pluginId)}`;
            homes.answer(account.serverId, `GET ${path}`, { select: () => {
                const record = pluginSettingsRecords.get(pluginId)!;
                return { body: PluginAccountSettingsReadResponseV1Schema.parse({
                    status: 'present', revision: record.revision, content: { t: 'plain', v: { v: 1, values: record.values } },
                }) };
            } });
            homes.answer(account.serverId, `POST ${path}`, { select: (input) => {
                const mutation = PluginAccountSettingsMutationRequestV1Schema.parse(input);
                const record = pluginSettingsRecords.get(pluginId)!;
                if (mutation.expectedRevision !== record.revision) return { body: PluginAccountSettingsMutationResponseV1Schema.parse({ status: 'conflict', revision: record.revision }) };
                if (mutation.content?.t !== 'plain') throw new Error('Expected a Plain Account remembered setting');
                record.values = { ...mutation.content.v.values };
                record.revision += 1;
                return { body: PluginAccountSettingsMutationResponseV1Schema.parse({ status: 'updated', revision: record.revision }) };
            } });
        }
        clearProjectedAgentUiBehaviorDescriptors();
        publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine-1', serverId: account.serverId }, 'authority');
        sessionDeny.mockReset();
        sendMessage.mockReset();
        sessionAllowWithAnswers.mockReset();
        questionRpcFailure = null;
        retainQuestionAnswer = false;
        retainedQuestionAcknowledgement = undefined;
        retainedQuestionFrames.length = 0;
        readTestInteraction = () => ({ canSendMessages: true, canApprovePermissions: true });
        questionRpcRequests.length = 0;
        readRequestOutcome.mockReset();
        daemonSessionAttachSupported = true;
        supportsAnswersInPermission = true;
        activeAskUserQuestionRequestId = 'toolu_1';
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action' };
        askUserQuestionSessionState.current = null;
    });

    it('submits answers via permission approval without sending a follow-up user message', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool());
        await chooseOptionAndSubmit(screen, 'A');

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: { 'Pick one': ['A'] } });
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
    });

    it('preserves the native dialog question id when submitting its stable choice', async () => {
        // QA-UNIFIED-live/32-trust-before.json: the native dialog publishes an id
        // alongside legacy question/options fields; the request owner answers by id.
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'trust_folder', secondaryAction: 'open_terminal' },
                questions: [{
                    id: 'claudeUnifiedTerminalTrustFolder',
                    header: 'Trust this folder',
                    question: 'Claude needs your permission to trust and run code from this folder.',
                    multiSelect: false,
                    options: [
                        { choice: 'trust_once', label: 'Trust and proceed', description: 'Trust this workspace for this prompt.' },
                        { choice: 'reject_once', label: 'Do not trust', description: 'Reject this workspace for this prompt.' },
                    ],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Trust and proceed, Trust this workspace for this prompt.');

        expect(sessionAllowWithAnswers).toHaveBeenCalledExactlyOnceWith({
            id: 'toolu_1', requestCreatedAt: 1, answers: { claudeUnifiedTerminalTrustFolder: ['trust_once'] },
        });
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('answers the qualified Home B request when the same-ID active Home A has no request', async () => {
        activeAskUserQuestionRequest = null;
        const session = createSessionFixture({
            id: 's1', serverId: 'server-b',
            agentState: { requests: { toolu_1: {
                tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 1,
            } } },
        });
        const screen = await renderView(makeTool(), { serverId: 'server-b', session });
        await chooseOptionAndSubmit(screen, 'A');
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: { 'Pick one': ['A'] } });
    });

    describe('when the result of an answer is lost (RPC_OUTCOME_UNKNOWN)', () => {
        const unknownOutcome = () => new HappyError('The outcome is unknown', false, { code: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
        let requestId = '';
        let cases = 0;

        // The unconfirmed set outlives a render, so each case answers its own request.
        async function renderUnknownQuestion() {
            requestId = `toolu_unknown_outcome_${++cases}`;
            activeAskUserQuestionRequestId = requestId;
            sessionAllowWithAnswers.mockRejectedValueOnce(unknownOutcome());
            const screen = await renderView(makeTool({ permission: { id: requestId, status: 'pending' } }));
            await chooseOptionAndSubmit(screen, 'A');
            return screen;
        }
        const notices = (screen: Screen) => screen.findAllHostsByTestId('ask-user-question.answer-unconfirmed');
        const submitDisabled = (screen: Screen) => screen.findByProps({ testID: 'ask-user-question.submit' }).props.accessibilityState.disabled;

        it('withholds the form instead of inviting a resend, with the notice rather than an error alert', async () => {
            const screen = await renderUnknownQuestion();

            expectNoAlert(screen);
            expect(notices(screen)).toHaveLength(1);
            expect(submitDisabled(screen)).toBe(true);
            expect(choiceState(screen, 'ask-user-question.option:0:1')?.disabled).toBe(true);

            await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');
            expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        });

        it('checks the exact request and releases the form only when the re-read says it is still waiting', async () => {
            const screen = await renderUnknownQuestion();
            readRequestOutcome.mockRejectedValueOnce(new Error('The Session does not say whether the request is still waiting'));

            await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.check-again' }), 'check again (unreadable)');
            expect(readRequestOutcome).toHaveBeenCalledExactlyOnceWith(requestId);
            expect(notices(screen)).toHaveLength(1);
            expect(screen.getTextContent()).toContain('errors.permissionCheckAgainFailed');
            expect(submitDisabled(screen)).toBe(true);

            readRequestOutcome.mockResolvedValueOnce('pending');
            await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.check-again' }), 'check again');
            expect(notices(screen)).toHaveLength(0);
            expect(submitDisabled(screen)).toBe(false);

            sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
            await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');
            expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(2);
        });
    });

    it('keeps a provider-submitted answer withheld when the request is still pending', async () => {
        const requestId = 'toolu_submission_unconfirmed';
        activeAskUserQuestionRequestId = requestId;
        questionRpcFailure = { name: 'PluginError', code: 'STRUCTURED_QUESTION_SUBMISSION_UNCONFIRMED',
            message: 'Provider acknowledgment pending', retryable: true };
        serveQuestionSession();
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        sessionAllowWithAnswers.mockImplementationOnce(createAppSessionTranscriptActions('s1', account.serverId).answerUserAction);
        const screen = await renderView(makeTool({ permission: { id: requestId, status: 'pending' } }));
        await chooseOptionAndSubmit(screen, 'A');

        expectNoAlert(screen);
        expect(screen.findAllHostsByTestId('ask-user-question.answer-unconfirmed')).toHaveLength(1);
        readRequestOutcome.mockResolvedValueOnce('pending');
        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.check-again' }), 'check again');

        expect(screen.findByProps({ testID: 'ask-user-question.submit' }).props.accessibilityState.disabled).toBe(true);
        expect(choiceState(screen, 'ask-user-question.option:0:0'))
            .toEqual({ checked: true, disabled: true });
        await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
    });

    it('keeps the first App press while the Home accepts the answer for a still-online computer', async () => {
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { PENDING_INPUT_PROTOCOL_VERSION_V6 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = createRootLayoutFeaturesResponse({ capabilities: { session: {
            ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V6 },
        } } });
        homes.answer(account.serverId, '/v1/features', { body: features });
        homes.answer(account.serverId, '/v1/features/authenticated', { body: features });
        resetServerFeaturesClientForTests();
        const questionInput = { questions: [{ id: 'destination', question: 'Where should the report go?',
            selection: 'single', required: true, options: [{ id: 'archive', label: 'Archive' }] }] };
        const request = { id: 'first-app-press', turnId: 'stale-online-turn', createdAt: Date.now(),
            tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: questionInput,
            questionV1: { mode: 'wait' as const, lasting: false } };
        const session = { ...readSessionFixture(), agentStateVersion: 4, agentState: { requests: { [request.id]: request } } };
        await act(async () => { storage.getState().applySessions([session]); });
        expect(storage.getState().machines['machine-1']?.active).toBe(true);
        homes.answer(account.serverId, 'GET /v2/sessions/s1', { body: createPlainSessionByIdResponseFixture(session) });
        homes.answer(account.serverId, 'GET /v2/sessions/s1/pending', { body: { pendingVersion: 0, pending: [] } });

        // The authenticated Home keeps the answer when the still-online computer does not respond.
        const receipt = createDeferred<void>();
        retainQuestionAnswer = true;
        retainedQuestionAcknowledgement = receipt;
        const tool = makeTool({ input: questionInput, permission: {
            id: request.id, status: 'pending', turnId: request.turnId, requestCreatedAt: request.createdAt,
        } });
        const screen = await renderAppScreen(React.createElement(ModalProvider, {
            children: React.createElement(AppPaneProvider, {
                children: React.createElement(AppSessionTranscriptSourceProvider, {
                    sessionId: session.id, serverId: account.serverId,
                    interaction: deriveTranscriptInteractionFromSession(session, 'reachable'),
                    children: React.createElement(AskUserQuestionView, makeToolViewProps(tool, { sessionId: session.id })),
                }),
            }),
        }));
        try {
            // It takes an answer once the Session's queue was read.
            await vi.waitFor(async () => {
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                expect(choiceState(screen, 'ask-user-question.option:0:0')?.disabled).toBe(false);
            });
            await chooseOptionAndSubmit(screen, 'Archive');
            await vi.waitFor(() => expect(questionRpcRequests, screen.getTextContent()).toEqual([expect.objectContaining({
                id: request.id, turnId: request.turnId, requestCreatedAt: request.createdAt,
                approved: true, answers: { destination: ['archive'] },
            })]));
            expect(retainedQuestionFrames).toEqual([expect.objectContaining({ timeoutMs: null, pendingAnswerLocalId: expect.any(String) })]);
            expect(choiceState(screen, 'ask-user-question.option:0:0')).toEqual({ checked: true, disabled: true });
            expect(screen.findAllHostsByTestId('ask-user-question.answer-waiting')).toHaveLength(0);
            expectNoAlert(screen);

            await act(async () => { receipt.resolve(); });
            await vi.waitFor(() => expect(screen.findAllHostsByTestId('ask-user-question.answer-waiting')).toHaveLength(1));
            expect(screen.getTextContent()).toContain('session.pendingMessages.answerWaitsForComputer');
            expectNoAlert(screen);
            expect(questionRpcRequests).toHaveLength(1);
        } finally {
            receipt.resolve();
        }
    });

    it('sends the displayed occurrence through the Session Action and keeps a draft after a stale-request refusal', async () => {
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'same-turn' };
        questionRpcFailure = { ok: false, errorCode: 'permission_request_not_found', requestId: 'toolu_1' };
        serveQuestionSession();
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        sessionAllowWithAnswers.mockImplementationOnce(createAppSessionTranscriptActions('s1', account.serverId).answerUserAction);
        const screen = await renderView(makeFreeformTool());
        await fillFreeformAndSubmit(screen, 'Keep this draft');

        expect(questionRpcRequests).toEqual([expect.objectContaining({ id: 'toolu_1', turnId: 'same-turn',
            requestCreatedAt: 1, approved: true, answers: { 'Which file should I inspect?': ['Keep this draft'] } })]);
        expect(screen.findByProps({ testID: 'ask-user-question.freeform:0' }).props.value).toBe('Keep this draft');
        expect(screen.findAllHostsByTestId('ask-user-question.answer-unconfirmed')).toHaveLength(0);
    });

    it('says that the answer was refused, not kept, when the Home closed the question with its lost process', async () => {
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'lost-turn' };
        askUserQuestionSessionState.current = { active: false, latestTurnId: 'lost-turn', latestTurnStatus: 'failed',
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'session_host_lost', source: 'stream_error', occurredAt: 2 } };
        readTestInteraction = () => deriveTranscriptInteractionFromSession(readSessionFixture(), 'reachable');
        questionRpcFailure = { ok: false, errorCode: 'permission_request_not_found', requestId: 'toolu_1' };
        serveQuestionSession();
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        sessionAllowWithAnswers.mockImplementationOnce(createAppSessionTranscriptActions('s1', account.serverId).answerUserAction);
        const screen = await renderView(makeFreeformTool());
        await fillFreeformAndSubmit(screen, 'Keep this draft');

        expect(questionRpcRequests).toHaveLength(1);
        expect(screen.findAllByType(WebAlertModal)).toHaveLength(1);
        expect(screen.findByProps({ testID: 'ask-user-question.freeform:0' }).props.value).toBe('Keep this draft');
        expect(screen.findAllHostsByTestId('ask-user-question.answer-waiting')).toHaveLength(0);
    });

    it.each(['sent', 'waitingForComputer', 'replaced', 'notConfirmed', 'failed'] as const)(
        'sends the page row occurrence and displays %s',
        async (outcome) => {
            const { InboxSessionAttentionGroupCard } = await import('@/components/inbox/sessionAttention/InboxSessionAttentionGroupCard');
            const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
            const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
            const { PENDING_INPUT_PROTOCOL_VERSION_V6 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
            const request = {
                id: 'tax-request', kind: 'user_action' as const, tool: 'AskUserQuestion',
                turnId: 'checkout-turn', createdAt: Date.now() - 3_000,
                questionV1: { mode: 'wait' as const, lasting: false },
                arguments: { questions: [{ id: 'tax', selection: 'single', required: true,
                    question: 'Where should tax run?', options: [{ id: 'server', label: 'Server', description: 'Shows the same total.' }] }] },
            };
            const session = { ...readSessionFixture(), agentStateVersion: 4,
                agentState: { requests: { [request.id]: request } } };
            storage.getState().applySessions([session]);
            const answerPath = 'GET /v2/sessions/s1';
            const servePending = () => homes.answer(account.serverId, answerPath, { body: createPlainSessionByIdResponseFixture(session) });
            servePending();
            if (outcome === 'waitingForComputer') {
                const features = createRootLayoutFeaturesResponse({ capabilities: { session: {
                    ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V6 },
                } } });
                homes.answer(account.serverId, '/v1/features', { body: features });
                homes.answer(account.serverId, '/v1/features/authenticated', { body: features });
                const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
                resetServerFeaturesClientForTests();
                retainQuestionAnswer = true;
            }
            if (outcome === 'replaced') questionRpcFailure = { ok: false, errorCode: 'permission_request_not_found', requestId: request.id };
            if (outcome === 'notConfirmed') questionRpcFailure = { name: 'PluginError',
                code: 'STRUCTURED_QUESTION_SUBMISSION_UNCONFIRMED', message: 'Provider acknowledgment pending', retryable: true };
            if (outcome === 'failed') homes.answer(account.serverId, answerPath, { status: 503, body: { error: 'service_unavailable' } });

            const screen = await renderScreen(React.createElement(ListPresentationProvider, { value: 'page',
                children: React.createElement(ItemGroup, { title: 'Needs you' },
                    React.createElement(InboxSessionAttentionGroupCard, {
                        session, requestSession: session, serverId: account.serverId, identityDisplay: 'auto',
                        connected: true, permissionRequests: [], userActionRequests: listPendingUserActionRequests(session, []),
                    })) }));
            const base = `inbox.question.${request.id}`;
            const press = async (control: string) => {
                await pressTestInstanceAsync(screen.findByProps({ testID: `${base}.${control}` }), control);
            };
            const expectOutcome = (phase: string) => vi.waitFor(() => {
                expect(screen.findByProps({ testID: `${base}.outcome` }).props.children).toBe(`inbox.work.question.${phase}`);
            });

            await press('choice:0');
            await expectOutcome(outcome);
            const exactAnswer = expect.objectContaining({ id: request.id, turnId: request.turnId,
                requestCreatedAt: request.createdAt, answers: { tax: ['server'] } });
            expect(questionRpcRequests).toEqual(outcome === 'failed' ? [] : [exactAnswer]);
            if (outcome === 'failed') {
                servePending();
                await press('retry');
                await expectOutcome('sent');
                expect(questionRpcRequests).toEqual([exactAnswer]);
            }
            if (outcome === 'notConfirmed') {
                const readsBeforeCheck = homes.requestsFor('/v2/sessions/s1').length;
                await press('check');
                await vi.waitFor(() => expect(homes.requestsFor('/v2/sessions/s1')).toHaveLength(readsBeforeCheck + 1));
                await expectOutcome('notConfirmed');
                expect(questionRpcRequests).toEqual([exactAnswer]);
            }
        },
    );

    it.each(['lead', 'viewer', 'long'] as const)('leaves the %s request in the full page form', async (kind) => {
        const { InboxSessionAttentionGroupCard } = await import('@/components/inbox/sessionAttention/InboxSessionAttentionGroupCard');
        const { UserActionPromptCard } = await import('@/components/tools/shell/userActions/UserActionPromptCard');
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const request = {
            kind: 'user_action' as const, tool: 'AskUserQuestion', createdAt: Date.now(),
            ...(kind === 'lead' ? { currentHandler: { kind: 'session' as const, sessionId: 'lead' } } : {}),
            arguments: { questions: [{ question: 'Where should tax run?', header: 'Tax',
                options: ['Server', 'Browser', 'Both'].slice(0, kind === 'long' ? 3 : 2)
                    .map(label => ({ label, description: `Run on ${label}` })) }] },
        };
        const session = { ...readSessionFixture(), agentState: { requests: { fallback: request } },
            ...(kind === 'viewer' ? { access: createSessionAccessFixture('view') } : {}) };
        const screen = await renderScreen(React.createElement(ListPresentationProvider, { value: 'page',
            children: React.createElement(ItemGroup, { title: 'Needs you' },
                React.createElement(InboxSessionAttentionGroupCard, {
                    session, requestSession: session, serverId: account.serverId, identityDisplay: 'auto',
                    connected: true, permissionRequests: [], userActionRequests: listPendingUserActionRequests(session, []),
                })) }));
        expect(screen.findAllByType(UserActionPromptCard)).toHaveLength(1);
        expect(screen.findByTestId('inbox.question.fallback')).toBeNull();
    });

    it('saves Show first through the Account settings writer', async () => {
        const { InboxShowFirstMenu } = await import('@/components/inbox/InboxShowFirstMenu');
        const { renderScreen: renderMenu } = await import('@/dev/testkit');
        const screen = await renderMenu(React.createElement(InboxShowFirstMenu, { phone: false }));
        await screen.pressByTestIdAsync('inbox.view-menu');
        await screen.pressByTestIdAsync('inbox.view-menu:oldest');
        await vi.waitFor(() => {
            expect(storage.getState().settings.inboxShowFirst).toBe('oldest');
            expect(homes.requestsFor('/v2/account/settings').some(request => request.method === 'POST')).toBe(true);
        });
    });

    it('holds the exact Home question through local and remote answers without reading on idle renders', async () => {
        const { useHomeAttention } = await import('@/hooks/inbox/useHomeAttention');
        const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
        const { renderScreen: renderProbe } = await import('@/dev/testkit');
        const now = Date.now();
        const question = (id: string, createdAt: number) => ({
            kind: 'user_action' as const, tool: 'AskUserQuestion', turnId: `turn-${id}`, createdAt,
            questionV1: { mode: 'wait' as const, lasting: false },
            arguments: { questions: [{ id: 'tax', selection: 'single', required: true, question: 'Where should tax run?',
                options: [{ id: 'server', label: 'Server', description: 'Shows the same total.' }] }] },
        });
        const first = question('first', now - 30);
        const continuing = { mode: 'continue' as const, assumption: 'server totals', lasting: false };
        const sibling = { ...question('sibling', now - 50), questionV1: continuing };
        const last = { ...question('last', now - 10), questionV1: continuing };
        const b = { ...readSessionFixture(), activeAt: now, updatedAt: now, agentStateVersion: 4,
            pendingUserActionRequestCount: 1, pendingRequestObservedAt: now,
            agentState: { requests: { first } } };
        const a = { ...b, id: 'other-session', pendingUserActionRequestCount: 2, agentState: { requests: { sibling, last } } };
        await act(async () => {
            storage.getState().applySessions([b, a]);
            const home = storage.getState().sessions.s1.serverId!;
            storage.setState({ isDataReady: true,
                ordinarySessionListMembershipByServerId: { [home]: [b.id, a.id] },
            });
        });
        homes.answer(account.serverId, 'GET /v2/sessions/s1', { body: createPlainSessionByIdResponseFixture(b) });
        homes.answer(account.serverId, 'GET /v2/sessions/other-session', { body: createPlainSessionByIdResponseFixture(a) });

        let visible: ReturnType<typeof useHomeAttention> | undefined;
        function Probe({ presented, revision }: { presented: boolean; revision: number }) {
            visible = useHomeAttention(presented);
            return React.createElement('Text', null, revision);
        }
        const frame = (presented: boolean, revision = 0) => React.createElement(InboxSummaryProvider, {
            children: React.createElement(Probe, { presented, revision }),
        });
        const screen = await renderProbe(frame(true));
        const currentQuestion = () => visible?.question;
        await vi.waitFor(() => expect(currentQuestion()?.request.id).toBe('first'));
        await vi.waitFor(() => expect(visible?.otherCount).toBe(1));
        await act(async () => { storage.getState().applySettingsLocal({ inboxShowFirst: 'oldest' }); });
        expect(currentQuestion()?.request.id).toBe('sibling');
        await act(async () => { storage.getState().applySettingsLocal({ inboxShowFirst: 'holding_up_work' }); });
        expect(currentQuestion()?.request.id).toBe('first');
        const detailReads = () => homes.requests.filter(entry => entry.path.includes('/v2/sessions/')).length;
        const readsBeforeIdle = detailReads();
        await screen.update(frame(true, 1));
        await screen.update(frame(true, 2));
        expect(detailReads()).toBe(readsBeforeIdle);
        await act(async () => { await currentQuestion()?.answer(0); });
        expect(questionRpcRequests).toEqual([expect.objectContaining({ id: 'first', turnId: first.turnId,
            requestCreatedAt: first.createdAt, answers: { tax: ['server'] } })]);
        await act(async () => { storage.getState().applySettingsLocal({ inboxShowFirst: 'oldest' }); });
        expect(currentQuestion()).toMatchObject({ request: { id: 'first' }, phase: 'sent' });
        await act(async () => { storage.getState().applySettingsLocal({ inboxShowFirst: 'holding_up_work' }); });
        const completed = (request: typeof first | typeof sibling) => ({ ...request,
            status: 'approved' as const, completedAt: now + 1, reason: null });
        await act(async () => { storage.getState().applySessions([{ ...b, agentStateVersion: 5, seq: b.seq + 1, pendingUserActionRequestCount: 0,
            agentState: { requests: {}, completedRequests: { first: completed(first) } } }]); });
        expect(currentQuestion()).toMatchObject({ request: { id: 'first' }, phase: 'sent', answeredElsewhere: false });
        await screen.update(frame(false));
        await screen.update(frame(true));
        expect(currentQuestion()?.request.id).toBe('sibling');
        await act(async () => { storage.getState().applySessions([{ ...a, agentStateVersion: 5, seq: a.seq + 1, pendingUserActionRequestCount: 1,
            agentState: { requests: { last }, completedRequests: { sibling: completed(sibling) } } }]); });
        expect(currentQuestion()).toMatchObject({ request: { id: 'sibling' }, phase: 'sent', answeredElsewhere: true });
        expect(visible?.otherCount).toBe(1);
        await screen.update(frame(false));
        await screen.update(frame(true));
        expect(currentQuestion()?.request.id).toBe('last');
        expect(questionRpcRequests).toHaveLength(1);

        const repeated = { ...last, turnId: 'another-turn', createdAt: now + 2 };
        const reaskedSession = { ...a, agentStateVersion: 6, seq: a.seq + 2, pendingUserActionRequestCount: 1,
            agentState: { requests: { last: repeated }, completedRequests: { sibling: completed(sibling) } } };
        await act(async () => { storage.getState().applySessions([reaskedSession]); });
        expect(currentQuestion()).toMatchObject({ request: { turnId: last.turnId }, phase: 'replaced' });
        await screen.update(frame(false));
        await screen.update(frame(true));
        expect(currentQuestion()).toMatchObject({ request: { id: 'last', turnId: repeated.turnId }, phase: 'idle' });

        const { PENDING_INPUT_PROTOCOL_VERSION_V6 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = createRootLayoutFeaturesResponse({ capabilities: { session: {
            ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V6 },
        } } });
        homes.answer(account.serverId, '/v1/features', { body: features });
        homes.answer(account.serverId, '/v1/features/authenticated', { body: features });
        resetServerFeaturesClientForTests();
        homes.answer(account.serverId, 'GET /v2/sessions/other-session', { body: createPlainSessionByIdResponseFixture(reaskedSession) });
        retainQuestionAnswer = true;
        await act(async () => { await currentQuestion()?.answer(0); });
        expect(currentQuestion()).toMatchObject({ phase: 'waiting_for_computer', answeredElsewhere: false });
        await act(async () => {
            storage.getState().applyPendingSnapshot(a.id, { messages: [], discarded: [] });
            storage.getState().applySessions([{ ...reaskedSession, agentStateVersion: 7, seq: a.seq + 3, pendingUserActionRequestCount: 0,
                agentState: { requests: {}, completedRequests: { last: completed(repeated) } } }]);
        });
        expect(currentQuestion()).toMatchObject({ phase: 'sent', answeredElsewhere: false });
    });

    it.each([
        { failure: 'a 503 from the Home', answer: { status: 503, body: { error: 'service_unavailable' } }, message: 'server.homes.unavailableDescription' },
        { failure: 'a 500 from the Home', answer: { status: 500, body: { error: 'internal_error' } }, message: 'errors.unreadableReply' },
        { failure: 'a lost connection', answer: { dispatchThenFail: true }, message: 'server.homes.unavailableDescription' },
    ] as const)('says in words that $failure stopped the answer, and sends the kept draft on the next try', async ({ answer, message }) => {
        homes.answer(account.serverId, 'GET /v2/sessions/s1', answer);
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        sessionAllowWithAnswers.mockImplementation(createAppSessionTranscriptActions('s1', account.serverId).answerUserAction);
        const screen = await renderView(makeFreeformTool());
        await fillFreeformAndSubmit(screen, 'Keep this draft');

        expect(questionRpcRequests).toEqual([]);
        expectAlert(screen, message);
        expect(screen.findByProps({ testID: 'ask-user-question.freeform:0' }).props.value).toBe('Keep this draft');
        expect(screen.findAllHostsByTestId('ask-user-question.answer-unconfirmed')).toHaveLength(0);

        serveQuestionSession();
        await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(questionRpcRequests).toEqual([expect.objectContaining({ id: 'toolu_1', approved: true,
            answers: { 'Which file should I inspect?': ['Keep this draft'] } })]);
    });

    describe('when Check again finds the question already settled', () => {
        it('keeps the form withheld until the card itself leaves the waiting state', async () => {
            const requestId = 'toolu_unknown_outcome_settled';
            activeAskUserQuestionRequestId = requestId;
            sessionAllowWithAnswers.mockRejectedValueOnce(new HappyError('The outcome is unknown', false, { code: RPC_ERROR_CODES.OUTCOME_UNKNOWN }));
            const screen = await renderView(makeTool({ permission: { id: requestId, status: 'pending' } }));
            await chooseOptionAndSubmit(screen, 'A');

            readRequestOutcome.mockResolvedValueOnce('settled');
            await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.check-again' }), 'check again');

            expect(readRequestOutcome).toHaveBeenCalledExactlyOnceWith(requestId);
            expect(screen.findByProps({ testID: 'ask-user-question.submit' }).props.accessibilityState.disabled).toBe(true);
            await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');
            expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        });
    });

    it('exposes question choices and submit progress with their current accessible state', async () => {
        const approval = createDeferred<void>();
        sessionAllowWithAnswers.mockImplementationOnce(() => approval.promise);

        const screen = await renderView(makeTool());
        const option = screen.findByProps({ testID: 'ask-user-question.option:0:0' });
        const submitBeforeSelection = screen.findByProps({ testID: 'ask-user-question.submit' });

        expect(option.props.accessibilityRole).toBe('radio');
        expect(choiceState(screen, 'ask-user-question.option:0:0')).toEqual({ checked: false, disabled: false });
        expect(submitBeforeSelection.props.accessibilityState).toEqual({ disabled: true, busy: false });

        await pressTestInstanceAsync(option, 'A');

        expect(choiceState(screen, 'ask-user-question.option:0:0'))
            .toEqual({ checked: true, disabled: false });
        const submit = screen.findByProps({ testID: 'ask-user-question.submit' });
        expect(submit.props.accessibilityState).toEqual({ disabled: false, busy: false });

        await act(async () => {
            submit.props.onPress();
        });

        expect(screen.findByProps({ testID: 'ask-user-question.submit' }).props.accessibilityState)
            .toEqual({ disabled: true, busy: true });
        expect(choiceState(screen, 'ask-user-question.option:0:0'))
            .toEqual({ checked: true, disabled: true });

        approval.resolve();
        await act(async () => {
            await approval.promise;
        });
        expect(screen.findAllByProps({ testID: 'ask-user-question.submit' })).toHaveLength(0);
        expect(screen.findAllByProps({ accessibilityLiveRegion: 'polite' })).toHaveLength(1);
    });

    it('labels freeform answers with the question they answer', async () => {
        const screen = await renderView(makeFreeformTool());
        const input = screen.findByProps({ testID: 'ask-user-question.freeform:0' });

        // The visible header is part of the name, so the field is never separated from its question.
        expect(input.props.accessibilityLabel).toBe('Q1: Which file should I inspect?');
        expect(input.props.accessibilityState).toEqual({ disabled: false });
        const group = screen.findByProps({ testID: 'ask-user-question.question:0' });
        expect(group.props.role).toBe('group');
        expect(group.props.accessibilityLabel).toBe('Q1: Which file should I inspect?');
    });

    it('submits canonical multiple-choice answers by stable question and choice ids while allowing optional omissions', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool({
            input: {
                title: 'Implementation choices',
                questions: [
                    {
                        id: 'components',
                        question: 'Which components should change?',
                        required: true,
                        selection: 'multiple',
                        options: [
                            { id: 'api, gateway', label: 'API, gateway', description: 'Update the API gateway.' },
                            { id: 'ui', label: 'UI', description: 'Update the UI.' },
                        ],
                    },
                    {
                        id: 'notes',
                        question: 'Anything else?',
                        required: false,
                        selection: 'text',
                        presentation: {
                            inputMode: 'singleLine',
                            placeholder: 'Optional notes',
                            whitespace: 'trim',
                            allowEmpty: false,
                        },
                    },
                ],
            },
        }));

        const firstChoice = screen.findByProps({ testID: 'ask-user-question.option:0:0' });
        expect(firstChoice.props.accessibilityRole).toBe('checkbox');
        expect(choiceState(screen, 'ask-user-question.option:0:0')).toEqual({ checked: false, disabled: false });

        await pressPressableByLabel(screen, 'API, gateway, Update the API gateway.');
        await pressPressableByLabel(screen, 'UI, Update the UI.');

        const submit = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submit).toBeTruthy();
        expect(submit!.props.disabled).toBe(false);
        await pressTestInstanceAsync(submit, 'tools.askUserQuestion.submit');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            components: ['api, gateway', 'ui'],
        } });
    });

    const optionalMultipleChoice = {
        id: 'extras', question: 'Which extras?', required: false, selection: 'multiple',
        minSelections: 2, allowCustom: true,
        options: [{ id: 'logs', label: 'Logs' }, { id: 'metrics', label: 'Metrics' }],
    };

    it('can send a required answer with the optional multiple choice omitted', async () => {
        const screen = await renderView(makeTool({ input: { questions: [{
            id: 'destination', question: 'Where?', required: true, selection: 'single',
            options: [{ id: 'archive', label: 'Archive' }],
        }, optionalMultipleChoice] } }));
        const submit = () => screen.findByProps({ testID: 'ask-user-question.submit' });
        expect(submit().props.accessibilityState.disabled).toBe(true);
        await pressPressableByLabel(screen, 'Archive');
        expect.soft(submit().props.accessibilityState.disabled).toBe(false);
        await pressPressableByLabel(screen, 'Logs');
        expect(submit().props.accessibilityState.disabled).toBe(true);
        await pressPressableByLabel(screen, 'Logs');
        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.option:1:other' }), 'Other');
        await act(async () => changeTextTestInstance(screen.findByProps({ testID: 'ask-user-question.freeform:1' }),
            'A custom extra', 'optional custom answer'));
        expect(submit().props.accessibilityState.disabled).toBe(true);
        await act(async () => changeTextTestInstance(screen.findByProps({ testID: 'ask-user-question.freeform:1' }),
            '', 'clear optional custom answer'));
        await pressTestInstanceAsync(submit(), 'send required answer');
        expect(sessionAllowWithAnswers).toHaveBeenCalledExactlyOnceWith({
            id: 'toolu_1', requestCreatedAt: 1, answers: { destination: ['archive'] },
        });
    });

    it('requires the declared selected-option count independently of custom text', async () => {
        const screen = await renderView(makeTool({ input: { questions: [{
            id: 'components', question: 'Which components?', required: true, selection: 'multiple',
            minSelections: 2, maxSelections: 2, allowCustom: true,
            options: [{ id: 'api', label: 'API' }, { id: 'ui', label: 'UI' }, { id: 'cli', label: 'CLI' }],
        }] } }));
        await pressPressableByLabel(screen, 'API');
        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.option:0:other' }), 'Other');
        await act(async () => { changeTextTestInstance(screen.findByProps({ testID: 'ask-user-question.freeform:0' }),
            'Custom, other', 'custom question answer'); });
        expect(screen.findByProps({ testID: 'ask-user-question.submit' }).props.accessibilityState.disabled).toBe(true);
        await pressPressableByLabel(screen, 'UI');
        expect(screen.findByProps({ testID: 'ask-user-question.submit' }).props.accessibilityState.disabled).toBe(false);
        await pressPressableByLabel(screen, 'CLI');
        expect(screen.findByProps({ testID: 'ask-user-question.submit' }).props.accessibilityState.disabled).toBe(true);
        await pressPressableByLabel(screen, 'CLI');
        await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: { components: ['api', 'ui'] },
            answerDetails: { components: { freeText: 'Custom, other' } } });
    });

    it('shows the title and context of transient choice and text questions', async () => {
        const input = toStructuredQuestionPermissionInput({
            questions: [{
                id: 'confirm',
                prompt: 'Publish the report?',
                description: 'Everyone in the workspace can read it.',
                type: 'singleChoice',
                required: true,
                allowCustom: false,
                choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
            }, {
                id: 'name',
                prompt: 'Name the report',
                description: 'Use the name shown on the cover.',
                type: 'text',
                required: true,
            }],
        });
        const screen = await renderView(makeTool({ input }));

        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'Publish the report?')).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'Name the report')).toBeTruthy();
        expect.soft(findTestInstanceByTypeContainingText(screen, 'Text', 'Everyone in the workspace can read it.')).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'Use the name shown on the cover.')).toBeTruthy();
    });

    it('honors canonical text presentation and preserves whitespace and commas', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool({
            input: {
                questions: [{
                    id: 'notes',
                    question: 'Add implementation notes',
                    required: true,
                    selection: 'text',
                    presentation: {
                        inputMode: 'multiLine',
                        placeholder: 'Type notes',
                        whitespace: 'preserve',
                        allowEmpty: false,
                    },
                }],
            },
        }));

        const input = screen.findByProps({ testID: 'ask-user-question.freeform:0' });
        expect(input.props.multiline).toBe(true);
        expect(input.props.placeholder).toBe('Type notes');
        await act(async () => {
            changeTextTestInstance(input, '  first, second  ', 'canonical question text input');
        });
        await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            notes: ['  first, second  '],
        } });
    });

    it('uses canonical text initial content as the editable answer', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool({
            input: {
                questions: [{
                    id: 'notes',
                    question: 'Edit release notes',
                    required: true,
                    selection: 'text',
                    presentation: {
                        inputMode: 'multiLine',
                        initialValue: 'Existing notes',
                        whitespace: 'preserve',
                        allowEmpty: false,
                    },
                }],
            },
        }));

        const input = screen.findByProps({ testID: 'ask-user-question.freeform:0' });
        expect(input.props.value).toBe('Existing notes');
        await pressPressableByLabel(screen, 'tools.askUserQuestion.submit');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            notes: ['Existing notes'],
        } });
    });

    it('submits canonical custom single-choice text separately from selected ids under the question id', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool({
            input: {
                questions: [{
                    id: 'goal',
                    question: 'What are you trying to achieve?',
                    required: true,
                    selection: 'single',
                    options: [{ id: 'ship', label: 'Ship it' }],
                    allowCustom: true,
                }],
            },
        }));

        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.option:0:other' }), 'Other');
        await fillFreeformAndSubmit(screen, 'Custom goal, with commas');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            goal: [],
        }, answerDetails: { goal: { freeText: 'Custom goal, with commas' } } });
    });

    it('shows saved custom answers and choice labels on the card and in Find after reload', async () => {
        const { createReducer, reducer } = await import('@happier-dev/session-core/reducer');
        const { parsePlainSessionAgentState } = await import('@/sync/domains/session/parsePlainSessionPayload');
        const { projectTranscriptFindText } = await import('@/components/sessions/transcript/find/transcriptFindText');
        const input = {
            questions: [{
                id: 'location', question: 'Where should the report go?', selection: 'single',
                required: true, allowCustom: true, options: [{ id: 'archive', label: 'Archive' }],
            }, {
                id: 'format', question: 'What format should it use?', selection: 'single',
                required: true, allowNote: true, options: [{ id: 'plain', label: 'Plain text' }],
            }],
        };
        const stored = createPlainSessionByIdResponseFixture(createSessionFixture({
            agentState: { requests: {}, completedRequests: { toolu_1: {
                tool: 'AskUserQuestion', kind: 'user_action', arguments: input, createdAt: 1, completedAt: 2,
                status: 'approved', structuredAnswersV1: { location: [], format: ['plain'] },
                answerDetails: { location: { freeText: 'Folder B, shelf 2; east.' }, format: { note: 'Keep one copy.' } },
            } } },
        }));
        const agentState = parsePlainSessionAgentState(stored.session.agentState ?? null);
        const { messages } = reducer(createReducer(), [], agentState, [], { mainHistoryStartLoaded: true });
        const message = messages.find(message => message.kind === 'tool-call');
        if (message?.kind !== 'tool-call') throw new Error('Expected the saved question in the transcript');
        askUserQuestionSessionState.current = { agentState };
        const screen = await renderView(message.tool);
        expect.soft(screen.getTextContent()).toContain('Folder B, shelf 2; east.');
        expect.soft(screen.getTextContent()).toContain('Plain text\nKeep one copy.');
        const blocks = projectTranscriptFindText(message);
        expect(blocks.find(block => block.id === 'tool-question-0-answer')?.text).toBe('Folder B, shelf 2; east.');
        expect(blocks.find(block => block.id === 'tool-question-1-answer')?.text).toBe('Plain text\nKeep one copy.');
    });

    it('sends a question\'s optional note beside its answer, and offers the note only where the question allows one', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool({
            input: {
                questions: [{
                    id: 'duplicates',
                    question: 'When the same event arrives twice, what should the handler return?',
                    required: true,
                    selection: 'single',
                    options: [{ id: 'ok', label: '200 OK, and skip it' }, { id: 'conflict', label: '409 Conflict' }],
                    allowNote: true,
                }, {
                    id: 'cases',
                    question: 'Which cases should the test cover?',
                    required: false,
                    selection: 'multiple',
                    options: [{ id: 'twice', label: 'Same event twice' }],
                }],
            },
        }));

        expect(screen.findAllByProps({ testID: 'ask-user-question.note:1' })).toHaveLength(0);
        await pressPressableByLabel(screen, '200 OK, and skip it');
        await act(async () => {
            changeTextTestInstance(screen.findByProps({ testID: 'ask-user-question.note:0' }),
                '  Log the duplicate with its event id  ', 'ask-user-question note input');
        });
        const submit = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        await pressTestInstanceAsync(submit, 'tools.askUserQuestion.submit');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            duplicates: ['ok'],
        }, answerDetails: { duplicates: { note: 'Log the duplicate with its event id' } } });
    });

    it('preserves selected choices and custom text separately for a canonical multiple-choice answer', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool({
            input: {
                questions: [{
                    id: 'components',
                    question: 'Which components should change?',
                    required: true,
                    selection: 'multiple',
                    options: [
                        { id: 'api, gateway', label: 'API, gateway' },
                        { id: 'ui', label: 'UI' },
                    ],
                    allowCustom: true,
                }],
            },
        }));

        await pressPressableByLabel(screen, 'API, gateway');
        await pressPressableByLabel(screen, 'UI');
        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.option:0:other' }), 'Other');
        await fillFreeformAndSubmit(screen, 'Custom, other');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            components: ['api, gateway', 'ui'],
        }, answerDetails: { components: { freeText: 'Custom, other' } } });
    });

    it('opens a terminal-only dialog without resolving the permission request', async () => {
        const screen = await renderView(makeTool({
            input: {
                happierDialog: {
                    kind: 'unrecognized',
                    mode: 'notice',
                    dialogId: 'unrecognized_confirmation',
                    action: 'open_terminal',
                },
                questions: [{ header: 'Claude dialog', question: 'Open terminal?', multiSelect: false, options: [] }],
            },
        }));

        const action = screen.findByProps({ testID: 'ask-user-question.open-attached-terminal' });
        await pressTestInstanceAsync(action, 'Open attached terminal');

        expect(readSessionTerminalMode('s1', account.serverId)).toBe('session_attach');
        expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
        expect(screen.findAllByProps({ testID: 'ask-user-question.submit' })).toHaveLength(0);
    });

    it('replaces an optionless terminal-notice prompt with the host notice copy', async () => {
        publishAttachedTerminalAskUserQuestionDescriptor();
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'acme.terminal', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        const tool = makeTool({
            input: {
                happierDialog: {
                    kind: 'unrecognized',
                    mode: 'notice',
                    dialogId: 'unrecognized_confirmation',
                    action: 'open_terminal',
                },
                questions: [{ header: 'Claude dialog', question: 'Open terminal?', multiSelect: false, options: [] }],
            },
        });
        const screen = await renderView(tool);

        expect(findTestInstanceByTypeContainingText(
            screen,
            'Text',
            'tools.askUserQuestion.attachedTerminalNotice.header',
        )).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(
            screen,
            'Text',
            'tools.askUserQuestion.attachedTerminalNotice.question',
        )).toBeTruthy();
        // The raw TUI prompt text never reaches the user.
        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'Open terminal?')).toBeUndefined();

        await screen.update(React.createElement(AskUserQuestionView, makeToolViewProps(
            { ...tool, state: 'completed', permission: { id: 'toolu_1', status: 'approved' } }, { sessionId: 's1' },
        )));

        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'tools.askUserQuestion.answered')).toBeTruthy();
        expect(screen.findAllByProps({ testID: 'ask-user-question.open-attached-terminal' })).toHaveLength(0);
    });

    it('keeps the provider notice text in a terminal-only card', async () => {
        publishAttachedTerminalAskUserQuestionDescriptor();
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'acme.terminal', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        const screen = await renderView(makeTool({
            input: {
                happierDialog: {
                    kind: 'unrecognized',
                    mode: 'notice',
                    dialogId: 'unrecognized_confirmation',
                    action: 'open_terminal',
                    notice: 'provider',
                },
                questions: [{ header: 'Claude needs you in the terminal', question: "Auto mode can't check actions in this session and needs your choice", multiSelect: false, options: [] }],
            },
        }));

        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'Claude needs you in the terminal')).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(
            screen, 'Text', "Auto mode can't check actions in this session and needs your choice",
        )).toBeTruthy();
        expect(screen.findByProps({ testID: 'ask-user-question.open-attached-terminal' })).toBeTruthy();
        expect(screen.findAllByProps({ testID: 'ask-user-question.submit' })).toHaveLength(0);
    });

    it('leaves a terminal-notice prompt that still offers choices on its own copy', async () => {
        const screen = await renderView(makeTool({
            input: {
                happierDialog: {
                    kind: 'unrecognized',
                    mode: 'notice',
                    dialogId: 'unrecognized_confirmation',
                    action: 'open_terminal',
                },
                questions: [{
                    header: 'Claude dialog',
                    question: 'Trust this folder?',
                    multiSelect: false,
                    options: [{ label: 'Yes', description: '' }],
                }],
            },
        }));

        expect(findTestInstanceByTypeContainingText(screen, 'Text', 'Trust this folder?')).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(
            screen,
            'Text',
            'tools.askUserQuestion.attachedTerminalNotice.question',
        )).toBeUndefined();
    });

    it.each([
        { localEnabled: true, serverEnabled: true, cliSupported: false, key: 'deps.ui.notAvailableUpdateCli' },
        { localEnabled: false, serverEnabled: true, cliSupported: true, key: 'terminalEmbedded.errors.disabledLocal' },
        { localEnabled: true, serverEnabled: false, cliSupported: true, key: 'terminalEmbedded.errors.disabledServer' },
    ])('explains a terminal-only dialog blocked by $key', async ({ localEnabled, serverEnabled, cliSupported, key }) => {
        if (!serverEnabled) {
            await account.restore({
                serverIdentityId: 'srv_server_a',
                features: createRootLayoutFeaturesResponse({ features: { terminal: { embeddedPty: { enabled: false } } } }),
                machines: [createMachineFixture({ id: 'machine-1', activeAt: Date.now() })],
            });
        }
        if (!localEnabled) {
            storage.getState().applySettingsLocal({ featureToggles: { 'terminal.embeddedPty': false } });
        }
        daemonSessionAttachSupported = cliSupported;
        const screen = await renderView(makeTool({
            input: {
                happierDialog: {
                    kind: 'unrecognized',
                    mode: 'notice',
                    dialogId: 'unrecognized_confirmation',
                    action: 'open_terminal',
                },
                questions: [{ header: 'Claude dialog', question: 'Open terminal?', multiSelect: false, options: [] }],
            },
        }));

        expect(screen.findAllByProps({ testID: 'ask-user-question.open-attached-terminal' })).toHaveLength(0);
        expect(screen.findByProps({ testID: 'ask-user-question.attached-terminal-unavailable' })).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(screen, 'Text', key)).toBeTruthy();
        expect(screen.findAllByProps({ testID: 'ask-user-question.submit' })).toHaveLength(0);
    });

    it.each([false, true])('shows Herdr guidance for a borrowed terminal only if choices require it (%s)', async (hasTerminalOnlyOptions) => {
        askUserQuestionSessionState.current = {
            metadata: {
                ...readSessionFixture().metadata,
                terminal: {
                    mode: 'herdr_core',
                    herdrCore: { sessionName: 'adopted-0-42-42', socketPath: '/tmp/core.sock', terminalId: 't7' },
                },
            },
        };
        const screen = await renderView(makeTool({
            input: {
                happierDialog: {
                    kind: 'recognized', dialogId: 'effort_change', secondaryAction: 'open_terminal',
                    ...(hasTerminalOnlyOptions ? { hasTerminalOnlyOptions: true } : {}),
                },
                questions: [{
                    header: 'Claude effort', question: 'Change effort level?', multiSelect: false,
                    options: [{ choice: 'cancel', label: 'Keep current effort', description: '' }],
                }],
            },
        }));

        expect(screen.findByProps({ testID: 'ask-user-question.submit' })).toBeTruthy();
        expect(screen.findAllByProps({ testID: 'ask-user-question.open-attached-terminal' })).toHaveLength(0);
        expect(Boolean(findTestInstanceByTypeContainingText(screen, 'Text', 'tools.askUserQuestion.attachedTerminalNotice.openInHerdr')))
            .toBe(hasTerminalOnlyOptions);
    });

    it('keeps recognized choices answerable while explaining that the attached terminal is unavailable', async () => {
        daemonSessionAttachSupported = false;
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'trust_folder', secondaryAction: 'open_terminal' },
                questions: [{
                    header: 'Workspace trust',
                    question: 'How should Claude continue?',
                    multiSelect: false,
                    options: [{ choice: 'trust_once', label: 'Trust once', description: '' }],
                }],
            },
        }));

        expect(screen.findAllByProps({ testID: 'ask-user-question.open-attached-terminal' })).toHaveLength(0);
        expect(screen.findByProps({ testID: 'ask-user-question.attached-terminal-unavailable' })).toBeTruthy();
        expect(screen.findByProps({ testID: 'ask-user-question.submit' })).toBeTruthy();
    });

    it('fails closed when an option mutation is outside the current dialog allowlist', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'trust_folder', secondaryAction: 'open_terminal' },
                questions: [{
                    header: 'Workspace trust',
                    question: 'How should Claude continue?',
                    multiSelect: false,
                    options: [{
                        choice: 'trust_always',
                        label: 'Trust and remember',
                        description: '',
                        settingMutation: {
                            settingId: 'claudeUnifiedTerminalWorkspaceTrust',
                            value: 'always_trust_everything',
                        },
                    }],
                }],
            },
        }));

        expect(screen.findByProps({ testID: 'ask-user-question.open-attached-terminal' })).toBeTruthy();
        await chooseOptionAndSubmit(screen, 'Trust and remember');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            'How should Claude continue?': ['trust_always'],
        } });
        expect([...pluginSettingsRecords.values()]).toEqual([{ revision: 1, values: {} }, { revision: 1, values: {} }]);
        expect(daemonSettingRequests).toEqual([]);
        expect(storage.getState().settings).not.toHaveProperty('claudeUnifiedTerminalWorkspaceTrust');
    });

    it('persists recognized workspace trust through its current qualified declaration', async () => {
        activeAskUserQuestionRequest = {
            tool: 'AskUserQuestion',
            kind: 'user_action',
        };
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            metadata: { machineId: 'shared-decoy-machine' },
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'trust_folder', secondaryAction: 'open_terminal' },
                questions: [{
                    header: 'Workspace trust',
                    question: 'How should Claude continue?',
                    multiSelect: false,
                    options: [{
                        choice: 'trust_always',
                        label: 'Trust and remember',
                        description: '',
                        settingMutation: {
                            settingId: 'claudeUnifiedTerminalWorkspaceTrust',
                            value: 'always_trust_happier_workspaces',
                        },
                    }],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Trust and remember');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            'How should Claude continue?': ['trust_always'],
        } });
        // Claude declares both remembered choices in its single `scope: 'account'`
        // Agent Settings contribution, and its runtime reads them back through
        // `services.settings.forScope({ kind: 'account' })`. A daemon-scoped
        // operation is refused by the daemon's exact-declaration filter, so the
        // user's answer would settle while the preference silently disappeared.
        expect(daemonSettingRequests).toEqual([]);
        expect(pluginSettingsRecords.get('happier.agent.claude')).toEqual({ revision: 2, values: {
            claudeUnifiedTerminalWorkspaceTrust: 'always_trust_happier_workspaces',
        } });
        expect(homes.requestsFor('/v1/account/plugin-settings/happier.agent.claude').filter(request => request.input !== null)).toEqual([
            expect.objectContaining({ serverId: account.serverId, input: {
                expectedRevision: 1, content: { t: 'plain', v: { v: 1, values: { claudeUnifiedTerminalWorkspaceTrust: 'always_trust_happier_workspaces' } } },
            } }),
        ]);
        expect(storage.getState().settings).not.toHaveProperty('claudeUnifiedTerminalWorkspaceTrust');
    });

    it('persists an external Agent choice through its own qualified settings declaration', async () => {
        publishReviewAskUserQuestionDescriptor(['always_include']);
        // Account Settings admission reads the selected release declaration;
        // a daemon's current Agent descriptor alone cannot authorize that write.
        const intentRead = PluginAvailabilityIntentReadActionOutputV1Schema.parse({
            availabilityCursor: 1, hostingCapability: { enabled: false },
            intent: { pluginId: 'acme.review', desiredVersion: '1.0.0', enabled: true,
                offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
            release: { ref: { pluginId: 'acme.review', version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: { schemaVersion: 2, id: 'acme.review', version: '1.0.0', displayName: 'Review',
                    engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {
                        // A plugin's settings for its own Agent name it locally, beside the Agent it brings.
                        agents: [{ id: 'review', title: 'Review', runtime: { kind: 'custom' }, primary: 'sessions',
                            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
                        settings: [{
                        id: 'settings', title: 'Remembered choices', scope: 'account',
                        target: { kind: 'agent', agent: 'review' },
                        fields: [{ id: 'reviewScopePreference', title: 'Review scope',
                            schema: { type: 'string', enum: ['ask_every_time', 'always_include'] } }],
                    }] } }, collectionContracts: [], uiSlots: [],
                packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            packageAssets: [], uiArtifacts: [],
        });
        homes.answer(account.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
            body: PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 1, snapshots: [] }),
        });
        homes.answer(account.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
            body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1, pluginIds: ['acme.review'],
                intentReads: [{ pluginId: 'acme.review', response: intentRead }], failedPluginIds: [], nextCursor: null }),
        });
        const [{ createActivePluginAccountAvailabilityProjectionHydrator }, { applyPluginAccountAvailabilityProjectionRefresh, readPluginAccountAvailability }] = await Promise.all([
            import('@/sync/api/plugins/availability/pluginAvailabilityProjection'),
            import('@/sync/domains/plugins/availability/projection'),
        ]);
        const availability = await createActivePluginAccountAvailabilityProjectionHydrator().refresh();
        if (!availability) throw new Error('Question Account Availability scope retired');
        applyPluginAccountAvailabilityProjectionRefresh(availability);
        expect(readPluginAccountAvailability(availability.scope)
            .readCurrentSettingsDeclaration({ pluginId: 'acme.review' })).toMatchObject({ kind: 'available' });
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'acme.review', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'review_scope' },
                questions: [{
                    header: 'Review scope',
                    question: 'Remember this scope?',
                    multiSelect: false,
                    options: [{
                        choice: 'always_include',
                        label: 'Always include selected files',
                        description: '',
                        settingMutation: {
                            settingId: 'reviewScopePreference',
                            value: 'always_include',
                        },
                    }],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Always include selected files');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            'Remember this scope?': ['always_include'],
        } });
        expect(daemonSettingRequests).toEqual([]);
        expect(pluginSettingsRecords.get('acme.review'), screen.getTextContent()).toEqual({ revision: 2, values: {
            reviewScopePreference: 'always_include',
        } });
        expect(homes.requestsFor('/v1/account/plugin-settings/acme.review').filter(request => request.input !== null)).toEqual([
            expect.objectContaining({ serverId: account.serverId, input: {
                expectedRevision: 1, content: { t: 'plain', v: { v: 1, values: { reviewScopePreference: 'always_include' } } },
            } }),
        ]);
        expect(storage.getState().settings).not.toHaveProperty('reviewScopePreference');
    });

    it('uses the external Agent setting catalog scope instead of forcing an Account write', async () => {
        publishReviewAskUserQuestionDescriptor(['always_include'], 'daemon');
        daemonProjection.settingsById['acme.review.settings']!.scope.kind = 'daemon';
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'acme.review', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'review_scope' },
                questions: [{
                    header: 'Review scope',
                    question: 'Remember this scope?',
                    multiSelect: false,
                    options: [{
                        choice: 'always_include',
                        label: 'Always include selected files',
                        description: '',
                        settingMutation: {
                            settingId: 'reviewScopePreference',
                            value: 'always_include',
                        },
                    }],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Always include selected files');

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(daemonSettingRequests).toEqual([{
            serverIdentityId: 'srv_server_a', machineId: 'machine-1', pluginId: 'acme.review',
            fieldId: 'reviewScopePreference', mutation: { kind: 'set', value: 'always_include' },
            expectedRevision: 'revision-1', scope: { kind: 'daemon' },
        }]);
        expect(daemonSettingValues).toEqual({ reviewScopePreference: 'always_include' });
        expect(pluginSettingsRecords.get('acme.review')).toEqual({ revision: 1, values: {} });
    });

    it('refuses a remembered choice when the owning Agent projection changes while approval is in flight', async () => {
        publishReviewAskUserQuestionDescriptor(['always_include']);
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'acme.review', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        const approval = createDeferred<void>();
        sessionAllowWithAnswers.mockImplementationOnce(() => approval.promise);
        const tool = makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'review_scope' },
                questions: [{
                    header: 'Review scope',
                    question: 'Remember this scope?',
                    multiSelect: false,
                    options: [{
                        choice: 'always_include',
                        label: 'Always include selected files',
                        description: '',
                        settingMutation: {
                            settingId: 'reviewScopePreference',
                            value: 'always_include',
                        },
                    }],
                }],
            },
        });
        const screen = await renderView(tool);

        await pressPressableByLabel(screen, 'Always include selected files');
        const submit = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submit).toBeTruthy();
        await act(async () => {
            submit!.props.onPress();
        });
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            'Remember this scope?': ['always_include'],
        } });

        // The owning Agent replaces only this dialog's allowlist while the
        // approval is in flight. The field remains current and writable, so
        // an old render closure would wrongly persist its now-disallowed
        // choice. The real invalidation also refreshes the subscribed hook;
        // settlement must use the canonical projection/descriptor currentness.
        publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine-1', serverId: account.serverId }, 'authority');
        daemonProjection.generation += 1;
        publishReviewAskUserQuestionDescriptor([]);

        approval.resolve();
        await act(async () => {
            await approval.promise;
        });

        expect([...pluginSettingsRecords.values()]).toEqual([{ revision: 1, values: {} }, { revision: 1, values: {} }]);
        expect(daemonSettingRequests).toEqual([]);
    });

    it('persists a remembered resume policy through the same scoped plugin settings owner', async () => {
        activeAskUserQuestionRequest = {
            tool: 'AskUserQuestion',
            kind: 'user_action',
            source: 'claude_unified_terminal_dialog_choice',
        };
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        source: 'claude_unified_terminal_dialog_choice',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'resume_choice', secondaryAction: 'open_terminal' },
                questions: [{
                    header: 'Claude resume',
                    question: 'How should Claude resume this session?',
                    multiSelect: false,
                    options: [{
                        choice: 'always_resume_from_summary',
                        label: 'Always resume from summary',
                        description: '',
                        settingMutation: {
                            settingId: 'claudeUnifiedTerminalResumeChoice',
                            value: 'resume_from_summary',
                        },
                    }],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Always resume from summary');

        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: {
            'How should Claude resume this session?': ['always_resume_from_summary'],
        } });
        expect(pluginSettingsRecords.get('happier.agent.claude')).toEqual({ revision: 2, values: {
            claudeUnifiedTerminalResumeChoice: 'resume_from_summary',
        } });
        expect(homes.requestsFor('/v1/account/plugin-settings/happier.agent.claude').filter(request => request.input !== null)).toEqual([
            expect.objectContaining({ serverId: account.serverId, input: {
                expectedRevision: 1, content: { t: 'plain', v: { v: 1, values: { claudeUnifiedTerminalResumeChoice: 'resume_from_summary' } } },
            } }),
        ]);
    });

    it('fails closed when workspace trust has no portable server identity', async () => {
        activeAskUserQuestionRequest = {
            tool: 'AskUserQuestion',
            kind: 'user_action',
            source: 'claude_unified_terminal_dialog_choice',
        };
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        source: 'claude_unified_terminal_dialog_choice',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        // A manually saved Home can serve its machine projection while it has
        // not published a portable identity for Account settings targets.
        await account.reset();
        await account.restore({ machines: [createMachineFixture({ id: 'machine-1', activeAt: Date.now() })] });
        askUserQuestionSessionState.current = { ...askUserQuestionSessionState.current, serverId: account.serverId };
        clearDaemonMergedProjectionCacheForTests();
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'trust_folder', secondaryAction: 'open_terminal' },
                questions: [{
                    header: 'Workspace trust',
                    question: 'How should Claude continue?',
                    multiSelect: false,
                    options: [{
                        choice: 'trust_always',
                        label: 'Trust and remember',
                        description: '',
                        settingMutation: {
                            settingId: 'claudeUnifiedTerminalWorkspaceTrust',
                            value: 'always_trust_happier_workspaces',
                        },
                    }],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Trust and remember');

        expect([...pluginSettingsRecords.values()]).toEqual([{ revision: 1, values: {} }, { revision: 1, values: {} }]);
        expect(daemonSettingRequests).toEqual([]);
        expectAlert(screen, 'Unable to persist the selected setting without an exact Account target.');
    });

    it('does not persist a remembered choice without the session machine and Agent identity', async () => {
        activeAskUserQuestionRequest = {
            tool: 'AskUserQuestion',
            kind: 'user_action',
            source: 'claude_unified_terminal_dialog_choice',
        };
        // Layout1 `metadata.machineId` is a shared decoy and there is no owner
        // view. The Account record is not machine-addressed, but the host must
        // still resolve the exact session Agent descriptor before accepting a
        // candidate mutation from a tool payload.
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            metadata: { machineId: 'shared-decoy-machine' },
            ownerMetadataView: null,
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        source: 'claude_unified_terminal_dialog_choice',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'trust_folder', secondaryAction: 'open_terminal' },
                questions: [{
                    header: 'Workspace trust',
                    question: 'How should Claude continue?',
                    multiSelect: false,
                    options: [{
                        choice: 'trust_always',
                        label: 'Trust and remember',
                        description: '',
                        settingMutation: {
                            settingId: 'claudeUnifiedTerminalWorkspaceTrust',
                            value: 'always_trust_happier_workspaces',
                        },
                    }],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Trust and remember');

        expectNoAlert(screen);
        expect([...pluginSettingsRecords.values()]).toEqual([{ revision: 1, values: {} }, { revision: 1, values: {} }]);
        expect(daemonSettingRequests).toEqual([]);
    });

    it.each(['unavailable', 'applied'] as const)('keeps an accepted answer settled when its remembered preference returns %s', async (settlement) => {
        activeAskUserQuestionRequest = {
            tool: 'AskUserQuestion',
            kind: 'user_action',
            source: 'claude_unified_terminal_dialog_choice',
        };
        askUserQuestionSessionState.current = {
            serverId: account.serverId,
            metadataLayoutVersion: 1,
            ownerMetadataView: {
                machineId: 'machine-1',
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
            },
            agentState: {
                capabilities: { askUserQuestionAnswersInPermission: true },
                requests: {
                    toolu_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        source: 'claude_unified_terminal_dialog_choice',
                        arguments: {},
                        createdAt: 1,
                    },
                },
            },
        };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        if (settlement === 'unavailable') homes.answer(account.serverId, 'POST /v1/account/plugin-settings/happier.agent.claude', {
            status: 503, body: { error: 'plugin_account_settings_storage_unavailable' },
        });
        const screen = await renderView(makeTool({
            input: {
                happierDialog: { kind: 'recognized', dialogId: 'trust_folder', secondaryAction: 'open_terminal' },
                questions: [{
                    header: 'Workspace trust',
                    question: 'How should Claude continue?',
                    multiSelect: false,
                    options: [{
                        choice: 'trust_always',
                        label: 'Trust and remember',
                        description: '',
                        settingMutation: {
                            settingId: 'claudeUnifiedTerminalWorkspaceTrust',
                            value: 'always_trust_happier_workspaces',
                        },
                    }],
                }],
            },
        }));

        await chooseOptionAndSubmit(screen, 'Trust and remember');

        // The answer reached the agent exactly once and is terminal. Only the
        // side-effecting preference failed, so the dialog must not re-offer a
        // submit affordance that would answer the same request twice.
        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(findPressableByLabel(screen, 'tools.askUserQuestion.submit')).toBeFalsy();
        if (settlement === 'applied') {
            expectNoAlert(screen);
        } else {
            expectAlert(screen, 'Unable to persist the selected setting.');
        }
    });

    it('exposes stable testIDs for native E2E (Maestro)', async () => {
        const screen = await renderView(makeTool());

        expect(screen.findByProps({ testID: 'ask-user-question' })).toBeTruthy();
        expect(screen.findByProps({ testID: 'ask-user-question.option:0:0' })).toBeTruthy();
        expect(screen.findByProps({ testID: 'ask-user-question.option:0:1' })).toBeTruthy();
        expect(screen.findByProps({ testID: 'ask-user-question.submit' })).toBeTruthy();
    });

    it('falls back to tool.id when permission metadata is missing but the matching request is still active', async () => {
        activeAskUserQuestionRequestId = 'toolu_reconnect';
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool({ id: 'toolu_reconnect', permission: undefined }));

        await chooseOptionAndSubmit(screen, 'A');

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_reconnect', requestCreatedAt: 1, answers: { 'Pick one': ['A'] } });
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
        expectNoAlert(screen);
    });

    it('does not allow answering when no permission request id is available', async () => {
        const screen = await renderView(makeTool({ id: undefined, permission: undefined }));

        const option = findPressableByLabel(screen, 'A');
        expect(option).toBeTruthy();
        await pressTestInstanceAsync(option, 'A');

        const submit = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submit).toBeUndefined();

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(0);
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
        expectNoAlert(screen);
    });

    it('shows an error when permission approval fails', async () => {
        sessionAllowWithAnswers.mockRejectedValueOnce(new Error('boom'));

        const screen = await renderView(makeTool());
        await chooseOptionAndSubmit(screen, 'A');

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
        expectAlert(screen, 'errors.failedToSendMessage');
    });

    it('says that the answer waits for approval, not that it failed', async () => {
        sessionAllowWithAnswers.mockRejectedValueOnce(new HappyError('approval_request_created', false, { code: 'approval_request_created',
            details: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'session.user_action.answer' } }));

        const screen = await renderView(makeTool());
        await chooseOptionAndSubmit(screen, 'A');

        expect(screen.findAllByType(WebAlertModal).map(node => node.props.config))
            .toEqual([expect.objectContaining({ type: 'alert', title: 'approvals.status.open' })]);
    });

    it('uses permission approval when answers-in-permission capability is unavailable but the matching request is still active', async () => {
        supportsAnswersInPermission = false;
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action' };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeTool());
        await chooseOptionAndSubmit(screen, 'A');

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: { 'Pick one': ['A'] } });
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
    });

    it('does not allow answering when the matching AskUserQuestion request is no longer active', async () => {
        supportsAnswersInPermission = true;
        activeAskUserQuestionRequest = null;

        const screen = await renderView(makeTool());

        const option = findPressableByLabel(screen, 'A');
        expect(option).toBeTruthy();
        await pressTestInstanceAsync(option, 'A');

        const submit = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submit).toBeUndefined();
        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(0);
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
    });

    it('does not allow answering when conversational Send is unavailable', async () => {
        const screen = await renderView(
            makeTool(),
            {
                interaction: {
                    canSendMessages: false,
                    canApprovePermissions: false,
                    permissionDisabledReason: 'notGranted',
                },
            },
        );

        const option = findPressableByLabel(screen, 'A');
        expect(option).toBeTruthy();
        await pressTestInstanceAsync(option, 'A');

        const submit = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submit).toBeUndefined();

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(0);
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);

        const texts = screen.getTextContent();
        expect(texts).toContain('session.sharing.permissionApprovalsDisabledNotGranted');
    });

    it('answers an agent question with Send authority when permission approval is unavailable', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const screen = await renderView(makeTool(), {
            interaction: { canSendMessages: true, canApprovePermissions: false },
        });
        await chooseOptionAndSubmit(screen, 'A');
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: { 'Pick one': ['A'] } });
        expect(sessionDeny).not.toHaveBeenCalled();
    });

    it('does not answer a stale running question when the Session is inactive', async () => {
        const screen = await renderView(makeTool(), {
            interaction: { canSendMessages: true, canApprovePermissions: false, permissionDisabledReason: 'inactive' },
        });
        expect(screen.findAllByTestId('ask-user-question.submit')).toHaveLength(0);
        expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
    });

    it.each(['waiting', 'completed', 'cancelled', 'failed'] as const)('uses the canonical historical-Turn question projection for %s cards', async status => {
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'older-turn' };
        askUserQuestionSessionState.current = { archivedAt: null, latestTurnId: 'newer-turn', latestTurnStatus: 'completed',
            sessionTurns: buildSessionTurnsProjectionV1({ sessionId: 's1', updatedAt: 200,
                turns: [{ turnId: 'older-turn', status, startedAt: 1, updatedAt: 200 }] }) };
        const screen = await renderView(makeTool());
        if (status !== 'cancelled') {
            expect(screen.findAllByTestId('ask-user-question.withdrawn')).toHaveLength(0);
            await chooseOptionAndSubmit(screen, 'A');
            expect(sessionAllowWithAnswers).toHaveBeenCalledOnce();
        } else {
            expect(screen.findHostByTestId('ask-user-question.withdrawn')).toBeTruthy();
            expect(screen.findAllByTestId('ask-user-question.submit')).toHaveLength(0);
            expect(screen.findAllByTestId('ask-user-question.dismiss')).toHaveLength(0);
            expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
        }
    });

    it('withdraws submit when a read-only source contains a pending agent question', async () => {
        const screen = await renderWithSessionTranscriptSource(
            React.createElement(AppPaneProvider, { children: React.createElement(AskUserQuestionView, makeToolViewProps(makeTool(), { sessionId: 's1' })) }),
            createTestSessionTranscriptSource({ agentState: readSessionFixture().agentState }),
        );
        expect(screen.findAllByTestId('ask-user-question.submit')).toHaveLength(0);
        expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
    });

    it('answers an execution-run question through its responder without Session authority', async () => {
        const respond = vi.fn(async () => {});
        const screen = await renderView(makeTool(), {
            sessionId: undefined,
            executionRun: { executionRunId: 'run1', respond, pendingRequestIds: new Set() },
        });
        await chooseOptionAndSubmit(screen, 'A');
        expect(respond).toHaveBeenCalledWith({ requestId: 'toolu_1', answers: { 'Pick one': ['A'] } });
        expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
        expect(sessionDeny).not.toHaveBeenCalled();
    });

    it('dismisses an execution-run question through its existing responder without Session authority', async () => {
        const respond = vi.fn(async () => {});
        const screen = await renderView(makeTool(), {
            sessionId: undefined,
            executionRun: { executionRunId: 'run1', respond, pendingRequestIds: new Set() },
        });

        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.dismiss' }), 'dismiss question');

        expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: 'toolu_1', approved: false });
        expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('tools.askUserQuestion.dismissed');
    });

    it('supports freeform questions with no options by submitting typed answers', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeFreeformTool());
        const input = screen.findByProps({ testID: 'ask-user-question.freeform:0' });
        const stopPropagation = vi.fn();
        input.props.onTouchStart?.({ stopPropagation });
        expect(stopPropagation).toHaveBeenCalledTimes(1);

        await fillFreeformAndSubmit(screen, 'README.md');

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: { 'Which file should I inspect?': ['README.md'] } });
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
    });

    it('moves the only interactive form and its held text between mounted copies of the same request', async () => {
        const form = makeToolViewProps(makeFreeformTool(), { sessionId: 's1' });
        let showCopy: React.Dispatch<React.SetStateAction<boolean>> = () => {};
        function Copies() {
            const [open, setOpen] = React.useState(false);
            showCopy = setOpen;
            return React.createElement(React.Fragment, null,
                React.createElement(AskUserQuestionView, { ...form, key: 'initial' }),
                open ? React.createElement(AskUserQuestionView, { ...form, key: 'added' }) : null);
        }
        const screen = await renderScreen(React.createElement(Copies));
        const editable = () => screen.findAll(node =>
            node.props.testID === 'ask-user-question.freeform:0' && node.props.editable === true
            && typeof node.props.onChangeText === 'function' && typeof node.type === 'string');
        expect(editable()).toHaveLength(1);
        await act(async () => changeTextTestInstance(editable()[0], 'A held answer', 'initial answer'));
        await act(async () => showCopy(true));
        expect(editable()).toHaveLength(1);
        expect(editable()[0]?.props.value).toBe('A held answer');
        await act(async () => showCopy(false));
        expect(editable()).toHaveLength(1);
        expect(editable()[0]?.props.value).toBe('A held answer');
    });

    it('moves a held answer from the composer tray into the Work Send group', async () => {
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        const { SessionPendingPromptCards } = await import('@/components/tools/shell/permissions/SessionPendingPromptCards');
        const request = { id: 'toolu_1', tool: 'AskUserQuestion', kind: 'user_action' as const,
            turnId: 'tray-turn', createdAt: 1, arguments: makeFreeformTool().input };
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: request } } };
        let openWork: React.Dispatch<React.SetStateAction<boolean>> = () => {};
        function Surfaces() {
            const [work, setWork] = React.useState(false);
            openWork = setWork;
            return React.createElement(React.Fragment, null,
                React.createElement(AgentInputPermissionRequests, {
                    sessionId: 's1', permissionRequests: [], questionRequests: [request], permissionLocationsById: new Map(),
                    metadata: null, canApprovePermissions: true, maxHeightPx: 500,
                    onContentSizeChange: () => {}, onLayout: () => {}, onScroll: () => {},
                }),
                work ? React.createElement(QuestionSendGroup, null, React.createElement(SessionPendingPromptCards, {
                    testID: 'work-needs-you-prompts', sessionId: 's1', serverId: account.serverId, session: readSessionFixture(),
                    permissions: [], userActions: [request],
                })) : null,
            );
        }
        const screen = await renderScreen(React.createElement(Surfaces));
        const editable = () => screen.findAll(node => node.props.testID === 'ask-user-question.freeform:0'
            && node.props.editable === true && typeof node.type === 'string');
        expect(screen.findByTestId('agentInput.permissionRequests.chrome')).toBeTruthy();
        expect(editable()).toHaveLength(1);
        await act(async () => changeTextTestInstance(editable()[0], 'held in composer', 'composer answer'));
        await act(async () => openWork(true));
        expect(editable()).toHaveLength(1);
        expect(editable()[0]?.props.value).toBe('held in composer');
        await screen.pressByTestIdAsync('question-group-send');
        expect(sessionAllowWithAnswers).toHaveBeenCalledExactlyOnceWith({ id: 'toolu_1', requestCreatedAt: 1, turnId: 'tray-turn',
            answers: { 'Which file should I inspect?': ['held in composer'] } });
    });

    it('hands a pending transcript draft to the tray, Work, and the committed transcript without a second form', async () => {
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        const { SessionPendingPromptCards } = await import('@/components/tools/shell/permissions/SessionPendingPromptCards');
        const { UserActionPromptCard } = await import('@/components/tools/shell/userActions/UserActionPromptCard');
        const { projectPendingTranscriptItems } = await import('@/components/sessions/transcript/items/projectPendingTranscriptItems');
        const followUpPrompt = 'Should I include the archived files in the review?';
        const input = { questions: [...makeFreeformTool().input.questions, {
            question: followUpPrompt, options: [{ label: 'Include them' }, { label: 'Skip them' }],
        }] };
        const request = { id: 'toolu_1', tool: 'AskUserQuestion', kind: 'user_action' as const,
            turnId: 'tray-turn', createdAt: 1, arguments: input };
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: request } } };
        const pending = projectPendingTranscriptItems({
            items: [], messageIdsOldestFirst: [], messagesById: {}, pendingMessages: [], pendingUserActionRequests: [request],
        })[0];
        if (pending?.kind !== 'pending-user-action') throw new Error('Expected an uncommitted question in the transcript');
        const pendingRequest = pending.request;
        const transcript = makeToolViewProps(makeFreeformTool({ input, permission: { id: 'toolu_1', status: 'pending', turnId: 'tray-turn' } }), { sessionId: 's1' });
        let advance: React.Dispatch<React.SetStateAction<number>> = () => {};
        function SessionScreen() {
            const [phase, setPhase] = React.useState(0);
            advance = setPhase;
            return React.createElement(React.Fragment, null,
                phase === 1 || phase === 2 ? React.createElement(AgentInputPermissionRequests, {
                    key: 'tray', sessionId: 's1', serverId: account.serverId, permissionRequests: [], questionRequests: [request],
                    permissionLocationsById: new Map(), metadata: null, canApprovePermissions: true, maxHeightPx: 500,
                    onContentSizeChange: () => {}, onLayout: () => {}, onScroll: () => {},
                }) : null,
                phase === 2 ? React.createElement(QuestionSendGroup, { key: 'work' }, React.createElement(SessionPendingPromptCards, {
                    testID: 'work-needs-you-prompts', sessionId: 's1', serverId: account.serverId, session: readSessionFixture(),
                    permissions: [], userActions: [request],
                })) : null,
                phase === 3 ? React.createElement(AskUserQuestionView, { ...transcript, key: 'committed' }) :
                    React.createElement(UserActionPromptCard, { key: phase === 0 ? 'pending-first' : 'pending-remount',
                        questionPresentation: 'transcript', sessionId: 's1', serverId: account.serverId, request: pendingRequest,
                        location: null, metadata: null, canApprovePermissions: true }),
            );
        }
        const screen = await renderScreen(React.createElement(SessionScreen));
        const fields = () => screen.findAll(node => node.props.testID === 'ask-user-question.freeform:0' && typeof node.type === 'string');
        expect(fields()).toHaveLength(1);
        await act(async () => changeTextTestInstance(fields()[0], 'kept across surfaces', 'pending transcript answer'));

        await act(async () => advance(1));
        expect(screen.findByTestId('ask-user-question.answering-in-tray')).toBeTruthy();
        // The folded transcript line keeps what was asked; the tray says that the turn waits on it.
        const anchoredPrompts = screen.findAllHostsByTestId('ask-user-question.answering-in-tray.question');
        expect(anchoredPrompts.map(node => node.props.children)).toEqual(['Which file should I inspect?', followUpPrompt]);
        expect(screen.findByTestId('user-action-prompt-card.waits')).toBeTruthy();
        expect(fields()).toHaveLength(1);
        expect(fields()[0]?.props).toMatchObject({ editable: true, value: 'kept across surfaces' });

        await screen.pressByTestIdAsync('ask-user-question.option:1:0');
        await act(async () => advance(2));
        expect(screen.findByTestId('question-group-send')).toBeTruthy();
        expect(fields()).toHaveLength(1);
        expect(fields()[0]?.props).toMatchObject({ editable: true, value: 'kept across surfaces' });

        await act(async () => advance(3));
        expect(fields()).toHaveLength(1);
        expect(fields()[0]?.props).toMatchObject({ editable: true, value: 'kept across surfaces' });
    });

    it('gives back the room of its form in the conversation when the tray takes the question', async () => {
        const { TranscriptRowLayoutMutationProvider } = await import('@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext');
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        const request = { id: 'toolu_1', tool: 'AskUserQuestion', kind: 'user_action' as const, turnId: 'tray-turn', createdAt: 1, arguments: makeFreeformTool().input };
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: request } } };
        const row = makeToolViewProps(makeFreeformTool({ permission: { id: 'toolu_1', status: 'pending', turnId: 'tray-turn' } }), { sessionId: 's1' });
        const heightChanges = vi.fn();
        let showTray: React.Dispatch<React.SetStateAction<boolean>> = () => {};
        function SessionScreen() {
            const [tray, setTray] = React.useState(false);
            showTray = setTray;
            return React.createElement(React.Fragment, null,
                React.createElement(TranscriptRowLayoutMutationProvider, { value: heightChanges }, React.createElement(AskUserQuestionView, row)),
                tray ? React.createElement(AgentInputPermissionRequests, {
                    sessionId: 's1', serverId: account.serverId, permissionRequests: [], questionRequests: [request],
                    permissionLocationsById: new Map(), metadata: null, canApprovePermissions: true, maxHeightPx: 500,
                    onContentSizeChange: () => {}, onLayout: () => {}, onScroll: () => {},
                }) : null);
        }
        const screen = await renderScreen(React.createElement(SessionScreen));
        expect(screen.findByTestId('ask-user-question.answering-in-tray')).toBeNull();
        expect(heightChanges).not.toHaveBeenCalled();
        await act(async () => showTray(true));
        expect(screen.findByTestId('ask-user-question.answering-in-tray')).toBeTruthy();
        // Without it the row keeps the form's height as an empty space above the next one.
        expect(heightChanges).toHaveBeenCalledWith(expect.objectContaining({ reason: 'content-change' }));
    });

    it('keeps a stale answer as recoverable text without filling the replacement question', async () => {
        const form = makeToolViewProps(makeFreeformTool(), { sessionId: 's1' });
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'old-turn' };
        let replace: React.Dispatch<React.SetStateAction<boolean>> = () => {};
        function ReplaceableQuestion() {
            const [replaced, setReplaced] = React.useState(false);
            replace = setReplaced;
            return React.createElement(AskUserQuestionView, replaced ? { ...form, tool: { ...form.tool } } : form);
        }
        const screen = await renderScreen(React.createElement(ReplaceableQuestion));
        const input = () => screen.findByProps({ testID: 'ask-user-question.freeform:0' });
        await act(async () => { changeTextTestInstance(input(), 'unsent original', 'original question'); });
        const submitOriginal = screen.findByProps({ testID: 'ask-user-question.submit' }).props.onPress;
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'new-turn' };
        await act(async () => { replace(true); });
        await act(async () => { submitOriginal(); });
        expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
        expect(input().props.value).toBe('');
        expect(screen.getTextContent()).toContain('unsent original');
    });

    it('keeps only ordinary draft text on a replacement while confirmation is open', async () => {
        const tool = makeTool({ input: toStructuredQuestionPermissionInput({ questions: [
            { id: 'public', prompt: 'Public answer?', type: 'text', required: true },
            { id: 'private', prompt: 'Private answer?', type: 'text', required: true, isSecret: true },
        ] }) });
        const form = makeToolViewProps(tool, { sessionId: 's1' });
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'old-turn' };
        let replace: React.Dispatch<React.SetStateAction<boolean>> = () => {};
        function ReplaceableQuestion() {
            const [replaced, setReplaced] = React.useState(false);
            replace = setReplaced;
            return React.createElement(AskUserQuestionView, replaced ? { ...form, tool: { ...form.tool } } : form);
        }
        const approval = createDeferred<void>();
        sessionAllowWithAnswers.mockImplementationOnce(() => approval.promise);
        const screen = await renderScreen(React.createElement(ReplaceableQuestion));
        await act(async () => {
            changeTextTestInstance(screen.findByTestId('ask-user-question.freeform:0'), 'ordinary draft', 'ordinary field');
            changeTextTestInstance(screen.findByTestId('ask-user-question.freeform:1'), 'private draft', 'marked field');
        });
        expect(screen.findByTestId('ask-user-question.freeform:1')!.props.secureTextEntry).toBe(true);
        await act(async () => { screen.findByTestId('ask-user-question.submit')!.props.onPress(); });
        try {
            expect(sessionAllowWithAnswers).toHaveBeenCalledWith(expect.objectContaining({
                answers: { public: ['ordinary draft'], private: ['private draft'] },
            }));
            activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'new-turn' };
            await act(async () => { replace(true); });
            expect(screen.getTextContent()).toContain('ordinary draft');
            expect(screen.getTextContent()).not.toContain('private draft');
        } finally {
            await act(async () => { approval.resolve(); });
        }
    });

    it('says that a private answer was given on this device and after reopening, and only then', async () => {
        const input = toStructuredQuestionPermissionInput({ questions: [
            { id: 'private', prompt: 'Private answer?', type: 'text', required: true, isSecret: true },
        ] });
        activeAskUserQuestionRequest = { tool: 'AskUserQuestion', kind: 'user_action' };
        const asked = await renderScreen(React.createElement(AskUserQuestionView, makeToolViewProps(makeTool({ input }), { sessionId: 's1' })));
        const field = asked.findByTestId('ask-user-question.freeform:0');
        expect(field!.props.placeholder).toBe('tools.askUserQuestion.secretPlaceholder');
        await act(async () => { changeTextTestInstance(field, 'private words', 'marked field'); });
        await act(async () => { asked.findByTestId('ask-user-question.submit')!.props.onPress(); });
        expect(asked.getTextContent()).toContain('tools.askUserQuestion.secretGiven');
        expect(asked.getTextContent()).not.toContain('private words');

        const reopened = async (questionAnswer: object) => (await renderScreen(React.createElement(AskUserQuestionView, makeToolViewProps(makeTool({
            input, state: 'completed', permission: { id: 'toolu_1', status: 'approved', questionAnswer },
        } as Parameters<typeof makeTool>[0]), { sessionId: 's1' })))).getTextContent();
        expect(await reopened({ answers: {}, secretAnsweredQuestionIds: ['private'] })).toContain('tools.askUserQuestion.secretGiven');
        expect(await reopened({ answers: {} })).not.toContain('tools.askUserQuestion.secretGiven');
    });

    it('withdraws a mounted prompt card if the question is replaced in the same turn before the card refreshes', async () => {
        const { UserActionPromptCard } = await import('@/components/tools/shell/userActions/UserActionPromptCard');
        const request = { id: 'toolu_1', tool: 'AskUserQuestion', kind: 'user_action' as const,
            turnId: 'same-turn', createdAt: 1, arguments: makeFreeformTool().input };
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: request } } };
        let refresh: React.Dispatch<React.SetStateAction<number>> = () => {};
        function PromptCard() {
            const [createdAt, setCreatedAt] = React.useState(1);
            refresh = setCreatedAt;
            return React.createElement(UserActionPromptCard, {
                request: { ...request, createdAt: createdAt || 1 }, location: null, metadata: null,
                sessionId: 's1', serverId: account.serverId, canApprovePermissions: true,
            });
        }
        const screen = await renderScreen(React.createElement(PromptCard));
        const editable = () => screen.findAll(node => node.props.testID === 'ask-user-question.freeform:0'
            && node.props.editable === true && typeof node.type === 'string');
        expect(editable()).toHaveLength(1);
        await act(async () => changeTextTestInstance(editable()[0], 'old answer', 'original prompt card'));
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: { ...request, createdAt: 2 } } } };
        await act(async () => refresh(0));
        expect(editable()).toHaveLength(0);
        await act(async () => refresh(2));
        expect(editable()).toHaveLength(1);
        expect(editable()[0]?.props.value).toBe('');
        expect(screen.getTextContent()).toContain('old answer');
    });

    function pendingQuestion(questionV1: Record<string, unknown>) {
        return { tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', turnId: 'turn-1', createdAt: 1,
            arguments: {}, questionV1: { mode: 'wait', type: 'decision', lasting: false, ...questionV1 } };
    }

    it('marks the choice the agent recommends without choosing it for the person', async () => {
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: pendingQuestion({ recommendation: 'B' }) } } };
        const screen = await renderView(makeTool());
        expect(screen.findByTestId('ask-user-question.recommended:0:1')).toBeTruthy();
        expect(screen.findByTestId('ask-user-question.recommended:0:0')).toBeFalsy();
        expect(screen.findByTestId('ask-user-question.recommendation')).toBeFalsy();
        expect(choiceState(screen, 'ask-user-question.option:0:1')?.checked).toBe(false);
        expect(findPressableByLabel(screen, 'tools.askUserQuestion.submit')!.props.disabled).toBe(true);
    });

    it('says an Agent\'s own question goes on with the answer, although its request is stored as a waiting one', async () => {
        // The daemon stores the Agent's own question tool with the same `wait` defaults; its turn is still open.
        const { source: _happierAsk, ...native } = pendingQuestion({});
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: native } } };
        const screen = await renderView(makeTool());
        expect(screen.getTextContent()).toContain('tools.askUserQuestion.hintNextStep');
    });

    it('shows a recommendation that names no choice as one quiet line above the questions', async () => {
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: pendingQuestion({ recommendation: 'B, unless the release slips' }) } } };
        const screen = await renderView(makeTool());
        expect(screen.findByTestId('ask-user-question.recommendation')).toBeTruthy();
        expect(screen.getTextContent()).toContain('B, unless the release slips');
        expect(screen.findByTestId('ask-user-question.recommended:0:1')).toBeFalsy();
    });

    it('sends a complete answer with Enter on the chosen choice and leaves an incomplete one unsent', async () => {
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: pendingQuestion({}) } } };
        const screen = await renderView(makeTool());
        const keyDown = (key: string) => screen.findByProps({ testID: 'ask-user-question.option:0:1' }).props.onKeyDown(key, {});
        // Enter on a choice that is not chosen yet is the choice's own key: nothing is sent.
        await act(async () => { expect(keyDown('Enter')).toBe(false); });
        expect(sessionAllowWithAnswers).not.toHaveBeenCalled();
        await pressPressableByLabel(screen, 'B');
        await act(async () => { expect(keyDown('Enter')).toBe(true); });
        expect(sessionAllowWithAnswers).toHaveBeenCalledExactlyOnceWith({ id: 'toolu_1', turnId: 'turn-1', requestCreatedAt: 1,
            answers: { 'Pick one': ['B'] } });
    });

    it('answers several waiting questions in the composer tray and sends them with its one Send', async () => {
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        // Two waiting needs-you questions, as the agent raises them; the tray's list comes from the composer's own producer.
        const waiting = (turnId: string) => {
            const input = makeFreeformTool().input as { questions: readonly unknown[] };
            return { ...pendingQuestion({}), turnId, arguments: { questions: [...input.questions, optionalMultipleChoice] } };
        };
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: waiting('turn-1'), toolu_2: waiting('turn-2') } } };
        const questionRequests = listPendingUserActionRequests(readSessionFixture()).filter(isComposerTrayQuestion);
        expect(questionRequests.map(({ id }) => id).sort()).toEqual(['toolu_1', 'toolu_2']);
        const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1', serverId: account.serverId, permissionRequests: [], questionRequests,
            permissionLocationsById: new Map(), metadata: null, canApprovePermissions: true, maxHeightPx: 500,
            onContentSizeChange: () => {}, onLayout: () => {}, onScroll: () => {},
        }));
        const fields = () => screen.findAll(node => node.props.testID === 'ask-user-question.freeform:0'
            && node.props.editable === true && typeof node.type === 'string');
        expect(fields()).toHaveLength(2);
        // One Send for the set: no question carries its own.
        expect(screen.findAllByProps({ testID: 'ask-user-question.submit' })).toHaveLength(0);
        await act(async () => {
            changeTextTestInstance(fields()[0], 'first answer', 'first tray question');
            changeTextTestInstance(fields()[1], 'second answer', 'second tray question');
        });
        await screen.pressByTestIdAsync('question-group-send');
        expect(sessionAllowWithAnswers.mock.calls.map(([response]) => response)).toEqual([
            { id: 'toolu_1', turnId: 'turn-1', requestCreatedAt: 1, answers: { 'Which file should I inspect?': ['first answer'] } },
            { id: 'toolu_2', turnId: 'turn-2', requestCreatedAt: 1, answers: { 'Which file should I inspect?': ['second answer'] } },
        ]);
    });

    // The tray in Inbox › Needs you's detail pane, fed by the composer's own pending-list producer: each answer the
    // requester accepts leaves the Session's pending list, so the set shrinks while the rest of its Send is in flight.
    async function renderNeedsYouPaneQuestionSet(options?: Readonly<{ answerAndSend?: boolean }>) {
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        const { registerPendingNavigationRuntime, useNeedsYouPane } = await import('@/activity/source/pendingNavigationRuntime');
        const waiting = (turnId: string) => ({ ...pendingQuestion({}), turnId, arguments: makeFreeformTool().input });
        const requests: Record<string, ReturnType<typeof waiting>> = { toolu_1: waiting('turn-1'), toolu_2: waiting('turn-2') };
        askUserQuestionSessionState.current = { agentState: { requests } };
        const pendingQuestions = () => listPendingUserActionRequests(readSessionFixture()).filter(isComposerTrayQuestion);
        let refreshPending = () => {};
        let settleSecond: (refusal?: Error) => void = () => {};
        sessionAllowWithAnswers.mockImplementation(async ({ id }: { id: string }) => {
            if (id === 'toolu_2') await new Promise<void>((resolve, reject) => { settleSecond = refusal => refusal ? reject(refusal) : resolve(); });
            delete requests[id];
            refreshPending();
        });
        // The app shell's one Next owner, as the Needs you pane reaches it.
        const nextPending = vi.fn(async () => ({ status: 'opened' as const }));
        const unregister = registerPendingNavigationRuntime(nextPending);
        function NeedsYouPaneTray() {
            useNeedsYouPane({ kind: 'session', serverId: account.serverId, id: 's1' }, () => {});
            const [questionRequests, setQuestionRequests] = React.useState(pendingQuestions);
            refreshPending = () => setQuestionRequests(pendingQuestions());
            return React.createElement(AgentInputPermissionRequests, {
                sessionId: 's1', serverId: account.serverId, permissionRequests: [], questionRequests,
                permissionLocationsById: new Map(), metadata: null, canApprovePermissions: true, maxHeightPx: 500,
                onContentSizeChange: () => {}, onLayout: () => {}, onScroll: () => {},
            });
        }
        const screen = await renderScreen(React.createElement(NeedsYouPaneTray));
        const fields = () => screen.findAll(node => node.props.testID === 'ask-user-question.freeform:0'
            && typeof node.type === 'string');
        if (options?.answerAndSend !== false) {
            await act(async () => {
                changeTextTestInstance(fields()[0], 'first answer', 'first tray question');
                changeTextTestInstance(fields()[1], 'second answer', 'second tray question');
            });
            await screen.pressByTestIdAsync('question-group-send');
            await act(async () => {});
        }
        return { screen, fields, nextPending, unregister, settleSecond: (refusal?: Error) => act(async () => { settleSecond(refusal); }) };
    }

    it('keeps the tray set, its outcomes and the answer to fix when one accepted answer leaves the pending list', async () => {
        const { screen, fields, nextPending, unregister, settleSecond } = await renderNeedsYouPaneQuestionSet();
        try {
            // The first answer was accepted and left the list; the second is still in flight under the same Send.
            expect(fields()).toHaveLength(1);
            expect(screen.findByTestId('question-group-send')).toBeTruthy();
            await settleSecond(new HappyError('invalid_response', false, { code: 'invalid_response' }));
            expect(screen.findByTestId('question-group-results')).toBeTruthy();
            expect(screen.getTextContent()).toContain('sessionWork.questions.sent');
            expect(screen.getTextContent()).toContain('errors.unreadableReply');
            expect(fields()[0]?.props.editable).toBe(true);
            expect(fields()[0]?.props.value).toBe('second answer');
            // An answer is left to fix here, so Needs you does not move on.
            expect(nextPending).not.toHaveBeenCalled();
        } finally {
            unregister();
        }
    });

    it('moves Needs you on once, when the last answer of the set has settled', async () => {
        const { nextPending, unregister, settleSecond } = await renderNeedsYouPaneQuestionSet();
        try {
            expect(nextPending).not.toHaveBeenCalled();
            await settleSecond();
            expect(nextPending).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                excluding: null,
                excludingAnsweredRequests: {
                    address: { serverId: account.serverId, sessionId: 's1' },
                    occurrences: [
                        expect.objectContaining({ serverId: account.serverId, sessionId: 's1', requestId: 'toolu_1' }),
                        expect.objectContaining({ serverId: account.serverId, sessionId: 's1', requestId: 'toolu_2' }),
                    ],
                },
                afterAnswer: true,
                openItem: expect.any(Function),
            }));
        } finally {
            unregister();
        }
    });

    it('moves Needs you on once, when a set\'s dismissed question and its sent answer have both settled', async () => {
        const { screen, fields, nextPending, unregister, settleSecond } = await renderNeedsYouPaneQuestionSet({ answerAndSend: false });
        try {
            const dismiss = screen.findAll(node => node.props.testID === 'ask-user-question.dismiss' && typeof node.props.onPress === 'function');
            await pressTestInstanceAsync(dismiss[0], 'dismiss the first question of the set');
            await act(async () => {});
            // The dismissal was accepted and left the list; the set's other question still waits, so Needs you stays.
            expect(sessionAllowWithAnswers).toHaveBeenCalledWith(expect.objectContaining({ id: 'toolu_1', decision: 'reject' }));
            expect(fields()).toHaveLength(1);
            expect(nextPending).not.toHaveBeenCalled();
            await act(async () => { changeTextTestInstance(fields()[0], 'second answer', 'second tray question'); });
            // The one question left is asked like any single one.
            await screen.pressByTestIdAsync('ask-user-question.submit');
            await act(async () => {});
            expect(nextPending).not.toHaveBeenCalled();
            await settleSecond();
            expect(nextPending).toHaveBeenCalledOnce();
        } finally {
            unregister();
        }
    });

    it('sends the words typed in the message field as the answer to the one waiting question', async () => {
        askUserQuestionSessionState.current = { agentState: { requests: {
            toolu_1: { tool: 'AskUserQuestion', kind: 'user_action', turnId: 'turn-1', createdAt: 1, arguments: {} },
        } } };
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);
        const tray: { current: ReturnType<typeof useInlineQuestionSendGroup> } = { current: null };
        function Tray({ children }: React.PropsWithChildren) {
            const group = useInlineQuestionSendGroup(true);
            tray.current = group;
            return group ? React.createElement(InlineQuestionSet, { group, single: true, onResults: () => {}, children }) : null;
        }
        const shown = { request: { id: 'toolu_1', turnId: 'turn-1', createdAt: 1 }, presentation: 'tray' as const };
        await renderScreen(React.createElement(Tray, null, React.createElement(PresentedQuestionRequest.Provider, { value: shown },
            React.createElement(AskUserQuestionView, makeToolViewProps(makeFreeformTool(), { sessionId: 's1' })))));
        const id = tray.current?.readComposerReplyId();
        expect(id).toBeTruthy();
        let result: unknown;
        await act(async () => { result = await tray.current!.sendComposerReply(id!, 'the parser'); });
        expect(result).toBe('sent');
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({
            id: 'toolu_1', turnId: 'turn-1', requestCreatedAt: 1, answers: { 'Which file should I inspect?': ['the parser'] },
        });
    });

    it('sends two held answers through their individual turn-qualified actions and reports each result', async () => {
        const pending = (turnId: string) => ({ tool: 'AskUserQuestion', kind: 'user_action', turnId, createdAt: 1, arguments: {} });
        askUserQuestionSessionState.current = { agentState: { requests: { toolu_1: pending('turn-1'), toolu_2: pending('turn-2') } } };
        sessionAllowWithAnswers.mockImplementation(async ({ id }) => {
            // The answer Action's refusal as requireActionSuccess throws it: its code, in words on that answer.
            if (id === 'toolu_2') throw new HappyError('invalid_response', false, { code: 'invalid_response' });
        });
        const first = makeFreeformTool();
        const second = makeFreeformTool({ id: 'toolu_2', permission: { id: 'toolu_2', status: 'pending' } });
        const screen = await renderScreen(React.createElement(QuestionSendGroup, null,
            React.createElement(AskUserQuestionView, makeToolViewProps(first, { sessionId: 's1' })),
            React.createElement(AskUserQuestionView, makeToolViewProps(second, { sessionId: 's1' }))));
        const fields = screen.findAll(node => node.props.testID === 'ask-user-question.freeform:0' && typeof node.type === 'string');
        expect(fields).toHaveLength(2);
        await act(async () => {
            changeTextTestInstance(fields[0], 'first draft', 'first question');
            changeTextTestInstance(fields[1], 'second draft', 'second question');
        });
        await screen.pressByTestIdAsync('question-group-send');
        expect(sessionAllowWithAnswers.mock.calls.map(([response]) => response)).toEqual([
            { id: 'toolu_1', turnId: 'turn-1', requestCreatedAt: 1, answers: { 'Which file should I inspect?': ['first draft'] } },
            { id: 'toolu_2', turnId: 'turn-2', requestCreatedAt: 1, answers: { 'Which file should I inspect?': ['second draft'] } },
        ]);
        expect(screen.getTextContent()).toContain('sessionWork.questions.sent');
        expect(screen.getTextContent()).toContain('errors.unreadableReply');
        expect(screen.findByProps({ testID: 'ask-user-question.freeform:0' }).props.value).toBe('second draft');
    });

    it('offers the person\'s own words as the last choice and sends them in place of the picked one', async () => {
        sessionAllowWithAnswers.mockResolvedValueOnce(undefined);

        const screen = await renderView(makeSuggestionsWithFreeformTool());

        const submitBefore = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submitBefore).toBeTruthy();
        expect(submitBefore!.props.disabled).toBe(true);

        // The field stands only once "Other" is chosen, and choosing it lets go of the picked answer.
        const selected = (option: string) => screen.findByProps({ testID: `ask-user-question.option:0:${option}` }).props.checked;
        expect(screen.findAllByProps({ testID: 'ask-user-question.freeform:0' })).toHaveLength(0);
        await pressPressableByLabel(screen, 'Option A');
        expect(selected('0')).toBe(true);
        await pressTestInstanceAsync(screen.findByProps({ testID: 'ask-user-question.option:0:other' }), 'Other');
        expect(selected('0')).toBe(false);
        expect(selected('other')).toBe(true);
        expect(findPressableByLabel(screen, 'tools.askUserQuestion.submit')!.props.disabled).toBe(true);
        const input = screen.findByProps({ testID: 'ask-user-question.freeform:0' });
        await act(async () => {
            changeTextTestInstance(input, 'Custom goal, with commas', 'ask-user-question freeform input');
        });

        const submitAfter = findPressableByLabel(screen, 'tools.askUserQuestion.submit');
        expect(submitAfter).toBeTruthy();
        expect(submitAfter!.props.disabled).toBe(false);

        await pressTestInstanceAsync(submitAfter, 'tools.askUserQuestion.submit');

        expect(sessionAllowWithAnswers).toHaveBeenCalledTimes(1);
        expect(sessionAllowWithAnswers).toHaveBeenCalledWith({ id: 'toolu_1', requestCreatedAt: 1, answers: { 'What are you trying to achieve?': ['Custom goal, with commas'] } });
        expect(sessionDeny).toHaveBeenCalledTimes(0);
        expect(sendMessage).toHaveBeenCalledTimes(0);
    });
});
