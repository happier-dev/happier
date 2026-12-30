import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

import { MemorySettingsV1Schema } from '@happier-dev/protocol/memory/memorySettings';
import { resolveMemoryEmbeddingsConfig } from '@happier-dev/protocol/memory/resolveMemoryEmbeddingsConfig';
import type { MemoryStatusV1 } from '@happier-dev/protocol/memory/memoryStatus';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const machineRpcSpy = vi.fn();
const modalPrompt = vi.fn();
const featureState = vi.hoisted(() => ({ memorySearchEnabled: true }));
const routerState = vi.hoisted(() => ({ push: null as null | ((...args: unknown[]) => unknown) & { mock: { calls: unknown[][] } } }));
const account = createProviderSettingsAccountHarness();
let serverId: string;

function installAccountActionSettings(targetServerId: string) {
    account.home.answer(targetServerId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {} } } });
    account.home.answer(targetServerId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
}

function createReadyMemoryStatus(overrides: Record<string, unknown> = {}): MemoryStatusV1 {
    return {
        v: 1,
        enabled: true,
        indexMode: 'hints',
        hintsIndexReady: true,
        hintsIndexHasContent: true,
        deepIndexReady: false,
        deepIndexHasContent: false,
        activeIndexReady: true,
        activeIndexSearchable: true,
        indexContent: {
            lightShardCount: 1,
            lightTermCount: 12,
            deepChunkCount: 0,
            deepEmbeddingCount: 0,
            searchableSessionCount: 1,
            lastIndexedAtMs: 1,
            latestIndexedMessageAtMs: 1,
        },
        embeddingsEnabled: false,
        embeddingsMode: 'disabled',
        embeddingsPresetId: null,
        embeddingsProviderKind: null,
        embeddingsModelId: null,
        embeddingsRuntimeState: 'unavailable',
        embeddingsUsingFallback: false,
        tier1DbPath: '/tmp/memory.sqlite',
        deepDbPath: null,
        tier1DbBytes: 1024,
        deepDbBytes: null,
        worker: null,
        queue: null,
        lastRun: null,
        ...overrides,
    } as MemoryStatusV1;
}

function installMemoryRpc(handlers: Readonly<{
    settingsGet?: (params: any) => Promise<any> | any;
    settingsSet?: (params: any) => Promise<any> | any;
    status?: (params: any) => Promise<any> | any;
}>): void {
    machineRpcSpy.mockImplementation(async (params: any) => {
        if (params?.method === 'daemon.memory.settings.get') {
            if (!handlers.settingsGet) throw new Error('unexpected rpc');
            return handlers.settingsGet(params);
        }
        if (params?.method === 'daemon.memory.settings.set') {
            if (!handlers.settingsSet) throw new Error('unexpected rpc');
            return handlers.settingsSet(params);
        }
        if (params?.method === 'daemon.memory.status') {
            if (!handlers.status) throw new Error('unexpected rpc');
            return handlers.status(params);
        }
        throw new Error('unexpected rpc');
    });
}

async function renderMemorySettingsView() {
    return renderScreen(React.createElement(MemorySettingsView));
}

type MemorySettingsScreen = Awaited<ReturnType<typeof renderMemorySettingsView>>;

async function renderSettledMemorySettingsView(): Promise<MemorySettingsScreen> {
    const screen = await renderMemorySettingsView();
    await flushHookEffects({ cycles: 1 });
    return screen;
}

/** A row choosing between always-visible options, found by one of its option ids. */
function findSegmentedChoice(screen: MemorySettingsScreen, optionId: string) {
    return screen.findAllByType(Item).find((item) => {
        const tabs = (item.props as { rightElement?: { props?: { tabs?: unknown } } }).rightElement?.props?.tabs;
        return Array.isArray(tabs) && tabs.some((tab: { id?: string }) => tab.id === optionId);
    });
}

async function chooseSegment(screen: MemorySettingsScreen, optionId: string) {
    const choice = findSegmentedChoice(screen, optionId);
    expect(choice).toBeTruthy();
    await act(async () => {
        (choice!.props as any).rightElement.props.onSelectTab(optionId);
    });
}

function findTypedField(screen: MemorySettingsScreen, rowTestID: string) {
    return screen.findAllByTestId(`${rowTestID}-field`)
        .find(node => typeof node.props.onChangeText === 'function' && typeof node.props.onBlur === 'function');
}

/** Types into an inline field row and leaves the field, which commits the value. */
async function typeIntoFieldRow(screen: MemorySettingsScreen, rowTestID: string, text: string) {
    expect(findTypedField(screen, rowTestID)).toBeDefined();
    await act(async () => { findTypedField(screen, rowTestID)!.props.onChangeText(text); });
    await act(async () => { await findTypedField(screen, rowTestID)!.props.onBlur(); });
}

function findDropdownMenu(
    screen: MemorySettingsScreen,
    predicate: (props: Record<string, unknown>) => boolean,
) {
    return screen.findAllByType(DropdownMenu).find((menu) => predicate(menu.props as Record<string, unknown>));
}

installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            AppState: {
                addEventListener: () => ({ remove: () => {} }),
            },
            Platform: {
                OS: 'web',
                select: (opt: any) => opt?.default,
            },
        });
    },
    icons: async () => ({
        Ionicons: 'Ionicons',
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                prompt: modalPrompt,
            },
        }).module;
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const mock = createExpoRouterMock();
        routerState.push = mock.spies.push as any;
        return mock.module;
    },
});






vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcSpy,
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => featureState.memorySearchEnabled,
}));

await loadSyncSingletonForTests();
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.memory;

beforeEach(async () => {
    await account.reset();
    ({ serverId } = await account.restore({
        serverIdentityId: 'srv_memory_settings',
        accountId: 'memory-account',
        currentAccount: true,
        settings: settingsDefaults,
        machines: [createMachineFixture({ id: 'm1', activeAt: Date.now() })],
    }));
    await account.selectMachine(serverId, 'm1', selectionKey);
    installAccountActionSettings(serverId);
});

afterEach(async () => {
    standardCleanup();
    machineRpcSpy.mockReset();
    modalPrompt.mockReset();
    featureState.memorySearchEnabled = true;
    await account.reset();
});

// Load real screen owners after boundary setup, outside behavior deadlines.
const { MemorySettingsView } = await import('./MemorySettingsView');
const { Item } = await import('@/components/ui/lists/Item');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

describe('MemorySettingsView', () => {
    it('keeps default keyword settings keyless when another indexing preference is saved', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1 }),
            settingsSet: (params) => params.payload,
            status: () => createReadyMemoryStatus({
                indexMode: 'deep',
                hintsIndexReady: false,
                hintsIndexHasContent: false,
                deepIndexReady: true,
                deepIndexHasContent: true,
            }),
        });

        const screen = await renderSettledMemorySettingsView();
        expect(screen.findByProps({ title: 'memorySearchSettings.enabled.title' }).props.rightElement.props.value).toBe(true);
        expect(findSegmentedChoice(screen, 'deep')?.props.rightElement.props.activeTabId).toBe('deep');
        await chooseSegment(screen, 'all_history');

        const saved = machineRpcSpy.mock.calls.find((call) => call[0]?.method === 'daemon.memory.settings.set')?.[0]?.payload;
        expect(saved).toMatchObject({
            enabled: true,
            indexMode: 'deep',
            backfillPolicy: 'all_history',
            hints: { enabled: false },
            embeddings: { mode: 'disabled' },
        });
    });

    it('keeps the first reader’s backfill change when a stale reader chooses hints on a 0.2 daemon', async () => {
        let saved = { v: 1, indexMode: 'deep', backfillPolicy: 'new_only' };
        installMemoryRpc({
            settingsGet: () => saved,
            settingsSet: ({ payload }) => {
                // In 0.2 a versionless payload is normalized to defaults and saved.
                saved = payload.v === 1 ? payload : { v: 1, indexMode: 'deep', backfillPolicy: 'new_only' };
                return saved;
            },
        });

        const first = await renderSettledMemorySettingsView();
        const second = await renderSettledMemorySettingsView();
        await chooseSegment(first, 'all_history');
        await chooseSegment(second, 'hints');

        expect(saved).toMatchObject({
            indexMode: 'hints',
            backfillPolicy: 'all_history',
            hints: { enabled: true },
        });
        const reopened = await renderSettledMemorySettingsView();
        expect(findSegmentedChoice(reopened, 'all_history')?.props.rightElement.props.activeTabId).toBe('all_history');
    });

    it('keeps the saved coverage window when a stale screen selects its policy', async () => {
        let saved: { v: number; indexMode: string; coveragePolicy: { type: string; days?: number } } = {
            v: 1, indexMode: 'deep', coveragePolicy: { type: 'full' },
        };
        installMemoryRpc({
            settingsGet: () => saved,
            settingsSet: ({ payload }) => saved = payload,
        });
        const screen = await renderSettledMemorySettingsView();
        saved = { ...saved, coveragePolicy: { type: 'latest_days', days: 90 } };
        await chooseSegment(screen, 'latest_days');

        expect(saved.coveragePolicy).toEqual({ type: 'latest_days', days: 90 });
    });

    it('shows one error and keeps the saved backfill choice when a save is refused', async () => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        installMemoryRpc({
            settingsGet: () => ({ v: 1, indexMode: 'deep', backfillPolicy: 'new_only' }),
            settingsSet: () => { throw new Error('Memory settings save refused'); },
        });
        const screen = await renderSettledMemorySettingsView();
        await chooseSegment(screen, 'all_history');

        expect(findSegmentedChoice(screen, 'new_only')?.props.rightElement.props.activeTabId).toBe('new_only');
        expect(Modal.alert).toHaveBeenCalledExactlyOnceWith('common.error', expect.any(String));
    });

    it('opts into model hints when the person selects hints indexing', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, indexMode: 'deep', hints: { enabled: false } }),
            settingsSet: (params) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        await chooseSegment(screen, 'hints');

        const saved = machineRpcSpy.mock.calls.find((call) => call[0]?.method === 'daemon.memory.settings.set')?.[0]?.payload;
        expect(saved).toMatchObject({ indexMode: 'hints', hints: { enabled: true } });
    });

    it('does not mislabel a transient status failure as an unsupported old daemon', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'hints',
                includeArchivedSessions: true,
            }),
            status: () => { throw new Error('temporarily unreachable'); },
        });

        const screen = await renderSettledMemorySettingsView();
        const archivedItem = screen.findAllByType(Item).find(node => node.props.testID === 'memory-settings-include-archived-item');
        expect(archivedItem?.props.subtitle).toBe('common.unavailable');
        expect(archivedItem?.props.subtitle).not.toBe('memorySearchSettings.archived.unsupportedSubtitle');
        expect(archivedItem?.props.rightElement?.props.disabled).toBe(true);
    });

    it('labels a resolved status without the effective field as an unsupported old daemon', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: true, indexMode: 'hints' }),
            status: () => createReadyMemoryStatus(),
        });

        const screen = await renderSettledMemorySettingsView();
        const archivedItem = screen.findAllByType(Item).find(node => node.props.testID === 'memory-settings-include-archived-item');
        expect(archivedItem?.props.subtitle).toBe('memorySearchSettings.archived.unsupportedSubtitle');
        expect(archivedItem?.props.rightElement?.props.disabled).toBe(true);
    });

    it('shows daemon memory status in read-only mode when the daemon lacks daemon.memory.settings.get', async () => {
        installMemoryRpc({
            settingsGet: () => {
                // Only a missing method marks an old daemon read-only (7cde1e059b);
                // RPC_METHOD_NOT_AVAILABLE is a retryable routing failure.
                throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
            },
            status: () => createReadyMemoryStatus(),
        });

        const screen = await renderSettledMemorySettingsView();
        const enabledItem = screen.findByProps({ title: 'memorySearchSettings.enabled.title' });
        const statusItem = screen.findByProps({ title: 'memorySearchSettings.status.title' });

        expect(enabledItem.props?.rightElement ?? null).toBeNull();
        expect(statusItem.props?.subtitle).toBe('memorySearchSettings.status.readyLight');
    });

    it('uses the exact Administration target rather than the first listed machine for memory RPCs', async () => {
        const otherHome = await account.addHome({
            name: 'Other Memory Home',
            serverUrl: 'https://other-memory-home.test',
            serverIdentityId: 'srv_memory_settings_other',
            accountId: 'other-memory-account',
            active: false,
            machines: [createMachineFixture({ id: 'm2', activeAt: Date.now() })],
        });
        installAccountActionSettings(otherHome);
        await account.selectMachine(otherHome, 'm2', selectionKey);
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: true, indexMode: 'hints', backfillPolicy: 'new_only' }),
            settingsSet: (params: any) => params.payload,
            status: () => createReadyMemoryStatus(),
        });

        const screen = await renderSettledMemorySettingsView();
        await waitForHomeGovernance(() => expect(machineRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'm2',
            serverId: otherHome,
            method: 'daemon.memory.settings.get',
        })));

        await chooseSegment(screen, 'all_history');

        expect(machineRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'm2',
            serverId: 'srv_memory_settings_other',
            accountId: 'other-memory-account',
            method: 'daemon.memory.settings.set',
        }));
    });

    it('falls back to read-only mode when the daemon lacks daemon.memory.settings.set', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: false, indexMode: 'hints', backfillPolicy: 'new_only' }),
            status: () => createReadyMemoryStatus(),
            settingsSet: () => {
                // Only a missing method marks an old daemon read-only (7cde1e059b);
                // RPC_METHOD_NOT_AVAILABLE is a retryable routing failure.
                throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
            },
        });

        const screen = await renderSettledMemorySettingsView();
        await chooseSegment(screen, 'all_history');

        const enabledItem = screen.findByProps({ title: 'memorySearchSettings.enabled.title' });
        expect(enabledItem.props?.rightElement ?? null).toBeNull();
    });

    it('turns Memory on for the computer when the person switches it on', async () => {
        let saved = MemorySettingsV1Schema.parse({ v: 1, enabled: false });
        installMemoryRpc({
            settingsGet: () => saved,
            settingsSet: ({ payload }) => saved = MemorySettingsV1Schema.parse(payload),
        });

        const screen = await renderSettledMemorySettingsView();
        const enabledSwitch = () => screen.findByProps({ title: 'memorySearchSettings.enabled.title' }).props.rightElement;
        expect(enabledSwitch().props.value).toBe(false);
        await act(async () => enabledSwitch().props.onValueChange(true));

        await waitForHomeGovernance(() => expect(saved.enabled).toBe(true));
        await waitForHomeGovernance(() => expect(enabledSwitch().props.value).toBe(true));
    });

    it('writes backfillPolicy changes via daemon.memory.settings.set', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: false, indexMode: 'hints', backfillPolicy: 'new_only' }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        await chooseSegment(screen, 'all_history');

        expect(machineRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
            method: 'daemon.memory.settings.set',
        }));
        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.backfillPolicy).toBe('all_history');
    });

    it('asks for a summarizer choice when the stored legacy Agent cannot be routed', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: true, indexMode: 'hints',
                hints: { summarizerBackendId: 'unknown-legacy-agent' } }),
        });

        const screen = await renderSettledMemorySettingsView();

        const row = screen.findAllByType(Item).find(node => node.props.title === 'memorySearchSettings.hints.backend.title');
        expect(row?.props.detail).toBe('settingsBackgroundTasks.off');
        await act(async () => row?.props.onPress());
        expect(routerState.push).toHaveBeenLastCalledWith('/settings/background-tasks?setting=memory.summarizerBackend');
        expect(screen.getTextContent()).not.toContain('memorySearchSettings.hints.permissions.triggerTitle');
        expect(machineRpcSpy).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.memory.settings.set' }));
    });

    it('writes deleteOnDisable changes via daemon.memory.settings.set', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: true, indexMode: 'hints', deleteOnDisable: false }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        const privacyItem = screen.findAllByType(Item).find(node => node.props.testID === 'memory-settings-delete-on-disable-item');
        expect(privacyItem).toBeTruthy();
        const toggle = privacyItem!.props?.rightElement;
        expect(toggle?.props?.testID).toBe('memory-settings-delete-on-disable');

        await act(async () => {
            toggle.props.onValueChange?.(true);
        });

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.deleteOnDisable).toBe(true);
    });

    it('writes embeddings preset changes via daemon.memory.settings.set', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
                embeddings: {
                    mode: 'preset',
                    presetId: 'balanced',
                    custom: null,
                    blend: { ftsWeight: 0.7, embeddingWeight: 0.3 },
                },
            }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        const embeddingsModeDropdown = findDropdownMenu(screen, props => {
            const trigger = props.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return trigger?.itemProps?.testID === 'memory-settings-embeddings-mode';
        });
        expect(embeddingsModeDropdown).toBeTruthy();

        await act(async () => {
            embeddingsModeDropdown!.props.onSelect?.('preset:long_context');
        });

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.embeddings?.mode).toBe('preset');
        expect(call?.[0]?.payload?.embeddings?.presetId).toBe('long_context');
    });

    it('waits for a provider choice when Custom is selected for the first time', async () => {
        let persisted = MemorySettingsV1Schema.parse({ v: 1, enabled: true, indexMode: 'deep' });
        installMemoryRpc({
            settingsGet: () => persisted,
            settingsSet: ({ payload }) => {
                persisted = MemorySettingsV1Schema.parse(payload);
                return persisted;
            },
        });

        const screen = await renderSettledMemorySettingsView();
        const modeMenu = findDropdownMenu(screen, props => {
            const trigger = props.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return trigger?.itemProps?.testID === 'memory-settings-embeddings-mode';
        });
        expect(modeMenu).toBeDefined();
        await act(async () => { modeMenu!.props.onSelect?.('custom'); });

        expect(persisted.embeddings.mode).toBe('custom');
        expect(resolveMemoryEmbeddingsConfig(persisted.embeddings).provider).toBeNull();
        expect(findTypedField(screen, 'memory-settings-embeddings-local-model')).toBeUndefined();

        await chooseSegment(screen, 'openai_compatible');
        expect(resolveMemoryEmbeddingsConfig(persisted.embeddings).provider?.kind).toBe('openai_compatible');
        expect(findTypedField(screen, 'memory-settings-embeddings-openai-base-url')).toBeDefined();
    });

    it('saves dimensions at the upper bound and keeps a refused draft visible', async () => {
        const custom = {
            kind: 'openai_compatible', baseUrl: 'https://embeddings.example.test/v1',
            model: 'embedding-model', apiKey: { _isSecretValue: true, value: 'test-secret' }, dimensions: 256,
        };
        let persisted = { v: 1, indexMode: 'deep', embeddings: { mode: 'custom', custom } };
        installMemoryRpc({
            settingsGet: () => persisted,
            settingsSet: ({ payload }) => { persisted = payload; return persisted; },
        });

        const screen = await renderSettledMemorySettingsView();
        const field = 'memory-settings-embeddings-openai-dimensions';
        await typeIntoFieldRow(screen, field, '30720');
        expect(persisted.embeddings.custom).toEqual({ ...custom, dimensions: 30720 });

        await typeIntoFieldRow(screen, field, '30721');
        expect(persisted.embeddings.custom).toEqual({ ...custom, dimensions: 30720 });
        expect(findTypedField(screen, field)?.props.value).toBe('30721');
        expect(screen.findHostByTestId(`${field}-field.error`)).not.toBeNull();
    });

    it('writes custom remote embeddings api keys as secret containers', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
                embeddings: {
                    mode: 'custom',
                    presetId: 'balanced',
                    custom: {
                        kind: 'openai_compatible',
                        baseUrl: 'https://example.test/v1',
                        apiKey: null,
                        model: 'text-embedding-3-small',
                        dimensions: 256,
                    },
                    blend: { ftsWeight: 0.7, embeddingWeight: 0.3 },
                },
            }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        await typeIntoFieldRow(screen, 'memory-settings-embeddings-openai-api-key', 'sk-remote-test');

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.embeddings?.custom?.apiKey).toEqual({ _isSecretValue: true, value: 'sk-remote-test' });
    });

    it('switches the custom embeddings provider from its two always-visible choices', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
                embeddings: { mode: 'custom', presetId: 'balanced', custom: { kind: 'local_transformers', modelId: 'm' } },
            }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        await chooseSegment(screen, 'openai_compatible');

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.embeddings?.custom?.kind).toBe('openai_compatible');
    });

    it('writes custom local embeddings model changes via daemon.memory.settings.set', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
                embeddings: {
                    mode: 'custom',
                    presetId: 'balanced',
                    custom: {
                        kind: 'local_transformers',
                        modelId: 'Xenova/all-MiniLM-L6-v2',
                        queryPrefix: null,
                        documentPrefix: null,
                    },
                    blend: { ftsWeight: 0.7, embeddingWeight: 0.3 },
                },
            }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        await typeIntoFieldRow(screen, 'memory-settings-embeddings-local-model', 'Xenova/jina-embeddings-v2-small-en');

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.embeddings?.custom?.modelId).toBe('Xenova/jina-embeddings-v2-small-en');
    });

    it('shows embeddings runtime status and active model details from daemon status', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
            }),
            status: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
                hintsIndexReady: true,
                deepIndexReady: true,
                activeIndexReady: true,
                embeddingsEnabled: true,
                embeddingsMode: 'preset',
                embeddingsPresetId: 'long_context',
                embeddingsProviderKind: 'local_transformers',
                embeddingsModelId: 'Xenova/jina-embeddings-v2-small-en',
                embeddingsRuntimeState: 'ready',
                embeddingsUsingFallback: false,
                tier1DbPath: '/tmp/memory.sqlite',
                deepDbPath: '/tmp/deep.sqlite',
                tier1DbBytes: 1024,
                deepDbBytes: 2048,
            }),
        });

        const screen = await renderSettledMemorySettingsView();
        const embeddingsStatusItem = screen.findByProps({ title: 'memorySearchSettings.status.embeddingsTitle' });
        const embeddingsModelItem = screen.findByProps({ title: 'memorySearchSettings.status.embeddingsModelTitle' });

        expect(embeddingsStatusItem.props?.subtitle).toBe('memorySearchSettings.status.embeddingsReady');
        expect(embeddingsModelItem.props?.subtitle).toBe('Xenova/jina-embeddings-v2-small-en');
    });

    it('shows embeddings fallback status when daemon is using text-only fallback', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
            }),
            status: () => ({
                v: 1,
                enabled: true,
                indexMode: 'deep',
                hintsIndexReady: true,
                deepIndexReady: true,
                activeIndexReady: true,
                embeddingsEnabled: true,
                embeddingsMode: 'custom',
                embeddingsPresetId: null,
                embeddingsProviderKind: 'openai_compatible',
                embeddingsModelId: 'text-embedding-3-small',
                embeddingsRuntimeState: 'error',
                embeddingsUsingFallback: true,
                tier1DbPath: '/tmp/memory.sqlite',
                deepDbPath: '/tmp/deep.sqlite',
                tier1DbBytes: 1024,
                deepDbBytes: 2048,
            }),
        });

        const screen = await renderSettledMemorySettingsView();
        const embeddingsStatusItem = screen.findByProps({ title: 'memorySearchSettings.status.embeddingsTitle' });

        expect(embeddingsStatusItem.props?.subtitle).toBe('memorySearchSettings.status.embeddingsFallback');
    });

    it('shows index content and queue status from daemon memory telemetry', async () => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: true, indexMode: 'hints' }),
            status: () => createReadyMemoryStatus({
                activeIndexSearchable: false,
                indexContent: {
                    lightShardCount: 0,
                    lightTermCount: 0,
                    deepChunkCount: 0,
                    deepEmbeddingCount: 0,
                    searchableSessionCount: 0,
                    lastIndexedAtMs: null,
                    latestIndexedMessageAtMs: null,
                },
                queue: {
                    selectedSessionCount: 6,
                    queuedSessionCount: 3,
                    indexingSessionCount: 1,
                    indexedSessionCount: 1,
                    emptySessionCount: 1,
                    failedSessionCount: 0,
                    waitingSessionCount: 0,
                    oldestQueuedAtMs: 123,
                },
                worker: {
                    state: 'indexing',
                    lastTickAtMs: 456,
                    lastInventoryAtMs: 123,
                    currentSessionId: 'sess_1',
                    currentPhase: 'backfill',
                },
                lastRun: {
                    startedAtMs: 1,
                    finishedAtMs: null,
                    sessionsConsidered: 6,
                    sessionsProcessed: 2,
                    rawRowsFetched: 40,
                    semanticRowsFound: 3,
                    lightShardsCreated: 0,
                    deepChunksCreated: 0,
                    failures: 0,
                    skipReasons: { no_semantic_rows: 1 },
                },
            }),
        });

        const screen = await renderSettledMemorySettingsView();

        expect(screen.findByProps({ title: 'memorySearchSettings.indexContents.title' })).toBeTruthy();
        expect(screen.findByProps({ title: 'memorySearchSettings.queue.title' })).toBeTruthy();
        expect(screen.findByProps({ title: 'memorySearchSettings.lastRun.title' })).toBeTruthy();
        expect(screen.findByProps({ title: 'memorySearchSettings.status.title' }).props?.subtitle)
            .toBe('memorySearchSettings.status.indexing');
    });

    it('writes coverage policy changes via daemon.memory.settings.set', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'hints',
                coveragePolicy: { type: 'latest_messages', maxSemanticMessagesPerSession: 250 },
            }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        expect(findSegmentedChoice(screen, 'since_enabled')).toBeTruthy();
        await chooseSegment(screen, 'full');

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.coveragePolicy).toEqual({ type: 'full' });
    });

    it('writes content policy toggle changes via daemon.memory.settings.set without exposing raw tool outputs', async () => {
        installMemoryRpc({
            settingsGet: () => ({
                v: 1,
                enabled: true,
                indexMode: 'hints',
                contentPolicy: {
                    includeUserMessages: true,
                    includeAssistantMessages: true,
                    includeReasoning: false,
                    includeToolSummaries: false,
                    includeToolOutputs: false,
                },
            }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        const reasoningItem = screen.findAllByType(Item).find(node => node.props.testID === 'memory-settings-content-reasoning-item');
        expect(reasoningItem).toBeTruthy();
        const toggle = reasoningItem?.props?.rightElement;
        expect(toggle?.props?.testID).toBe('memory-settings-content-reasoning');

        await act(async () => {
            toggle.props.onValueChange?.(true);
        });

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.contentPolicy?.includeReasoning).toBe(true);
        expect(screen.findAllByTestId('memory-settings-content-tool-outputs-item')).toHaveLength(0);
    });

    it('keeps both content choices after reopening when the first save is still pending', async () => {
        const firstSaveStarted = createDeferred<void>();
        const releaseSave = createDeferred<void>();
        let saved = MemorySettingsV1Schema.parse({ v: 1, enabled: true });
        installMemoryRpc({
            settingsGet: () => saved,
            async settingsSet({ payload }) {
                if (saved.contentPolicy.includeUserMessages) {
                    firstSaveStarted.resolve();
                    await releaseSave.promise;
                }
                saved = MemorySettingsV1Schema.parse(payload);
                return saved;
            },
        });
        const screen = await renderSettledMemorySettingsView();
        const user = 'memory-settings-content-user-messages';
        const assistant = 'memory-settings-content-assistant-messages';
        const choice = (view: MemorySettingsScreen, id: string) => view.findByProps({ testID: `${id}-item` }).props.rightElement;
        await act(async () => choice(screen, user).props.onValueChange(false));
        await firstSaveStarted.promise;
        await act(async () => choice(screen, assistant).props.onValueChange(false));
        await act(async () => releaseSave.resolve());
        await waitForHomeGovernance(() => expect(saved.contentPolicy).toMatchObject({
            includeUserMessages: false, includeAssistantMessages: false,
        }));

        const reopened = await renderSettledMemorySettingsView();
        expect(choice(reopened, user).props.value).toBe(false);
        expect(choice(reopened, assistant).props.value).toBe(false);
    });

    it('keeps the typed budget during a pending and refused save, then saves a revised draft', async () => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const saveStarted = createDeferred<void>();
        const releaseSave = createDeferred<void>();
        let savedBudget = 250;
        let refuseSave = true;
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: true, indexMode: 'hints', budgets: { maxDiskMbLight: savedBudget } }),
            async settingsSet({ payload }) {
                if (refuseSave) {
                    saveStarted.resolve();
                    await releaseSave.promise;
                    throw new Error('Memory budget save refused');
                }
                savedBudget = payload.budgets.maxDiskMbLight;
                return payload;
            },
        });

        const screen = await renderSettledMemorySettingsView();
        const rowTestID = 'memory-settings-budget-light';
        const fieldValue = () => findTypedField(screen, rowTestID)?.props.value;
        await typeIntoFieldRow(screen, rowTestID, '123');
        await saveStarted.promise;
        const pendingText = fieldValue();
        await act(async () => releaseSave.resolve());

        expect(pendingText).toBe('123');
        expect(fieldValue()).toBe('123');
        expect(savedBudget).toBe(250);
        expect(Modal.alert).toHaveBeenCalledExactlyOnceWith('common.error', expect.any(String));

        refuseSave = false;
        await typeIntoFieldRow(screen, rowTestID, '0124');
        expect(savedBudget).toBe(124);
        expect(fieldValue()).toBe('124');
        expect(Modal.alert).toHaveBeenCalledTimes(1);
    });
    it.each([false, true])('keeps hints opt-in %s when selecting keyword mode', async (hintsEnabled) => {
        installMemoryRpc({
            settingsGet: () => ({ v: 1, enabled: true, indexMode: 'hints', hints: { enabled: hintsEnabled } }),
            settingsSet: (params: any) => params.payload,
        });

        const screen = await renderSettledMemorySettingsView();
        await chooseSegment(screen, 'deep');

        const call = machineRpcSpy.mock.calls.find((c) => c?.[0]?.method === 'daemon.memory.settings.set');
        expect(call?.[0]?.payload?.indexMode).toBe('deep');
        expect(call?.[0]?.payload?.hints?.enabled).toBe(hintsEnabled);
    });

    it('asks for a machine instead of showing machine settings when none is selected', async () => {
        await account.publishMachines(serverId, []);
        installMemoryRpc({});

        const screen = await renderSettledMemorySettingsView();
        const enabledItem = screen.findByProps({ title: 'memorySearchSettings.enabled.title' });
        expect(enabledItem.props?.subtitle).toBe('memorySearchSettings.enabled.chooseMachine');
        expect(enabledItem.props?.rightElement ?? null).toBeNull();
        expect(machineRpcSpy).not.toHaveBeenCalled();
    });

    it('says the machine cannot be reached, with a retry, instead of showing defaults as its settings', async () => {
        let reachable = false;
        installMemoryRpc({
            settingsGet: () => {
                if (!reachable) throw new Error('machine offline');
                return { v: 1, enabled: true, indexMode: 'hints' };
            },
            status: () => createReadyMemoryStatus(),
        });

        const screen = await renderSettledMemorySettingsView();
        const enabledItem = screen.findByProps({ title: 'memorySearchSettings.enabled.title' });
        expect(enabledItem.props?.subtitle).toBe('memorySearchSettings.enabled.unreachable');
        expect(findSegmentedChoice(screen, 'deep')).toBeUndefined();

        reachable = true;
        await act(async () => {
            await enabledItem.props.rightElement.props.onPress();
        });
        await flushHookEffects({ cycles: 1 });

        expect(findSegmentedChoice(screen, 'deep')).toBeTruthy();
        expect(screen.findByProps({ title: 'memorySearchSettings.enabled.title' }).props?.rightElement?.props?.value).toBe(true);
    });

    it('keeps the machine settings read-only until the read for the current machine settles', async () => {
        let resolveRead: (value: unknown) => void = () => {};
        installMemoryRpc({
            settingsGet: () => new Promise((resolve) => { resolveRead = resolve; }),
            settingsSet: (params: any) => params.payload,
            status: () => createReadyMemoryStatus(),
        });

        const screen = await renderSettledMemorySettingsView();
        // While the read is in flight the row's switch holds its place (no jump when the value arrives)
        // but is disabled and cannot write defaults over the machine.
        const pending = screen.findByProps({ title: 'memorySearchSettings.enabled.title' });
        expect(pending.props?.rightElement?.props?.disabled).toBe(true);
        expect(pending.props?.rightElement?.props?.onValueChange).toBeFalsy();
        // It still says what it does.
        expect(pending.props?.subtitle).toBe('memorySearchSettings.enabled.subtitle');
        expect(pending.props?.loading).toBeFalsy();
        // The rows whose values are not known yet wait with the same spinner; none claims "unavailable".
        // Each reserves its value line (a blank one), so the sheet does not grow when the values arrive.
        for (const title of ['memorySearchSettings.status.title', 'memorySearchSettings.status.diskUsageTitle']) {
            const row = screen.findByProps({ title });
            expect(row.props?.loading).toBe(true);
            expect(String(row.props?.subtitle).trim()).toBe('');
            expect(row.props?.subtitle).toBeTruthy();
        }
        expect(findSegmentedChoice(screen, 'deep')).toBeUndefined();
        expect(screen.findAllByTestId('memory-settings-budget-light')).toHaveLength(0);

        await act(async () => {
            resolveRead({ v: 1, enabled: true, indexMode: 'hints' });
        });
        await flushHookEffects({ cycles: 1 });

        const settled = screen.findByProps({ title: 'memorySearchSettings.enabled.title' });
        expect(settled.props?.rightElement?.props?.value).toBe(true);
        expect(findSegmentedChoice(screen, 'deep')).toBeTruthy();
        expect(machineRpcSpy.mock.calls.some((c) => c?.[0]?.method === 'daemon.memory.settings.set')).toBe(false);
    });

    it('leads to Features when memory search is turned off', async () => {
        featureState.memorySearchEnabled = false;

        const screen = await renderSettledMemorySettingsView();
        const openFeatures = screen.findByTestId('memory-settings-open-features');
        expect(openFeatures).toBeTruthy();
        await act(async () => {
            await openFeatures!.props.onPress?.();
        });

        expect(routerState.push?.mock.calls).toContainEqual(['/settings/features']);
        expect(machineRpcSpy).not.toHaveBeenCalled();
    });
});
