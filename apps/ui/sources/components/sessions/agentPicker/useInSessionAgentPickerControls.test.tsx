import { publishSessionDraftPickerFixture, useSessionDraftPickerPresentation } from '@/dev/testkit/harness/sessionDraftPickerPresentation';
import type { AcpBackendDefinitionV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import type { SessionContinuationInspectionV1 } from '@happier-dev/protocol/sessions/agentTransition';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import * as React from 'react';
import type { buildSessionAgentPickerDetailContent } from './buildSessionAgentPickerDetailContent';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createResolvedAgentCatalogEntryFixture } from '@/dev/testkit/fixtures/agentCatalogFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { observeConnectedAccountCatalog } from '@/sync/engine/settings/connectedAccountCatalogEngine';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import {
    readSessionDraftValue,
    resetSessionDraftValueCachesForTests,
} from '@/dev/testkit/sessionDraftRepositoryTestkit';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { deleteRawSessionDraftValues } from '@/sync/domains/state/sessionDraftValuesPersistence';
import { canonicalSessionDraftAddressV2, type SessionDraftDocumentV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { serverAccountScopedStorageKey } from '@/sync/domains/scope/serverAccountScope';
import { sessionDraftRowKey } from '@/sync/ops/sessionDrafts/sessionDraftSerializedScope';
import { getSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { t } from '@/text';

import {
    useInSessionAgentPickerControls,
    type SessionAgentContinuationFeatureDecision,
} from './useInSessionAgentPickerControls';
import { resolveSessionContinuationDaemonGeneration } from './resolveSessionAgentContinuationEligibility';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type {
    SessionAgentContinuationMachineTarget,
    SessionAgentContinuationSourceState,
} from './resolveSessionAgentContinuationEligibility';

const announceAccessibilityMessage = vi.hoisted(() => vi.fn());

const inspect = vi.hoisted(() => vi.fn<(request: {
    actionId: typeof SESSION_CONTINUATION_INSPECT_ACTION_ID_V1;
    serverId: string | null | undefined;
    input: { sessionId: string; selections: readonly unknown[] };
}) => ReturnType<FrontDoorActionExecute>>());

function inspectionBatch(inspections: readonly SessionContinuationInspectionV1[]) {
    return { ok: true as const, result: {
        status: 'batch', inspections: inspections.map(inspection => ({ status: 'answered', inspection })),
    } };
}

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

let accountConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let hydratedAccountScope: ServerAccountScope | undefined;
let stopObservingPurposes: (() => void) | undefined;
let syncBridge: Awaited<ReturnType<typeof loadSyncSingletonForTests>> | undefined;
let sessions: Record<string, ReturnType<typeof publishSessionDraftPickerFixture>> = {};

async function hydratePurposeCatalog(scope: ServerAccountScope | null) {
    if (!scope || (hydratedAccountScope?.serverId === scope.serverId
        && hydratedAccountScope.accountId === scope.accountId)) return;
    stopObservingPurposes?.();
    await accountConnection?.dispose();
    const purposes = createConnectedPurposeCatalogHttpBoundary();
    const accountHttp = createHomeHubArtifactHttpBoundary(scope.accountId);
    const accountSessions: typeof sessions = {};
    sessions = accountSessions;
    const sessionHttp = createSessionMetadataHttpBoundary(() => accountSessions);
    accountConnection = await restoreServerAccountForTest({
        serverUrl: 'https://session-agent-picker.test',
        accountId: scope.accountId,
        credentialScope: 'restored-home',
        request: createSessionReadBatchFetchBoundary(async (input, init) =>
            sessionHttp.handle(input, init) ?? await purposes.handle(input, init) ?? accountHttp.request(input, init)),
    });
    hydratedAccountScope = { serverId: accountConnection.home.id, accountId: scope.accountId };
    stopObservingPurposes = observeConnectedAccountCatalog(hydratedAccountScope, 'purposes');
    await purposes.hydrate(hydratedAccountScope);
}

vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({
    announceAccessibilityMessage,
}));

// This suite supplies inspection answers at the Action boundary.
vi.mock(import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'), async importOriginal => {
    const actual = await importOriginal();
    return {
        ...actual,
        createFrontDoorActionExecute: (...args) => {
            const execute = actual.createFrontDoorActionExecute(...args);
            const dispatch: FrontDoorActionExecute['confirmed'] = (actionId, input, context) =>
                actionId === SESSION_CONTINUATION_INSPECT_ACTION_ID_V1
                    ? inspect({ actionId, input: input as Parameters<typeof inspect>[0]['input'], serverId: context?.serverId })
                    : execute(actionId, input, context);
            return Object.assign(dispatch, execute);
        },
    };
});

// The seam to New Session's detail tree, not internal picker logic: the hook's
// contract here is what it does with a selection change, and this captures that
// callback without mounting another screen's model/config composition.
vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
}));

vi.mock('@/agents/registry/registryUi', () => ({
    getAgentPickerIconScale: () => 1,
}));

function entry(
    backendId: string,
    overrides: Partial<ResolvedBackendCatalogEntry> = {},
): ResolvedBackendCatalogEntry {
    return {
        agentCatalogEntry: createResolvedAgentCatalogEntryFixture({ agentId: backendId }),
        backendTarget: { kind: 'backend', backendId },
        backendTargetKey: `backend:${backendId}`,
        kind: 'builtInAgent',
        backendId,
        agentId: backendId,
        catalogAgentId: backendId as ResolvedBackendCatalogEntry['catalogAgentId'],
        builtInAgentId: backendId as ResolvedBackendCatalogEntry['builtInAgentId'],
        iconAgentId: backendId as ResolvedBackendCatalogEntry['iconAgentId'],
        title: backendId === 'claude' ? 'Claude Code' : backendId,
        subtitle: null,
        cliAuthBackgroundCheckSafe: false,
        ...overrides,
    };
}

const CURRENT_AGENT_ROW: AgentInputChipPickerOption = {
    id: 'engine:claude',
    label: 'Claude Code',
    renderDetailContent: () => null,
};
let DEFAULT_DRAFT_SCOPE: ServerAccountScope = {
    serverId: 'legacy-test',
    accountId: 'legacy-test',
};

const supportedSource: SessionAgentContinuationSourceState = {
    currentBackendTargetKey: 'backend:claude',
    storageKind: 'persisted',
    canEditSession: true,
    machinePresence: 'online',
    namesNoMachine: false,
    hasConversationToCarry: true,
};

const detailContext = {
    capabilityServerId: 'server-1',
    machineId: 'machine-1',
    cwd: '/repo',
};

const onlineMachine: SessionAgentContinuationMachineTarget = {
    machineId: 'machine-1',
    serverId: 'server-1',
    connectionGeneration: 1,
    daemonGeneration: 1,
};

const AVAILABLE = {
    type: 'available',
    protocolVersion: 1,
    sameSessionTransition: true,
} as const;

type HookProps = Readonly<{
    sessionId?: string;
    accountScope?: ServerAccountScope | null;
    entries?: readonly ResolvedBackendCatalogEntry[];
    source?: SessionAgentContinuationSourceState;
    machine?: SessionAgentContinuationMachineTarget;
    featureDecision?: SessionAgentContinuationFeatureDecision;
    sessionActive?: boolean | null;
    currentAgentId?: string;
}>;

async function renderControls(props: HookProps = {}) {
    await hydratePurposeCatalog(props.accountScope === undefined ? DEFAULT_DRAFT_SCOPE : props.accountScope);
    const fixtureScope = props.accountScope === undefined ? DEFAULT_DRAFT_SCOPE : props.accountScope;
    const sessionId = props.sessionId ?? 'session-1';
    if (fixtureScope) sessions[sessionId] = publishSessionDraftPickerFixture(fixtureScope, sessionId);
    const hook = await renderHook((hookProps: HookProps) => {
        const controls = useInSessionAgentPickerControls({
        sessionId: hookProps.sessionId ?? 'session-1',
        accountScope: hookProps.accountScope === undefined ? DEFAULT_DRAFT_SCOPE : hookProps.accountScope,
        currentAgentId: hookProps.currentAgentId ?? 'claude',
        currentAgentLabel: 'Claude Code',
        projectionCurrent: true,
        currentAgentSessionActive: hookProps.sessionActive ?? true,
        entries: hookProps.entries ?? [entry('claude'), entry('codex')],
        featureDecision: hookProps.featureDecision === undefined
            ? { state: 'enabled' }
            : hookProps.featureDecision,
        source: hookProps.source ?? supportedSource,
        machine: { ...(hookProps.machine ?? onlineMachine), serverId: (hookProps.accountScope === undefined ? DEFAULT_DRAFT_SCOPE : hookProps.accountScope)?.serverId ?? DEFAULT_DRAFT_SCOPE.serverId },
        detail: detailContext,
    });
        useSessionDraftPickerPresentation(controls, hookProps.accountScope === undefined ? DEFAULT_DRAFT_SCOPE : hookProps.accountScope, hookProps.sessionId ?? 'session-1');
        return controls;
    }, { initialProps: props });
    return {
        ...hook,
        async rerender(next: HookProps) {
            await hydratePurposeCatalog(next.accountScope === undefined ? DEFAULT_DRAFT_SCOPE : next.accountScope);
            const fixtureScope = next.accountScope === undefined ? DEFAULT_DRAFT_SCOPE : next.accountScope;
            const sessionId = next.sessionId ?? 'session-1';
            if (fixtureScope) sessions[sessionId] = publishSessionDraftPickerFixture(fixtureScope, sessionId);
            return hook.rerender(next);
        },
    };
}

function optionsOf(controls: ReturnType<typeof useInSessionAgentPickerControls>) {
    return controls.composeAgentPickerOptions([CURRENT_AGENT_ROW]);
}

function detailPropsOf(controls: ReturnType<typeof useInSessionAgentPickerControls>) {
    const detail = optionsOf(controls)[1]?.renderDetailContent?.({ onRequestClose: () => {} });
    type DetailProps = Pick<Parameters<typeof buildSessionAgentPickerDetailContent>[0], 'modelSummary' | 'onSelectionChange'>;
    if (!React.isValidElement<DetailProps>(detail)) {
        throw new Error('Expected the target Agent detail element');
    }
    return detail.props;
}

/** Open the composer's Agent picker and let its inspections settle. */
async function openPicker(hook: Awaited<ReturnType<typeof renderControls>>) {
    await act(async () => {
        await Promise.resolve();
    });
    await act(async () => {
        hook.getCurrent().onAgentPickerVisibilityChange(true);
    });
    await act(async () => {
        await Promise.resolve();
    });
}

describe('useInSessionAgentPickerControls', () => {
    beforeEach(async () => {
        syncBridge = await loadSyncSingletonForTests();
        hydratedAccountScope = undefined;
        // The armed choice is a Session draft value now, so each case starts from
        // an empty draft rather than inheriting the previous one's arm.
        resetSessionDraftValueCachesForTests();
        deleteRawSessionDraftValues(null);
        deleteRawSessionDraftValues(DEFAULT_DRAFT_SCOPE);
        for (const accountId of ['account-1', 'account-a', 'account-b']) {
            deleteRawSessionDraftValues({ serverId: DEFAULT_DRAFT_SCOPE.serverId, accountId });
        }
        announceAccessibilityMessage.mockClear();
        inspect.mockReset();
        inspect.mockImplementation(async ({ input }) => inspectionBatch(input.selections.map(() => AVAILABLE)));
        await hydratePurposeCatalog(DEFAULT_DRAFT_SCOPE);
        if (!hydratedAccountScope) throw new Error('Expected restored picker Account scope');
        DEFAULT_DRAFT_SCOPE = hydratedAccountScope;
    });

    afterEach(async () => {
        stopObservingPurposes?.();
        stopObservingPurposes = undefined;
        await accountConnection?.dispose();
        accountConnection = undefined;
        hydratedAccountScope = undefined;
        syncBridge?.dispose();
        syncBridge = undefined;
    });

    it('restores the exact configured backend with retired stored continuation fields', async () => {
        const entries = getResolvedBackendCatalogEntries({
            enabledAgentIds: [],
            acpCatalogSnapshot: {
                status: 'ready', revision: 1,
                record: { v: 1, definitions: ['review-a', 'review-b'].map((id): AcpBackendDefinitionV1 => ({
                    id, name: id, title: id, description: '', launch: { kind: 'command' as const, command: 'kiro-cli', args: ['acp'] }, env: {},
                    capabilities: {
                        supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown',
                        supportsConfigOptions: 'unknown', promptImageSupport: 'unknown',
                    },
                    createdAt: 1, updatedAt: 1,
                })) },
            },
            mergedBackendProjectionById: {
                'review-a': { backendId: 'review-a', agentId: 'kiro', title: 'Review A' },
                'review-b': { backendId: 'review-b', agentId: 'kiro', title: 'Review B' },
            },
        });
        const source = entries.find((candidate) => candidate.backendId === 'review-a')!;
        const target = entries.find((candidate) => candidate.backendId === 'review-b')!;
        const hook = await renderControls({
            entries,
            currentAgentId: 'acp:review-a',
            source: { ...supportedSource, currentBackendTargetKey: source.backendTargetKey },
        });
        await openPicker(hook);
        await act(async () => {
            const targetOption = optionsOf(hook.getCurrent()).find((option) => option.id === target.backendTargetKey);
            expect(targetOption).toBeDefined();
            await targetOption!.onSelectImmediate?.();
        });

        expect(hook.getCurrent().armedContinuation).toEqual({
            v: 1, mode: 'same_session', sourceAgentId: 'acp:review-a',
            selection: { v: 1, agentId: 'acp:review-b' },
        });
        expect(inspect).toHaveBeenCalledWith(expect.objectContaining({
            actionId: SESSION_CONTINUATION_INSPECT_ACTION_ID_V1,
            input: {
                sessionId: 'session-1', selections: [{ v: 1, agentId: 'acp:review-b' }],
            },
        }));

        await hook.unmount();
        const storage = getSessionDraftPersistenceStorage();
        const key = sessionDraftRowKey(serverAccountScopedStorageKey('session-drafts-repository-v1', DEFAULT_DRAFT_SCOPE),
            canonicalSessionDraftAddressV2({ kind: 'session', sessionId: 'session-1' }));
        const persisted = JSON.parse(storage.getString(key)!) as { localRawDocument: SessionDraftDocumentV2 };
        const document = persisted.localRawDocument;
        if (document.target.kind !== 'session') throw new Error('Expected retained continuation');
        const retained = document.target.routing.agentContinuation.value;
        if (!retained || typeof retained !== 'object' || Array.isArray(retained)) throw new Error('Expected retained continuation value');
        Reflect.set(retained, 'retired', true);
        if (!('intent' in retained)) throw new Error('Expected retained continuation intent');
        const intent = retained.intent;
        if (!intent || typeof intent !== 'object' || Array.isArray(intent)) throw new Error('Expected retained continuation intent');
        Reflect.set(intent, 'retired', true);
        storage.set(key, JSON.stringify(persisted));
        resetSessionDraftValueCachesForTests();
        const restored = await renderControls({
            entries,
            currentAgentId: 'acp:review-a',
            source: { ...supportedSource, currentBackendTargetKey: source.backendTargetKey },
        });
        await openPicker(restored);
        expect(restored.getCurrent().armedContinuation).toEqual({
            v: 1, mode: 'same_session', sourceAgentId: 'acp:review-a',
            selection: { v: 1, agentId: 'acp:review-b' },
        });
    });

    it('offers the rest of the Agent catalog beside the Agent already running', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        expect(optionsOf(hook.getCurrent()).map((option) => option.id)).toEqual([
            'engine:claude',
            'backend:codex',
        ]);
        // The running Agent's row carries no second line: its checkmark says it, and
        // a checkmark is not an accessible state, so the fact lives in the name.
        expect(optionsOf(hook.getCurrent())[0]?.subtitle).toBeUndefined();
        expect(optionsOf(hook.getCurrent())[0]?.accessibilityLabel)
            .toBe(t('session.agentContinuation.currentAgentAccessibilityLabel', { agent: 'Claude Code' }));
    });

    it('leaves the composer untouched when this Session has no other Agent to offer', async () => {
        const hook = await renderControls({ entries: [entry('claude')] });

        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
        expect(inspect).not.toHaveBeenCalled();
    });

    it('leaves closed picker idle and opens the shared picker before its first inspection answers', async () => {
        const hook = await renderControls();
        await act(async () => { await Promise.resolve(); });

        expect(inspect).not.toHaveBeenCalled();
        expect(optionsOf(hook.getCurrent()).map(option => option.id))
            .toEqual(['engine:claude', 'backend:codex']);
        expect(optionsOf(hook.getCurrent())[1]?.disabled).toBe(true);
        await act(async () => {
            hook.getCurrent().onAgentPickerVisibilityChange(true);
        });

        expect(optionsOf(hook.getCurrent()).map((option) => option.id))
            .toEqual(['engine:claude', 'backend:codex']);
        expect(inspect).toHaveBeenCalledTimes(1);
    });

    it('marks the running Agent once the selection has moved, and never before', async () => {
        const hook = await renderControls({ sessionActive: true });
        await openPicker(hook);

        // Nothing is competing with the selection yet, so the row is simply the
        // selection and carries only its checkmark.
        expect(optionsOf(hook.getCurrent())[0]?.statusMarker).toBeUndefined();

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        // The checkmark has travelled, so the running row takes the marker the model
        // list already draws beside this Session's applied model.
        const [currentOption] = optionsOf(hook.getCurrent());
        expect(currentOption?.statusMarker).toBeTruthy();
        expect((currentOption?.statusMarker as { props?: { status?: string } })?.props?.status)
            .toBe('running');
        // A glyph is not an accessible state, so the two rows are told apart in words.
        expect(currentOption?.accessibilityLabel).toBe(
            t('session.agentContinuation.currentAgentAccessibilityLabel', { agent: 'Claude Code' }),
        );
    });

    it('never claims the Agent is running when the Session is not', async () => {
        // The model list two columns away shows a clock for an inactive Session's
        // applied model. The Agent row reads from the same owner, so the popover
        // cannot say "running" on one side and "last used" on the other.
        const hook = await renderControls({ sessionActive: false });
        await openPicker(hook);
        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        const [currentOption] = optionsOf(hook.getCurrent());
        expect((currentOption?.statusMarker as { props?: { status?: string } })?.props?.status)
            .toBe('last_used');
        expect(currentOption?.accessibilityLabel).toBe(
            t('session.agentContinuation.currentAgentLastUsedAccessibilityLabel', { agent: 'Claude Code' }),
        );
    });

    it('asks nothing at all for a Session whose picker could never offer a switch', async () => {
        // The cost of asking early is bounded by never asking where the answer
        // cannot matter: a closed gate, a Session that cannot be written to or whose
        // transcript is its Agent's own, and a Session with no other Agent.
        for (const props of [
            { featureDecision: { state: 'disabled' as const } },
            { source: { ...supportedSource, canEditSession: false } },
            { source: { ...supportedSource, storageKind: 'direct' as const } },
            { entries: [entry('claude')] },
        ]) {
            inspect.mockClear();
            const hook = await renderControls(props);
            await act(async () => { await Promise.resolve(); });
            await act(async () => {
                hook.getCurrent().onAgentPickerVisibilityChange(true);
            });

            expect(inspect).not.toHaveBeenCalled();
            expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
        }
    });

    it('publishes every target answer from one ordered picker projection', async () => {
        const hook = await renderControls({ entries: [entry('claude'), entry('codex'), entry('gemini')] });
        await openPicker(hook);

        expect(inspect).toHaveBeenCalledTimes(1);
        expect(optionsOf(hook.getCurrent()).map((option) => option.id)).toEqual([
            'engine:claude',
            'backend:codex',
            'backend:gemini',
        ]);
    });

    it('makes an eligible Agent armable once its machine reports live support', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        expect(inspect).toHaveBeenCalledTimes(1);
        expect(inspect).toHaveBeenCalledWith(expect.objectContaining({
            serverId: DEFAULT_DRAFT_SCOPE.serverId,
            actionId: SESSION_CONTINUATION_INSPECT_ACTION_ID_V1,
            input: { sessionId: 'session-1', selections: [{ v: 1, agentId: 'codex' }] },
        }));

        const [, codexOption] = optionsOf(hook.getCurrent());
        expect(codexOption?.disabled).toBe(false);
        // Commit-on-select, like every sibling model picker: no confirm affordance.
        expect(codexOption?.onSelectImmediate).toBeTypeOf('function');
        expect(codexOption?.onApply).toBeUndefined();
        expect(codexOption?.applyLabel).toBeUndefined();
        // Choosing the Agent must not close the popover, or picking its model
        // would become a second trip.
        expect(codexOption?.closeOnSelectImmediate).toBe(false);
    });

    it('inspects and offers a session-capable installed Agent from the projected catalog', async () => {
        const installedAgent = entry('ultracode', {
            kind: 'pluginBackend',
            builtInAgentId: null,
            catalogAgentId: null,
            iconAgentId: null,
            capabilities: { session: { supported: true } } as ResolvedBackendCatalogEntry['capabilities'],
            title: 'UltraCode',
        });
        const hook = await renderControls({ entries: [entry('claude'), installedAgent] });
        await openPicker(hook);

        expect(inspect).toHaveBeenCalledWith(expect.objectContaining({
            actionId: SESSION_CONTINUATION_INSPECT_ACTION_ID_V1,
            input: { sessionId: 'session-1', selections: [{ v: 1, agentId: 'ultracode' }] },
        }));
        expect(optionsOf(hook.getCurrent())).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'backend:ultracode', label: 'UltraCode', disabled: false }),
        ]));
    });

    it('gives a target Agent its own model detail instead of prose above an empty pane', async () => {
        // Engine and model are one decision: choosing Codex must show Codex's own
        // models, the way New Session shows them, not a paragraph about switching.
        const hook = await renderControls();
        await openPicker(hook);

        const [, codexOption] = optionsOf(hook.getCurrent());
        expect(codexOption?.renderDetailContent).toBeTypeOf('function');
        // The continuation meaning is one line in the model section's subtitle slot,
        // never a standalone description block.
        expect(codexOption?.detailDescription).toBeUndefined();
    });

    // The in-session transition seeds the target through `resolveReplaySeedDraft`
    // with `recent_messages` plus a character cap, and the coordinator drops the
    // resolved `referencedSessionMediaWorkspacePaths` — no media-continuity
    // envelope is composed on this path at all. So the line must not promise the
    // whole conversation, and it must say that attachments are left behind.
    it('states what a switch actually carries, media limitation included', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        const detail = detailPropsOf(hook.getCurrent());

        expect(detail.modelSummary).toBe(t('session.agentContinuation.detailDescription'));
        expect(detail.modelSummary).toContain('as text');
        expect(detail.modelSummary).toContain('images and files');
    });

    it('does not promise a carry-over on a Session with nothing to carry', async () => {
        // Same disclosure, one Session earlier: on an empty transcript there is
        // no conversation, so the sentence that reassures a reader mid-thread
        // states something the switch cannot do. Only the half that is still
        // true survives.
        const hook = await renderControls({
            source: { ...supportedSource, hasConversationToCarry: false },
        });
        await openPicker(hook);

        const detail = detailPropsOf(hook.getCurrent());

        expect(detail.modelSummary).toBe(t('session.agentContinuation.detailDescriptionEmpty'));
        expect(detail.modelSummary).not.toContain('carries over');
        expect(detail.modelSummary).toContain('Nothing is sent');
    });

    it('arms nothing until a row is deliberately selected', async () => {
        const hook = await renderControls();
        await openPicker(hook);
        const [, codexOption] = optionsOf(hook.getCurrent());

        // Selection commits, so the guarantee that matters is that merely opening the
        // picker and building its rows commits nothing. `onSelectImmediate` is called
        // by the panel on deliberate activation — tap, click, Enter, Space — and never
        // on hover or pointer travel, so offering it is not itself an effect.
        expect(codexOption?.onSelectImmediate).toBeTypeOf('function');
        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(hook.getCurrent().armedContinuationLocalId).toBeNull();
        expect(announceAccessibilityMessage).not.toHaveBeenCalled();
    });

    it('arms the next message on selection, and announces that nothing was sent', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        expect(hook.getCurrent().armedContinuation).toEqual({
            v: 1,
            mode: 'same_session',
            sourceAgentId: 'claude',
            selection: { v: 1, agentId: 'codex' },
        });
        expect(hook.getCurrent().agentPickerSelectedOptionId).toBe('backend:codex');
        // The submission identity belongs to the armed choice and survives
        // re-renders, so retrying the same armed switch after an unknown outcome
        // re-admits ONE message rather than sending a second copy.
        const armedLocalId = hook.getCurrent().armedContinuationLocalId;
        expect(armedLocalId).toEqual(expect.any(String));
        await hook.rerender({});
        expect(hook.getCurrent().armedContinuationLocalId).toBe(armedLocalId);
        expect(announceAccessibilityMessage).toHaveBeenCalledTimes(1);
        expect(announceAccessibilityMessage).toHaveBeenCalledWith(
            t('session.agentContinuation.announcement', { agent: 'codex' }),
        );
    });

    it('arms a target Agent on the Account default model for that Agent, not a hard-coded default', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const modelRef = { agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.5' };
        const hook = await renderControls();
        await openPicker(hook);
        const previous = getStorage().getState().settings;
        try {
            // The Account's settings change after the restored Account has loaded them.
            await act(async () => {
                getStorage().setState((state) => ({ settings: { ...state.settings, providerDefaultModelSelectionsByAgentTargetKeyV1: {
                    [agentTargetKey]: { v: 1, updatedAt: 5, ref: modelRef },
                } } }));
            });
            await act(async () => {
                await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
            });

            expect(hook.getCurrent().armedContinuation?.selection).toEqual({ v: 1, agentId: 'codex', modelSelection: modelRef });
        } finally {
            getStorage().setState({ settings: previous });
        }
    });

    it('moves the checkmark to the armed row while the running row keeps its name', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        const [currentOption] = optionsOf(hook.getCurrent());
        // One checkmark, on the selection, as in every sibling model picker. What is
        // armed is named by the send button at the moment of consequence, so the rail
        // carries no second marker — but the running row still says what it is in
        // words, because a checkmark it no longer has was never an accessible state.
        expect(hook.getCurrent().agentPickerSelectedOptionId).toBe('backend:codex');
        expect(currentOption?.accessibilityLabel).toBe(
            t('session.agentContinuation.currentAgentAccessibilityLabel', { agent: 'Claude Code' }),
        );
    });

    it('re-arms when the model changes, without re-announcing on every model tap', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        const firstLocalId = hook.getCurrent().armedContinuationLocalId;
        expect(announceAccessibilityMessage).toHaveBeenCalledTimes(1);

        // Choosing a model IS part of the same choice, so it must reach the armed
        // intent rather than waiting for a confirm step that no longer exists.
        await act(async () => {
            await detailPropsOf(hook.getCurrent()).onSelectionChange({
                modelId: 'opus-5',
                modelSelection: null,
                sessionModeId: null,
                configOverrides: {},
            });
        });

        expect(hook.getCurrent().armedContinuation?.selection).toMatchObject({ modelId: 'opus-5' });
        // A different switch gets a different submission identity.
        expect(hook.getCurrent().armedContinuationLocalId).not.toBe(firstLocalId);
        // The model row's own selected state is the feedback; announcing again would nag.
        expect(announceAccessibilityMessage).toHaveBeenCalledTimes(1);
    });

    it('waits for inspection of the exact model, provider, mode and config before re-arming', async () => {
        const modelRef = {
            agentTargetKey: 'backend:codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('provider-1'),
            modelId: 'opus-5',
        };
        const hook = await renderControls();
        await openPicker(hook);
        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        const firstLocalId = hook.getCurrent().armedContinuationLocalId;

        let resolveChangedSelection: ((value: Awaited<ReturnType<FrontDoorActionExecute>>) => void) | null = null;
        inspect.mockClear();
        inspect.mockImplementation(() => new Promise((resolve) => { resolveChangedSelection = resolve; }));

        await act(async () => {
            detailPropsOf(hook.getCurrent()).onSelectionChange({
                modelId: 'opus-5',
                modelSelection: {
                    v: 1,
                    updatedAt: 7,
                    ref: modelRef,
                },
                sessionModeId: 'plan',
                configOverrides: { reasoning: 'high' },
            });
            await Promise.resolve();
        });

        // The default-selection answer is not a proxy for this choice. While
        // the exact selection is unanswered, the old arm cannot redirect a send.
        await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(1));
        expect(inspect.mock.calls[0]?.[0].input.selections[0]).toMatchObject({
            v: 1,
            agentId: 'codex',
            modelSelection: modelRef,
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                overrides: { reasoning: { value: 'high' } },
            },
        });
        expect(hook.getCurrent().armedContinuation).toBeNull();

        await act(async () => {
            resolveChangedSelection?.(inspectionBatch([AVAILABLE]));
            await Promise.resolve();
        });
        await act(async () => { await Promise.resolve(); });

        expect(hook.getCurrent().armedContinuation?.selection).toMatchObject({
            modelSelection: modelRef,
            acpSessionModeId: 'plan',
            sessionConfigOptionOverrides: {
                overrides: { reasoning: { value: 'high' } },
            },
        });
        expect(hook.getCurrent().armedContinuationLocalId).not.toBe(firstLocalId);
    });

    it('keeps a Provider model literally named default as a real choice, not Automatic', async () => {
        const modelRef = {
            agentTargetKey: 'backend:codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('provider-1'),
            modelId: 'default',
        };
        const hook = await renderControls();
        await openPicker(hook);
        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        let resolveChangedSelection: ((value: Awaited<ReturnType<FrontDoorActionExecute>>) => void) | null = null;
        inspect.mockClear();
        inspect.mockImplementation(() => new Promise((resolve) => { resolveChangedSelection = resolve; }));

        await act(async () => {
            detailPropsOf(hook.getCurrent()).onSelectionChange({
                modelId: 'default',
                modelLabel: 'Gateway default',
                modelSelection: {
                    v: 1,
                    updatedAt: 7,
                    ref: modelRef,
                },
                sessionModeId: null,
                configOverrides: {},
            });
            await Promise.resolve();
        });

        await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(1));
        expect(inspect.mock.calls[0]?.[0].input.selections[0]).toMatchObject({
            v: 1,
            agentId: 'codex',
            modelSelection: modelRef,
        });
        await act(async () => {
            resolveChangedSelection?.(inspectionBatch([AVAILABLE]));
            await Promise.resolve();
        });
        await act(async () => { await Promise.resolve(); });

        expect(hook.getCurrent().armedContinuation?.selection).toMatchObject({
            modelSelection: modelRef,
        });
        expect(hook.getCurrent().armedContinuationModelLabel).toBe('Gateway default');
    });

    it('names the armed row for screen readers instead of wrapping a subtitle under it', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        const codexOption = optionsOf(hook.getCurrent())[1];
        // The same ruling that removed the running row's subtitle applies here: a
        // second line in a 190 px rail wraps and breaks the row rhythm. The
        // checkmark carries it visually; the accessible name carries the words.
        expect(codexOption?.subtitle).toBeUndefined();
        expect(codexOption?.accessibilityLabel).toBe(
            t('session.agentContinuation.armedAccessibilityLabel', { agent: 'codex' }),
        );
    });

    it('returns to the running Agent by selecting it, with no separate confirm button', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        const [currentOption] = optionsOf(hook.getCurrent());
        expect(currentOption?.detailActionLabel).toBeUndefined();
        expect(currentOption?.onDetailAction).toBeUndefined();

        await act(async () => {
            await currentOption?.onSelectImmediate?.();
        });

        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(hook.getCurrent().agentPickerSelectedOptionId).toBeNull();
        expect(optionsOf(hook.getCurrent())[0]?.detailActionLabel).toBeUndefined();
    });

    it('shows no Agent rail at all while the server has not enabled Agent switching', async () => {
        // `sessions.agentSwitching` is server-represented and fails closed. A rail
        // rendered against a missing or disabled bit would offer — and announce —
        // a switch this deployment will refuse.
        const hook = await renderControls({ featureDecision: { state: 'disabled' } });
        await openPicker(hook);

        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
        expect(inspect).not.toHaveBeenCalled();
        expect(hook.getCurrent().armedContinuation).toBeNull();
    });

    it.each(['feature', 'catalog'] as const)(
        'offers confirmed targets when the %s arrives after a Codex picker opens',
        async (arrival) => {
            const entries = [entry('codex'), entry('claude'), entry('opencode')];
            const source = { ...supportedSource, currentBackendTargetKey: 'backend:codex' };
            const ready = { entries, source, currentAgentId: 'codex', featureDecision: { state: 'enabled' } } as const;
            const currentRow: AgentInputChipPickerOption = { id: 'engine:codex', label: 'Codex' };
            const rows = () => hook.getCurrent().composeAgentPickerOptions([currentRow]);
            const hook = await renderControls({
                ...ready,
                ...(arrival === 'feature' ? { featureDecision: null } : { entries: [entries[0]!] }),
            });
            await openPicker(hook);
            expect(rows()).toEqual([currentRow]);
            expect(inspect).not.toHaveBeenCalled();

            await hook.rerender(ready);
            await act(async () => { await Promise.resolve(); });

            expect(rows().map(row => row.id)).toEqual(['engine:codex', 'backend:claude', 'backend:opencode']);
            expect(rows().slice(1).every(row => row.disabled === false)).toBe(true);
            await act(async () => rows()[1]?.onSelectImmediate?.());
            expect(hook.getCurrent().armedContinuation?.selection.agentId).toBe('claude');
            // One batch answers the newly offered targets; unchanged publications do not re-read them.
            await hook.rerender(ready);
            expect(inspect).toHaveBeenCalledTimes(1);
        },
    );

    it('drops an armed choice the moment the gate closes underneath it', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        expect(hook.getCurrent().armedContinuation).not.toBeNull();

        await hook.rerender({ featureDecision: { state: 'disabled' } });
        await act(async () => { await Promise.resolve(); });

        // The submit path reads exactly this value, so a stale arm surviving a
        // closing gate is the whole gate bypassed.
        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(readSessionDraftValue(DEFAULT_DRAFT_SCOPE, 'session-1', 'routing.agentContinuation')).toBeNull();

        // A definite disable is a destructive policy decision, not a temporary
        // presentation state: turning the bit back on must not resurrect an arm
        // formed under the old policy.
        await hook.rerender({ featureDecision: { state: 'enabled' } });
        expect(hook.getCurrent().armedContinuation).toBeNull();
    });

    it('fails closed while feature state is unresolved without spending an existing arm', async () => {
        const accountScope = { serverId: DEFAULT_DRAFT_SCOPE.serverId, accountId: 'account-1' } as const;
        const hook = await renderControls({ accountScope });
        await openPicker(hook);
        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        const localId = hook.getCurrent().armedContinuationLocalId;

        await hook.rerender({ accountScope, featureDecision: null });

        // Presentation is closed while the decision is unknown, but uncertainty
        // is not evidence that a saved choice is invalid.
        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(readSessionDraftValue(accountScope, 'session-1', 'routing.agentContinuation')).toBeDefined();

        await hook.rerender({ accountScope, featureDecision: { state: 'enabled' } });

        expect(hook.getCurrent().armedContinuation?.selection.agentId).toBe('codex');
        expect(hook.getCurrent().armedContinuationLocalId).toBe(localId);
    });

    it('clears the previous Account arm so returning to it cannot resurrect the switch', async () => {
        const accountA = { serverId: DEFAULT_DRAFT_SCOPE.serverId, accountId: 'account-a' } as const;
        const accountB = { serverId: DEFAULT_DRAFT_SCOPE.serverId, accountId: 'account-b' } as const;
        const hook = await renderControls({ accountScope: accountA });
        await openPicker(hook);
        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        const accountALocalId = hook.getCurrent().armedContinuationLocalId;

        await hook.rerender({ accountScope: accountB });
        await act(async () => { await Promise.resolve(); });

        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(readSessionDraftValue(accountB, 'session-1', 'routing.agentContinuation')).toBeUndefined();
        expect(readSessionDraftValue(accountA, 'session-1', 'routing.agentContinuation')).toBeNull();

        await hook.rerender({ accountScope: accountA });
        await act(async () => { await Promise.resolve(); });

        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(hook.getCurrent().armedContinuationLocalId).not.toBe(accountALocalId);
    });

    it('keeps the first exact handoff snapshot for one stable localId', async () => {
        const hook = await renderControls();
        await openPicker(hook);
        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        const localId = hook.getCurrent().armedContinuationLocalId;
        if (!localId) throw new Error('expected an armed localId');

        await act(async () => {
            expect(hook.getCurrent().recordArmedContinuationSubmission({
                localId,
                input: { text: 'first message', localId, meta: {} },
                currentness: {
                    text: 'first message',
                    mentions: [],
                    composerAttachments: [],
                    attachmentDraftIds: [],
                },
            })).toBe(true);
        });
        await act(async () => {
            expect(hook.getCurrent().recordArmedContinuationSubmission({
                localId,
                input: { text: 'newer retry', localId, meta: {} },
                currentness: {
                    text: 'newer retry',
                    mentions: [],
                    composerAttachments: [],
                    attachmentDraftIds: [],
                },
            })).toBe(true);
        });

        expect(hook.getCurrent().armedContinuationSubmission).toMatchObject({
            localId,
            input: { text: 'first message', localId },
            currentness: { text: 'first message' },
        });
    });

    it('drops an armed choice that no longer belongs to the Session it was made in', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        expect(hook.getCurrent().armedContinuation).not.toBeNull();

        await hook.rerender({ sessionId: 'session-2' });

        expect(hook.getCurrent().armedContinuation).toBeNull();
    });

    it('drops an armed choice when the running Agent changes underneath the composer', async () => {
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });

        await hook.rerender({
            source: { ...supportedSource, currentBackendTargetKey: 'backend:gemini' },
        });

        expect(hook.getCurrent().armedContinuation).toBeNull();
    });

    it('drops an armed choice once the rail that could cancel it is gone', async () => {
        // Selection IS arming and there is no confirm step, so re-selecting the
        // running Agent's row is the only cancel gesture. That row only carries it
        // while the rail is offered — `composeAgentPickerOptions` returns the
        // composer's own rows untouched otherwise — so an arm that outlives the
        // rail is an arm with no way out: every ordinary send is re-routed into a
        // transition the machine will refuse, the refusal keeps the arm, and the
        // reader's only escape is to leave the Session.
        const hook = await renderControls();
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        expect(hook.getCurrent().armedContinuation).not.toBeNull();

        inspect.mockResolvedValue(inspectionBatch([{ type: 'unavailable', reason: 'unsupported_session' }]));
        await hook.rerender({ machine: { ...onlineMachine, connectionGeneration: 2 } });
        await act(async () => { await Promise.resolve(); });

        // The open popover keeps the shape it opened with, so the cancel gesture is
        // still on screen and the arm is still reachable — the invariant is that an
        // arm never outlives its way out, not that it dies the instant its target
        // does.
        expect(optionsOf(hook.getCurrent())[0]?.onSelectImmediate).toBeTypeOf('function');
        expect(hook.getCurrent().armedContinuation).not.toBeNull();

        // Closing it is where the rail decision is taken again, and the arm goes
        // with the rail.
        await act(async () => {
            hook.getCurrent().onAgentPickerVisibilityChange(false);
        });

        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
        expect(hook.getCurrent().armedContinuation).toBeNull();
        // The submit path reads the identity too; a surviving localId would keep
        // naming a switch that no longer exists.
        expect(hook.getCurrent().armedContinuationLocalId).toBeNull();
    });

    it('keeps an armed choice while the rail — and therefore the cancel gesture — is still there', async () => {
        // The control for the rule above: the arm is bounded by the CANCEL GESTURE's
        // reachability, not by its own target's eligibility. One blocked target
        // inside a live rail keeps that gesture on screen, so the arm survives and
        // the reader can still take it back.
        const hook = await renderControls({
            entries: [entry('claude'), entry('codex'), entry('gemini')],
        });
        await openPicker(hook);

        await act(async () => {
            await optionsOf(hook.getCurrent())[1]?.onSelectImmediate?.();
        });
        expect(hook.getCurrent().armedContinuation).not.toBeNull();

        await hook.rerender({
            entries: [
                entry('claude'),
                entry('codex', {
                    capabilities: { session: { supported: false } } as ResolvedBackendCatalogEntry['capabilities'],
                }),
                entry('gemini'),
            ],
        });

        expect(hook.getCurrent().armedContinuation).not.toBeNull();
        await act(async () => {
            await optionsOf(hook.getCurrent())[0]?.onSelectImmediate?.();
        });
        expect(hook.getCurrent().armedContinuation).toBeNull();
    });

    it('reuses one answer per target for as long as the connection lasts', async () => {
        const hook = await renderControls();
        await openPicker(hook);
        expect(inspect).toHaveBeenCalledTimes(1);

        await act(async () => {
            hook.getCurrent().onAgentPickerVisibilityChange(false);
        });
        await openPicker(hook);

        expect(inspect).toHaveBeenCalledTimes(1);
    });

    it('ignores idle daemon publications and closed-picker generations, then batches one real runtime change', async () => {
        const machine = createMachineFixture({ daemonState: { status: 'running', runtimeId: 'runtime-one', startedAt: 100, pid: 42 }, daemonStateVersion: 1 });
        const target = (record: typeof machine) => ({ ...onlineMachine,
            daemonGeneration: resolveSessionContinuationDaemonGeneration(record) });
        const hook = await renderControls({ machine: target(machine) });
        await openPicker(hook);
        expect(inspect).toHaveBeenCalledTimes(1);
        inspect.mockClear();
        for (let index = 0; index < 32; index++) {
            await hook.rerender({ machine: target({ ...machine, activeAt: index + 1000,
                daemonStateVersion: index + 2, daemonState: { ...machine.daemonState!, contributionRegistryProjectionRevision: index } }) });
        }
        expect(inspect).not.toHaveBeenCalled();
        await hook.rerender({ machine: target({ ...machine, daemonStateVersion: 34,
            daemonState: { ...machine.daemonState!, runtimeId: 'runtime-one', startedAt: 200, pid: 43 } }) });
        expect(inspect).toHaveBeenCalledTimes(1);
        expect(inspect).toHaveBeenLastCalledWith(expect.objectContaining({ actionId: SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 }));
        await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(false));
        inspect.mockClear();
        await hook.rerender({ machine: target({ ...machine, daemonStateVersion: 35,
            daemonState: { ...machine.daemonState!, runtimeId: 'runtime-three', startedAt: 300, pid: 44 } }) });
        expect(inspect).not.toHaveBeenCalled();
        await openPicker(hook);
        expect(inspect).toHaveBeenCalledTimes(1);
    });

    it('re-inspects after a reconnect instead of trusting the previous connection', async () => {
        const hook = await renderControls();
        await openPicker(hook);
        expect(inspect).toHaveBeenCalledTimes(1);

        await hook.rerender({ machine: { ...onlineMachine, connectionGeneration: 2 } });
        await act(async () => {
            await Promise.resolve();
        });

        expect(inspect).toHaveBeenCalledTimes(2);
    });

    it('re-inspects after the machine reports a new daemon, not only after a reconnect', async () => {
        // A daemon that restarts under a live realtime connection answers the
        // next inspection differently while `connectionGeneration` never moves.
        // That is exactly the window the reported defect lived in: the rail kept
        // offering targets the send path then refused as unsupported, for as long
        // as the client stayed connected.
        const hook = await renderControls();
        await openPicker(hook);
        expect(inspect).toHaveBeenCalledTimes(1);

        await hook.rerender({ machine: { ...onlineMachine, daemonGeneration: 2 } });
        await act(async () => {
            await Promise.resolve();
        });

        expect(inspect).toHaveBeenCalledTimes(2);
    });

    it('shows no Agent rail at all when nothing in this Session can be switched to', async () => {
        // The user's ruling: if switching is impossible, keep the composer's existing
        // model picker and drop the rail — no dead rows, no reason repeated per row,
        // no restatement in the detail pane.
        const hook = await renderControls({
            entries: [entry('claude'), entry('codex'), entry('gemini'), entry('cursor')],
            source: { ...supportedSource, storageKind: 'direct' },
        });
        await openPicker(hook);

        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
        expect(inspect).not.toHaveBeenCalled();
    });

    it('keeps an ordinary hosted Session switchable', async () => {
        // The reported defect: this resolved as unswitchable for every Session,
        // because the row read an Agent capability instead of this Session's own
        // storage kind. A hosted Session must still be offered its other Agents.
        const hook = await renderControls({
            entries: [entry('claude'), entry('codex')],
            source: { ...supportedSource, storageKind: 'persisted' },
        });
        await openPicker(hook);

        const [, codexOption] = optionsOf(hook.getCurrent());
        expect(codexOption?.disabled).toBe(false);
        expect(codexOption?.onSelectImmediate).toBeTypeOf('function');
    });

    it('shows no Agent rail to a reader who cannot send here', async () => {
        const hook = await renderControls({
            entries: [entry('claude'), entry('codex'), entry('gemini')],
            source: { ...supportedSource, canEditSession: false },
        });
        await openPicker(hook);

        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
    });

    it('says once why a Session that names no Machine offers no other Agent, without asking a read nobody can answer (REREVIEW-C-1207 #5)', async () => {
        const hook = await renderControls({
            entries: [entry('claude'), entry('codex'), entry('gemini')],
            source: { ...supportedSource, machinePresence: 'unknown', namesNoMachine: true },
            machine: { ...onlineMachine, machineId: null },
        });
        await openPicker(hook);

        expect(inspect).not.toHaveBeenCalled();
        expect(optionsOf(hook.getCurrent()).map(option => option.id))
            .toEqual(['engine:claude', 'backend:codex', 'backend:gemini']);
        // The other Agents stay listed and can't be taken; the one reason is their group's heading, not a row's line.
        for (const option of optionsOf(hook.getCurrent()).slice(1)) {
            expect(option).toMatchObject({ disabled: true, sectionLabel: t('session.agentContinuation.unavailable.noMachine') });
            expect(option.subtitle).toBeUndefined();
        }
    });

    it('never calls an offline machine and keeps candidates visible with its reason', async () => {
        const hook = await renderControls({
            entries: [entry('claude'), entry('codex'), entry('gemini')],
            source: { ...supportedSource, machinePresence: 'offline' },
        });
        await openPicker(hook);

        expect(inspect).not.toHaveBeenCalled();
        expect(optionsOf(hook.getCurrent()).map(option => option.id))
            .toEqual(['engine:claude', 'backend:codex', 'backend:gemini']);
        // One reason shared by every candidate is said once, as their group's heading, not on each row.
        for (const option of optionsOf(hook.getCurrent()).slice(1)) {
            expect(option).toMatchObject({ disabled: true, sectionLabel: t('session.machineOfflineNoticeTitle') });
            expect(option.subtitle).toBeUndefined();
        }
    });

    it('keeps refused rows stable during the first open and omits them on the next open', async () => {
        inspect.mockResolvedValue(inspectionBatch([
            { type: 'unavailable', reason: 'unsupported_session' },
            { type: 'unavailable', reason: 'unsupported_session' },
        ]));
        const hook = await renderControls({ entries: [entry('claude'), entry('codex'), entry('gemini')] });
        expect(inspect).not.toHaveBeenCalled();
        await openPicker(hook);
        expect(optionsOf(hook.getCurrent()).map(option => option.id))
            .toEqual(['engine:claude', 'backend:codex', 'backend:gemini']);
        expect(optionsOf(hook.getCurrent()).slice(1).every(option => option.disabled)).toBe(true);
        await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(false));
        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
        await openPicker(hook);
        expect(optionsOf(hook.getCurrent())).toEqual([CURRENT_AGENT_ROW]);
    });

    it('never takes the rail away while the popover the reader opened is still open', async () => {
        // The reported defect. The rail appeared on the strength of questions still
        // in flight, then vanished about half a second later when the machine
        // refused every one of them — the popover changing shape under the reader.
        const answers: Array<(value: Awaited<ReturnType<FrontDoorActionExecute>>) => void> = [];
        inspect.mockImplementation(() => new Promise((resolve) => {
            answers.push(resolve);
        }));
        const hook = await renderControls({
            entries: [entry('claude'), entry('codex'), entry('gemini')],
        });

        await act(async () => {
            hook.getCurrent().onAgentPickerVisibilityChange(true);
        });
        await act(async () => { await Promise.resolve(); });

        const whileWaiting = optionsOf(hook.getCurrent()).map((option) => option.id);
        expect(whileWaiting).toEqual(['engine:claude', 'backend:codex', 'backend:gemini']);

        await act(async () => {
            for (const resolve of answers) resolve(inspectionBatch([
                { type: 'unavailable', reason: 'unsupported_session' },
                { type: 'unavailable', reason: 'unsupported_session' },
            ]));
            await Promise.resolve();
        });
        await act(async () => { await Promise.resolve(); });

        // …and the answers cannot change what this open popover already is.
        expect(optionsOf(hook.getCurrent()).map((option) => option.id)).toEqual(whileWaiting);
    });

    it.each([
        { errorCode: 'admission_unavailable', reason: t('session.startFailure.cause.admission_unavailable') },
        { errorCode: 'target_unavailable', reason: t('errors.actionTargetUnavailable') },
    ])(
        'keeps candidates disabled with a reason after an the inspection Action returns $errorCode and the picker reopens',
        async ({ errorCode, reason }) => {
            const props = {
                currentAgentId: 'codex',
                entries: [entry('codex'), entry('claude'), entry('opencode')],
                source: { ...supportedSource, currentBackendTargetKey: 'backend:codex' },
            };
            const hook = await renderControls(props);
            const rows = () => hook.getCurrent().composeAgentPickerOptions([
                { ...CURRENT_AGENT_ROW, id: 'engine:codex', label: 'codex' },
            ]);
            await openPicker(hook);
            expect(rows().slice(1).every(option => option.disabled === false)).toBe(true);

            inspect.mockResolvedValue({ ok: false, errorCode, error: errorCode });
            await hook.rerender({ ...props, machine: { ...onlineMachine, connectionGeneration: 2 } });
            await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(false));
            await openPicker(hook);

            expect(rows().map(option => option.id))
                .toEqual(['engine:codex', 'backend:claude', 'backend:opencode']);
            for (const option of rows().slice(1)) {
                expect(option).toMatchObject({
                    disabled: true,
                    sectionLabel: reason,
                });
                expect(option.accessibilityLabel).toContain(reason);
                expect(option.onSelectImmediate).toBeUndefined();
            }
            expect(hook.getCurrent().armedContinuation).toBeNull();
        },
    );

    it('keeps pending targets disabled in the same open picker until the batch answers', async () => {
        let resolveInspection: ((value: Awaited<ReturnType<FrontDoorActionExecute>>) => void) | null = null;
        inspect.mockImplementation(() => new Promise((resolve) => { resolveInspection = resolve; }));
        const hook = await renderControls();
        expect(inspect).not.toHaveBeenCalled();
        await openPicker(hook);
        expect(optionsOf(hook.getCurrent()).map(option => option.id)).toEqual(['engine:claude', 'backend:codex']);
        expect(optionsOf(hook.getCurrent())[1]?.disabled).toBe(true);
        expect(optionsOf(hook.getCurrent())[1]?.onSelectImmediate).toBeUndefined();
        await act(async () => { resolveInspection?.(inspectionBatch([AVAILABLE])); });
        expect(optionsOf(hook.getCurrent()).map(option => option.id)).toEqual(['engine:claude', 'backend:codex']);
        expect(optionsOf(hook.getCurrent())[1]?.disabled).toBe(false);
        expect(optionsOf(hook.getCurrent())[1]?.onSelectImmediate).toBeTypeOf('function');
    });

    it('holds a rail it has already shown for the rest of that open popover', async () => {
        const hook = await renderControls({ entries: [entry('claude'), entry('codex')] });
        await openPicker(hook);
        expect(optionsOf(hook.getCurrent()).map((option) => option.id))
            .toEqual(['engine:claude', 'backend:codex']);

        // A reconnect discards every answer read over the previous connection, so
        // the rows go back to being unanswered. That must not empty a rail the
        // reader is looking at.
        inspect.mockImplementation(() => new Promise(() => {}));
        await hook.rerender({ machine: { ...onlineMachine, connectionGeneration: 2 } });
        await act(async () => { await Promise.resolve(); });

        expect(optionsOf(hook.getCurrent()).map((option) => option.id))
            .toEqual(['engine:claude', 'backend:codex']);
    });

    it('exposes a target-specific block on the disabled row without allowing it to arm', async () => {
        // One Agent is switchable, so the rail is live and the blocked Agent stays
        // in it — plainly disabled, with its own reason read once in the detail pane.
        const hook = await renderControls({
            entries: [
                entry('claude'),
                entry('codex'),
                entry('gemini', {
                    capabilities: { session: { supported: false } } as ResolvedBackendCatalogEntry['capabilities'],
                }),
            ],
        });
        await openPicker(hook);

        const options = optionsOf(hook.getCurrent());
        expect(options.map((option) => option.id)).toEqual([
            'engine:claude',
            'backend:codex',
            'backend:gemini',
        ]);
        const geminiOption = options[2];
        expect(geminiOption).toMatchObject({ disabled: true, muted: true });
        // Plainly disabled in the rail; the reason is read once, in the detail pane.
        expect(geminiOption?.subtitle)
            .toBe(t('session.agentContinuation.unavailable.targetNoSessions', { agent: 'gemini' }));
        expect(geminiOption?.detailDescription)
            .toBe(t('session.agentContinuation.unavailable.targetNoSessions', { agent: 'gemini' }));
        expect(geminiOption?.onApply).toBeUndefined();
        expect(geminiOption?.onSelectImmediate).toBeUndefined();
    });
});
