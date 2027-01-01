import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createExpoVectorIconsMock,
    createExpoRouterMock,
    createReactNavigationNativeMock,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { installTranscriptCommonModuleMocks, resetTranscriptCommonModuleMockState } from '@/components/sessions/transcript/transcriptTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const platformState = vi.hoisted(() => ({
    os: 'ios' as 'ios' | 'web',
}));

const renamePrompt = vi.hoisted(() => vi.fn(async () => null));

installTranscriptCommonModuleMocks({
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: { prompt: renamePrompt } }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() {
                    return platformState.os;
                },
                select: (values: any) =>
                    platformState.os === 'web'
                        ? values?.web ?? values?.default ?? null
                        : values?.ios ?? values?.default ?? null,
            },
            View: 'View',
            Text: 'Text',
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    header: { background: '#fff', tint: '#111' },
                    surface: '#fff',
                    surfaceHigh: '#f5f5f5',
                    divider: '#ddd',
                    textSecondary: '#666',
                    shadow: { color: '#000', opacity: 0.2 },
                },
            },
        });
    },
});

const safeAreaState = vi.hoisted(() => ({
    insets: { top: 0, bottom: 0, left: 0, right: 0 },
    initial: { insets: { top: 0, bottom: 0, left: 0, right: 0 } },
}));

vi.mock('react-native-safe-area-context', async () => {
    const React = await import('react');
    return {
        useSafeAreaInsets: () => safeAreaState.insets,
        SafeAreaInsetsContext: React.createContext(safeAreaState.insets),
        initialWindowMetrics: safeAreaState.initial,
    };
});

vi.mock('expo-router/build/react-navigation/native/index', () => createReactNavigationNativeMock({
    navigation: { goBack: vi.fn() },
}));

const taskPagePush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', () => createExpoRouterMock({ router: { push: taskPagePush } }).module);

vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
    useHeaderHeight: () => 44,
}));

vi.mock('@expo/vector-icons', async () => createExpoVectorIconsMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));

const saveBotFace = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ ok: true as const, result: {} })));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...actual,
        createFrontDoorActionExecute: (...options: Parameters<typeof actual.createFrontDoorActionExecute>) => {
            const execute = actual.createFrontDoorActionExecute(...options);
            return Object.assign(
                (...args: Parameters<typeof execute>) => args[0] === 'session.bot.face.set' ? saveBotFace(args[1]) : execute(...args),
                execute,
            );
        },
    };
});

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: (props: any) => React.createElement('Avatar', props),
}));

vi.mock('@/components/ui/layout/layout', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/layout/layout')>();
    return {
        ...actual,
        // `layout`'s width getters read the stored content-width preference; spreading them would
        // run those reads while the storage module is still initializing. Inherit them lazily.
        layout: Object.defineProperty(Object.create(actual.layout), 'headerMaxWidth', { value: 1024 }),
        useLayoutMaxWidth: () => 1024,
    };
});


// Configure the native boundary before the store can load and cache its platform graph.
const { storage } = await import('@/sync/domains/state/storage');
const { SessionPaneHeader } = await import('./SessionPaneHeader');

describe('SessionPaneHeader', () => {
    afterEach(async () => {
        await standardCleanup();
        resetTranscriptCommonModuleMockState();
        saveBotFace.mockClear();
        storage.setState(storage.getInitialState(), true);
        platformState.os = 'ios';
        safeAreaState.insets.top = 0;
        safeAreaState.initial.insets.top = 0;
    });

    // The header's leading slot is a person's preference. `agentLogo` with no resolvable agent renders
    // nothing rather than quietly falling back to the avatar, which would override a choice already made.
    async function renderWithIdentity(
        mode: 'avatar' | 'agentLogo' | 'none',
        props: Omit<React.ComponentProps<typeof SessionPaneHeader>, 'title'> = {
            avatarId: 'avatar-1',
            agentIdentity: React.createElement('AgentIdentityFixture', { testID: 'fixture-agent-identity' }),
        },
    ) {
        await act(async () => {
            storage.setState({ settings: { ...storage.getState().settings, sessionHeaderIdentityDisplay: mode } });
        });
        return renderScreen(<SessionPaneHeader title="Title" {...props} />);
    }

    it('drops the place rather than cutting it to a letter beside the state it gives way to', async () => {
        const { SessionPaneHeader } = await import('./SessionPaneHeader');
        const screen = await renderScreen(
            <SessionPaneHeader title="New chat" subtitle="Cursor Cloud" subtitleState="Not end-to-end encrypted" />);
        const layout = async (testID: string, width: number) => act(async () => {
            screen.findHostByTestId(testID)!.props.onLayout({ nativeEvent: { layout: { width, height: 20, x: 0, y: 0 } } });
        });
        await layout('session-header-subtitle-state', 138);
        await layout('session-header-title-row', 154);
        expect(screen.findByTestId('session-header-subtitle')).toBeNull();
        expect(screen.getTextContent()).toContain('Not end-to-end encrypted');
        expect(screen.getTextContent()).not.toContain('·');
        await layout('session-header-title-row', 600);
        expect(screen.findByTestId('session-header-subtitle')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Cursor Cloud · Not end-to-end encrypted');
    });

    it('leads with the identity the person chose, and nothing when the chosen mark cannot resolve', async () => {
        let screen = await renderWithIdentity('avatar');
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(1);
        expect(screen.findByTestId('fixture-agent-identity')).toBeNull();
        await screen.unmount();
        screen = await renderWithIdentity('agentLogo');
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(0);
        expect(screen.findAllByTestId('fixture-agent-identity')).toHaveLength(1);
        await screen.unmount();
        screen = await renderWithIdentity('none');
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-avatar')).toHaveLength(0);
        await screen.unmount();
        screen = await renderWithIdentity('agentLogo', { avatarId: 'avatar-1' });
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-avatar')).toHaveLength(0);
    });

    it.each(['avatar', 'agentLogo', 'none'] as const)('opens one face chooser from Wear with the %s identity', async (mode) => {
        const { requestBotFaceWear } = await import('@/components/sessions/bots/botFaceWearIntent');
        const sessionId = `wear-${mode}`;
        const face = { style: 'pixel' as const, seed: sessionId };
        const pet = { kind: 'builtIn' as const, petId: 'milo' };
        const screen = await renderWithIdentity(mode, {
            botFace: { seed: sessionId, face },
            editBotFace: { sessionId, serverId: 'server-a' },
            agentIdentity: React.createElement('AgentIdentityFixture', { testID: 'fixture-agent-identity' }),
        });
        expect(screen.findHostByTestId('bot-face-picker')).toBeNull();
        await act(async () => { requestBotFaceWear(sessionId, pet); });

        const picker = screen.findHostByTestId('bot-face-picker');
        expect(picker).not.toBeNull();
        expect(screen.root.findAllByType(picker!.type).filter(node => node.props.testID === 'bot-face-picker')).toHaveLength(1);
        expect(saveBotFace).toHaveBeenCalledExactlyOnceWith({ sessionId, face: { ...face, pet } });
        expect(Boolean(screen.findHostByTestId('bot-face-mark'))).toBe(mode === 'avatar');
        expect(Boolean(screen.findByTestId('fixture-agent-identity'))).toBe(mode === 'agentLogo');
        expect(storage.getState().settings.sessionHeaderIdentityDisplay).toBe(mode);
    });

    it('does not open a face chooser from Wear for a read-only header', async () => {
        const { requestBotFaceWear } = await import('@/components/sessions/bots/botFaceWearIntent');
        const screen = await renderWithIdentity('none', { botFace: { seed: 'wear-read-only', face: null } });
        await act(async () => { requestBotFaceWear('wear-read-only', { kind: 'builtIn', petId: 'milo' }); });
        expect(screen.findHostByTestId('bot-face-picker')).toBeNull();
        expect(saveBotFace).not.toHaveBeenCalled();
    });

    it('puts the role chip on the facts line, compact while the band runs short', async () => {
        // The title row holds the mark and the title only; the role is a badge on the line beneath (owner, 2026-12-01).
        // A role chip cut to "O…" reads broken: when the band compacts its controls, the chip is its mark.
        const { SessionHeaderTitleAccessoryCompactContext } = await import('./sessionHeaderTitleCompact');
        function Accessory() {
            const compact = React.useContext(SessionHeaderTitleAccessoryCompactContext);
            return React.createElement('Text', null, compact ? 'MARK' : 'Orchestrator');
        }
        const screen = await renderScreen(<SessionPaneHeader title="Payments v2 rollout" subtitle="payments-api" titleAccessory={<Accessory />} rightElement={React.createElement('Text', null, 'Important')} />);
        expect(screen.findHostByTestId('session-header-title-row')!.findAll((node) => node.props.children === 'Orchestrator')).toHaveLength(0);
        expect(screen.findHostByTestId('session-header-metadata')!.findAll((node) => node.props.children === 'Orchestrator').length).toBeGreaterThan(0);
        const layout = async (testID: string, width: number) => {
            await act(async () => {
                screen.findHostByTestId(testID)!.props.onLayout({ nativeEvent: { layout: { width, height: 20, x: 0, y: 0 } } });
            });
        };
        await layout('session-header.actions', 180);
        await layout('session-header.root', 320);
        expect(screen.getTextContent()).toContain('MARK');
        await layout('session-header.root', 900);
        expect(screen.getTextContent()).toContain('Orchestrator');
    });

    it('compacts its controls rather than cutting the title when the band runs short', async () => {
        const { useDetailsTabHeaderActionsCompact } = await import('@/components/appShell/panes/details/header/DetailsTabHeader');
        function Controls() {
            return React.createElement('Text', null, useDetailsTabHeaderActionsCompact() ? '2' : '2 need you');
        }
        const screen = await renderScreen(<SessionPaneHeader title="Fix settings modal remount" rightElement={<Controls />} />);
        const layout = async (testID: string, width: number) => {
            await act(async () => {
                screen.findHostByTestId(testID)!.props.onLayout({ nativeEvent: { layout: { width, height: 20, x: 0, y: 0 } } });
            });
        };
        await layout('session-header.actions', 180);
        await layout('session-header.root', 900);
        expect(screen.getTextContent()).toContain('2 need you');
        await layout('session-header.root', 320);
        expect(screen.getTextContent()).not.toContain('2 need you');
        await layout('session-header.root', 900);
        expect(screen.getTextContent()).toContain('2 need you');
    });

    it('restores Follow when the guest pill leaves at the same header width', async () => {
        const { useDetailsTabHeaderActionsCompact } = await import('@/components/appShell/panes/details/header/DetailsTabHeader');
        function Controls({ showGuest }: { showGuest: boolean }) {
            const compact = useDetailsTabHeaderActionsCompact();
            return <>
                {showGuest ? React.createElement('Text', null, 'Guest') : null}
                {!compact ? React.createElement('Text', null, 'Follow') : null}
            </>;
        }
        const header = (showGuest: boolean) => <SessionPaneHeader title="Fix settings modal remount" rightElement={<Controls showGuest={showGuest} />} />;
        const screen = await renderScreen(header(true));
        const layout = async (testID: string, width: number) => {
            await act(async () => {
                screen.findHostByTestId(testID)!.props.onLayout?.({ nativeEvent: { layout: { width, height: 20, x: 0, y: 0 } } });
            });
        };
        await layout('session-header.actions', 180);
        await layout('session-header.root', 320);
        await layout('session-header.actions', 120);
        expect(screen.getTextContent()).not.toContain('Follow');

        await screen.update(header(false));
        await layout('session-header.actions', 40);
        await layout('session-header.actions', 100);
        expect(screen.getTextContent()).toContain('Follow');
    });

    it('keeps the storage badge and folds the Agent badge when the header compacts', async () => {
        const screen = await renderScreen(<SessionPaneHeader title="ALPHA project handoff"
            subtitle="worktrees/alpha-handoff-2026" badges={['External', 'Codex']}
            rightElement={React.createElement('Text', null, 'Session actions')} />);
        const metadata = () => screen.findHostByTestId('session-header-metadata')!;
        const layout = async (testID: string, width: number) => {
            await act(async () => {
                screen.findHostByTestId(testID)!.props.onLayout({ nativeEvent: { layout: { width, height: 20, x: 0, y: 0 } } });
            });
        };
        await layout('session-header.actions', 180);
        await layout('session-header.root', 320);
        expect(metadata().findAll(node => node.props.accessibilityLabel === 'External').length).toBeGreaterThan(0);
        expect(metadata().findAll(node => node.props.accessibilityLabel === 'Codex')).toHaveLength(0);
        expect(screen.findHostByTestId('session-header-subtitle')).toBeTruthy();

        await layout('session-header.root', 900);
        expect(metadata().findAll(node => node.props.accessibilityLabel === 'Codex').length).toBeGreaterThan(0);
    });

    it('keeps a phone navigation band: Back below the status bar, with session metadata', async () => {
        safeAreaState.initial.insets.top = 22;
        const onBack = vi.fn();
        const screen = await renderScreen(<SessionPaneHeader title="Title" badges={['Direct']} onBackPress={onBack} />);
        expect(screen.getTextContent()).toContain('Direct');
        await screen.pressByTestIdAsync('session-header-back');
        expect(onBack).toHaveBeenCalledOnce();
        const band = screen.findHostByTestId('session-header')!;
        const flat = ([] as unknown[]).concat(band.props.style ?? []).flat(Infinity) as Array<Record<string, unknown> | null>;
        expect(flat.some((style) => style?.paddingTop === 22)).toBe(true);
    });

    it('keeps storage and host metadata below the session title alongside its subtitle', async () => {
        const badges = ['Direct', 'Claude · workstation-with-a-very-long-hostname'];
        const screen = await renderScreen(<SessionPaneHeader title="Investigate the session header"
            badges={badges} subtitle="~/projects/happier" onBackPress={() => {}} />);
        const titleRow = screen.findHostByTestId('session-header-title-row')!;
        for (const badge of badges) {
            expect(titleRow.findAll((node) => String(node.type) === 'Text' && node.props.children === badge)).toHaveLength(0);
        }
        const metadata = screen.findHostByTestId('session-header-metadata')!;
        expect(metadata).toBeTruthy();
        const text = screen.getTextContent();
        expect(text.indexOf('~/projects/happier')).toBeLessThan(text.indexOf('Direct'));
        for (const [index, badge] of badges.entries()) {
            const label = screen.findHostByTestId(`session-header-badge:${index}:label`)!;
            expect(label.props.numberOfLines).toBe(1);
            expect(screen.findHostByTestId(`session-header-badge:${index}`)?.props.accessibilityLabel).toBe(badge);
        }
        expect(metadata.findAll((node) => node.props.testID === 'session-header-subtitle').length).toBeGreaterThan(0);
    });

    type LinkedTaskFixture = Readonly<{
        sessionId: string;
        serverId: string;
        key: string;
        pluginId: string;
        taskSession: Readonly<{ sessionId: string; scope: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope }>;
        setItem: ReturnType<typeof import('@/dev/testkit/fixtures/workItemsPlugin').createExternalWorkItemsPluginFixture>['setItem'];
        present: (header: React.ReactElement) => React.ReactElement;
        /** Live link discoveries the source's own runtime answered. */
        discoveries: () => number;
        /** Another plugin's client executable commits beside this source's unchanged registration. */
        registerUnrelatedPlugin: () => Promise<void>;
    }>;

    /** One Task linked to the presented Session and one linked elsewhere, through the installed Work Items owner. */
    async function withLinkedTaskFixture(run: (fixture: LinkedTaskFixture) => Promise<void>) {
        platformState.os = 'web';
        const { PluginContributesV2Schema } = await import('@happier-dev/protocol/plugins/contributions/v2');
        const { buildWorkBoardItemKeyV1 } = await import('@happier-dev/protocol/boards/workBoardV1');
        const { createExternalWorkItemsPluginFixture, createWorkItemsAccountFixture } = await import('@/dev/testkit/fixtures/workItemsPlugin');
        const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
        const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const appShell = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { SessionSurfacePresenceProvider } = await import('../sessionSurfacePresence');
        const sessionId = 'linked-session';
        const serverId = 'home';
        const controller = new AbortController();
        const { accountLifetime } = createWorkItemsAccountFixture(serverId, controller.signal);
        const fixture = createExternalWorkItemsPluginFixture({
            linked: { title: 'Reconcile invoices', category: 'started', linkedSessions: [{ serverId, sessionId }],
                page: { pageId: 'tasks', subPath: 'selected/invoices' } },
            unrelated: { title: 'Unrelated task', category: 'started', linkedSessions: [{ serverId, sessionId: 'other-session' }],
                page: { pageId: 'tasks', subPath: 'selected/other' } },
        });
        const { id: pluginId, version: pluginVersion } = fixture.plugin.manifest;
        const findLinked = vi.spyOn(fixture.runtime, 'findLinked');
        const contributes = PluginContributesV2Schema.parse(fixture.plugin.manifest.contributes);
        const target = { ...fixture.client, platform: 'web' as const };
        const executionOrigin = { serverIdentityId: 'srv_header_work', materializationRef: { pluginId, machineId: 'machine', materializationId: 'current' } };
        const occurrenceId = 'current';
        const source = { id: `${pluginId}/work-items`, pluginId, pluginVersion, occurrenceId,
            definition: contributes.workItems[0]!, executionOrigin };
        // The Account registry publication and the installed artifact bytes are the test boundaries.
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, workItemsById: { [source.id]: source } };
        const snapshot: import('@/components/appShell/plugins/AppShellPluginUiProjection').AppShellPluginUiProjectionValue = {
            pluginUiProjection: projection, accountLifetime, interactionEnabled: true, pluginBrowserProjection: null,
            phase: 'current', machineId: 'machine', serverId, platform: 'web', clientExecutableActivation: { status: 'ready' },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
        };
        const spy = vi.spyOn(appShell, 'useAppShellPluginUiProjection').mockImplementation(((selector?: (value: typeof snapshot) => unknown) =>
            selector ? selector(snapshot) : snapshot) as typeof appShell.useAppShellPluginUiProjection);
        const composition = getInstalledPluginUiClientExecutableComposition();
        const cache = createPluginReactNativeBundleCache();
        const identity = { pluginId, contributionId: 'work-items', artifactId: target.artifactId, platform: target.platform,
            artifactDigest: `sha256:${'a'.repeat(64)}` as const };
        cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new Uint8Array([0]) });
        const activation = { pluginId, pluginVersion, contributes, target, executionOrigin, occurrenceId,
            hostUiApiRange: '^1.0.0', authority: { serverId, machineId: 'machine' }, cache, identity,
            moduleReference: { exportName: target.exportName }, accountLifetime, isCurrent: accountLifetime.isCurrent,
            backend: { backendId: 'commonJs' as const, available: true, async loadInstalledBundle() { return fixture.activateClient; } },
        };
        const registerUnrelatedPlugin = async () => {
            const other = createExternalWorkItemsPluginFixture({});
            const otherManifest = { ...other.plugin.manifest, id: 'com.acme.other-work' };
            const otherOrigin = { ...executionOrigin, materializationRef: { ...executionOrigin.materializationRef, pluginId: otherManifest.id } };
            const otherIdentity = { ...identity, pluginId: otherManifest.id, artifactDigest: `sha256:${'b'.repeat(64)}` as const };
            cache.putInstalledArtifact({ identity: otherIdentity, format: 'plainJs', bytes: new Uint8Array([0]) });
            expect(await composition.reconcile([activation, { ...activation, pluginId: otherManifest.id,
                executionOrigin: otherOrigin, identity: otherIdentity,
                backend: { backendId: 'commonJs' as const, available: true, async loadInstalledBundle() { return other.activateClient; } },
            }])).toMatchObject([{ result: { ok: true } }, { result: { ok: true } }]);
        };
        try {
            expect(await composition.reconcile([activation])).toMatchObject([{ result: { ok: true } }]);
            await run({
                sessionId, serverId, pluginId, setItem: fixture.setItem, discoveries: () => findLinked.mock.calls.length,
                registerUnrelatedPlugin,
                key: buildWorkBoardItemKeyV1({ kind: 'task', pluginId, qualifiedId: { serverId, id: 'linked' } }),
                taskSession: { sessionId, scope: accountLifetime.scope },
                present: header => <SessionSurfacePresenceProvider sessionId={sessionId} focusedOverride visibleOverride
                    sceneActive routeAnchorOverride={null} presentedWhileVisible>{header}</SessionSurfacePresenceProvider>,
            });
        } finally {
            spy.mockRestore();
            controller.abort();
            await composition.unload();
            taskPagePush.mockClear();
        }
    }

    it('opens the source-owned page for a task linked to the presented Session', async () => {
        const { SessionViewLiveStatusPaneHeader } = await import('./SessionViewLiveStatusPaneHeader');
        await withLinkedTaskFixture(async ({ key, pluginId, setItem, taskSession, present }) => {
            const screen = await renderScreen(present(
                <SessionViewLiveStatusPaneHeader title="Investigate invoices" subtitle="~/work" taskSession={taskSession} />));
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Reconcile invoices'));
                expect(screen.getTextContent()).not.toContain('Unrelated task');
                await screen.pressByTestIdAsync(`session-header-task-chip:${key}`);
                expect(taskPagePush).toHaveBeenCalledWith(`/plugins/${pluginId}/tasks/selected/invoices`);
                await act(async () => setItem('linked', { title: 'Reconcile invoices', category: 'started', linkedSessions: [] }));
                await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Reconcile invoices'));
            } finally { await screen.unmount(); }
        });
    });

    it('keeps its one live link read when another plugin registers beside the unchanged source', async () => {
        const { SessionViewLiveStatusPaneHeader } = await import('./SessionViewLiveStatusPaneHeader');
        const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
        await withLinkedTaskFixture(async ({ taskSession, present, discoveries, registerUnrelatedPlugin }) => {
            const screen = await renderScreen(present(
                <SessionViewLiveStatusPaneHeader title="Investigate invoices" subtitle="~/work" taskSession={taskSession} />));
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Reconcile invoices'));
                expect(discoveries()).toBe(1);
                const revision = getInstalledPluginUiClientExecutableComposition().revision();
                await act(async () => { await registerUnrelatedPlugin(); });
                expect(getInstalledPluginUiClientExecutableComposition().revision()).toBeGreaterThan(revision);
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
                expect(screen.getTextContent()).toContain('Reconcile invoices');
                expect(discoveries()).toBe(1);
            } finally { await screen.unmount(); }
        });
    });

    // Owner rulings (UI refinements delta 12, then its 600 px follow-up): the header folds by its own measured
    // row, not the viewport. When the Task chip would take more of the title column than it leaves, it becomes
    // one ⋯ row opening the same page; a 600 px desktop pane and a 390 px phone take the same path.
    it('folds linked Tasks into the header overflow when its measured column is short and keeps the chip when it fits', async () => {
        const { SessionViewLiveStatusPaneHeader } = await import('./SessionViewLiveStatusPaneHeader');
        const { resolveSessionViewHeaderProps } = await import('./resolveSessionViewHeaderProps');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { t } = await import('@/text');
        const { withPopoverWebGlobals } = await import('@/dev/testkit');
        const restorePopoverGlobals = withPopoverWebGlobals();
        try { await withLinkedTaskFixture(async ({ sessionId, serverId, key, pluginId, taskSession, present, setItem }) => {
            const session = createSessionFixture({ id: sessionId, serverId, metadata: { path: '/tmp/invoices', host: 'test-host' } });
            const header = () => resolveSessionViewHeaderProps({
                isDataReady: true, session, sessionId, paneScopeId: 'pane-1', taskSession,
                sessionInfoHref: `/session/${sessionId}/info`, sessionRunsHref: `/session/${sessionId}/runs`,
                sessionAutomationsHref: `/session/${sessionId}/automations`,
                sessionExecutionRunsSupported: false, showAutomations: false, shouldShowSubagentsButton: false,
                workSummary: { outstanding: 1, needsYou: 1, stalled: 0, sessions: 1, runs: 0 },
                navigateWithBlurOnWeb: action => action(), handleHeaderExtraItemSelect: () => false,
                router: { push: () => {}, navigate: () => {} }, actionIconColor: '#000', headerTintColor: '#000',
                statusErrorColor: '#f00', externalSessionRuntime: null,
            });
            const taskRowId = `header.task:${key}`;
            const chipID = `session-header-task-chip:${key}`;
            // The layout boundary: what the browser measured for the title column and the chip's own width.
            const layout = async (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string, width: number) => {
                await act(async () => {
                    for (const node of screen.findAllByTestId(testID)) node.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } } });
                });
            };
            const renderMeasured = async (columnPx: number) => {
                const screen = await renderScreen(present(<SessionViewLiveStatusPaneHeader {...header()} />));
                await vi.waitFor(() => expect(screen.findAllByTestId(chipID).length).toBeGreaterThan(0));
                await layout(screen, 'session-header-task-links', 246);
                await layout(screen, 'session-header-title-row', columnPx);
                return screen;
            };
            const openMenuRows = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
                await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
                return () => screen.findByType(DropdownMenu).props.items as ReadonlyArray<{ id: string; title: string }>;
            };
            const expectFolded = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
                expect(screen.findAllByTestId(chipID)).toHaveLength(0);
                const rows = await openMenuRows(screen);
                await vi.waitFor(() => expect(rows().find(row => row.id === taskRowId)?.title)
                    .toBe(`${t('boards.kinds.task')} · Reconcile invoices`));
                expect(rows().filter(row => row.id.startsWith('header.task:'))).toHaveLength(1);
                return rows;
            };

            // A 600 px desktop window whose Session pane leaves the title column no room beside its actions.
            const pane = await renderMeasured(0);
            try {
                await expectFolded(pane);
                await act(async () => { pane.findByType(DropdownMenu).props.onSelect(taskRowId); });
                await vi.waitFor(() => expect(taskPagePush).toHaveBeenCalledWith(`/plugins/${pluginId}/tasks/selected/invoices`));
            } finally { await pane.unmount(); }

            const phone = await renderMeasured(192);
            try { await expectFolded(phone); } finally { await phone.unmount(); }

            await act(async () => setItem('unrelated', {
                title: 'Short', category: 'started', linkedSessions: [{ serverId, sessionId }],
                page: { pageId: 'tasks', subPath: 'selected/other' },
            }));
            const afterUnlink = await renderMeasured(192);
            try {
                const rows = await openMenuRows(afterUnlink);
                await vi.waitFor(() => expect(rows().filter(row => row.id.startsWith('header.task:'))).toHaveLength(2));
                await act(async () => setItem('linked', {
                    title: 'Reconcile invoices', category: 'started', linkedSessions: [],
                    page: { pageId: 'tasks', subPath: 'selected/invoices' },
                }));
                await vi.waitFor(() => expect(afterUnlink.findByTestId('session-header-task-links')).toBeTruthy());
                await layout(afterUnlink, 'session-header-task-links', 54);
                expect(afterUnlink.getTextContent()).toContain('Short');
                expect(rows().some(row => row.id.startsWith('header.task:'))).toBe(false);
            } finally {
                await afterUnlink.unmount();
                await act(async () => {
                    setItem('linked', { title: 'Reconcile invoices', category: 'started', linkedSessions: [{ serverId, sessionId }],
                        page: { pageId: 'tasks', subPath: 'selected/invoices' } });
                    setItem('unrelated', { title: 'Unrelated task', category: 'started', linkedSessions: [{ serverId, sessionId: 'other-session' }],
                        page: { pageId: 'tasks', subPath: 'selected/other' } });
                });
            }

            const wide = await renderMeasured(545);
            try {
                expect(wide.findAllByTestId(chipID).length).toBeGreaterThan(0);
                const rows = await openMenuRows(wide);
                expect(rows().length).toBeGreaterThan(0);
                expect(rows().some(row => row.id.startsWith('header.task:'))).toBe(false);
                // The column narrowing later (a pane resize) folds the chip it already measured; widening unfolds it.
                await layout(wide, 'session-header-title-row', 300);
                await expectFolded(wide);
                await layout(wide, 'session-header-title-row', 545);
                expect(wide.findAllByTestId(chipID).length).toBeGreaterThan(0);
            } finally { await wide.unmount(); }
        }); } finally { restorePopoverGlobals(); }
    });

    it('suppresses session-scoped testIDs when the session screen is hidden', async () => {
        const { SessionScreenTestIdsProvider } = await import('../sessionScreenTestIds');
        const screen = await renderScreen(
            <SessionScreenTestIdsProvider enabled={false}>
                <SessionPaneHeader title="Title" badges={['Direct']} avatarId="avatar-1" onBackPress={() => {}} />
            </SessionScreenTestIdsProvider>,
        );
        expect(screen.findAllByTestId('session-header-back')).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-badge:0')).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-avatar')).toHaveLength(0);
    });

    it('keeps a path subtitle\'s end on the web without reordering its text', async () => {
        platformState.os = 'web';
        const subtitle = '~/Documents/Development/happier/remote-dev';
        const screen = await renderScreen(<SessionPaneHeader title="Title" subtitle={subtitle} subtitleEllipsizeMode="head" />);
        const outer = screen.findHostByTestId('session-header-subtitle')!;
        expect(outer.props.ellipsizeMode).toBeUndefined();
        const flatten = (style: unknown) => Object.assign({}, ...([] as unknown[]).concat(style ?? []).flat(Infinity).filter(Boolean) as object[]);
        expect(flatten(outer.props.style)).toMatchObject({ writingDirection: 'rtl', textAlign: 'left' });
        expect(screen.getTextContent()).toContain(subtitle);
    });

    it('renames in place on desktop: the title becomes the field, Escape restores it, a failed save keeps the draft', async () => {
        platformState.os = 'web';
        const screen = await renderScreen(<SessionPaneHeader title="Fix settings modal remount"
            rename={{ sessionId: 'session-without-home', serverId: null }} rightElement={React.createElement('Text', null, 'Follow')} />);
        await screen.pressByTestIdAsync('session-header-title');
        const input = () => screen.findHostByTestId('session-header-title-input');
        expect(input()?.props.value).toBe('Fix settings modal remount');
        // While editing, the band's controls step aside for Cancel and Save.
        expect(screen.getTextContent()).not.toContain('Follow');
        // An IME composition's Enter or Escape never commits or cancels.
        await act(async () => { input()!.props.onKeyPress({ nativeEvent: { key: 'Escape', isComposing: true } }); });
        expect(input()).not.toBeNull();
        await act(async () => { input()!.props.onKeyPress({ nativeEvent: { key: 'Escape' } }); });
        expect(input()).toBeNull();
        expect(screen.getTextContent()).toContain('Fix settings modal remount');
        expect(screen.getTextContent()).toContain('Follow');

        await screen.pressByTestIdAsync('session-header-title');
        await act(async () => { input()!.props.onChangeText('Fix the modal remount'); });
        // No Home is mounted for this session: the Action cannot be admitted, so the draft and the reason stay.
        await act(async () => { input()!.props.onSubmitEditing({ nativeEvent: { text: 'Fix the modal remount' } }); });
        await vi.waitFor(() => expect(screen.findHostByTestId('session-header-title-reason')).not.toBeNull());
        expect(input()?.props.value).toBe('Fix the modal remount');
    });

    it('reads the origin under the title, after the folder, and keeps the title\'s hit area off it', async () => {
        const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
        const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
            <SessionPaneHeader title="Worker" subtitle="Home folder" lineage={React.createElement('Text', { testID: 'lineage' }, 'Lead')}
                rename={{ sessionId: 'session-without-home', serverId: null, presentation: 'prompt' }} />
        </HappierUiPlatformProvider>);
        // Owner 11-15: the origin belongs below the title with the folder label, never above it.
        const metadata = screen.findHostByTestId('session-header-metadata')!;
        expect(metadata.findAll((node) => node.props.testID === 'lineage').length).toBeGreaterThan(0);
        expect(metadata.findAll((node) => node.props.testID === 'session-header-subtitle').length).toBeGreaterThan(0);
        await act(async () => {
            screen.findHostByTestId('session-header-title')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 120, height: 20 } } });
        });
        const slop = screen.findHostByTestId('session-header-title')!.props.hitSlop as Record<'top' | 'bottom', number>;
        // The origin sits flush under the title, so the title takes none of that side; above it nothing competes.
        expect(slop.bottom).toBe(0);
        expect(slop.top).toBeGreaterThan(0);
    });

    it('links only the folder of its line, and keeps the title\'s hit area off the link', async () => {
        const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
        const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
            <SessionPaneHeader title="Worker" subtitle="Crew · happier · do-bot-1" subtitleEllipsizeMode="tail" subtitleState="Asleep"
                subtitleProject={{ before: ['Crew'], folder: 'happier', after: ['do-bot-1'],
                    workspaceRefId: 'project-1', serverId: 'home-1', rootPath: '/work/happier' }}
                rename={{ sessionId: 'session-without-home', serverId: null, presentation: 'prompt' }} />
        </HappierUiPlatformProvider>);
        // The whole line still reads the same; the crew, the machine and the state stay words.
        expect(screen.getTextContent().replace(/\u00A0/g, ' ')).toContain('Crew · happier · do-bot-1 · Asleep');
        const link = screen.findHostByTestId('session-header-project')!;
        expect(link.props.accessibilityRole).toBe('link');
        expect(link.findAll((node) => typeof node.props.children === 'string').map((node) => node.props.children))
            .toEqual(expect.arrayContaining(['happier']));
        for (const word of ['Crew', 'do-bot-1', 'Asleep']) {
            expect(link.findAll((node) => typeof node.props.children === 'string' && node.props.children.includes(word))).toHaveLength(0);
        }
        for (const testID of ['session-header-title', 'session-header-project']) {
            await act(async () => {
                screen.findHostByTestId(testID)!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 120, height: 18 } } });
            });
        }
        expect(screen.findHostByTestId('session-header-title')!.props.hitSlop.bottom).toBe(0);
        expect(screen.findHostByTestId('session-header-project')!.props.hitSlop.top).toBe(0);
        expect(screen.findHostByTestId('session-header-project')!.props.hitSlop.bottom).toBeGreaterThan(0);
    });

    it('opens the prefilled rename prompt when the phone title is tapped', async () => {
        const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
        const pullAllTabs = vi.fn();
        const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
            <SessionPaneHeader title="Work on the session" onPullAllTabs={pullAllTabs}
                rename={{ sessionId: 'session-without-home', serverId: null, presentation: 'prompt' }} />
        </HappierUiPlatformProvider>);
        await screen.pressByTestIdAsync('session-header-title');
        expect(renamePrompt).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.objectContaining({
            defaultValue: 'Work on the session',
        }));
        expect(screen.findHostByTestId('session-header-title-input')).toBeNull();
        expect(pullAllTabs).not.toHaveBeenCalled();
    });

    it('shows the title as plain text where it cannot be renamed', async () => {
        platformState.os = 'web';
        const screen = await renderScreen(<SessionPaneHeader title="Read-only session" />);
        await screen.pressByTestIdAsync('session-header-title').catch(() => {});
        expect(screen.findHostByTestId('session-header-title-input')).toBeNull();
    });
});
