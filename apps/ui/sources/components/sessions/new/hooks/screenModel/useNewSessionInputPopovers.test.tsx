import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_MANIFEST as OH_MY_PI_MANIFEST } from '@happier-dev/plugins-ohmypi/manifest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import type { AgentInputContentPopoverConfig } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { createMachineFixture, renderHook, renderScreen } from '@/dev/testkit';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('react-native-reanimated/lib/module', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('react-native-reanimated/lib/module/index.js', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('react-native-reanimated/lib/module/index', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('react-native-reanimated/lib/module/publicGlobals', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/components/sessions/new/components/NewSessionPathSelectionContent', () => ({
    NewSessionPathSelectionContent: () => null,
}));
// The open Machine popover is store-subscribed (A5, 3ac1dfedeb6): its props reach the
// content component only once the popover content is mounted.
const observedMachineContentProps = vi.hoisted(() => [] as Array<Record<string, any>>);
vi.mock('@/components/sessions/new/components/NewSessionMachineSelectionContent', () => ({
    NewSessionMachineSelectionContent: (props: Record<string, any>) => {
        observedMachineContentProps.push(props);
        return null;
    },
}));
vi.mock('@/components/sessions/new/components/NewSessionResumeSelectionContent', () => ({
    NewSessionResumeSelectionContent: () => null,
}));
vi.mock('@/components/sessions/new/placement/RemoteWorkspaceWherePopoverContent', () => ({
    REMOTE_WORKSPACE_WHERE_POPOVER_WIDTH_PX: 400,
    REMOTE_WORKSPACE_WHERE_POPOVER_MAX_HEIGHT_PX: 480,
    RemoteWorkspaceWherePopoverContent: () => null,
}));
const resumeIdPickerModal = vi.hoisted(() => ({
    open: vi.fn<(args: unknown) => Promise<string | null>>(async () => null),
}));

vi.mock('@/components/sessions/external/browse/openExternalSessionsResumeIdPickerModal', () => ({
    openExternalSessionsResumeIdPickerModal: (args: unknown) => resumeIdPickerModal.open(args),
}));

installDisconnectedServerSocketBoundary();

// Collect the real hook graph before per-test timeouts start.
await import('./useNewSessionInputPopovers');

/**
 * An ACP `session/list`-backed source: listing plus "resume in Happier" only.
 * It declares no link identity and no follow/takeover guarantee, so it is
 * offerable to the resume-id picker and to nothing else.
 */
function createResumeOnlyListingProjection() {
    return PluginProjectionV2Schema.parse({
        v: 2,
        generation: 9,
        installedPackagesById: {
            'happier.agent.codex': {
                id: 'happier.agent.codex',
                displayName: 'Codex',
                enabled: true,
                source: { kind: 'bundled', locator: 'happier.agent.codex' },
            },
        },
        agentsById: {
            codex: {
                id: 'codex',
                title: 'Codex',
                externalSessions: {
                    agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    generation: 9,
                    operations: {
                        listCandidates: true,
                        resolveLinkIdentity: false,
                        pageTranscript: false,
                        readAfterTranscript: false,
                    },
                    sources: [{
                        sourceKind: 'codexAcpSessionList',
                        resumeOnly: true,
                        schema: {
                            fields: [{ name: 'kind', kind: 'literal', value: 'codexAcpSessionList' }],
                        },
                        key: { segments: [{ kind: 'literal', value: 'codexAcpSessionList' }] },
                        instances: [{ kind: 'default', constants: {} }],
                    }],
                },
            },
        },
    });
}

async function renderResumePopoverContent(overrides: Partial<HookParams>) {
    const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
    const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
        initialProps: createParams(overrides),
    });
    const renderContent = hook.getCurrent().resumePopover.renderContent;
    if (typeof renderContent !== 'function') throw new Error('Expected resume popover renderContent');
    type Element = { type?: unknown; props?: Readonly<Record<string, unknown>> };
    const content = renderContent({ maxHeight: 460, requestClose: vi.fn() }) as Element;
    // The popover body is the optional Resume source bar followed by the Resume content.
    const children = React.Children.toArray(content.props?.children as React.ReactNode) as Element[];
    const resumeContent = children.find((child) => child.props && 'onChangeValue' in child.props) ?? content;
    return { hook, resumeContentProps: resumeContent.props };
}

type UseNewSessionInputPopovers = typeof import('./useNewSessionInputPopovers').useNewSessionInputPopovers;
type HookParams = Parameters<UseNewSessionInputPopovers>[0];

async function mountMachinePopoverContent(
    config: AgentInputContentPopoverConfig,
    requestClose: () => void,
): Promise<{ props: Record<string, any>; unmount: () => Promise<void> }> {
    const renderContent = config.renderContent;
    if (typeof renderContent !== 'function') throw new Error('Expected machine popover renderContent');
    const renderPopover = renderContent;
    function PopoverHost() {
        return <>{renderPopover({ maxHeight: 420, requestClose })}</>;
    }
    const screen = await renderScreen(<PopoverHost />);
    const props = observedMachineContentProps.at(-1);
    if (!props) throw new Error('Expected the mounted Machine selection content');
    return { props, unmount: screen.unmount };
}

function createParams(overrides: Partial<HookParams> = {}): HookParams {
    const selectedMachine = createMachineFixture({
        id: 'machine-1',
        metadata: {
            host: 'machine-1',
            displayName: 'Machine 1',
            happyCliVersion: '0.0.0-test',
            happyHomeDir: '/Users/test/.happy-dev',
            homeDir: '/Users/test',
            platform: 'darwin',
        },
    }) as Machine;

    return {
        selectedMachine,
        selectedMachineId: selectedMachine.id,
        selectedPath: '/Users/test/project',
        setSelectedPath: vi.fn(),
        setDraftSelectedPath: vi.fn(),
        recentPaths: [],
        usePathPickerSearch: false,
        pathPickerSearchQuery: '',
        setPathPickerSearchQuery: vi.fn(),
        favoriteDirectories: [],
        setFavoriteDirectories: vi.fn(),
        machineGroups: [{
            serverId: 'server-a',
            serverName: 'Server A',
            loading: false,
            signedOut: false,
            machines: [{ ...selectedMachine, serverId: 'server-a', serverName: 'Server A' }],
        }],
        selectedServerId: 'server-a',
        recentMachines: [],
        favoriteMachineItems: [],
        selectMachineTarget: vi.fn(),
        toggleFavoriteMachine: vi.fn(),
        useMachinePickerSearch: false,
        machinePoolGroups: [{
            serverId: 'server-a',
            accountId: 'account-a',
            serverName: 'Server A',
            pools: [{
                pool: {
                    id: '3a948f0c-bc30-491c-b764-37f0e6744d1f',
                    name: 'Development',
                    description: null,
                    revision: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    members: [],
                },
                availability: { state: 'known', connectedCount: 1, enabledCount: 1 },
            }],
        }],
        machinePoolRequestKey: 'draft-7',
        selectMachinePoolTarget: vi.fn(),
        executionTarget: null,
        temporaryComputerAvailability: {
            status: 'unavailable',
            reason: 'feature_disabled',
            retry: vi.fn(),
        },
        temporaryComputerLaunchBlock: null,
        selectTemporaryComputer: vi.fn(),
        onRefreshMachines: vi.fn(),
        onRefreshMachinePools: vi.fn(),
        onOpenMachinePoolSettings: vi.fn(),
        onOpenMachinePresets: vi.fn(),
        targetServerId: 'server-a',
        externalSessionsFeatureEnabled: false,
        resumeSessionId: '',
        setResumeSessionId: vi.fn(),
        agentType: 'codex',
        agentLabel: 'Codex',
        agentOptionState: null,
        pluginProjectionV2: null,
        ...overrides,
    } as HookParams;
}

describe('useNewSessionInputPopovers', () => {
    it('lists the cloud as a destination with its own step, and reopens on that step while it is selected', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const inspect = vi.fn();
        const onSelectCloud = vi.fn();
        const onLeaveCloud = vi.fn();
        const onSelectHome = vi.fn();
        const selectMachineTarget = vi.fn();
        function Readiness() {
            React.useEffect(() => { inspect(); }, []);
            return null;
        }
        const cloudWhere = {
            selected: false, label: 'In Codex Cloud', title: 'Codex Cloud', listSubtitle: 'Runs on Codex’s servers',
            controllerName: 'MacBook Pro', readiness: <Readiness />, environment: null, payerLabel: null, content: null,
            onSelect: onSelectCloud, onSelectMachine: onLeaveCloud,
            homeController: { label: 'Test Home without a computer', selected: false, onSelect: onSelectHome },
        };
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps: createParams({ cloudWhere, selectMachineTarget }),
        });
        function Picker({ config }: { config: AgentInputContentPopoverConfig }) {
            const render = config.renderContent;
            return <>{typeof render === 'function' ? render({ maxHeight: 420, requestClose: vi.fn() }) : render}</>;
        }
        const machine = { ...createMachineFixture({ id: 'machine-a' }) } as Machine;
        const latestList = () => observedMachineContentProps.at(-1)!;
        hook.getCurrent().machinePopover.onRequestOpen?.();
        const screen = await renderScreen(<Picker config={hook.getCurrent().machinePopover} />);
        try {
            // Step 1: the Machines, then the cloud as one more destination; nothing probes yet.
            expect(latestList().destinations).toEqual([expect.objectContaining({ label: 'Codex Cloud', selected: false })]);
            expect(inspect).not.toHaveBeenCalled();
            // Choosing the cloud selects it and opens its step in the same picker.
            await React.act(async () => latestList().destinations[0].onSelect());
            expect(onSelectCloud).toHaveBeenCalledTimes(1);
            await hook.rerender(createParams({ cloudWhere: { ...cloudWhere, selected: true }, selectMachineTarget }));
            await screen.update(<Picker config={hook.getCurrent().machinePopover} />);
            expect(screen.findByTestId('new-session-where-cloud-step')).not.toBeNull();
            expect(inspect).toHaveBeenCalledTimes(1);
            // Started from opens the Machine list as its own step: choosing there keeps the cloud and comes back.
            await screen.pressByTestIdAsync('new-session-where-cloud-controller');
            await screen.update(<Picker config={hook.getCurrent().machinePopover} />);
            expect(screen.findByTestId('new-session-where-cloud-step')).toBeNull();
            expect(latestList().destinations).toEqual([expect.objectContaining({ label: 'Test Home without a computer', selected: false })]);
            await React.act(async () => latestList().destinations[0].onSelect());
            expect(onSelectHome).toHaveBeenCalledTimes(1);
            expect(onLeaveCloud).not.toHaveBeenCalled();
            await screen.update(<Picker config={hook.getCurrent().machinePopover} />);
            expect(screen.findByTestId('new-session-where-cloud-step')).not.toBeNull();
            await screen.pressByTestIdAsync('new-session-where-cloud-controller');
            await screen.update(<Picker config={hook.getCurrent().machinePopover} />);
            await React.act(async () => latestList().onSelectMachine(machine));
            expect(selectMachineTarget).toHaveBeenCalledTimes(1);
            expect(onLeaveCloud).not.toHaveBeenCalled();
            await screen.update(<Picker config={hook.getCurrent().machinePopover} />);
            expect(screen.findByTestId('new-session-where-cloud-step')).not.toBeNull();
            // Back returns to the destinations; a Machine chosen there runs on it instead of the cloud.
            await screen.pressByTestIdAsync('new-session-where-cloud-back');
            await screen.update(<Picker config={hook.getCurrent().machinePopover} />);
            expect(screen.findByTestId('new-session-where-cloud-step')).toBeNull();
            expect(latestList().destinations).toEqual([expect.objectContaining({ selected: true })]);
            await React.act(async () => latestList().onSelectMachine(machine));
            expect(onLeaveCloud).toHaveBeenCalledTimes(1);
            expect(selectMachineTarget).toHaveBeenCalledTimes(2);
            // Reopening while the cloud is selected opens straight on its step.
            await React.act(async () => {
                hook.getCurrent().machinePopover.onRequestClose?.();
                hook.getCurrent().machinePopover.onRequestOpen?.();
            });
            await screen.update(<Picker config={hook.getCurrent().machinePopover} />);
            expect(screen.findByTestId('new-session-where-cloud-step')).not.toBeNull();
        } finally {
            await screen.unmount();
            await hook.unmount();
        }
    });

    beforeEach(() => {
        observedMachineContentProps.length = 0;
        resumeIdPickerModal.open.mockReset();
        resumeIdPickerModal.open.mockResolvedValue(null);
    });

    it('opens the path popover in history-first suggestion mode', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps: createParams(),
        });

        const renderContent = hook.getCurrent().pathPopover.renderContent;
        expect(typeof renderContent).toBe('function');
        if (typeof renderContent !== 'function') throw new Error('Expected path popover renderContent');
        const content = renderContent({
            maxHeight: 420,
            requestClose: vi.fn(),
        });
        const element = content as { props?: Readonly<Record<string, unknown>> };

        expect(element.props?.initialSuggestionMode).toBe('history');

        await hook.unmount();
    });

    it('keeps closed machine popover config stable when callback identities churn', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const initialProps = createParams();
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps,
        });
        const firstMachinePopover = hook.getCurrent().machinePopover;

        await hook.rerender({
            ...initialProps,
            selectMachineTarget: vi.fn(),
        });

        expect(hook.getCurrent().machinePopover).toBe(firstMachinePopover);

        await hook.unmount();
    });

    it('projects machine pools into the shared Simple/Wizard popover', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const params = createParams();
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps: params,
        });

        const content = await mountMachinePopoverContent(hook.getCurrent().machinePopover, vi.fn());

        expect(content.props.poolGroups).toBe(params.machinePoolGroups);
        expect(content.props.onSelectPool).toEqual(expect.any(Function));
        expect(hook.getCurrent().machinePopover.onRequestClose).toEqual(expect.any(Function));

        await content.unmount();
        await hook.unmount();
    });

    it('commits the selected Temporary computer workspace before closing the mounted popover', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const selectTemporaryComputer = vi.fn();
        const requestClose = vi.fn(() => {
            expect(selectTemporaryComputer).toHaveBeenCalledWith('linux-x64', { kind: 'choose_on_endpoint' }, undefined);
        });
        const params = createParams({
            selectedMachine: null,
            selectedMachineId: null,
            executionTarget: {
                kind: 'temporary_computer',
                serverId: 'server-a',
                artifactTarget: 'linux-x64',
                workspace: { kind: 'endpoint_home' },
            },
            temporaryComputerAvailability: {
                status: 'available',
                artifacts: [{
                    identity: {
                        product: 'happier-runner',
                        version: '0.3.0',
                        target: 'linux-x64',
                        sha256: 'a'.repeat(64),
                    },
                    channel: 'stable',
                    url: 'https://example.test/runner.zip',
                    checksumsUrl: 'https://example.test/checksums.txt',
                    checksumsSignatureUrl: 'https://example.test/checksums.txt.minisig',
                    sizeBytes: 1,
                    entries: [{ path: 'happier-runner', kind: 'file', sizeBytes: 1, mode: 0o755 }],
                }],
                client: {} as HookParams['temporaryComputerAvailability'] extends { client: infer Client } ? Client : never,
                retry: vi.fn(),
            },
            selectTemporaryComputer,
        });
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps: params,
        });

        const content = await mountMachinePopoverContent(hook.getCurrent().machinePopover, requestClose);
        const temporaryComputers = content.props.temporaryComputers as ReadonlyArray<{
            workspace: { kind: string } | null;
            onSelect: (
                workspace: { kind: 'choose_on_endpoint' | 'endpoint_home' },
                packageExpiresAt: number | undefined,
            ) => void;
        }>;

        expect(temporaryComputers[0]?.workspace).toEqual({ kind: 'endpoint_home' });
        temporaryComputers[0]?.onSelect({ kind: 'choose_on_endpoint' }, undefined);
        expect(requestClose).toHaveBeenCalledOnce();

        await content.unmount();
        await hook.unmount();
    });

    it('keeps favorites, managed machines and saved-project rows in New Session\'s pickers (shared placement owner)', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const favorite = createMachineFixture({ id: 'machine-fav' }) as Machine;
        const toggleFavoriteMachine = vi.fn();
        const onSelectManagedMachine = vi.fn();
        const onSelectCandidate = vi.fn();
        const params = createParams({
            favoriteMachineItems: [favorite],
            toggleFavoriteMachine,
            managedMachines: [],
            onSelectManagedMachine,
            placementCandidates: { rows: [{ index: 0, title: 'happier', subtitle: 'Machine 1', candidate: {} as never }] as never, onSelect: onSelectCandidate },
        });
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), { initialProps: params });
        const pathContent = hook.getCurrent().pathPopover.renderContent;
        if (typeof pathContent !== 'function') throw new Error('Expected path popover renderContent');
        const closeMachine = vi.fn();
        const machineContent = await mountMachinePopoverContent(hook.getCurrent().machinePopover, closeMachine);
        const machine = machineContent.props;
        expect(machine.favoriteMachines).toEqual([favorite]);
        expect(machine.onToggleFavorite).toBe(toggleFavoriteMachine);
        expect(machine.managedMachines).toEqual([]);
        machine.onSelectManagedMachine({ selection: {} }, undefined);
        expect(onSelectManagedMachine).toHaveBeenCalledOnce();
        expect(closeMachine).toHaveBeenCalledOnce();
        const closePath = vi.fn();
        const path = (pathContent({ maxHeight: 420, requestClose: closePath }) as { props: Record<string, any> }).props;
        expect(path.leadingSections).toHaveLength(1);
        expect(path.machineBrowse).toEqual({ enabled: true, machineId: 'machine-1', serverId: 'server-a' });
        await machineContent.unmount();
        await hook.unmount();
    });

    it('threads the mounted Simple/Wizard popover into the existing Machine refresh owner', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const onRefreshMachines = vi.fn();
        const params = createParams({ onRefreshMachines });
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps: params,
        });

        const content = await mountMachinePopoverContent(hook.getCurrent().machinePopover, vi.fn());
        const onRefreshMachineRows = content.props.onRefreshMachines;

        expect(onRefreshMachineRows).toEqual(expect.any(Function));
        if (typeof onRefreshMachineRows !== 'function') throw new Error('Expected Machine refresh callback');
        onRefreshMachineRows();
        expect(onRefreshMachines).toHaveBeenCalledOnce();

        await content.unmount();
        await hook.unmount();
    });

    it('uses a focused 400px remote-workspace Where popover instead of the generic Machine Picker when targeting a remote workspace', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const onSelectInPlace = vi.fn();
        const onSelectCopyOption = vi.fn();
        const requestClose = vi.fn();
        const baseRemoteWhere = {
            workspaceName: 'qa-rws-workspace',
            projectName: 'qa-rws-repo',
            controllerName: 'NLDW3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal' as const,
            gitRepository: 'acme/api',
            gitBranch: 'main',
            selected: 'in_place' as const,
            copyOptionId: null,
            onSelectInPlace,
            onSelectCopyOption,
        };
        const params = createParams({
            remoteWorkspaceWhere: baseRemoteWhere,
        } as Partial<HookParams>);
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps: params,
        });

        const initialPopover = hook.getCurrent().machinePopover;
        expect(initialPopover.maxWidthCap).toBe(400);
        expect(initialPopover.header).toEqual({
            title: t('newSession.remoteWorkspaceWhere.title'),
            placement: 'label',
        });
        const renderContent = initialPopover.renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected remote Where popover renderContent');
        const element = renderContent({ maxHeight: 420, requestClose }) as { props?: Readonly<Record<string, unknown>> };
        expect(element.props?.workspaceName).toBe('qa-rws-workspace');
        expect(element.props?.controllerName).toBe('NLDW3-5-36-33');
        expect(element.props?.groups).toBeUndefined();
        expect(element.props?.showSearch).toBeUndefined();

        // Unchanged primitive signature preserves referential identity.
        await hook.rerender(createParams({
            remoteWorkspaceWhere: { ...baseRemoteWhere },
        } as Partial<HookParams>));
        expect(hook.getCurrent().machinePopover).toBe(initialPopover);

        // Async workspaceName update produces a new machinePopover reference so React.memo(AgentInput) refreshes an open popover.
        await hook.rerender(createParams({
            remoteWorkspaceWhere: { ...baseRemoteWhere, workspaceName: 'qa-rws-settled' },
        } as Partial<HookParams>));
        const afterWorkspaceRename = hook.getCurrent().machinePopover;
        expect(afterWorkspaceRename).not.toBe(initialPopover);

        // Async gitBranch update also produces a new machinePopover reference.
        await hook.rerender(createParams({
            remoteWorkspaceWhere: { ...baseRemoteWhere, workspaceName: 'qa-rws-settled', gitBranch: 'feat/remote-where' },
        } as Partial<HookParams>));
        const afterBranchUpdate = hook.getCurrent().machinePopover;
        expect(afterBranchUpdate).not.toBe(afterWorkspaceRename);

        await hook.unmount();
    });
    it('browses an ACP-list resume-only source and stores the picked id exactly as the Agent issued it', async () => {
        const setResumeSessionId = vi.fn();
        // An opaque provider session id. No surface between the list row and
        // the canonical authoring normalizer may rewrite these bytes.
        const opaqueRemoteSessionId = '  fx/AB+cd==/01JQ  ';
        resumeIdPickerModal.open.mockResolvedValue(opaqueRemoteSessionId);

        const { hook, resumeContentProps } = await renderResumePopoverContent({
            externalSessionsFeatureEnabled: true,
            pluginProjectionV2: createResumeOnlyListingProjection(),
            setResumeSessionId,
        });

        const resumeBrowse = resumeContentProps?.resumeBrowse as
            | Readonly<{ enabled: boolean; onBrowse: () => Promise<string | null> }>
            | null
            | undefined;
        expect(resumeBrowse?.enabled).toBe(true);

        await resumeBrowse?.onBrowse();

        expect(resumeIdPickerModal.open).toHaveBeenCalledWith(expect.objectContaining({
            lockScope: expect.objectContaining({
                machineId: 'machine-1',
                providerId: 'codex',
                source: expect.objectContaining({ kind: 'codexAcpSessionList' }),
            }),
        }));
        expect(setResumeSessionId).toHaveBeenCalledWith(opaqueRemoteSessionId);

        await hook.unmount();
    });

    it('locks Resume Browse to the selected Account’s folder and falls back when it is unset', async () => {
        const { createProviderSettingsAccountHarness } = await import('@/dev/testkit/harness/providerSettingsHarness');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const account = createProviderSettingsAccountHarness();
        await account.restore({ machines: [] });
        const pluginId = OH_MY_PI_MANIFEST.id;
        const [agent] = PluginContributesV2Schema.parse(OH_MY_PI_MANIFEST.contributes).agents;
        const agentType = agent!.id;
        const pluginProjectionV2 = PluginProjectionV2Schema.parse({
            v: 2,
            generation: 1,
            installedPackagesById: {
                [pluginId]: { id: pluginId, displayName: 'Oh My Pi', enabled: true,
                    source: { kind: 'bundled', locator: pluginId } },
            },
            agentsById: {
                [agentType]: {
                    id: agentType, title: 'Oh My Pi',
                    externalSessions: {
                        agent: { pluginId, localId: agentType },
                        generation: 1,
                        operations: { listCandidates: true, resolveLinkIdentity: true, pageTranscript: true, readAfterTranscript: true },
                        sources: agent!.surfaces!.externalSession!.sources,
                    },
                },
            },
        });
        getStorage().setState(({ settings }) => ({ settings: { ...settings, ohMyPiAgentDir: '/fixture/ambient' } }));
        const accountScope = getActiveServerAccountScope();
        expect(accountScope).not.toBeNull();
        const otherAccountScope = { serverId: 'other-home', accountId: 'other-account' };

        try {
            for (const scenario of [
                { targetServerId: account.serverId, accountScope, configuredDir: '/fixture/configured', expectedDir: '/fixture/configured' },
                { targetServerId: null, accountScope, configuredDir: '/fixture/configured', expectedDir: '/fixture/configured' },
                { targetServerId: account.serverId, accountScope, configuredDir: undefined, expectedDir: undefined },
                { targetServerId: otherAccountScope.serverId, accountScope: otherAccountScope, configuredDir: '/fixture/other', expectedDir: '/fixture/other' },
                { targetServerId: otherAccountScope.serverId, accountScope, configuredDir: '/fixture/configured', expectedDir: undefined },
            ]) {
                const { hook, resumeContentProps } = await renderResumePopoverContent({
                    agentType, externalSessionsFeatureEnabled: true, pluginProjectionV2,
                    targetServerId: scenario.targetServerId,
                    agentSettings: scenario.configuredDir ? { ohMyPiAgentDir: scenario.configuredDir } : {},
                    agentSettingsAccountScope: scenario.accountScope,
                });
                try {
                    const resumeBrowse = resumeContentProps?.resumeBrowse as { onBrowse(): Promise<unknown> } | undefined;
                    if (!resumeBrowse) throw new Error('Expected Resume Browse');
                    await resumeBrowse.onBrowse();
                    expect(resumeIdPickerModal.open).toHaveBeenLastCalledWith(expect.objectContaining({
                        lockScope: expect.objectContaining({
                            providerId: agentType,
                            serverId: scenario.targetServerId,
                            source: { kind: 'ohMyPiAgentDir', ...(scenario.expectedDir ? { agentDir: scenario.expectedDir } : {}) },
                        }),
                    }));
                    expect(getActiveServerAccountScope()).toEqual(accountScope);
                } finally {
                    await hook.unmount();
                }
            }
        } finally {
            await account.reset();
        }
    });

    it('offers the Cloud Where choice as the Resume source, so a Cloud thread resumes in Cloud (CG-007)', async () => {
        const { useNewSessionInputPopovers } = await import('./useNewSessionInputPopovers');
        const onSelectCloud = vi.fn();
        const onSelectMachine = vi.fn();
        const cloudWhere = {
            selected: false, label: 'In Codex Cloud', title: 'Codex Cloud', listSubtitle: '', readiness: null,
            environment: null, payerLabel: null, controllerName: 'MacBook Pro', content: null,
            onSelect: onSelectCloud, onSelectMachine,
        };
        const hook = await renderHook((props: HookParams) => useNewSessionInputPopovers(props), {
            initialProps: createParams({ cloudWhere, resumeCloudWhere: cloudWhere }),
        });
        function Picker({ config }: { config: AgentInputContentPopoverConfig }) {
            const render = config.renderContent;
            return <>{typeof render === 'function' ? render({ maxHeight: 460, requestClose: vi.fn() }) : render}</>;
        }
        const screen = await renderScreen(<Picker config={hook.getCurrent().resumePopover} />);
        try {
            expect(screen.getTextContent()).toContain('In Codex Cloud');
            await screen.pressByTestIdAsync('new-session-resume-source:cloud');
            expect(onSelectCloud).toHaveBeenCalledTimes(1);
            const selectedCloudWhere = { ...cloudWhere, selected: true };
            await hook.rerender(createParams({ cloudWhere: selectedCloudWhere, resumeCloudWhere: selectedCloudWhere }));
            await screen.update(<Picker config={hook.getCurrent().resumePopover} />);
            await screen.pressByTestIdAsync('new-session-resume-source:machine');
            expect(onSelectMachine).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
            await hook.unmount();
        }
    });

    it('leaves the resume id untouched when the picker is dismissed or returns only whitespace', async () => {
        const setResumeSessionId = vi.fn();
        resumeIdPickerModal.open.mockResolvedValue('   ');

        const { hook, resumeContentProps } = await renderResumePopoverContent({
            externalSessionsFeatureEnabled: true,
            pluginProjectionV2: createResumeOnlyListingProjection(),
            resumeSessionId: 'sess_existing',
            setResumeSessionId,
        });

        const resumeBrowse = resumeContentProps?.resumeBrowse as
            | Readonly<{ enabled: boolean; onBrowse: () => Promise<string | null> }>
            | null
            | undefined;
        await resumeBrowse?.onBrowse();
        expect(setResumeSessionId).not.toHaveBeenCalled();

        resumeIdPickerModal.open.mockResolvedValue(null);
        await resumeBrowse?.onBrowse();
        expect(setResumeSessionId).not.toHaveBeenCalled();

        await hook.unmount();
    });

});
