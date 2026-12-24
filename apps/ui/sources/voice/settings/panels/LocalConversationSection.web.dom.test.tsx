/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForTestEvent } from '@/dev/testkit';
import { createProviderModelProjectionFixture, createProviderModelProjectionGroupFixture, createProviderSettingsAccountHarness,
    createProviderSettingsHarness, installProviderSettingsRpcBoundary, installBundledProviderDeclarationsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { t } from '@/text';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowMutationV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import {
    tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const transport = vi.hoisted(() => ({ projection: null as unknown, projectionReads: [] as unknown[] }));
const daemon = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(daemon);
// Only Socket delivery is replaced; routing, Action admission and receipt arbitration stay real.
beforeEach(() => {
    installBundledProviderDeclarationsRpcBoundary(daemon);
    daemon.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async request => {
        transport.projectionReads.push(request.payload);
        return transport.projection;
    });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
// The mounted editor is focused; navigation delivery is a platform boundary.
vi.mock('expo-router/build/react-navigation/native/index', async () => ({
    ...await vi.importActual<Record<string, unknown>>('expo-router/build/react-navigation/native/index'),
    useIsFocused: () => true,
}));
vi.mock('react-native', async () => {
    const actual: Record<string, unknown> = await vi.importActual('react-native-web');
    return { ...actual, Platform: { ...(actual.Platform as object), OS: 'web',
        select: (values: Record<string, unknown>) => values.web ?? values.default ?? values.native } };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }));
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsRealModule } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsRealModule();
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren) => React.createElement('div', null, props.children),
}));
// The native crypto SDK is unavailable in JSDOM; Protocol codecs stay real.
vi.mock('@more-tech/react-native-libsodium', () => import('libsodium-wrappers'));
vi.mock('@/platform/cryptoRandom', () => import('@/platform/cryptoRandom.node'));
vi.mock('@/platform/digest', () => import('@/platform/digest.node'));
vi.mock('@/platform/hmacSha512', () => import('@/platform/hmacSha512.node'));
vi.mock('@/platform/randomUUID', () => import('@/platform/randomUUID.node'));

const account = createProviderSettingsAccountHarness();
let mounted: { root: Root; container: HTMLElement } | null = null;
let locks: ReturnType<typeof installWebLockManagerMock> | undefined;
afterEach(async () => {
    if (mounted) {
        await act(async () => mounted?.root.unmount());
        mounted.container.remove();
        mounted = null;
    }
    await account.reset();
    locks?.restore();
    locks = undefined;
    transport.projectionReads.length = 0;
    daemon.reset();
});

function press(node: HTMLElement) {
    const event = { bubbles: true, cancelable: true, button: 0, clientX: 4, clientY: 4 };
    node.dispatchEvent(new MouseEvent('mousedown', { ...event, buttons: 1 }));
    node.dispatchEvent(new MouseEvent('mouseup', { ...event, buttons: 0 }));
    node.dispatchEvent(new MouseEvent('click', { ...event, buttons: 0 }));
}

/** The real gesture: Think, then the Voice agent's engine field, then the imported Chat's Agent. */
async function chooseOpenCodeThroughEngine(container: HTMLElement) {
    const think = container.querySelector<HTMLElement>('[data-testid="settings.voice.local.stage:think"]');
    if (!think) throw new Error('missing the Think stage of Your own stack');
    await act(async () => press(think));
    const engine = '[data-testid="settings.voice.local.engine-agentTarget"]';
    await waitForTestEvent(subscribeDom, () => container.querySelector(engine), node => node !== null);
    await act(async () => press(container.querySelector<HTMLElement>(engine)!));
    // Focusing an Agent in the engine popover's strip chooses it, keeping the popover open for its model.
    const option = '[data-testid="agent-input-chip-picker.top-selector-option:agent:happier.agent.opencode/opencode"]';
    await waitForTestEvent(subscribeDom, () => document.querySelector(option), node => node !== null);
    await act(async () => press(document.querySelector<HTMLElement>(option)!));
}

function subscribeDom(notify: () => void) {
    const observer = new MutationObserver(notify);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    return () => observer.disconnect();
}

function subscribeHomeOrDom(notify: () => void) {
    const stopHome = account.home.subscribe(notify);
    const stopDom = subscribeDom(notify);
    return () => { stopHome(); stopDom(); };
}

function findWriteFailure() {
    return document.querySelector<HTMLElement>('[data-testid="web-modal-button-0"]');
}

describe('imported Voice Chat Agent selection through the real settings gesture', () => {
    it.each([{ authorized: false, surface: 'ui' }, { authorized: true, surface: 'ui' },
        { authorized: false, surface: 'action' }, { authorized: true, surface: 'action' },
        { authorized: true, surface: 'action_conditional' }] as const)(
      'uses both model admissions before persisting a selection ($surface, authorized: $authorized)', async ({ authorized, surface }) => {
        locks = installWebLockManagerMock();
        const [{ voiceSettingsDefaults, readLocalConversationVoiceSettings, writeLocalConversationVoiceSettings },
            { normalizeVoiceSettingsServerDelta }, { storage }] = await Promise.all([
            import('@/sync/domains/settings/voiceSettings'),
            import('@/sync/domains/settings/voiceSettingsPersistence'),
            import('@/sync/domains/state/storage'),
        ]);
        const connectionId = ProviderConnectionIdSchema.parse('voice-openai-compatible-chat');
        const agentTargetKey = 'agent:happier.agent.opencode/opencode';
        const local = readLocalConversationVoiceSettings(voiceSettingsDefaults);
        const voice = writeLocalConversationVoiceSettings({ ...voiceSettingsDefaults, providerId: 'local_conversation',
            executionMachine: { mode: 'fixed', machineId: 'machine-a' } }, {
            ...local, conversationMode: 'agent', agent: { ...local.agent,
                providerChat: { status: 'needs_selection', providerConnectionId: connectionId,
                    chatModelId: 'legacy-chat', commitModelId: 'legacy-commit' },
            },
        });
        transport.projection = createProviderModelProjectionFixture({ agentTargetKey,
            groups: [createProviderModelProjectionGroupFixture({ connectionId,
                authorization: authorized ? { authorized: true } : { authorized: false,
                    error: { v: 1, code: 'provider_connection_disabled', retryable: false, action: 'enable_connection' } },
                rows: ['legacy-chat', 'legacy-commit'].map(modelId => ({
                    ref: { agentTargetKey, providerConnectionId: connectionId, modelId },
                    descriptor: { id: modelId, name: modelId },
                    sources: { manual: true, static: false, probe: false }, confidence: 'manual',
                    compatibility: { result: { status: 'experimental', selectedProtocol: 'openai-chat',
                        reasons: ['compatibility_evidence_missing'], confirmationScope: { kind: 'model', modelId } },
                        compatibilityFingerprint: 'compatibility:v1:legacy-chat', confirmed: true },
                    endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
                })),
            })],
        });
        const scope = await account.restore({ settings: { ...normalizeVoiceSettingsServerDelta({ voice }),
                experiments: true, featureToggles: { 'voice.agent': true, 'execution.runs': true } },
            machines: [createMachineFixture({ id: 'machine-a', activeAt: Date.now() })],
            features: createRootLayoutFeaturesResponse({ features: {
                providers: { enabled: true }, voice: { enabled: true },
            } }),
        });
        // Scoped RPC verifies the current Machine's Home row before dispatching.
        const machine = createPlainMachineRowFixture({ id: 'machine-a', accountId: scope.accountId });
        account.home.answer(scope.serverId, '/v1/machines/machine-a', { body: { machine } });
        account.home.answer(scope.serverId, '/v1/machines/machine-a/access', { body: {
            machineId: machine.id, custodian: machine.access!.custodian, access: machine.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        let settingsVersion = 1;
        account.home.answer(scope.serverId, 'POST /v2/account/settings', { select: input => {
            const request = AccountSettingsV2UpdateRequestSchema.parse(input);
            if (request.expectedVersion !== settingsVersion) return { status: 409, body: {
                success: false, error: 'version-mismatch', currentVersion: settingsVersion,
                currentContent: { t: 'plain', v: normalizeVoiceSettingsServerDelta({ voice }) },
            } };
            settingsVersion += 1;
            account.home.answer(scope.serverId, '/v2/account/settings', { body: {
                version: settingsVersion, content: request.content,
            } });
            return { body: { success: true, version: settingsVersion } };
        } });
        const { refreshProviderCatalog } = await import('@/sync/engine/settings/providerCatalogEngine');
        await refreshProviderCatalog(scope);
        if (surface === 'action' || surface === 'action_conditional') {
            const result = await createDefaultActionExecutor().execute('settings.set', {
                anchor: 'voiceConversations.agent', value: agentTargetKey,
                ...(surface === 'action_conditional' ? { expectedSettingsVersion: 1 } : {}),
            }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
                presentUserConfirmation: { actionId: 'settings.set' } });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: authorized });
            expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).agent.providerChat?.status)
                .toBe(authorized ? 'configured' : 'needs_selection');
            return;
        }
        const [{ LocalConversationSection }, { useVoiceSettingsMutable }, { ModalProvider }, { InjectedAuthProvider }, { TokenStorage }] = await Promise.all([
            import('./LocalConversationSection'), import('../useVoiceSettingsMutable'), import('@/modal/ModalProvider'),
            import('@/auth/context/AuthContext'), import('@/auth/storage/tokenStorage'),
        ]);
        const credentials = await TokenStorage.getCredentials();
        function Editor() {
            const [current, setVoice] = useVoiceSettingsMutable();
            return <InjectedAuthProvider credentials={credentials}><ModalProvider>
                <LocalConversationSection voice={current} setVoice={setVoice} />
            </ModalProvider></InjectedAuthProvider>;
        }
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        mounted = { root, container };
        await act(async () => root.render(<Editor />));
        await chooseOpenCodeThroughEngine(container);
        await waitForTestEvent(subscribeDom, () => document.querySelector<HTMLElement>('[data-testid="web-modal-confirm"]'), node => node !== null);
        expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).agent.providerChat?.status).toBe('needs_selection');
        await act(async () => press(document.querySelector<HTMLElement>('[data-testid="web-modal-confirm"]')!));
        await waitForTestEvent(daemon.subscribe, () => transport.projectionReads,
            reads => reads.some(read => !!read && typeof read === 'object'
                && 'agentTargetKey' in read && read.agentTargetKey === agentTargetKey && 'mode' in read && read.mode === 'picker'));
        expect(transport.projectionReads).toContainEqual(expect.objectContaining({ agentTargetKey, mode: 'picker' }));
        await waitForTestEvent(storage.subscribe,
            () => readLocalConversationVoiceSettings(storage.getState().settings.voice).agent.providerChat?.status,
            status => status === (authorized ? 'configured' : 'needs_selection'));
        expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).agent.providerChat?.status)
            .toBe(authorized ? 'configured' : 'needs_selection');
    }, 180_000);
});
