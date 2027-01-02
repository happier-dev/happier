import { createdSshHomeDescriptor } from '@/dev/testkit/harness/personalHomeOverSshHost';
import { buildRemoteSshChecklistItems } from './buildRemoteSshChecklistItems';
import { mapRemoteSshTaskToChecklistExecution } from './mapRemoteSshTaskToChecklistExecution';
import { createManualSystemTaskRunner } from '@/dev/testkit/harness/manualSystemTaskRunner';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { SystemTaskRunState, SystemTaskRunner } from '@/components/systemTasks/types';
import type { SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';

import type { RemoteSshCompletion } from './RemoteSshChecklistStep';

const featureGateState = vi.hoisted(() => ({
    managementEnabled: true,
    secretMaterialEnabled: true,
}));

const tauriState = vi.hoisted(() => ({
    isDesktop: false,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let disposeNativeStorage: (() => void) | undefined;
afterAll(() => { disposeNativeStorage?.(); });

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children }: { children?: React.ReactNode }) => React.createElement('ItemGroup', null, children),
}));
vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemList: ({ children }: { children?: React.ReactNode }) => React.createElement('ItemList', null, children),
}));
vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: Record<string, unknown>) => React.createElement('Item', props),
}));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown>) => {
        const items = Array.isArray((props as any).items) ? (props as any).items : [];
        const selectedId = (props as any).selectedId;
        const selectedItem = items.find((item: any) => item?.id === selectedId) ?? null;
        const trigger = typeof (props as any).trigger === 'function'
            ? (props as any).trigger({
                toggle: () => (props as any).onOpenChange?.(!(props as any).open),
                selectedItem,
            })
            : null;
        return React.createElement('DropdownMenu', props, trigger);
    },
}));

// Desktop identity is a native boundary; retain the canonical bridge exports
// used by real task owners while controlling this suite's renderer host.
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => tauriState.isDesktop,
    desktopHostKind: () => tauriState.isDesktop ? 'tauri' as const : null,
}));

vi.mock('@/hooks/server/useEffectiveServerSelection', () => ({
    useEffectiveServerSelection: () => ({
        enabled: false,
        serverIds: [],
        presentation: 'grouped',
    }),
}));

vi.mock('@/sync/domains/features/featureDecisionRuntime', async () => {
    const actual = await vi.importActual<typeof import('@/sync/domains/features/featureDecisionRuntime')>('@/sync/domains/features/featureDecisionRuntime');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const features = () => createRootLayoutFeaturesResponse({
        features: {
            remoteHosts: {
                management: { enabled: featureGateState.managementEnabled },
                secretMaterial: { enabled: featureGateState.secretMaterialEnabled },
            },
        },
    });
    return {
        ...actual,
        useServerFeaturesRuntimeSnapshot: () => ({
            status: 'ready',
            features: features(),
        }),
        useServerFeaturesMainSelectionSnapshot: () => ({
            status: 'ready',
            features: features(),
        }),
        useServerFeaturesSnapshotForServerId: () => ({
            status: 'ready',
            features: features(),
        }),
    };
});

// Keep the cold module transform in collection, outside the interactive test's timeout.
const { RemoteSshChecklistStep } = await import('./RemoteSshChecklistStep');
const { useWizardChromeOverrides } = await import('@/components/onboarding/hooks/useWizardChromeOverrides');

type RenderedScreen = Awaited<ReturnType<typeof renderScreen>>;

/** The step's sign-in way is a field select: its menu (a boundary stand-in above) hands the chosen id to the form. */
function authMethodSelect(screen: RenderedScreen) {
    const [select] = screen.findAll((node) => node.props?.testID === 'remote-ssh-step-ssh-sshAuthMethod'
        && typeof node.props?.onSelect === 'function');
    if (!select) throw new Error('Expected the authentication method select');
    return select as unknown as { props: { selectedId: string; onSelect: (id: string) => void } };
}

async function chooseAuthMethod(screen: RenderedScreen, mode: 'agent' | 'keyfile' | 'password') {
    await act(async () => {
        authMethodSelect(screen).props.onSelect(mode);
    });
}

function createRunner({
    snapshot,
    snapshotsByTaskId,
    startBehavior,
}: Readonly<{
    snapshot?: SystemTaskRunState | null;
    snapshotsByTaskId?: Readonly<Record<string, SystemTaskRunState | null>>;
    startBehavior?: (
        spec: SystemTaskSpec,
        taskId: string,
        callIndex: number,
    ) => void | Readonly<{ taskId?: string; snapshot?: SystemTaskRunState | null }>;
}> = {}): Readonly<{
    runner: SystemTaskRunner;
    startSpy: ReturnType<typeof vi.fn>;
    respondSpy: ReturnType<typeof vi.fn>;
    cancelSpy: ReturnType<typeof vi.fn>;
    setSnapshot: (taskId: string, snapshot: SystemTaskRunState | null) => void;
}> {
    const snapshotById = new Map<string, SystemTaskRunState | null>();
    const subscribers = new Map<string, Set<() => void>>();
    let defaultSnapshotAssigned = false;
    const setSnapshot = (taskId: string, taskSnapshot: SystemTaskRunState | null) => {
        snapshotById.set(taskId, taskSnapshot);
        subscribers.get(taskId)?.forEach((notify) => notify());
    };
    if (snapshotsByTaskId) {
        for (const [taskId, taskSnapshot] of Object.entries(snapshotsByTaskId)) {
            setSnapshot(taskId, taskSnapshot);
        }
    }

    const startSpy = vi.fn(async (spec: SystemTaskSpec) => {
        const callIndex = startSpy.mock.calls.length + 1;
        const defaultTaskId = `task-${callIndex}`;
        const startResult = startBehavior?.(spec, defaultTaskId, callIndex);
        const taskId = startResult?.taskId ?? defaultTaskId;
        if (startResult && 'snapshot' in startResult) {
            setSnapshot(taskId, startResult.snapshot ?? null);
        } else if (snapshot !== undefined && !defaultSnapshotAssigned && !snapshotById.has(taskId)) {
            defaultSnapshotAssigned = true;
            setSnapshot(taskId, snapshot);
        }
        return taskId;
    });
    const respondSpy = vi.fn(async () => undefined);
    const cancelSpy = vi.fn(async () => undefined);

    const subscribe: SystemTaskRunner['subscribe'] = (id: string, arg1?: any) => {
        const notify: () => void = typeof arg1 === 'function' ? arg1 : () => {};
        const set = subscribers.get(id) ?? new Set();
        set.add(notify);
        subscribers.set(id, set);
        return () => {
            const next = subscribers.get(id);
            next?.delete(notify);
            if (next && next.size === 0) {
                subscribers.delete(id);
            }
        };
    };

    const runner: SystemTaskRunner = {
        ...createManualSystemTaskRunner('dev').runner,
        mode: 'dev',
        start: startSpy,
        respond: respondSpy,
        cancel: cancelSpy,
        subscribe,
        getSnapshot: (id) => snapshotById.get(id) ?? null,
    };

    return {
        runner,
        startSpy,
        respondSpy,
        cancelSpy,
        setSnapshot,
    };
}

async function resetProfileRegistry(): Promise<void> {
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.clearTabActiveServerId();
    for (const profile of profiles.listServerProfiles()) await profiles.removeServerProfile(profile.id);
}

describe('RemoteSshChecklistStep', () => {
    beforeEach(async () => {
        await resetProfileRegistry();
    });

    afterEach(async () => {
        standardCleanup();
        const catalog = await import('@/sync/engine/settings/remoteHostCatalogEngine');
        catalog.resetRemoteHostCatalogEngineForTests();
        const snapshots = await import('@/sync/store/settings/remoteHostCatalogSnapshot');
        snapshots.resetRemoteHostCatalogSnapshotsForTests();
        await connection?.dispose();
        connection = null;
        await homes.reset();
        featureGateState.managementEnabled = true;
        featureGateState.secretMaterialEnabled = true;
        tauriState.isDesktop = false;
        await resetProfileRegistry();
    });

    it('settles the StrictMode wizard chrome and advances with its registered Continue button', async () => {
        const runnerHarness = createRunner();

        const Harness = () => {
            const overrides = useWizardChromeOverrides('host_relay_remote');
            return <>
                {React.createElement(RemoteSshChecklistStep, {
                    testID: 'remote-ssh-step',
                    mode: 'remoteRelayHost',
                    relayUrl: 'https://relay.example.test',
                    runner: runnerHarness.runner,
                    initialDraft: {
                        username: 'dev',
                        host: 'example.test',
                    },
                    onWizardPrimaryChange: overrides.setWizardPrimaryOverride,
                    onWizardBackChange: overrides.setWizardBackOverride,
                    onWizardSkipChange: overrides.setWizardSkipOverride,
                    onRequestAdvance: () => undefined,
                })}
                <button data-testid="wizard-primary" disabled={overrides.activePrimaryOverride?.disabled ?? true}
                    onClick={overrides.activePrimaryOverride?.onPress}>
                    {overrides.activePrimaryOverride?.label}
                </button>
            </>;
        };

        const screen = await renderScreen(<React.StrictMode><Harness /></React.StrictMode>);
        expect(screen.findHostByTestId('wizard-primary')?.props.disabled).toBe(false);
        await act(async () => screen.findHostByTestId('wizard-primary')?.props.onClick());
        // Entering the checklist is still local; installation starts only after confirming the plan.
        expect(screen.findByTestId('remote-ssh-step-plan')).not.toBeNull();
        expect(runnerHarness.startSpy).not.toHaveBeenCalled();
    });

    it('defaults save-host off on non-desktop platforms (so password saving is never preselected)', async () => {
        const runnerHarness = createRunner();

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test',
            },
        }));

        await chooseAuthMethod(screen, 'password');

        expect(screen.findAllByTestId('remote-ssh-step-save-password')).toHaveLength(0);
    });

    it('defaults save-host on for desktop (so users can opt-in to saving secrets after selecting password auth)', async () => {
        tauriState.isDesktop = true;

        const runnerHarness = createRunner();

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test',
            },
        }));

        await chooseAuthMethod(screen, 'password');

        expect(screen.findByTestId('remote-ssh-step-save-password')).toBeTruthy();
    });

    it('defaults save-host on for desktop (so users can opt-in to saving a private key after selecting keyfile auth)', async () => {
        tauriState.isDesktop = true;

        const runnerHarness = createRunner();

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test',
            },
        }));

        await chooseAuthMethod(screen, 'keyfile');

        expect(screen.findByTestId('remote-ssh-step-save-private-key')).toBeTruthy();
        expect(screen.findAllByTestId('remote-ssh-step-save-password')).toHaveLength(0);
    });

    it('hides the saved-host picker when remote host management is disabled', async () => {
        featureGateState.managementEnabled = false;

        const runnerHarness = createRunner();

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test',
            },
        }));

        expect(screen.findAllByTestId('remote-ssh-step-remote-host-picker')).toHaveLength(0);
        expect(authMethodSelect(screen).props.selectedId).toBe('agent');
    });

    it('forwards an encrypted private key from the wizard form into the bootstrap task spec when keyfile auth is selected', async () => {
        tauriState.isDesktop = true;

        const runnerHarness = createRunner();

        let primary: { onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test',
            },
            onWizardPrimaryChange: (state) => {
                primary = state as any;
            },
        }));

        const requirePrimary = () => {
            if (!primary) {
                throw new Error('Expected wizard primary override');
            }
            return primary;
        };

        await chooseAuthMethod(screen, 'keyfile');

        await screen.pressByTestIdAsync('remote-ssh-step-ssh-sshPrivateKeyMaterialOpen');
        await act(async () => {
            screen.changeTextByTestId('remote-ssh-step-ssh-sshPrivateKeyMaterialInput', 'MY_PRIVATE_KEY');
        });

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        expect(runnerHarness.startSpy).toHaveBeenCalledTimes(1);
        const spec = runnerHarness.startSpy.mock.calls[0]?.[0] as SystemTaskSpec | undefined;
        expect((spec?.params as any)?.ssh?.auth).toBe('keyfile');
        expect((spec?.params as any)?.ssh?.identityPrivateKey).toBe('MY_PRIVATE_KEY');
    });

    it('can bootstrap from the Account catalog and saved password reference without putting material in the SSH draft', async () => {
        const now = Date.now();
        const host = {
                    id: 'rh1',
                    name: 'Prod box',
                    ssh: {
                        target: 'dev@example.test',
                        port: 2222,
                        authMode: 'password' as const,
                        passwordSecretRef: 'happier:shared-secret:v1:ssh-password',
                    },
                    createdAt: now,
                    updatedAt: now,
                    lastUsedAt: 0,
                };
        const source = await homes.addHome({ name: 'Source Home', serverUrl: 'https://source.example', accountId: 'source-account' });
        homes.answer(source, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 4 }) });
        homes.answer(source, '/v2/account/settings', { body: { version: 4, content: { t: 'plain', v: {} } } });
        homes.answer(source, '/v2/account/settings/history', { body: { snapshots: [] } });
        homes.answer(source, '/v1/account/entity-rows/profiles/transfer', { body: { status: 'absent' } });
        homes.answer(source, '/v1/account/entity-rows/remote-hosts', { body: { status: 'present', revision: 4,
            content: { t: 'plain', v: { v: 1, hosts: [host] } } } });
        const features = createRootLayoutFeaturesResponse({ features: { remoteHosts: {
            management: { enabled: true }, secretMaterial: { enabled: true } } } });
        homes.answer(source, '/v1/features', { body: features });
        homes.answer(source, '/v1/features/authenticated', { body: features });
        homes.answer(source, '/v1/account/saved-secrets/resources/materials', { body: { resources: [{ resourceId: 'ssh-password',
            encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'SSH password', kind: 'password', value: 'private-password' } },
            entry: { ref: host.ssh.passwordSecretRef, source: 'shared_resource', relationship: 'owner', name: 'SSH password', kind: 'password', revision: 1,
                materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] } });
        await loadSyncSingletonForTests();
        const native = await loadVitestModuleForNodeRequire(pathToFileURL(createRequire(import.meta.url).resolve('react-native-mmkv')),
            () => import('react-native-mmkv'));
        disposeNativeStorage = native.dispose;
        connection = await restoreServerAccountForTest({ serverUrl: 'https://source.example', accountId: 'source-account', request: homes.request });
        const catalog = await import('@/sync/engine/settings/remoteHostCatalogEngine');
        await catalog.refreshRemoteHostCatalog({ serverId: source, accountId: 'source-account' });

        const runnerHarness = createRunner();

        let primary: { onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            onWizardPrimaryChange: (state) => {
                primary = state as any;
            },
        }));

        const requirePrimary = () => {
            if (!primary) {
                throw new Error('Expected wizard primary override');
            }
            return primary;
        };

        const hostPicker = screen.findAll((node) => node.props?.testID === 'remote-ssh-step-remote-host-picker'
            && typeof node.props?.onSelect === 'function')[0] as unknown as { props: { onSelect: (id: string) => void } };
        await act(async () => {
            hostPicker.props.onSelect('rh1');
        });

        expect(screen.findAllByTestId('remote-ssh-step-ssh-sshUsernameInput')).toHaveLength(0);
        expect(requirePrimary().disabled).toBe(false);

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        expect(runnerHarness.startSpy).toHaveBeenCalledTimes(1);
        const spec = runnerHarness.startSpy.mock.calls[0]?.[0] as SystemTaskSpec | undefined;
        expect((spec?.params as any)?.ssh?.target).toBe('dev@example.test');
        expect((spec?.params as any)?.ssh?.port).toBe(2222);
        expect((spec?.params as any)?.ssh?.auth).toBe('password');
        expect((spec?.params as any)?.ssh?.password).toBe('private-password');

        expect(runnerHarness.respondSpy).toHaveBeenCalledTimes(0);

        // The set-up works, but the Home does not take the saved host's update.
        const taskId = String(await runnerHarness.startSpy.mock.results[0]?.value);
        await act(async () => {
            runnerHarness.setSnapshot(taskId, { status: 'succeeded', currentStepId: null, latestMessage: null, awaitingInput: false, events: [],
                result: { ok: true, data: { action: 'personalHome.create', personalHome: {
                    canonicalServerUrl: createdSshHomeDescriptor.canonicalServerUrl, descriptor: createdSshHomeDescriptor } } } } as any);
        });
        await vi.waitFor(() => expect(screen.findByTestId('remote-ssh-step-complete-checklist')).toBeTruthy());
        expect(screen.findHostByTestId('remote-ssh-step-saved-host-notice')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Prod box');
        expect(requirePrimary().disabled).toBe(false);
    });

    it('prefills the inline SSH form from a configured-host suggestion without selecting a saved host', async () => {
        tauriState.isDesktop = true;
        const runnerHarness = createRunner({
            startBehavior: (spec, taskId) => {
                if (spec.kind !== 'local.ssh.discoverConfiguredHosts.v1') {
                    return undefined;
                }
                return {
                    taskId,
                    snapshot: {
                        taskId,
                        status: 'succeeded',
                        currentStepId: null,
                        latestMessage: null,
                        awaitingInput: false,
                        cancelRequested: false,
                        events: [],
                        result: {
                            protocolVersion: 1,
                            taskId,
                            ok: true,
                            data: [
                                {
                                    id: 'ssh-config:devbox',
                                    alias: 'devbox',
                                    hostname: '10.0.0.5',
                                    port: 2222,
                                    username: 'ubuntu',
                                    source: 'ssh-config',
                                    sourcePath: '/Users/test/.ssh/config',
                                },
                            ],
                        },
                    } as SystemTaskRunState,
                };
            },
        });

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: { ...runnerHarness.runner, mode: 'tauri' },
        }));

        await flushHookEffects({ cycles: 3, turns: 3 });

        expect(screen.findByTestId('remote-ssh-step-ssh-sshHostInput')).toBeNull();
        expect(screen.findByTestId('remote-ssh-step-new-host')).toBeTruthy();
        await screen.pressByTestIdAsync('remote-ssh-step-configured-host-picker-ssh-config:devbox');

        expect(screen.findByTestId('remote-ssh-step-ssh-sshUsernameInput')?.props.value).toBe('');
        expect(screen.findByTestId('remote-ssh-step-ssh-sshHostInput')?.props.value).toBe('devbox');
        expect(screen.findByTestId('remote-ssh-step-ssh-sshPortInput')?.props.value).toBe('');
        expect(screen.findAllByTestId('remote-ssh-step-remote-host-picker')).toHaveLength(0);
    });

    it('keeps the first SSH discovery error and retry visible until a successful empty result opens the manual form', async () => {
        tauriState.isDesktop = true;
        let discoveries = 0;
        const runnerHarness = createRunner({
            startBehavior: (spec, taskId) => {
                if (spec.kind !== 'local.ssh.discoverConfiguredHosts.v1') return undefined;
                const first = discoveries++ === 0;
                return {
                    taskId,
                    snapshot: {
                        taskId, status: first ? 'failed' : 'succeeded', currentStepId: null, latestMessage: null,
                        awaitingInput: false, cancelRequested: false, events: [],
                        result: first
                            ? { protocolVersion: 1, taskId, ok: false, error: { code: 'read_failed', message: 'SSH configuration could not be read' } }
                            : { protocolVersion: 1, taskId, ok: true, data: [] },
                    },
                };
            },
        });
        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step', mode: 'remoteRelayHost', relayUrl: 'https://relay.example.test',
            runner: { ...runnerHarness.runner, mode: 'tauri' },
        }));
        await flushHookEffects({ cycles: 3, turns: 3 });

        expect(screen.findByTestId('remote-ssh-step-configured-host-picker-error')).toBeTruthy();
        expect(screen.findByTestId('remote-ssh-step-new-host')).toBeTruthy();
        expect(screen.findByTestId('remote-ssh-step-ssh-sshHostInput')).toBeNull();
        await screen.pressByTestIdAsync('remote-ssh-step-configured-host-picker-refresh');
        await flushHookEffects({ cycles: 3, turns: 3 });

        expect(screen.findByTestId('remote-ssh-step-ssh-sshHostInput')).toBeTruthy();
        expect(screen.findByTestId('remote-ssh-step-configured-host-picker')).toBeNull();
    });

    it('opens the credentials form directly after SSH discovery finds no hosts', async () => {
        tauriState.isDesktop = true;
        const runnerHarness = createRunner({
            startBehavior: (spec, taskId) => spec.kind === 'local.ssh.discoverConfiguredHosts.v1' ? {
                taskId,
                snapshot: {
                    taskId, status: 'succeeded', currentStepId: null, latestMessage: null,
                    awaitingInput: false, cancelRequested: false, events: [],
                    result: { protocolVersion: 1, taskId, ok: true, data: [] },
                },
            } : undefined,
        });
        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step', mode: 'remoteRelayHost', relayUrl: 'https://relay.example.test',
            runner: { ...runnerHarness.runner, mode: 'tauri' },
        }));
        await flushHookEffects({ cycles: 3, turns: 3 });

        expect(screen.findByTestId('remote-ssh-step-ssh-sshHostInput')).toBeTruthy();
        expect(screen.findByTestId('remote-ssh-step-configured-host-picker')).toBeNull();
    });

    it('routes the remote Personal Home plan through the canonical remote host action', async () => {
        const runnerHarness = createRunner({
            startBehavior: (spec, taskId) => spec.kind === 'local.ssh.discoverConfiguredHosts.v1' ? {
                taskId,
                snapshot: {
                    taskId, status: 'succeeded', currentStepId: null, latestMessage: null,
                    awaitingInput: false, cancelRequested: false, events: [],
                    result: { protocolVersion: 1, taskId, ok: true, data: [] },
                },
            } : undefined,
        });
        let primary: { onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: { ...runnerHarness.runner, mode: 'tauri' },
            initialDraft: {
                username: 'dev',
                host: 'example.test',
            },
            onWizardPrimaryChange: (state) => {
                primary = state as any;
            },
        }));

        const requirePrimary = () => {
            if (!primary) {
                throw new Error('Expected wizard primary override');
            }
            return primary;
        };

        expect(screen.findAllByType('ItemGroup' as never)).toHaveLength(0);
        expect(screen.findByTestId('remote-ssh-step-ssh-sshUsernameInput')).toBeTruthy();
        expect(requirePrimary().disabled).toBe(false);

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        expect(screen.findByTestId('remote-ssh-step-plan')).toBeTruthy();
        const planStatusSlot = screen.findByTestId('remote-ssh-step-plan-row-install_relay_runtime-status-slot');
        if (!planStatusSlot) {
            throw new Error('Expected remote SSH plan status slot');
        }
        expect(screen.findByTestId('remote-ssh-step-plan-row-install_relay_runtime')).toBeTruthy();
        expect(screen.findAllByTestId('remote-ssh-step-plan-row-install_daemon')).toHaveLength(0);
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(requirePrimary().disabled).toBe(false);

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        const setups = runnerHarness.startSpy.mock.calls
            .map(([candidate]) => candidate as SystemTaskSpec)
            .filter((candidate) => candidate.kind === 'remote.ssh.manageHost.v1');
        expect(setups).toHaveLength(1);
        const [spec] = setups;
        expect(spec).toMatchObject({
            kind: 'remote.ssh.manageHost.v1',
            params: {
                action: 'personalHome.create',
                relayRuntime: { mode: 'user' },
                enrollInvokingClient: true,
                signInInvokingApp: true,
                ssh: { target: 'dev@example.test', auth: 'agent' },
            },
        });
        expect(runnerHarness.startSpy.mock.calls.some(
            ([candidate]) => candidate.kind === 'remote.ssh.bootstrapMachine.v1',
        )).toBe(false);
        const executionStatusSlot = screen.findByTestId('remote-ssh-step-execution-row-install_relay_runtime-status-slot');
        if (!executionStatusSlot) {
            throw new Error('Expected remote SSH execution status slot');
        }
        expect(screen.findByTestId('remote-ssh-step-execution')).toBeTruthy();
    });

    it.each([
        { label: 'padded', password: '  fixture-ssh  ' },
        { label: 'spaces only', password: '   ' },
        { label: 'empty', password: '' },
    ])('hands off the created Home and resolves a $label relay password on explicit use', async ({ password }) => {
        const runnerHarness = createRunner({
            snapshot: {
                status: 'running',
                currentStepId: 'relay.runtime.install',
                latestMessage: 'Done',
                awaitingInput: false,
                events: [],
                result: {
                    ok: true,
                    data: {
                        action: 'personalHome.create',
                        personalHome: { canonicalServerUrl: createdSshHomeDescriptor.canonicalServerUrl, descriptor: createdSshHomeDescriptor },
                    },
                },
            } as any,
        });
        const completed: RemoteSshCompletion[] = [];
        let primary: { onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;

        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test', authMode: 'password', password,
            },
            onCompleted: (payload) => {
                completed.push(payload);
            },
            onWizardPrimaryChange: (state) => {
                primary = state as any;
            },
        }));

        const requirePrimary = () => {
            if (!primary) {
                throw new Error('Expected wizard primary override');
            }
            return primary;
        };

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        await flushHookEffects({ cycles: 3, turns: 3 });

        expect(completed).toEqual([
            expect.objectContaining({
                home: expect.objectContaining({ name: 'example.test', homeConnectionDescriptor: createdSshHomeDescriptor }),
                relayAccessTarget: { kind: 'ssh', ssh: { target: 'dev@example.test', auth: 'password' } },
            }),
        ]);
        expect(screen.getTextContent()).not.toContain('127.0.0.1');
        expect(screen.findHostByTestId('remote-ssh-step-saved-host-notice')).toBeNull();
        const run = completed[0]?.runWithRelayAccessTarget;
        expect(run).toBeTypeOf('function');
        const target = run!((target) => Promise.resolve(target));
        if (password === '') await expect(target).rejects.toThrow('relay_access_target_unavailable');
        else await expect(target).resolves.toEqual({
            kind: 'ssh', ssh: { target: 'dev@example.test', auth: 'password', password },
        });
    });

    it.each([
        { label: 'padded', password: '  fixture-ssh  ' },
        { label: 'spaces only', password: '   ' },
    ])('enables the wizard SSH password action for $label input', async ({ password }) => {
        const runnerHarness = createRunner({
            snapshot: {
                status: 'running',
                currentStepId: 'relay.runtime.install',
                latestMessage: 'Password required',
                awaitingInput: true,
                events: [
                    {
                        type: 'prompt',
                        stepId: 'ssh.password',
                        message: 'Enter password',
                        data: { kind: 'ssh.password', target: 'lima' },
                    },
                ],
                result: null,
            } as any,
        });

        let primary: { label?: string; onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;
        let skip: { label?: React.ReactNode; hidden?: boolean; disabled?: boolean; onPress?: () => void } | null = null;
        const handlePrimaryChange = (state: unknown) => {
            primary = state as any;
        };
        const handleSkipChange = (state: unknown) => {
            skip = state as any;
        };
        const requirePrimary = () => {
            if (!primary) {
                throw new Error('Expected wizard primary override');
            }
            return primary;
        };
        const requireSkip = () => {
            if (!skip) {
                throw new Error('Expected wizard skip override');
            }
            return skip;
        };

        const makeElement = () => React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test',
                authMode: 'password',
            },
            onWizardPrimaryChange: handlePrimaryChange,
            onWizardSkipChange: handleSkipChange,
        });

        const screen = await renderScreen(makeElement());

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        expect(runnerHarness.startSpy).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('remote-ssh-step-execution')).toBeTruthy();

        expect(requireSkip().hidden).not.toBe(true);
        expect(requirePrimary().disabled).toBe(true);
        expect(screen.findByTestId('remote-ssh-step-prompt-password')).toBeTruthy();

        await act(async () => {
            screen.changeTextByTestId('remote-ssh-step-prompt-password', password);
        });
        expect(requirePrimary().disabled).toBe(false);

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        expect(runnerHarness.respondSpy).toHaveBeenCalledExactlyOnceWith(expect.any(String), { password });

        await act(async () => {
            requireSkip().onPress?.();
        });
        expect(runnerHarness.cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('answers remote background service replacement prompts through wizard chrome actions', async () => {
        const runnerHarness = createRunner({
            snapshot: {
                status: 'running',
                currentStepId: 'daemon.service.preflight',
                latestMessage: 'Existing background services detected',
                awaitingInput: true,
                events: [
                    {
                        type: 'prompt',
                        stepId: 'daemon.service.preflight',
                        message: 'Remote machine already has Happier background services. Replace them with the selected release channel?',
                        data: {
                            kind: 'daemon.replaceRemoteBackgroundServices',
                            targetServerUrl: 'https://relay.example.test',
                            targetReleaseChannel: 'preview',
                            services: [
                                { label: 'happier-daemon.stable', releaseChannel: 'stable', targetMode: 'pinned', running: true },
                            ],
                        },
                    },
                ],
                result: null,
            } as any,
        });

        let primary: { label?: string; onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;
        let skip: { label?: React.ReactNode; hidden?: boolean; disabled?: boolean; onPress?: () => void } | null = null;
        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteMachine',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: {
                username: 'dev',
                host: 'example.test',
            },
            onWizardPrimaryChange: (state) => {
                primary = state as any;
            },
            onWizardSkipChange: (state) => {
                skip = state as any;
            },
        }));

        const requirePrimary = () => {
            if (!primary) throw new Error('Expected wizard primary override');
            return primary;
        };
        const requireSkip = () => {
            if (!skip) throw new Error('Expected wizard skip override');
            return skip;
        };

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        expect(screen.findByTestId('remote-ssh-step-prompt-password')).toBeTruthy();
        // Declining stops setup, so the secondary says Cancel like both modals do.
        expect(requireSkip().label).toBe('Cancel');
        expect(requirePrimary().label).toBe('Replace services');

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        expect(runnerHarness.respondSpy).toHaveBeenCalledWith(expect.any(String), { replaceExistingServices: true });
    });

    it.each(['running', 'failed'] as const)('keeps the row of the step it is in while the command line is copied (%s)', async (status) => {
        const failure = 'Remote payload transfer failed (exit 1).';
        const snapshot = {
            status,
            currentStepId: 'ssh.payload.transfer',
            latestMessage: 'Transferring',
            awaitingInput: false,
            events: ['ssh.trust', 'remote.cli.install', 'ssh.transport.ready', 'ssh.payload.transfer']
                .map((stepId) => ({ type: 'progress', stepId, message: stepId })),
            result: status === 'failed'
                ? { ok: false, error: { code: 'remote_command_failed', message: `${failure}\nError: boom\n    at remoteInternals (/tmp/x.js:1:1)` } }
                : null,
        } as any;
        const runnerHarness = createRunner({ snapshot });
        let primary: { onPress: (() => void) | (() => Promise<void>) } | null = null;
        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step', mode: 'remoteRelayHost', relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner, initialDraft: { username: 'dev', host: 'example.test' },
            onWizardPrimaryChange: (state) => { primary = state as any; },
        }));
        for (let press = 0; press < 2; press++) {
            await act(async () => { await primary?.onPress(); });
            await flushHookEffects({ cycles: 3, turns: 3 });
        }
        const items = buildRemoteSshChecklistItems({ mode: 'remoteRelayHost' });
        const rows = mapRemoteSshTaskToChecklistExecution({
            snapshot, items, selectedIds: items.map((item) => item.id), errorTitle: 'Error',
        });
        expect([rows.trust_host?.status, rows.install_cli?.status]).toEqual(['done', status === 'failed' ? 'error' : 'running']);
        // What the other computer's program printed belongs to the row's details, not on the page above Retry.
        if (status === 'failed') expect(screen.getTextContent()).toContain(failure);
        expect(screen.getTextContent()).not.toContain('remoteInternals');
    });

    it('asks a new host key in the one trust sheet, never inline, and continues with the trusted key', async () => {
        const { Modal } = await import('@/modal');
        const shown: { chrome?: { testID?: string }; props?: { onResolve?: (trusted: boolean) => void } }[] = [];
        const show = vi.spyOn(Modal, 'show').mockImplementation(((config: (typeof shown)[number]) => { shown.push(config); return `sheet-${shown.length}`; }) as never);
        onTestFinished(() => show.mockRestore());
        const runnerHarness = createRunner({
            snapshot: {
                status: 'running',
                currentStepId: 'ssh.trust',
                latestMessage: 'Verify the server',
                awaitingInput: true,
                events: [{ type: 'prompt', stepId: 'ssh.trust', message: 'Trust this host?',
                    data: { kind: 'ssh.trustHost', host: 'atlas.example', keyType: 'ssh-ed25519', fingerprint: 'SHA256:p3Ox1q9Z' } }],
                result: null,
            } as any,
        });
        let primary: { label?: string; onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;
        const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteMachine',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: { username: 'dev', host: 'atlas.example' },
            onWizardPrimaryChange: (state) => { primary = state as any; },
        }));
        const pressPrimary = async () => { await act(async () => { await (primary as any)?.onPress?.(); }); };
        await pressPrimary();
        await flushHookEffects({ cycles: 3, turns: 3 });
        await pressPrimary();
        await flushHookEffects({ cycles: 3, turns: 3 });

        // The key is the sheet's: the page shows no fingerprint and no inline Trust.
        expect(shown.filter(config => config.chrome?.testID === 'ssh-host-key-modal')).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain('SHA256:p3Ox1q9Z');
        const startsBefore = runnerHarness.startSpy.mock.calls.length;
        await act(async () => { shown[0]!.props?.onResolve?.(true); });
        await flushHookEffects({ cycles: 3, turns: 3 });
        // Trusting answers the waiting setup, which asked about exactly that key.
        expect(runnerHarness.startSpy.mock.calls.length).toBe(startsBefore);
        expect(runnerHarness.respondSpy).toHaveBeenCalledWith('task-2', { trusted: true });
    });

    it('answers a declined remote release-channel switch instead of cancelling the task', async () => {
        const runnerHarness = createRunner({
            snapshot: {
                status: 'running',
                currentStepId: 'personal_home.release_channel_preflight',
                latestMessage: 'Switch the remote default release channel?',
                awaitingInput: true,
                events: [{
                    type: 'prompt',
                    stepId: 'personal_home.release_channel_preflight',
                    message: 'Switch the remote default release channel?',
                    data: {
                        kind: 'releaseChannel.switchDefaultForSetup',
                        targetReleaseChannel: 'preview',
                        currentDefaultReleaseChannel: 'stable',
                        targetServerUrl: null,
                        managedReleaseChannels: [],
                    },
                }],
                result: null,
            } as any,
        });

        let primary: { label?: string; onPress: (() => void) | (() => Promise<void>); disabled: boolean } | null = null;
        let skip: { label?: React.ReactNode; hidden?: boolean; disabled?: boolean; onPress?: () => void } | null = null;
        await renderScreen(React.createElement(RemoteSshChecklistStep, {
            testID: 'remote-ssh-step',
            mode: 'remoteRelayHost',
            relayUrl: 'https://relay.example.test',
            runner: runnerHarness.runner,
            initialDraft: { username: 'dev', host: 'example.test' },
            onWizardPrimaryChange: (state) => { primary = state as any; },
            onWizardSkipChange: (state) => { skip = state as any; },
        }));

        const requirePrimary = () => {
            if (!primary) throw new Error('Expected wizard primary override');
            return primary;
        };
        const requireSkip = () => {
            if (!skip) throw new Error('Expected wizard skip override');
            return skip;
        };

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });

        expect(requirePrimary().label).toBe('Continue');
        expect(requireSkip().label).toBe('Cancel');

        await act(async () => {
            await (requirePrimary().onPress as any)?.();
        });
        expect(runnerHarness.respondSpy).toHaveBeenCalledWith(expect.any(String), { switchDefaultReleaseChannel: true });
        runnerHarness.respondSpy.mockClear();

        await act(async () => {
            requireSkip().onPress?.();
        });

        expect(runnerHarness.respondSpy).toHaveBeenCalledWith(expect.any(String), { switchDefaultReleaseChannel: false });
        expect(runnerHarness.cancelSpy).not.toHaveBeenCalled();
    });

    describe('after a set-up question ended the run', () => {
        const passwordQuestion = { kind: 'ssh.password', target: 'dev@atlas.example' };
        const trustQuestion = { kind: 'ssh.trustHost', host: 'atlas.example', keyType: 'ssh-ed25519', fingerprint: 'SHA256:p3Ox1q9Z' };
        const replaceQuestion = { kind: 'daemon.replaceRemoteBackgroundServices', targetServerUrl: null, targetReleaseChannel: 'preview',
            services: [{ label: 'happier-daemon.stable', releaseChannel: 'stable', mode: 'user' }] };
        const channelQuestion = { kind: 'releaseChannel.switchDefaultForSetup', targetReleaseChannel: 'preview',
            currentDefaultReleaseChannel: 'stable', targetServerUrl: null, managedReleaseChannels: [] };

        async function openRunningSetup(mode: 'remoteMachine' | 'remoteRelayHost' = 'remoteRelayHost') {
            const { Modal } = await import('@/modal');
            const sheets: { chrome?: { testID?: string }; props?: { onResolve?: (trusted: boolean) => void } }[] = [];
            const show = vi.spyOn(Modal, 'show').mockImplementation(((config: (typeof sheets)[number]) => { sheets.push(config); return `sheet-${sheets.length}`; }) as never);
            onTestFinished(() => show.mockRestore());
            const manual = createManualSystemTaskRunner('tauri');
            const chrome: { primary: any; skip: any; back: any } = { primary: null, skip: null, back: null };
            const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
                testID: 'remote-ssh-step', mode, relayUrl: 'https://relay.example.test', runner: manual.runner,
                initialDraft: { username: 'dev', host: 'atlas.example' },
                onWizardPrimaryChange: (state) => { chrome.primary = state; },
                onWizardSkipChange: (state) => { chrome.skip = state; },
                onWizardBackChange: (state) => { chrome.back = state; },
            }));
            const press = async (button: 'primary' | 'skip' | 'back') => {
                await act(async () => { await chrome[button]?.onPress?.(); });
                await flushHookEffects({ cycles: 3, turns: 3 });
            };
            // A computer without saved SSH hosts opens on its form once the search ended.
            const searches = manual.bridge.start.mock.calls.length;
            for (let index = 1; index <= searches; index += 1) {
                await act(async () => { manual.emitResult(`personal-home-task-${index}`, { protocolVersion: 1, taskId: `personal-home-task-${index}`, ok: true, data: { suggestions: [] } }); });
            }
            await flushHookEffects({ cycles: 3, turns: 3 });
            await press('primary');
            await press('primary');
            const lastTaskId = () => `personal-home-task-${manual.bridge.start.mock.calls.length}`;
            const ask = async (data: Record<string, unknown>) => {
                await act(async () => { manual.emitEvent(lastTaskId(), { type: 'prompt', stepId: 'ssh.hostTrust', message: 'Question', data }); });
                await flushHookEffects({ cycles: 3, turns: 3 });
            };
            const fail = async (code: string, message = 'The run ended.') => {
                const taskId = lastTaskId();
                await act(async () => { manual.emitResult(taskId, { protocolVersion: 1, taskId, ok: false, error: { code, message } }); });
                await flushHookEffects({ cycles: 3, turns: 3 });
            };
            return { manual, chrome, screen, sheets, press, ask, fail, starts: () => manual.bridge.start.mock.calls.length };
        }

        it.each(['host key', 'password'] as const)('offers Retry when the %s question was cancelled', async (question) => {
            const setup = await openRunningSetup();
            await setup.ask(question === 'password' ? passwordQuestion : trustQuestion);
            if (question === 'password') await setup.press('skip');
            else await act(async () => { setup.sheets.at(-1)!.props?.onResolve?.(false); });
            expect(setup.manual.bridge.cancel).toHaveBeenCalledTimes(1);
            await setup.fail('cancelled');
            const { t } = await import('@/text');
            expect(setup.screen.getTextContent()).toContain(t('status.canceled'));
            expect(setup.screen.findAllByProps({ children: t('common.error') })).toHaveLength(0);
            expect(setup.chrome.primary).toMatchObject({ label: 'Retry', disabled: false });
            const before = setup.starts();
            await setup.press('primary');
            expect(setup.starts()).toBe(before + 1);
        });

        it.each([
            [replaceQuestion, 'service_reconciliation_declined'],
            [channelQuestion, 'release_channel_switch_declined'],
        ])('shows a refused %o and offers Retry, not the old question', async (question, code) => {
            const setup = await openRunningSetup();
            await setup.ask(question);
            await setup.press('skip');
            await setup.fail(code);
            const { resolveSystemTaskFailureMessage } = await import('@/components/systemTasks/resolveSystemTaskFailureMessage');
            const { t } = await import('@/text');
            expect(setup.chrome.primary).toMatchObject({ label: 'Retry', disabled: false });
            expect(setup.chrome.skip).toEqual({ hidden: true });
            expect(setup.screen.getTextContent()).toContain(resolveSystemTaskFailureMessage({ code })!);
            expect(setup.screen.getTextContent()).not.toContain(t('setupOnboarding.remoteSshChecklist.completeSubtitleMachine'));
            const before = setup.starts();
            await setup.press('primary');
            expect(setup.starts()).toBe(before + 1);
        });

        it.each(['Retry', 'Back to the plan'] as const)('asks for a refused password again after %s instead of sending it again', async (way) => {
            const setup = await openRunningSetup();
            await setup.ask(passwordQuestion);
            await act(async () => { setup.screen.changeTextByTestId('remote-ssh-step-prompt-password', 'wrong'); });
            await setup.press('primary');
            expect(setup.manual.bridge.respond).toHaveBeenLastCalledWith(expect.any(String), { password: 'wrong' });
            await setup.fail('ssh_authentication_failed');
            expect(setup.screen.findByTestId('remote-ssh-step-prompt-password')).toBeNull();
            expect(setup.chrome.primary).toMatchObject({ label: 'Retry', disabled: false });
            if (way === 'Back to the plan') {
                await setup.press('back');
                expect(setup.screen.findByTestId('remote-ssh-step-execution')).toBeNull();
            }
            const before = setup.starts();
            setup.manual.bridge.respond.mockClear();
            await setup.press('primary');
            expect(setup.starts()).toBe(before + 1);
            expect(JSON.stringify(setup.manual.bridge.start.mock.calls.at(-1))).not.toContain('wrong');
            await setup.ask(passwordQuestion);
            // The server's question is there again, empty, and nothing answered it for the person.
            expect(setup.screen.findByTestId('remote-ssh-step-prompt-password')).toBeTruthy();
            expect(setup.chrome.primary).toMatchObject({ disabled: true });
            expect(setup.manual.bridge.respond).not.toHaveBeenCalled();
        });

        it('asks a host key again on a desktop run that ended at that question, and declining returns to the plan', async () => {
            const setup = await openRunningSetup('remoteMachine');
            await setup.ask(trustQuestion);
            await setup.fail('prompt_required');
            const before = setup.starts();
            await act(async () => { setup.sheets.at(-1)!.props?.onResolve?.(false); });
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(setup.screen.findByTestId('remote-ssh-step-execution')).toBeNull();
            expect(setup.chrome.primary).toMatchObject({ disabled: false });
            await setup.press('primary');
            expect(setup.starts()).toBe(before + 1);
        });
    });

    describe('the steps of a Home made on another computer', () => {
        const ROWS = ['trust_host', 'install_cli', 'install_relay_runtime', 'start_home', 'connect_home'] as const;
        const PLAN_ROWS = ROWS.slice(0, 3);

        async function startHome() {
            const manual = createManualSystemTaskRunner('tauri');
            let primary: { onPress?: () => unknown } | null = null;
            const headings: ({ title: string; subtitle: string } | null)[] = [];
            const screen = await renderScreen(React.createElement(RemoteSshChecklistStep, {
                testID: 'remote-ssh-step', mode: 'remoteRelayHost', relayUrl: 'https://relay.example.test', runner: manual.runner,
                initialDraft: { username: 'dev', host: 'atlas.example' },
                onWizardPrimaryChange: (state) => { primary = state as typeof primary; },
                onHeadingChange: (heading) => { headings.push(heading); },
            }));
            const settle = () => flushHookEffects({ cycles: 3, turns: 3 });
            for (let index = 1, searches = manual.bridge.start.mock.calls.length; index <= searches; index += 1) {
                await act(async () => { manual.emitResult(`personal-home-task-${index}`, { protocolVersion: 1, taskId: `personal-home-task-${index}`, ok: true, data: { suggestions: [] } }); });
            }
            await settle();
            for (let press = 0; press < 2; press += 1) {
                await act(async () => { await primary?.onPress?.(); });
                await settle();
            }
            const taskId = `personal-home-task-${manual.bridge.start.mock.calls.length}`;
            const row = (id: string) => screen.findByTestId(`remote-ssh-step-execution-row-${id}`);
            const textOf = (testID: string) => { const node = screen.findByTestId(testID); return node ? screen.getTextContent(node) : ''; };
            return {
                screen, headings, textOf,
                step: async (stepId: string, message = stepId) => {
                    await act(async () => { manual.emitEvent(taskId, { type: 'progress', stepId, message }); });
                    await settle();
                },
                fail: async (message: string) => {
                    await act(async () => { manual.emitResult(taskId, { protocolVersion: 1, taskId, ok: false, error: { code: 'remote_command_failed', message } }); });
                    await settle();
                },
                rows: () => ROWS.filter((id) => row(id)),
                running: () => ROWS.filter((id) => row(id)?.props.accessibilityState?.busy),
                title: (id: string) => textOf(`remote-ssh-step-execution-row-${id}-title`),
                status: (id: string) => screen.findByTestId(`remote-ssh-step-execution-row-${id}-status-slot`)?.props.accessibilityLabel,
                announced: () => textOf('remote-ssh-step-step-announcement'),
            };
        }

        it('moves one line at a time, only forward, and says each new one', async () => {
            const home = await startHome();
            const stream: readonly (readonly [stepId: string, running: (typeof ROWS)[number]])[] = [
                ['ssh.trust', 'trust_host'],
                ['remote.cli.install', 'install_cli'],
                ['ssh.payload.prepare', 'install_cli'],
                ['ssh.payload.transfer', 'install_cli'],
                ['personal_home.create', 'install_relay_runtime'],
                // The copy of the command line and the next step overlap.
                ['ssh.payload.installed', 'install_relay_runtime'],
                ['remote.cli.install', 'install_relay_runtime'],
                ['personal_home.acquire', 'install_relay_runtime'],
                ['personal_home.verify_payload', 'install_relay_runtime'],
                ['personal_home.a_step_of_tomorrow', 'install_relay_runtime'],
                ['personal_home.unpack_payload', 'install_relay_runtime'],
                ['relay.install', 'install_relay_runtime'],
                ['relay.start', 'start_home'],
                ['relay.install', 'start_home'],
                ['personal_home.close_signup', 'start_home'],
                ['personal_home.register_computer', 'connect_home'],
                ['daemon_install', 'connect_home'],
                ['personal_home.connect', 'connect_home'],
            ];
            for (const [stepId, running] of stream) {
                await home.step(stepId);
                expect([stepId, home.running()]).toEqual([stepId, [running]]);
                if (running !== 'trust_host') expect([stepId, home.announced()]).toEqual([stepId, home.title(running)]);
                expect(home.title(running)).not.toBe('');
            }
            expect(home.rows()).toEqual([...ROWS]);
            expect(home.headings.at(-1)?.subtitle).toContain('few minutes');
        });

        it('goes on when the Home is already installed there', async () => {
            const home = await startHome();
            for (const stepId of ['ssh.trust', 'remote.cli.install', 'personal_home.create', 'relay.start']) await home.step(stepId);
            expect(home.running()).toEqual(['start_home']);
            expect(home.status('install_relay_runtime')).toBe('Done');
        });

        it('keeps the three lines of the plan with a command line that reports none of it', async () => {
            const home = await startHome();
            for (const stepId of ['ssh.trust', 'remote.cli.install', 'personal_home.create']) await home.step(stepId);
            expect([home.rows(), home.running()]).toEqual([[...PLAN_ROWS], ['install_relay_runtime']]);
            await home.step('personal_home.connect');
            expect([home.rows(), home.running()]).toEqual([[...PLAN_ROWS], ['install_relay_runtime']]);
        });

        it('marks the line it stopped at, keeps the reason and opens that line\'s details', async () => {
            const home = await startHome();
            for (const stepId of ['ssh.trust', 'remote.cli.install', 'personal_home.create', 'relay.install']) await home.step(stepId);
            await home.step('relay.start', 'Starting the Home service');
            await home.fail('The Home did not answer on port 53443.');
            expect(home.running()).toEqual([]);
            expect(ROWS.filter((id) => home.status(id) === 'Error')).toEqual(['start_home']);
            expect(ROWS.filter((id) => home.status(id) === 'Done')).toEqual([...PLAN_ROWS]);
            expect(home.screen.getTextContent()).toContain('The Home did not answer on port 53443.');
            expect(home.screen.findAll((node) => node.props?.accessibilityRole === 'alert').length).toBeGreaterThan(0);

            await home.screen.pressByTestIdAsync('remote-ssh-step-execution-row-start_home-details-toggle');
            expect(home.textOf('remote-ssh-step-execution-row-start_home-details')).toContain('Starting the Home service');
        });
    });
});
