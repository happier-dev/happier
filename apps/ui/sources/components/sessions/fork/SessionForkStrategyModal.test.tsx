import * as React from 'react';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER} from '@happier-dev/protocol/machines/machineStoredContent';
import { makeExternalSessionHistoricalImportLocalId } from '@happier-dev/protocol/sessions/external/historicalImportIdentity';
import { SessionForkRpcResultSchema } from '@happier-dev/protocol/sessions/fork';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const forkSessionMock = vi.hoisted(() => vi.fn());
const announceAccessibilityMessageMock = vi.hoisted(() => vi.fn());
const routerPushMock = vi.hoisted(() => vi.fn());

// The renderer has no DOM; keep real modal/command logic over the shared native-host boundary.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: (props: any) => React.createElement('View', props, props.children),
        Pressable: (props: any) => React.createElement(
            'Pressable',
            props,
            typeof props.children === 'function' ? props.children({ pressed: false }) : props.children,
        ),
        Platform: { OS: 'web', select: (options: any) => options?.web ?? options?.default },
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({
    announceAccessibilityMessage: (...args: unknown[]) => announceAccessibilityMessageMock(...args),
}));
vi.mock('expo-router', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, router: { ...(actual.router as object), push: routerPushMock } };
});
let hydrateChild = true;
let forkRefusalAcknowledgement: unknown;
const outgoing = installSessionActionRpcBoundary(async request => {
    const result: unknown = await forkSessionMock(request.params);
    const fork = SessionForkRpcResultSchema.safeParse(result);
    if (hydrateChild && fork.success && fork.data.ok) installChild(fork.data.childSessionId);
    return result;
}, { transformAcknowledgement: acknowledgement => forkRefusalAcknowledgement ?? acknowledgement });
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const restoreExecutorLoader = await installRealActionExecutorModuleLoader();
afterAll(restoreExecutorLoader);
const { storage } = await import('@/sync/domains/state/storage');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { resolveSessionForkStrategyAvailability } = await import('@/sync/domains/sessionFork/forkUiSupport');
const { SessionForkStrategyModal } = await import('./SessionForkStrategyModal');
// The presenter loads its review lazily on the first Ask; load it here so a press is judged on the review, not on a cold module transform.
await import('@/components/approvals/ActionConfirmationReview');
const originalState = storage.getState();
let serverId = '';
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let webLocks: ReturnType<typeof installWebLockManagerMock> | undefined;

function installChild(sessionId: string) {
    installSessionActionFixture({ homes, storage, serverId, session: { id: sessionId,
        metadata: { path: '/repo', host: 'tester.local', machineId: 'machine_1', flavor: 'codex',
            forkV1: { v: 1, parentSessionId: 'parent_1', parentCutoffSeqInclusive: 12, createdAtMs: 1, strategy: 'replay' } } } });
}

const REQUEST = {
    parentSessionId: 'parent_1',
    serverId: 'server_1',
    machineId: 'machine_1',
    forkPoint: { type: 'seq', upToSeqInclusive: 12 },
} as const;

/**
 * The card's own subtitle, read off the row component rather than off a
 * composed accessibility label: only one of the two trees generates that label,
 * and the subtitle IS the rendered explanation in both.
 */
function readRowSubtitle(screen: { findAllByTestId: (testID: string) => Array<{ props?: Record<string, unknown> }> }, testID: string) {
    return screen.findAllByTestId(testID)
        .map((node) => node.props?.subtitle)
        .find((value) => typeof value === 'string') ?? null;
}

function readRowTitleAccessory(screen: { findAllByTestId: (testID: string) => Array<{ props?: Record<string, unknown> }> }, testID: string) {
    return screen.findAllByTestId(testID).map((node) => node.props?.titleAccessory).find(Boolean) ?? null;
}

async function renderModal(overrides?: Partial<React.ComponentProps<typeof SessionForkStrategyModal>>) {
    const onClose = vi.fn();
    const onConfigureNewSession = vi.fn();
    const navigate = vi.fn();
    const screen = await renderScreen(
        <SessionForkStrategyModal
            onClose={onClose}
            request={{ ...REQUEST, serverId }}
            availability={{ native: true, replay: true, configure: true, nativeUnavailableReason: null }}
            navigate={navigate}
            navigation={{ push: routerPushMock }}
            onConfigureNewSession={onConfigureNewSession}
            {...overrides}
        />,
    );
    const availability = overrides?.availability ?? { native: true, replay: true, configure: true };
    const readyRoute = availability.native ? 'native' : availability.replay ? 'replay'
        : availability.configure && overrides?.onConfigureNewSession !== null ? 'configure' : null;
    if (readyRoute) await vi.waitFor(() => expect(screen.findByTestId(`session-fork-strategy-${readyRoute}`)?.props.disabled).not.toBe(true));
    return { screen, onClose, onConfigureNewSession, navigate };
}

beforeEach(async () => {
    webLocks = installWebLockManagerMock();
    storage.setState(originalState, true);
    await homes.reset();
    serverId = await homes.addHome({ name: 'Fork Home', serverUrl: 'https://fork-modal.test', accountId: 'alice' });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://fork-modal.test', accountId: 'alice', request: createSessionReadBatchFetchBoundary(homes.request) });
    storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
    await storage.getState().activateSettingsScope({ serverId, accountId: 'alice' });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    storage.getState().applySettingsLocal({ sessionReplayEnabled: true });
    const machine = createHydratedPlainMachineFixture({ id: 'machine_1', accountId: 'alice' });
    storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
    homes.answer(serverId, '/v1/machines/machine_1', { body: { machine: createPlainMachineRowFixture({ id: machine.id, accountId: 'alice', machine }) } });
    installSessionActionFixture({ homes, storage, serverId, session: { id: 'parent_1' } });
    outgoing.length = 0;
    hydrateChild = true;
    forkRefusalAcknowledgement = undefined;
    forkSessionMock.mockReset();
    announceAccessibilityMessageMock.mockReset();
    routerPushMock.mockReset();
});

afterEach(async () => {
    await standardCleanup();
    resetSessionDraftRepositoryForTests();
    await connection?.dispose();
    connection = undefined;
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
    await homes.reset();
    storage.setState(originalState, true);
    webLocks?.restore();
    webLocks = undefined;
    vi.restoreAllMocks();
});

describe('SessionForkStrategyModal', () => {
    it('submits the first prompt through the real Fork Action without exposing history routes', async () => {
        storage.getState().applySettingsLocal({ sessionReplayEnabled: false });
        forkSessionMock.mockResolvedValue({ ok: true, childSessionId: 'child_1' });
        const forkPoint = { type: 'seq', upToSeqInclusive: 1 } as const;
        const { screen, navigate } = await renderModal({
            request: { ...REQUEST, serverId, forkPoint },
            availability: { native: false, replay: false, configure: false, nativeUnavailableReason: null, firstPrompt: true },
            onConfigureNewSession: null,
        });

        expect(screen.findByTestId('session-fork-strategy-native')).toBeNull();
        expect(screen.findByTestId('session-fork-strategy-replay-settings')).toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-first-prompt')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('session-fork-strategy-first-prompt');

        await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('child_1', { serverId }));
        expect(forkSessionMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ forkPoint, strategy: 'first_prompt' }));
    });

    it('opens the actual Replay child with the scoped draft in its composer before navigation', async () => {
        const { getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        const { requireComposerDraftDocument } = await import('@/dev/testkit');
        const account = await resolveServerCredentialAccountScope(serverId);
        if (account.kind !== 'bound') throw new Error('Expected the mounted Home Account');
        const lifetime = captureServerCredentialAccountScopeLifetime(account);
        await prepareSessionDraftPersistenceStorage();
        const text = 'Keep this draft for my next Session';
        let draftAtNavigation: string | undefined;
        const navigate = vi.fn(() => {
            const draft = getSessionDraftSnapshot(lifetime.scope, { kind: 'session', sessionId: 'child_1' });
            if (draft) draftAtNavigation = requireComposerDraftDocument(draft.document).composer.text.value;
        });
        forkSessionMock.mockResolvedValue({ ok: true, childSessionId: 'child_1' });
        const { screen } = await renderModal({
            request: { ...REQUEST, serverId, forkPoint: { type: 'latest' }, restoredDraftText: text, restoredDraftAccountLifetime: lifetime },
            availability: { native: false, replay: true, configure: false, nativeUnavailableReason: null },
            onConfigureNewSession: null,
            navigate,
        });
        await screen.pressByTestIdAsync('session-fork-strategy-replay');
        await vi.waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith('child_1', { serverId }));
        expect(draftAtNavigation).toBe(text);
        expect(outgoing).toHaveLength(1);
        expect(forkSessionMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ strategy: 'replay' }));
    });

    it('recommends Replay for a message imported from an agent that supports native fork', async () => {
        const input = {
            session: { metadata: { path: '/repo', host: 'tester.local', flavor: 'opencode', opencodeBackendMode: 'server' } },
            forkPoint: REQUEST.forkPoint,
            sourceMessageLocalId: makeExternalSessionHistoricalImportLocalId({
                agentId: 'opencode', remoteSessionId: 'source', directItemId: 'historical-entry',
            }),
            replayEnabled: true,
            agentSwitchingEnabled: false,
        };
        forkSessionMock.mockResolvedValue({ ok: true, childSessionId: 'child_1' });
        const { screen } = await renderModal({
            availability: resolveSessionForkStrategyAvailability(input),
            onConfigureNewSession: null,
        });

        expect(screen.findByTestId('session-fork-strategy-native')).toBeNull();
        expect(screen.findByTestId('session-fork-strategy-replay')?.props.accessibilityLabel)
            .toContain('session.forking.strategy.recommended');
        await screen.pressByTestIdAsync('session-fork-strategy-replay');
        await vi.waitFor(() => expect(forkSessionMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            forkPoint: REQUEST.forkPoint,
            strategy: 'replay',
        })));
    });

    it('offers every available route before any fork effect', async () => {
        const { screen } = await renderModal();
        expect(screen.findByTestId('session-fork-strategy-native')).toBeTruthy();
        expect(screen.findByTestId('session-fork-strategy-replay')).toBeTruthy();
        expect(screen.findByTestId('session-fork-strategy-configure')).toBeTruthy();
        expect(screen.findByTestId('session-fork-strategy-status')).toBeNull();
        expect(forkSessionMock).not.toHaveBeenCalled();
    });

    it.each([
        { confirmed: true, description: 'asks the present user before forking and forks only after they confirm' },
        { confirmed: false, description: 'returns quietly to the choices when the present user declines' },
    ])('$description', async ({ confirmed }) => {
        await homes.requireUiApproval(serverId, 'session.fork');
        const { Modal } = await import('@/modal');
        // The executor presents its prepared review through the modal host.
        const show = vi.spyOn(Modal, 'show').mockReturnValue('fork-review');
        forkSessionMock.mockResolvedValue({ ok: true, childSessionId: 'child_1' });
        const { screen, onClose, navigate } = await renderModal();
        await screen.pressByTestIdAsync('session-fork-strategy-replay');
        await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
        const [review] = show.mock.calls[0]!;
        expect(review).toMatchObject({
            chrome: { testID: 'actions.confirmation-review.modal' },
            props: { actionId: 'session.fork', actionArgs: { sessionId: REQUEST.parentSessionId, strategy: 'replay' }, serverId },
        });
        expect(outgoing).toEqual([]);
        expect(forkSessionMock).not.toHaveBeenCalled();
        const answer: unknown = review.props?.onAnswer;
        if (typeof answer !== 'function') throw new Error('The review host did not receive a decision callback');
        await act(async () => { answer(confirmed); });

        if (confirmed) {
            await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
            expect(forkSessionMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ strategy: 'replay' }));
        } else {
            await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-replay')?.props.disabled).toBe(false));
            expect(screen.findByTestId('session-fork-strategy-failure')).toBeNull();
            expect(screen.findByTestId('session-fork-strategy-check')).toBeNull();
            expect(forkSessionMock).not.toHaveBeenCalled();
            expect(navigate).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
        }
        expect(show).toHaveBeenCalledTimes(1);
        expect(homes.artifacts(serverId).list()).toEqual([]);
    });

    it('keeps a long source quotation bounded so the strategy choices stay above the fold', async () => {
        const { screen } = await renderModal({ sourcePreview: 'q'.repeat(400) });
        const quote = screen.findByTestId('session-fork-strategy-source-preview');
        expect(quote).toBeTruthy();
        // Unbounded, a 200%-dynamic-type reader gets a wall of their own quoted
        // text before any choice is reachable.
        expect(quote?.props.numberOfLines).toBe(2);
        expect(String(quote?.props.children ?? '').length).toBeLessThanOrEqual(120);
    });

    it('disables the native route with its reason instead of omitting the card', async () => {
        const { screen } = await renderModal({
            availability: {
                native: false,
                replay: true,
                configure: true,
                nativeUnavailableReason: 'agent_unsupported',
            },
        });
        const native = screen.findByTestId('session-fork-strategy-native');
        // Omitting the card taught the reader nothing about why the route they
        // came for is missing, and the same omission logic deleted the entry
        // points themselves.
        expect(native).toBeTruthy();
        expect(native?.props.disabled).toBe(true);
        expect(readRowSubtitle(screen, 'session-fork-strategy-native'))
            .toBe('session.forking.strategy.unavailable.nativeAgent');
        expect(screen.findByTestId('session-fork-strategy-replay')?.props.disabled).toBeFalsy();
        expect(screen.findByTestId('session-fork-strategy-replay-settings')).toBeNull();
    });

    it('names the exact reason a Codex message cutoff cannot fork natively', async () => {
        const { screen } = await renderModal({
            availability: {
                native: false,
                replay: true,
                configure: true,
                nativeUnavailableReason: 'agent_conversation_only',
            },
        });
        expect(readRowSubtitle(screen, 'session-fork-strategy-native'))
            .toBe('session.forking.strategy.unavailable.nativeFromMessage');
    });

    it.each([true, false])('says a refused point on the Native row and leaves the other route to take (replay %s)', async (replay) => {
        forkSessionMock.mockResolvedValue({ ok: false, errorCode: 'agent_session_fork_unavailable', effectAttempted: false,
            errorMessage: 'Native point fork requires one exact persisted provider checkpoint' });
        const { screen } = await renderModal({ availability: { native: true, replay, configure: true, nativeUnavailableReason: null } });
        await screen.pressByTestIdAsync('session-fork-strategy-native');

        await vi.waitFor(() => expect(readRowSubtitle(screen, 'session-fork-strategy-native')).toBe(replay
            ? 'session.forking.strategy.unavailable.nativePoint' : 'session.forking.strategy.unavailable.nativePointWithoutReplay'));
        expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).toBe(true);
        expect(readRowTitleAccessory(screen, 'session-fork-strategy-native')).toBeFalsy();
        expect(Boolean(readRowTitleAccessory(screen, 'session-fork-strategy-replay'))).toBe(replay);
        // The row says it, so no second notice does; the technical sentence stays one press away.
        expect(screen.findByTestId('session-fork-strategy-failure')).toBeNull();
        expect(screen.findByTestId('session-fork-strategy-failure-details')).toBeTruthy();

        if (!replay) return;
        forkSessionMock.mockResolvedValue({ ok: false, errorCode: 'SPAWN_FAILED', errorMessage: 'boom' });
        await screen.pressByTestIdAsync('session-fork-strategy-replay');
        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-failure')).toBeTruthy());
        expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).toBe(true);
    });

    it('says with the line Move has that the Agent goes on from a recap on that computer', async () => {
        const { screen } = await renderModal({ machineName: 'Ben’s Mac',
            availability: { native: false, replay: true, configure: true, nativeUnavailableReason: 'goes_on_from_recap' } });
        expect(readRowSubtitle(screen, 'session-fork-strategy-native')).toMatch(/^sessionHandoff\.goesOnFromRecap/u);
        expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).toBe(true);
        expect(screen.findByTestId('session-fork-strategy-replay')?.props.disabled).toBeFalsy();
    });

    it('keeps both same-engine cards, greyed with reasons, for a Claude Session with Replay off', async () => {
        // The plan's live-matrix case that had never been run: native fork
        // unsupported AND `sessionReplayEnabled` off. Every entry point used to
        // delete itself, so this modal could not be reached at all.
        const { screen } = await renderModal({
            availability: {
                native: false,
                replay: false,
                configure: true,
                nativeUnavailableReason: 'agent_unsupported',
            },
        });

        expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).toBe(true);
        expect(screen.findByTestId('session-fork-strategy-replay')?.props.disabled).toBe(true);
        expect(readRowSubtitle(screen, 'session-fork-strategy-replay'))
            .toBe('session.forking.strategy.unavailable.replayOff');
        // Configure is the one route left, and it must still be takeable.
        expect(screen.findByTestId('session-fork-strategy-configure')?.props.disabled).toBeFalsy();
        expect(forkSessionMock).not.toHaveBeenCalled();
    });

    it('sends the reader to the setting that is the only thing closing Replay', async () => {
        const { screen, onClose } = await renderModal({
            availability: {
                native: true,
                replay: false,
                configure: false,
                nativeUnavailableReason: null,
            },
        });
        const settings = screen.findByTestId('session-fork-strategy-replay-settings');
        expect(settings).toBeTruthy();

        await act(async () => { settings?.props.onPress(); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(routerPushMock).toHaveBeenCalledWith('/(app)/settings/session/resume');
    });

    it('shows progress on the chosen route and disables the others, without a fabricated percentage', async () => {
        let release: ((value: unknown) => void) | null = null;
        forkSessionMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
        const { screen, onClose } = await renderModal();

        await act(async () => {
            screen.findByTestId('session-fork-strategy-native')?.props.onPress();
            await Promise.resolve();
        });

        expect(screen.findByTestId('session-fork-strategy-native')?.props.accessibilityState?.busy)
            .toBe(true);
        expect(screen.findByTestId('session-fork-strategy-replay')?.props.disabled).toBe(true);
        expect(screen.findByTestId('session-fork-strategy-configure')?.props.disabled).toBe(true);
        expect(screen.findByTestId('session-fork-strategy-status')).toBeTruthy();
        // Indeterminate only: the client cannot know a percentage, so no node
        // may publish a determinate progress value.
        expect(screen.tree.root.findAll(
            (node) => node.props?.accessibilityValue?.now !== undefined,
        )).toHaveLength(0);

        await act(async () => {
            release?.({ ok: true, childSessionId: 'child_1' });
            await Promise.resolve();
        });
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('announces progress and outcome through the canonical announcement owner on every platform', async () => {
        let release: ((value: unknown) => void) | null = null;
        forkSessionMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
        const { screen } = await renderModal();

        await act(async () => {
            screen.findByTestId('session-fork-strategy-native')?.props.onPress();
            await Promise.resolve();
        });
        // A visible-node live region is Android/web only, so the state a blind
        // user most needs — an in-flight effect, then an unconfirmed outcome —
        // would be silent on iOS without the canonical announcer.
        expect(announceAccessibilityMessageMock).toHaveBeenCalledWith(
            'session.forking.strategy.progress.creatingNative',
        );

        await act(async () => {
            release?.({ ok: false, errorCode: 'SESSION_WEBHOOK_TIMEOUT', errorMessage: 'timed out' });
            await Promise.resolve();
        });
        await vi.waitFor(() => expect(announceAccessibilityMessageMock).toHaveBeenCalledWith(
            expect.stringContaining('session.forking.strategy.unknown'),
        ));
    });

    it('announces a definite failure so it is not a sighted-only signal', async () => {
        forkSessionMock.mockResolvedValue({ ok: false, errorCode: 'SPAWN_FAILED', errorMessage: 'boom' });
        const { screen } = await renderModal();
        await act(async () => {
            await screen.findByTestId('session-fork-strategy-native')?.props.onPress();
        });
        await vi.waitFor(() => expect(announceAccessibilityMessageMock).toHaveBeenCalledWith('boom'));
    });

    it('explains how to reconnect when forking on a computer that went offline', async () => {
        const { screen } = await renderModal();
        forkRefusalAcknowledgement = {
            ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'Forbidden', effectAttempted: false,
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 },
            machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
        };
        await act(async () => {
            await screen.findByTestId('session-fork-strategy-native')?.props.onPress();
        });
        await vi.waitFor(() => expect(announceAccessibilityMessageMock).toHaveBeenCalledWith(
            'newSession.machineOfflineInlineTitle\nnewSession.machineOfflineInlineBody',
        ));
        expect(forkSessionMock).toHaveBeenCalledTimes(1);
    });

    it('ignores a duplicate press on the route already in flight', async () => {
        let release: ((value: unknown) => void) | undefined;
        forkSessionMock.mockReturnValue(new Promise(resolve => { release = resolve; }));
        const { screen } = await renderModal();
        await act(async () => {
            screen.findByTestId('session-fork-strategy-replay')?.props.onPress();
            await Promise.resolve();
        });
        await act(async () => {
            screen.findByTestId('session-fork-strategy-replay')?.props.onPress();
            await Promise.resolve();
        });
        await vi.waitFor(() => expect(forkSessionMock).toHaveBeenCalledTimes(1));
        release?.({ ok: false, errorCode: 'SPAWN_FAILED', errorMessage: 'failed' });
        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-failure')).toBeTruthy());
    });

    it('closes itself once the child has been navigated to', async () => {
        forkSessionMock.mockResolvedValue({ ok: true, childSessionId: 'child_1' });
        const { screen, onClose } = await renderModal();
        await act(async () => {
            await screen.findByTestId('session-fork-strategy-replay')?.props.onPress();
        });
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('renders a definite failure inline and lets the user choose again', async () => {
        forkSessionMock.mockResolvedValue({ ok: false, errorCode: 'SPAWN_FAILED', errorMessage: 'boom' });
        const { screen } = await renderModal();
        await act(async () => {
            await screen.findByTestId('session-fork-strategy-native')?.props.onPress();
        });

        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-failure')).toBeTruthy());
        expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).toBeFalsy();
        expect(screen.findByTestId('session-fork-strategy-replay')?.props.disabled).toBeFalsy();
        expect(screen.findByTestId('session-fork-strategy-check')).toBeNull();
    });

    it('offers a check instead of a retry when the outcome is unknown', async () => {
        forkSessionMock.mockResolvedValue({
            ok: false, errorCode: 'SESSION_WEBHOOK_TIMEOUT', errorMessage: 'timed out',
        });
        const { screen } = await renderModal();
        await act(async () => {
            await screen.findByTestId('session-fork-strategy-replay')?.props.onPress();
        });

        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-check')).toBeTruthy());
        expect(screen.findByTestId('session-fork-strategy-status')).toBeTruthy();
        // Both same-engine routes stay inert: resubmitting could duplicate the fork.
        expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).toBe(true);
        expect(screen.findByTestId('session-fork-strategy-replay')?.props.disabled).toBe(true);

        await act(async () => {
            await screen.findByTestId('session-fork-strategy-check')?.props.onPress();
        });
        expect(forkSessionMock).toHaveBeenCalledTimes(1);
    });

    it('leaves for New Session and closes without starting a second progress surface', async () => {
        const { screen, onClose, onConfigureNewSession } = await renderModal();
        await act(async () => {
            screen.findByTestId('session-fork-strategy-configure')?.props.onPress();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onConfigureNewSession).toHaveBeenCalledTimes(1);
        expect(forkSessionMock).not.toHaveBeenCalled();
    });

    it('offers the same-engine routes with no Configure item when continuation is not offered', async () => {
        // The closed `sessions.agentSwitching` state narrows this modal instead
        // of emptying it: the fork routes that predate the feature stay, so the
        // reader who opened it still has something to choose.
        const { screen } = await renderModal({ onConfigureNewSession: null });
        expect(screen.findByTestId('session-fork-strategy-configure')).toBeNull();
        expect(screen.findByTestId('session-fork-strategy-native')).toBeTruthy();
        expect(screen.findByTestId('session-fork-strategy-replay')).toBeTruthy();
    });

    it('keeps the created child openable when hydration has not caught up', async () => {
        forkSessionMock.mockResolvedValue({ ok: true, childSessionId: 'child_1' });
        hydrateChild = false;
        homes.answer(serverId, '/v2/sessions/child_1?accessProjectionVersion=1', { status: 404, body: { error: 'not_found' } });
        const { screen, onClose } = await renderModal();
        await act(async () => {
            await screen.findByTestId('session-fork-strategy-native')?.props.onPress();
        });

        expect(onClose).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-open')).toBeTruthy());
        const openButton = screen.findByTestId('session-fork-strategy-open');
        expect(openButton).toBeTruthy();

        installChild('child_1');
        await act(async () => { await openButton?.props.onPress(); });
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });
    async function installCommandMachineFixture() {
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { MINIMUM_CLI_SESSION_FORK_REQUEST_ID_VERSION } = await import('@/utils/system/versionUtils');
        const machine = createHydratedPlainMachineFixture({ id: 'machine_1', accountId: 'alice',
            machine: { daemonState: { cliVersion: MINIMUM_CLI_SESSION_FORK_REQUEST_ID_VERSION } } });
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
        homes.answer(serverId, '/v1/machines/machine_1', { body: {
            machine: createPlainMachineRowFixture({ id: machine.id, accountId: 'alice', machine }),
        } });
    }

    it('publishes only enabled presentation and reconciliation commands, never a fork', async () => {
        await installCommandMachineFixture();
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        const close = vi.fn();
        const configure = vi.fn();
        const navigate = vi.fn();
        const screen = await renderMountedCurrentUiContext(<><Observe /><SessionForkStrategyModal
            request={{ ...REQUEST, serverId }} availability={{ native: true, replay: false, configure: true, nativeUnavailableReason: null }}
            navigate={navigate} navigation={{ push: routerPushMock }} onClose={close} setChrome={vi.fn()} onConfigureNewSession={configure} /></>);
        const current = reader!;
        const titles = () => current.readCurrentUiContext()!.commands.map(command => command.title);
        await vi.waitFor(() => expect(titles()).toEqual([
            'session.forking.strategy.configure.title', 'session.forking.strategy.unavailable.replaySettingsAction',
        ]));
        const address = current.readCurrentUiContext()!.commands[0]!.id;
        const command = current.resolveCurrentUiCommand(address)!;
        const commandLocalCommand = command.command;
        if (commandLocalCommand.kind !== 'hostLocal') throw new Error('Expected local command');
        await act(async () => { await commandLocalCommand.invoke({ signal: command.retirementSignal, context: { surface: 'agent' } }); });
        expect(configure).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledOnce();
        expect(forkSessionMock).not.toHaveBeenCalled();
        const settings = current.resolveCurrentUiCommand(current.readCurrentUiContext()!.commands[1]!.id)!;
        const settingsLocalCommand = settings.command;
        if (settingsLocalCommand.kind !== 'hostLocal') throw new Error('Expected local settings command');
        await act(async () => { await settingsLocalCommand.invoke({ signal: settings.retirementSignal, context: { surface: 'agent' } }); });
        expect(routerPushMock).toHaveBeenCalledWith('/(app)/settings/session/resume');
        forkSessionMock.mockResolvedValue({ ok: false, errorCode: 'SESSION_WEBHOOK_TIMEOUT', errorMessage: 'timed out' });
        await screen.pressByTestIdAsync('session-fork-strategy-native');
        await vi.waitFor(() => expect(titles()).toEqual(['session.forking.strategy.unknown.checkAction']));
        const { SessionForkRpcParamsSchema } = await import('@happier-dev/protocol/sessions/fork');
        const submitted = SessionForkRpcParamsSchema.parse(forkSessionMock.mock.calls[0]![0]);
        expect(submitted.requestId).toBeTruthy();
        for (const [id, requestId] of [['other_child', 'another-request'], ['reconciled_child', submitted.requestId]] as const) {
            installSessionActionFixture({ homes, storage, serverId, session: { id,
                metadata: { path: '/repo', host: 'tester.local', machineId: 'machine_1', flavor: 'codex',
                    forkV1: { v: 1, parentSessionId: 'parent_1', parentCutoffSeqInclusive: 12, createdAtMs: 1,
                        strategy: 'provider_native', requestId } } } });
        }
        const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createCompactSessionListRowFixture } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        homes.answer(serverId, '/v2/sessions', { body: {
            sessions: Object.values(storage.getState().sessions).map(session =>
                createCompactSessionListRowFixture(createPlainSessionByIdResponseFixture(session).session)),
            nextCursor: null, hasNext: false,
        } });
        const check = current.resolveCurrentUiCommand(current.readCurrentUiContext()!.commands[0]!.id)!;
        const checkLocalCommand = check.command;
        if (checkLocalCommand.kind !== 'hostLocal') throw new Error('Expected local check');
        await act(async () => { await checkLocalCommand.invoke({ signal: check.retirementSignal, context: { surface: 'agent' } }); });
        await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('reconciled_child', { serverId }));
        expect(forkSessionMock).toHaveBeenCalledOnce();
        await screen.update(<Observe />);
        expect(titles()).toEqual([]);
        expect(current.resolveCurrentUiCommand(address)).toBeNull();
    });
    it('opens the same failure details from the mounted command and the press', async () => {
        await installCommandMachineFixture();
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { WebAlertModal } = await import('@/modal/components/WebAlertModal');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        forkSessionMock.mockResolvedValue({ ok: false, errorCode: 'SPAWN_FAILED', errorMessage: 'boom' });
        const screen = await renderMountedCurrentUiContext(<><Observe /><SessionForkStrategyModal
            request={{ ...REQUEST, serverId }} availability={{ native: true, replay: true, configure: true, nativeUnavailableReason: null }}
            navigate={vi.fn()} navigation={{ push: routerPushMock }} onClose={vi.fn()} onConfigureNewSession={vi.fn()} /></>,
        { withModalProvider: true });
        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).not.toBe(true));
        await screen.pressByTestIdAsync('session-fork-strategy-native');
        const current = reader!;
        await vi.waitFor(() => expect(current.readCurrentUiContext()!.commands.map(command => command.title).sort())
            .toEqual(['approvals.technicalDetails', 'session.forking.strategy.configure.title']));
        const address = current.readCurrentUiContext()!.commands.find(command => command.title === 'approvals.technicalDetails')!.id;
        const resolved = current.resolveCurrentUiCommand(address)!;
        const resolvedLocalCommand = resolved.command;
        if (resolvedLocalCommand.kind !== 'hostLocal') throw new Error('Expected local command');
        await act(async () => { await resolvedLocalCommand.invoke({ signal: resolved.retirementSignal, context: { surface: 'agent' } }); });
        const alert = screen.findAllByType(WebAlertModal).find(node => node.props.visible)!;
        expect(alert.props.config.title).toBe('approvals.technicalDetails');
        const message = alert.props.config.message;
        expect(message).toContain('SPAWN_FAILED');
        await act(async () => { alert.props.onClose(); });
        await screen.pressByTestIdAsync('session-fork-strategy-failure-details');
        expect(screen.findAllByType(WebAlertModal).find(node => node.props.visible)!.props.config.message).toBe(message);
        expect(forkSessionMock).toHaveBeenCalledOnce();
    });

    it('publishes commands through the real modal opener and retires them on close', async () => {
        await installCommandMachineFixture();
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { useCurrentUiContextCommandBridge } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { openSessionForkStrategyModal } = await import('./openSessionForkStrategyModal');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        let open: (() => void) | undefined;
        function Opener() {
            reader = useOptionalCurrentUiContextReader();
            const commandBridge = useCurrentUiContextCommandBridge();
            open = () => { openSessionForkStrategyModal({ commandBridge, request: { ...REQUEST, serverId },
                availability: { native: true, replay: true, configure: true, nativeUnavailableReason: null },
                navigate: vi.fn(), navigation: { push: routerPushMock }, machineName: 'Fork machine', configureNewSession: vi.fn() }); };
            return null;
        }
        await renderMountedCurrentUiContext(<Opener />, { withModalProvider: true });
        await act(async () => { open!(); });
        const current = reader!;
        await vi.waitFor(() => expect(current.readCurrentUiContext()!.commands.map(command => command.title).sort())
            .toEqual(['common.close', 'session.forking.strategy.configure.title']));
        const address = current.readCurrentUiContext()!.commands.find(command => command.title === 'common.close')!.id;
        const resolved = current.resolveCurrentUiCommand(address)!;
        const resolvedLocalCommand = resolved.command;
        if (resolvedLocalCommand.kind !== 'hostLocal') throw new Error('Expected local command');
        await act(async () => { await resolvedLocalCommand.invoke({ signal: resolved.retirementSignal, context: { surface: 'agent' } }); });
        expect(current.resolveCurrentUiCommand(address)).toBeNull();
        expect(forkSessionMock).not.toHaveBeenCalled();
    });

    it('publishes only retry-open after the child was created and never repeats the fork', async () => {
        await installCommandMachineFixture();
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        forkSessionMock.mockResolvedValue({ ok: true, childSessionId: 'child_1' });
        hydrateChild = false;
        homes.answer(serverId, '/v2/sessions/child_1?accessProjectionVersion=1', { status: 404, body: { error: 'not_found' } });
        const navigate = vi.fn();
        const screen = await renderMountedCurrentUiContext(<><Observe /><SessionForkStrategyModal
            request={{ ...REQUEST, serverId }} availability={{ native: true, replay: true, configure: false, nativeUnavailableReason: null }}
            navigate={navigate} navigation={{ push: routerPushMock }} onClose={vi.fn()} onConfigureNewSession={null} /></>);
        await vi.waitFor(() => expect(screen.findByTestId('session-fork-strategy-native')?.props.disabled).not.toBe(true));
        await screen.pressByTestIdAsync('session-fork-strategy-native');
        const current = reader!;
        await vi.waitFor(() => expect(current.readCurrentUiContext()!.commands.map(command => command.title))
            .toEqual(['session.forking.strategy.progress.openAction']));
        const address = current.readCurrentUiContext()!.commands[0]!.id;
        installChild('child_1');
        const command = current.resolveCurrentUiCommand(address)!;
        const commandLocalCommand = command.command;
        if (commandLocalCommand.kind !== 'hostLocal') throw new Error('Expected local command');
        await act(async () => { await commandLocalCommand.invoke({ signal: command.retirementSignal, context: { surface: 'agent' } }); });
        await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('child_1', { serverId }));
        expect(forkSessionMock).toHaveBeenCalledOnce();
        expect(current.readCurrentUiContext()!.commands).toEqual([]);
        expect(current.resolveCurrentUiCommand(address)).toBeNull();
    });


});
