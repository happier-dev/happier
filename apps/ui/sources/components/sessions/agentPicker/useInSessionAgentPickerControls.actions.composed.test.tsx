import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { useEffect } from 'react';
import { createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { AgentInputChipPickerPanel } from '@/components/sessions/agentInput/components/AgentInputChipPickerPanel';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { useSessionDraftPickerPresentation } from '@/dev/testkit/harness/sessionDraftPickerPresentation';
import { getSessionComposerDraftSnapshot, getSessionDraftSnapshot, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { useInSessionAgentPickerControls } from './useInSessionAgentPickerControls';
import type { SessionAgentContinuationSourceState } from './resolveSessionAgentContinuationEligibility';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { settingsParse } from '@/sync/domains/settings/settings';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
const inspect = vi.fn<(input: unknown) => unknown>();

function inspectionBatch(count: number, available = true) {
    return { status: 'batch', inspections: Array.from({ length: count }, () => ({
        status: 'answered', inspection: { type: 'available', protocolVersion: 1, sameSessionTransition: available },
    })) };
}

const source: SessionAgentContinuationSourceState = {
    currentBackendTargetKey: 'agent:happier.agent.claude/claude', storageKind: 'persisted',
    canEditSession: true, machinePresence: 'online', namesNoMachine: false, hasConversationToCarry: true,
};
let scope: ServerAccountScope;
let account: Awaited<ReturnType<typeof serveAccountHomes>>;
let sync: Awaited<ReturnType<typeof loadSyncSingletonForTests>>;
let inspectionAvailable = true;
const initialStorage = storage.getState();

beforeEach(async () => {
    sync = await loadSyncSingletonForTests();
    const purposes = createConnectedPurposeCatalogHttpBoundary();
    const http = createHomeHubArtifactHttpBoundary('account-1');
    const session = createSessionFixture({ id: 'session-1',
        metadata: { machineId: 'machine-1', path: '/repo', host: 'tester.local', flavor: 'claude' } });
    const sessionHttp = createSessionMetadataHttpBoundary(() => ({ [session.id]: session }));
    const serverUrl = 'https://session-draft-actions.test';
    const serverIdentityId = 'srv_draft_actions';
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, agentSwitching: { enabled: true } } } });
    const action = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'account-1',
        machineId: 'machine-1', actionId: SESSION_CONTINUATION_INSPECT_ACTION_ID_V1, tokenEpoch: 0, execute: inspect,
        failure: result => result && typeof result === 'object' && 'ok' in result && result.ok === false
            ? refuseActionOnSessionWithoutRequesterSignInV1() : null });
    const sessionReads = createSessionReadBatchHttpBoundary(request => sessionHttp.handle(request.url) ?? undefined);
    account = await serveAccountHomes({ homes: [{ key: 'picker', serverUrl, serverIdentityId, accountId: 'account-1', currentAccount: true }],
        route: async request => {
            const { url, path, method, headers, body } = request;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            const init = { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) };
            return await action.handle(url, init) ?? await sessionReads.handle(request) ?? sessionHttp.handle(url, init)
                ?? await purposes.handle(url, init) ?? await http.request(url, init) ?? undefined;
        } });
    scope = { serverId: account.homes.picker!.id, accountId: 'account-1' };
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features } });
    await purposes.hydrate(scope);
    const machine = createMachineFixture({ id: action.machine.id, storageMode: 'plain',
        dataEncryptionKey: action.machine.dataEncryptionKey, access: action.machine.access });
    storage.getState().applyMachines([machine], false, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
    storage.setState({ sessions: { [session.id]: { ...session, serverId: scope.serverId } } });
    resetSessionDraftRepositoryForTests();
    writeExistingSessionDraft({ scope, sessionId: 'session-1', materializationIntent: 'userEdit', patch: { text: 'Keep my unsent message' } });
    inspectionAvailable = true;
    inspect.mockReset();
    inspect.mockImplementation(input => inspectionBatch((input as { selections: readonly unknown[] }).selections.length, inspectionAvailable));
});
afterEach(async () => {
    await standardCleanup();
    resetSessionDraftRepositoryForTests();
    await account.dispose();
    sync.dispose();
    storage.setState(initialStorage, true);
});

async function mountPicker(
    currentAgentId = 'claude',
    entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude', 'codex'] }),
    currentBackendTargetKey = getResolvedBackendCatalogEntries({ enabledAgentIds: [currentAgentId] })
        .find(entry => entry.agentId === currentAgentId)!.backendTargetKey,
) {
    return await renderHook((accountScope: ServerAccountScope | null) => {
        const picker = useInSessionAgentPickerControls({ sessionId: 'session-1', accountScope,
            currentAgentId, currentAgentLabel: 'Claude Code', projectionCurrent: true,
            entries, featureDecision: { state: 'enabled' }, source: { ...source, currentBackendTargetKey },
            machine: { machineId: 'machine-1', serverId: scope.serverId, connectionGeneration: 1, daemonGeneration: 'daemon-1' },
            detail: { capabilityServerId: scope.serverId, machineId: 'machine-1', cwd: '/repo' } });
        useSessionDraftPickerPresentation(picker, accountScope, 'session-1');
        return picker;
    }, { initialProps: scope });
}

describe('mounted Session draft Actions', () => {
    it('shows how to use another Agent when this Session cannot inspect a switch', async () => {
        inspect.mockImplementation(() => refuseActionOnSessionWithoutRequesterSignInV1());
        const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude', 'codex'] });

        function Picker() {
            const picker = useInSessionAgentPickerControls({ sessionId: 'session-1', accountScope: scope,
                currentAgentId: 'claude', currentAgentLabel: 'Claude Code', projectionCurrent: true,
                entries, featureDecision: { state: 'enabled' }, source,
                machine: { machineId: 'machine-1', serverId: scope.serverId, connectionGeneration: 1, daemonGeneration: 'daemon-1' },
                detail: { capabilityServerId: scope.serverId, machineId: 'machine-1', cwd: '/repo' } });
            useEffect(() => picker.onAgentPickerVisibilityChange(true), [picker.onAgentPickerVisibilityChange]);
            return <AgentInputChipPickerPanel title="Agent" options={picker.composeAgentPickerOptions([])}
                selectedOptionId={picker.agentPickerSelectedOptionId ?? source.currentBackendTargetKey ?? ''}
                onSelect={() => {}} onRequestClose={() => {}} />;
        }

        const screen = await renderScreen(<Picker />);
        await vi.waitFor(() => {
            const text = screen.findAllByType('Text' as never).map(node => [node.props.children].flat().join(''));
            expect(text).toContain('Start a new Session to use another Agent.');
        });
    });
    it('arms the existing picker, changes its model, and leaves input and runtime untouched', async () => {
        const hook = await mountPicker();
        expect(inspect).not.toHaveBeenCalled();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: scope.serverId, runtimeAccountId: scope.accountId };
        const ref = { kind: 'session' as const, sessionId: 'session-1' };
        await act(async () => {
            expect(await executor.execute('session.draft.agent.set', { ref, agent: { kind: 'picker',
                backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                selection: { modelId: 'chosen-model', sessionModeId: null, configOverrides: {} } } }, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        expect(hook.getCurrent().armedContinuation?.selection).toMatchObject({ agentId: 'codex', modelId: 'chosen-model' });
        await act(async () => {
            expect(await executor.execute('session.draft.model.set', { ref, model: { kind: 'mode', modelId: 'second-model' } }, context))
                .toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        expect(hook.getCurrent().armedContinuation?.selection.modelId).toBe('second-model');
        const draft = getSessionDraftSnapshot(scope, ref);
        expect(getSessionComposerDraftSnapshot(scope, ref)?.composer.text.value).toBe('Keep my unsent message');
        expect(draft?.document.target.kind === 'session' && draft.document.target.routing.agentContinuation.value).toMatchObject({
            intent: { sourceAgentId: 'claude', selection: { agentId: 'codex', modelId: 'second-model' } },
        });
        expect(inspect).toHaveBeenCalledTimes(2);
    });

    it('arms a switch from the exact running configured Agent when both rows share an Agent contribution', async () => {
        const entries = getResolvedBackendCatalogEntries({
            enabledAgentIds: [],
            acpCatalogSnapshot: { status: 'ready', revision: 1, record: {
                v: 1,
                definitions: ['review-a', 'review-b'].map(id => ({
                    id, name: id, title: id, description: '', launch: { kind: 'command', command: 'acp-stand-in', args: [] },
                    env: {}, capabilities: { supportsLoadSession: true, supportsModes: 'unknown',
                        supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
                    createdAt: 1, updatedAt: 1,
                })),
            } },
        });
        const running = entries.find(entry => entry.backendId === 'review-a')!;
        const target = entries.find(entry => entry.backendId === 'review-b')!;
        const hook = await mountPicker(running.agentId, entries, running.backendTargetKey);
        await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(true));
        const otherAgent = () => hook.getCurrent().composeAgentPickerOptions([])
            .find(option => option.id === target.backendTargetKey);
        await vi.waitFor(() => expect(otherAgent()?.disabled).toBe(false));
        await act(async () => { await otherAgent()!.onSelectImmediate?.(); });

        expect(hook.getCurrent().armedContinuation).toMatchObject({
            sourceAgentId: 'acp:review-a', selection: { agentId: 'acp:review-b' },
        });
    });

    it('says on the row that the Account turned the inspection off, and asks again on reopen', async () => {
        const applyDisabledSurfaces = (disabledSurfaces: readonly 'ui'[]) => {
            const current = storage.getState();
            current.applySettingsForScope(scope, settingsParse({ ...current.settings, actionsSettingsV1: normalizeActionsSettingsV1({
                v: 1, actions: { [SESSION_CONTINUATION_INSPECT_ACTION_ID_V1]: { disabledSurfaces } } }) }), (current.settingsVersion ?? 0) + 1);
        };
        const hook = await mountPicker();
        const codexRow = () => hook.getCurrent().composeAgentPickerOptions([]).find(option => option.id.includes('codex'));
        const turnedOff = resolveActionExecutionFailureMessage({ ok: false, errorCode: 'action_disabled', error: 'action_disabled' }, '');
        expect(turnedOff).toBeTruthy();
        expect(turnedOff).not.toBe(t('session.agentContinuation.unavailable.updateOrReconnect'));
        await act(async () => applyDisabledSurfaces(['ui']));
        await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(true));
        await vi.waitFor(() => expect(codexRow()).toMatchObject({ disabled: true, subtitle: turnedOff }));
        expect(inspect).not.toHaveBeenCalled();

        await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(false));
        await act(async () => applyDisabledSurfaces([]));
        await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(true));
        await vi.waitFor(() => expect(codexRow()?.disabled).toBe(false));
        expect(inspect).toHaveBeenCalledTimes(1);
    });

    it('leaves a stale Account draft unarmed when the pending inspection settles', async () => {
        const hook = await mountPicker();
        let answer: ((result: unknown) => void) | undefined;
        inspect.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const pending = createDefaultActionExecutor().execute('session.draft.agent.set', {
            ref: { kind: 'session', sessionId: 'session-1' }, agent: { kind: 'picker',
                backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                selection: { modelId: 'default', sessionModeId: null, configOverrides: {} } },
        }, { surface: 'agent', authority: 'account_automation', serverId: scope.serverId, runtimeAccountId: scope.accountId });
        await vi.waitFor(() => expect(answer).toBeDefined());
        expect(hook.getCurrent().armedContinuation).toBeNull();
        await hook.rerender(null);
        answer?.(inspectionBatch(1));
        await act(async () => expect(await pending).toMatchObject({ ok: true, result: { status: 'unavailable' } }));
        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 'session-1' })?.composer.text.value).toBe('Keep my unsent message');
    });

    it.each(['foreign Account', 'foreign Home', 'contradictory expected identity'])('rejects %s targeting the mounted Session', async wrongScope => {
        const hook = await mountPicker();
        const { createAppShellAction } = await import('@/sync/ops/actions/appShellAction');
        const result = await createAppShellAction()({ actionId: 'session.draft.agent.set', input: {
            ref: { kind: 'session', sessionId: 'session-1' }, agent: { kind: 'picker',
                backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                selection: { modelId: 'default', sessionModeId: null, configOverrides: {} } },
        }, context: { surface: 'agent', authority: 'account_automation',
            serverId: wrongScope === 'foreign Home' ? 'other-home' : scope.serverId,
            runtimeAccountId: wrongScope === 'foreign Home' ? scope.accountId : 'other-account',
            ...(wrongScope === 'contradictory expected identity' ? { expectedAccountId: scope.accountId } : {}) } });
        expect(result).toMatchObject({ status: 'unavailable' });
        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(inspect).not.toHaveBeenCalled();
    });

    it('refuses a new arm while the draft retains a submitted input snapshot', async () => {
        const ref = { kind: 'session' as const, sessionId: 'session-1' };
        const localId = 'submitted-input';
        const submission = { localId, input: { localId, text: 'Submitted input', meta: {} },
            currentness: { text: 'Submitted input', mentions: [], composerAttachments: [], attachmentDraftIds: [] } };
        // The daemon has switched to Codex; the original Claude departure now
        // retains submitted custody rather than a next-message arm.
        writeExistingSessionDraft({ scope, sessionId: ref.sessionId, materializationIntent: 'userEdit', patch: {
            routing: { agentContinuation: { backendTargetKey: 'agent:happier.agent.codex/codex',
                intent: { v: 1, mode: 'same_session', sourceAgentId: 'claude',
                    selection: { v: 1, agentId: 'codex', modelId: 'chosen-model' } }, submission } },
        } });
        const hook = await mountPicker('codex');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: scope.serverId, runtimeAccountId: scope.accountId };
        const agent = { kind: 'picker' as const,
            backendTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            selection: { modelId: 'chosen-model', sessionModeId: null, configOverrides: {} } };
        expect(hook.getCurrent().armedContinuation).toBeNull();
        await act(async () => {
            expect(await executor.execute('session.draft.agent.set', { ref, agent }, context))
                .toMatchObject({ ok: true, result: { status: 'unavailable' } });
        });
        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(hook.getCurrent().armedContinuationSubmission).toEqual(submission);
        expect(inspect).toHaveBeenCalledTimes(1);
    });

    it('keeps the latest choice when exact inspections answer out of order', async () => {
        const hook = await mountPicker();
        const answers = new Map<string, (result: unknown) => void>();
        inspect.mockImplementation(input => new Promise(resolve => {
            answers.set((input as { selections: readonly { modelId: string }[] }).selections[0]!.modelId, resolve);
        }));
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const choose = (modelId: string) => executor.execute('session.draft.agent.set', {
            ref: { kind: 'session', sessionId: 'session-1' }, agent: { kind: 'picker',
                backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                selection: { modelId, sessionModeId: null, configOverrides: {} } },
        }, { surface: 'agent', authority: 'account_automation', serverId: scope.serverId, runtimeAccountId: scope.accountId });
        const first = choose('first-model');
        await vi.waitFor(() => expect(answers.has('first-model')).toBe(true));
        const latest = choose('latest-model');
        await vi.waitFor(() => expect(answers.has('latest-model')).toBe(true));
        const available = inspectionBatch(1);
        await act(async () => {
            answers.get('latest-model')!(available);
            expect(await latest).toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        await act(async () => {
            answers.get('first-model')!(available);
            expect(await first).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        });
        expect(hook.getCurrent().armedContinuation?.selection.modelId).toBe('latest-model');
    });

    it('refuses a model binding belonging to another Agent before inspecting or arming', async () => {
        const hook = await mountPicker();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const result = await createDefaultActionExecutor().execute('session.draft.agent.set', {
            ref: { kind: 'session', sessionId: 'session-1' }, agent: { kind: 'picker',
                backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                selection: { modelId: 'chosen-model', sessionModeId: null, configOverrides: {},
                    modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude',
                        providerConnectionId: null, modelId: 'chosen-model' } } } },
        }, { surface: 'agent', authority: 'account_automation', serverId: scope.serverId, runtimeAccountId: scope.accountId });
        expect(result).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        expect(hook.getCurrent().armedContinuation).toBeNull();
        expect(inspect).not.toHaveBeenCalled();
    });

    it('refuses an unavailable target and model edits without an armed continuation', async () => {
        const hook = await mountPicker();
        inspectionAvailable = false;
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: scope.serverId, runtimeAccountId: scope.accountId };
        await act(async () => {
            expect(await executor.execute('session.draft.agent.set', { ref: { kind: 'session', sessionId: 'session-1' },
                agent: { kind: 'picker', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    selection: { modelId: 'default', sessionModeId: null, configOverrides: {} } } }, context))
                .toMatchObject({ ok: true, result: { status: 'unavailable' } });
            expect(await executor.execute('session.draft.model.set', { ref: { kind: 'session', sessionId: 'session-1' },
                model: { kind: 'mode', modelId: 'chosen-model' } }, context))
                .toMatchObject({ ok: true, result: { status: 'unavailable' } });
        });
        expect(hook.getCurrent().armedContinuation).toBeNull();
    });

    it('can select the previous model after a model-specific refusal', async () => {
        const hook = await mountPicker();
        inspect.mockImplementation(input => ({
            status: 'batch',
            inspections: (input as { selections: readonly { modelId?: string }[] }).selections.map(selection => ({
                status: 'answered',
                inspection: selection.modelId === 'refused-model'
                    ? { type: 'unavailable', reason: 'target_unavailable' }
                    : { type: 'available', protocolVersion: 1, sameSessionTransition: true },
            })),
        }));
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        await act(async () => {
            const result = await createDefaultActionExecutor().execute('session.draft.agent.set', {
                ref: { kind: 'session', sessionId: 'session-1' },
                agent: { kind: 'picker',
                    backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    selection: { modelId: 'refused-model', sessionModeId: null, configOverrides: {} } },
            }, { surface: 'agent', authority: 'account_automation', serverId: scope.serverId, runtimeAccountId: scope.accountId });
            expect(result).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        });
        expect(hook.getCurrent().armedContinuation).toBeNull();

        await act(async () => hook.getCurrent().onAgentPickerVisibilityChange(true));
        const otherAgent = () => hook.getCurrent().composeAgentPickerOptions([])
            .find(option => option.id === 'agent:happier.agent.codex/codex');
        await vi.waitFor(() => expect(otherAgent()?.disabled).toBe(false));
        await act(async () => { await otherAgent()?.onSelectImmediate?.(); });
        expect(hook.getCurrent().armedContinuation?.selection).toMatchObject({ agentId: 'codex' });
    });
});
