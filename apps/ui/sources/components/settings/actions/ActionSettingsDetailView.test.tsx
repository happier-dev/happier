import * as React from 'react';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { renderScreen as renderRealScreen, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import {
    ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1,
    MachineDriveReachWriteV1Schema,
    type MachineReachV1,
} from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    ApprovalProfileArtifactV1Schema,
    buildApprovalProfileArtifactHeaderV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
// Native list virtualization is the presentation boundary; list rows and policy writes remain real.
vi.mock('@legendapp/list/react-native', async importOriginal =>
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true,
    }).module);
import { getActionSpec, listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { createMachineAdministrationTargetSelectionFixture } from '@/dev/testkit/fixtures/machineAdministrationTargetSelectionFixtures';
import {
    createMachineAdministrationTargetSelectionMock,
    installMachineAdministrationTargetSelectionBoundary,
} from '@/dev/testkit/mocks/machineAdministrationTargetSelection';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const capture = vi.hoisted(() => ({
    itemListsWithSearchHeader: 0,
    itemGroupsWithSearchHeader: 0,
    renderOrder: [] as string[],
    rawPolicy: { v: 1, allowEnvironmentVariables: false, machineReach: { kind: 'own_machine' } } as unknown,
    rawAllowLists: { v: 1, allowedRoleIds: null, allowedAgentTargetKeys: null } as unknown,
    stackOptions: null as Record<string, unknown> | null,
    windowWidth: 800,
    routeActionId: 'review.start',
    routerPush: null as null | { mock: { calls: unknown[][] } },
    reset() {
        this.itemListsWithSearchHeader = 0;
        this.itemGroupsWithSearchHeader = 0;
        this.renderOrder = [];
        this.rawPolicy = { v: 1, allowEnvironmentVariables: false, machineReach: { kind: 'own_machine' } };
        this.rawAllowLists = { v: 1, allowedRoleIds: null, allowedAgentTargetKeys: null };
        this.stackOptions = null;
        this.windowWidth = 800;
        this.routeActionId = 'review.start';
    },
}));

const administrationTargetSelection = createMachineAdministrationTargetSelectionMock({
    selectedMachineId: null,
});
const disabledAdministrationTargetSelection = createMachineAdministrationTargetSelectionFixture({
    selectedMachineId: null,
});
installMachineAdministrationTargetSelectionBoundary(administrationTargetSelection);
const administrationSelectionCalls: Array<Readonly<{
    selectionKey: string;
    options: unknown;
}>> = [];
vi.doMock('@/sync/domains/machines/administration/useTargetSelection', () => ({
    ...administrationTargetSelection.module,
    useMachineAdministrationTargetSelection: (selectionKey: string, options: { enabled?: boolean } | undefined) => {
        administrationSelectionCalls.push({ selectionKey, options });
        if (options?.enabled === false) {
            return disabledAdministrationTargetSelection;
        }
        return administrationTargetSelection.module.useMachineAdministrationTargetSelection(selectionKey);
    },
}));

const daemonProjection = vi.hoisted(() => ({
    byMachineId: {} as Record<string, unknown>,
    reset() {
        this.byMachineId = {};
    },
}));

// Browser portal placement is a system boundary; the dropdown and option rows remain real.
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => true,
}));

vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', () => ({
    useDaemonMergedProjectionInputs: (params: Readonly<{ machineId?: unknown }>) => {
        const machineId = typeof params.machineId === 'string' ? params.machineId : '';
        return daemonProjection.byMachineId[machineId] ?? { phase: 'idle', inputs: null };
    },
}));

vi.mock('react-native', async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Dimensions: { get: () => ({ width: capture.windowWidth, height: 844, scale: 2, fontScale: 1 }) },
            useWindowDimensions: () => ({
                width: capture.windowWidth,
                height: 844,
                scale: 2,
                fontScale: 1,
            }),
        });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const mock = (await import('@/dev/testkit/mocks/text')).createTextModuleMock();
    const text = await import('@/text/i18n');
    return {
        ...mock,
        getTranslationValue: (key: string) => key === 'scmComparison.startReview'
            ? text.getTranslationValue(key) : mock.getTranslationValue(key),
        t: (key: string, params?: Record<string, unknown>) => key === 'scmComparison.startReview' ? text.t(key) : mock.t(key, params),
    };
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => {
        const { createExpoRouterMock, createStackOptionsCapture } = await import('@/dev/testkit/mocks/router');
        const stackOptionsCapture = createStackOptionsCapture();
        const routerMock = createExpoRouterMock({
            params: () => ({ actionId: capture.routeActionId }),
            stackOptionsCapture,
        });
        capture.routerPush = routerMock.spies.push;
        const StackScreen = routerMock.module.Stack.Screen;
        return {
            ...routerMock.module,
            Stack: Object.assign(routerMock.module.Stack, {
                Screen: (props: { options?: Record<string, unknown> }) => {
                    StackScreen(props);
                    capture.stackOptions = stackOptionsCapture.getResolved();
                    return React.createElement('StackScreen', props);
                },
            }),
        };
});











let account: SecretSettingsTestHarness;
let homeReach: MachineReachV1;
let projectRows: readonly WorkspaceRefV1[];
beforeEach(async () => {
    homeReach = { kind: 'own_machine' };
    projectRows = [];
    account = await createSecretSettingsTestHarness({
        handleRequest: async (path, init) => {
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: projectRows }));
            }
            if (path !== ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1) return null;
            if (init?.method === 'PUT') {
                const { rule } = MachineDriveReachWriteV1Schema.parse(JSON.parse(String(init.body)));
                homeReach = rule ?? { kind: 'any' };
            }
            return Response.json({ rule: homeReach, override: homeReach });
        },
        settings: settingsParse({
        sessionAgentSpawnPolicyV1: capture.rawPolicy,
        sessionAgentStartAllowListsV1: capture.rawAllowLists,
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'actions.policy.set': ['ui'], 'settings.set': ['ui'] } },
    }) });
});
afterEach(async () => {
    standardCleanup();
    await account.dispose();
    capture.reset();
    administrationTargetSelection.controller.reset();
    administrationSelectionCalls.length = 0;
    daemonProjection.reset();
});

// Resolve the shared catalog/module graph during collection, outside individual
// interaction-test deadlines; the page and domain logic remain real.
await loadSyncSingletonForTests();
await import('./ActionSettingsDetailView');
const { ActionsSettingsView } = await import('./ActionsSettingsView');
const { ActionApprovalLooseningNotice } = await import('./ActionApprovalLooseningNotice');
const { ActionMachineApprovalSection } = await import('./ActionMachineApprovalSection');
const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
const { MachineApprovalProfileSection } = await import('@/components/machines/security/MachineApprovalProfileSection');
const { ApprovalProfileSelect } = await import('@/components/approvals/ApprovalProfileSelect');
const { Item } = await import("@/components/ui/lists/Item");
const { CompactSearchField } = await import("@/components/ui/forms/CompactSearchField");
const { Switch } = await import("@/components/ui/forms/Switch");
const { DropdownMenu } = await import("@/components/ui/forms/dropdown/DropdownMenu");
const { MultiSelectField } = await import('@/components/ui/forms/dropdown/MultiSelectField');
const { SegmentedTabBar } = await import("@/components/ui/navigation/SegmentedTabBar");
let renderedScreen: Awaited<ReturnType<typeof renderRealScreen>> | null = null;
async function renderScreen(...args: Parameters<typeof renderRealScreen>) {
    renderedScreen = await renderRealScreen(...args);
    return renderedScreen;
}
function renderedProps(component: React.ElementType): Array<Record<string, unknown>> {
    return renderedScreen?.findAllByType(component).map(node => node.props) ?? [];
}


describe('ActionSettingsDetailView', () => {
    it('checks Read only defaults per matched Action, independent of how many targets it has', async () => {
        const approvalProfiles = await import('@happier-dev/protocol/actions/approvalProfiles');
        const readOnly = await import('@happier-dev/protocol/actions/actionReadOnlyProfile');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
        await readApprovalProfileCatalog(await captureLazyActionAccountContext(account.scope.serverId));
        const allowsAction = vi.spyOn(readOnly, 'isActionAllowedByProfileDefaultV1');
        const resolveDefault = vi.spyOn(approvalProfiles, 'resolveApprovalProfileActionDefaultV1');
        onTestFinished(() => { allowsAction.mockRestore(); resolveDefault.mockRestore(); });

        await renderScreen(<ActionsSettingsView target={{ kind: 'profile', id: approvalProfiles.READ_ONLY_APPROVAL_PROFILE_ID }} />);
        const actionCount = () => renderedProps(Item).filter(
            item => typeof item.testID === 'string' && item.testID.startsWith('settings-actions:action:'),
        ).length;
        await vi.waitFor(() => expect(actionCount()).toBeGreaterThan(300));
        const catalogSize = actionCount();
        expect(allowsAction).toHaveBeenCalled();

        for (const query of ['browser.automation', 'browser.automation.download']) {
            allowsAction.mockClear();
            resolveDefault.mockClear();
            const search = renderedProps(CompactSearchField)[0]?.onChangeText as (text: string) => void;
            await React.act(async () => { search(query); });
            expect(actionCount()).toBeLessThan(catalogSize);
            // The page lists only what Read only allows, so the checks are counted against every Action the search matches.
            const matched = listActionSpecs().filter(spec => spec.id.includes(query)).length;
            expect(matched).toBeGreaterThan(0);
            console.info(`Read only search "${query}": ${matched} rows, ${allowsAction.mock.calls.length} checks, ${resolveDefault.mock.calls.length} default resolutions`);
            // A matched Action can be checked for enablement and profile attribution. Resource
            // grouping can also classify it once by the built-in profile.
            expect(allowsAction.mock.calls.length, `${query} with ${matched} rows`).toBeLessThanOrEqual(3 * matched);
            expect(resolveDefault.mock.calls.length, query).toBeLessThanOrEqual(1);
        }
    });

    it('reports profile helper refusals once through the real policy writer', async () => {
        const { useActionPolicyWriter } = await import('./useActionPolicyWriter');
        const { createApprovalProfile, renameApprovalProfile, confirmDeleteApprovalProfile,
            setApprovalProfileMachineDefault } = await import('./approvalProfileWrites');
        const { Modal } = await import('@/modal');
        let write!: ReturnType<typeof useActionPolicyWriter>;
        function WriterBoundary() {
            write = useActionPolicyWriter();
            return null;
        }
        const writerScreen = await renderScreen(<WriterBoundary />);
        const outcome: { created: Awaited<ReturnType<typeof createApprovalProfile>> } = { created: null };
        await React.act(async () => { outcome.created = await createApprovalProfile(write, { name: 'Profile name' }); });
        expect(outcome.created).not.toBeNull();
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
        const rows = await readApprovalProfileCatalog(await captureLazyActionAccountContext(account.scope.serverId));
        const row = rows.find(candidate => candidate.id === outcome.created!.id)!;
        expect(row).toBeDefined();
        await React.act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
            actionsSettingsV1: { ...account.persistedSettings.actionsSettingsV1,
                actions: { 'actions.policy.set': { disabledSurfaces: ['ui'] } } },
        })); });
        vi.mocked(Modal.prompt).mockResolvedValue('Refused name');
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        for (const change of [
            () => createApprovalProfile(write, { name: 'Profile name' }),
            () => renameApprovalProfile(write, row),
            () => confirmDeleteApprovalProfile(write, row),
            () => setApprovalProfileMachineDefault(write, 'shop-prod', row.id),
        ]) {
            vi.mocked(Modal.alert).mockClear();
            await React.act(async () => { await change(); });
            expect(Modal.alert).toHaveBeenCalledTimes(1);
        }
        expect(account.artifacts.readPlainBody(row.id)).toContain('Profile name');
        expect(account.artifacts.list()).toHaveLength(1);

        await writerScreen.unmount();
        await React.act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
            actionsSettingsV1: { ...account.persistedSettings.actionsSettingsV1, actions: {} },
        })); });
        const machineScreen = await renderScreen(<MachineApprovalProfileSection serverId={account.scope.serverId}
            machineId="shop-prod" machineName="shop-prod" />);
        const choose = (id: string | null) => {
            const picker = machineScreen.findAllByType(ApprovalProfileSelect)[0];
            expect(picker).toBeDefined();
            (picker.props.onChange as (id: string | null) => void)(id);
        };
        await React.act(async () => { choose(row.id); });
        await vi.waitFor(() => expect(account.persistedSettings.actionsSettingsV1.machineApprovalProfiles?.['shop-prod']).toBe(row.id));
        await React.act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
            actionsSettingsV1: { ...account.persistedSettings.actionsSettingsV1,
                actions: { 'actions.policy.set': { disabledSurfaces: ['ui'] } } },
        })); });
        vi.mocked(Modal.alert).mockClear();
        await React.act(async () => { choose(null); });
        expect(Modal.alert).toHaveBeenCalledTimes(1);
        expect(account.persistedSettings.actionsSettingsV1.machineApprovalProfiles?.['shop-prod']).toBe(row.id);
    });

    it.each(['list', 'loosening notice', 'Machine change', 'Machine removal'] as const)(
        'reports a refused Account policy write once from the %s sibling', async surface => {
            const { Modal } = await import('@/modal');
            administrationTargetSelection.controller.setMachines([{ machineId: 'shop-prod', displayName: 'shop-prod' }]);
            const policy = { ...account.persistedSettings.actionsSettingsV1,
                scopedApprovalPreferences: [{ actionId: 'session.spawn_new', scope: { kind: 'machine', machineId: 'shop-prod' },
                    approvalRequiredSurfaces: ['agent'], approvalWaivedSurfaces: [] },
                    { actionId: 'session.spawn_new', scope: { kind: 'machine', machineId: 'retired-box' },
                        approvalRequiredSurfaces: [], approvalWaivedSurfaces: ['agent'] }],
            };
            account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: policy }));
            const screen = await renderScreen(surface === 'list' ? <ActionsSettingsView />
                : surface === 'loosening notice' ? <ActionApprovalLooseningNotice testID="policy-refusal-notice"
                    notice={{ keepAskFirst: { actionId: 'session.spawn_new', audience: 'agent', mode: 'ask_first' } }} />
                    : <ActionMachineApprovalSection actionId="session.spawn_new"
                        settings={storage.getState().settings.actionsSettingsV1} disabled={false} />);
            const press = async () => {
                if (surface === 'list') {
                    const toggle = renderedProps(Switch).find(props => props.testID === 'settings-actions:action:session.spawn_new:enabled');
                    expect(toggle).toBeDefined();
                    (toggle!.onValueChange as (value: boolean) => void)(false);
                } else if (surface === 'loosening notice') {
                    const banner = screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'policy-refusal-notice');
                    expect(banner).toBeDefined();
                    banner!.props.action.onPress();
                } else {
                    await screen.pressByTestIdAsync(surface === 'Machine change'
                        ? 'settings-actions:action:session.spawn_new:machines:machine:shop-prod:mode:allowed'
                        : 'settings-actions:action:session.spawn_new:machines:machine:retired-box:remove');
                }
            };
            // First prove the same real entry can persist, then disable its Action at admission.
            await React.act(press);
            await vi.waitFor(() => expect(account.settingsWrites.length).toBeGreaterThan(0));
            await React.act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { ...policy, actions: { 'actions.policy.set': { disabledSurfaces: ['ui'] } } },
            })); });
            const writes = account.settingsWrites.length;
            const before = account.persistedSettings.actionsSettingsV1;
            vi.mocked(Modal.alert).mockClear();
            await React.act(press);
            expect(Modal.alert).toHaveBeenCalledTimes(1);
            expect(account.settingsWrites).toHaveLength(writes);
            expect(account.persistedSettings.actionsSettingsV1).toEqual(before);
        },
    );

    it('keeps built-in action rows stable when the machine inventory refreshes', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);
        const renderedItems = screen.findAllByType(Item);

        await React.act(async () => {
            administrationTargetSelection.controller.setMachines([
                { machineId: 'machine-a', displayName: 'Mac updated' },
            ]);
        });

        expect(administrationSelectionCalls).toContainEqual({
            selectionKey: 'actions.settings',
            options: { enabled: false },
        });
        expect(screen.findAllByType(Item)).toEqual(renderedItems);
    });

    it.each([
        { phase: 'error', failureReason: 'transport-unavailable', title: 'pluginSurfaces.state.unreachable.title' },
        { phase: 'error', failureReason: 'invalid-response', title: 'pluginSurfaces.originReason.daemon_unavailable' },
        { phase: 'ready', failureReason: undefined, title: 'settingsActions.contributed.removedTargetsTitle' },
    ] as const)('describes a saved action from the $phase projection ($failureReason)', async ({ phase, failureReason, title }) => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const { t } = await import('@/text');
        const actionId = 'happier.inspector/actions/self-check';
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            ...account.persistedSettings.actionsSettingsV1, actions: { [actionId]: { disabledSurfaces: ['agent'] } },
        } }));
        daemonProjection.byMachineId['machine-a'] = {
            phase, failureReason, inputs: phase === 'ready' ? { pluginProjectionById: {} } : null,
        };
        administrationTargetSelection.controller.select('machine-a');

        const screen = await renderScreen(<ActionSettingsDetailContent actionId={actionId} />);
        const notice = screen.findAllByType(AttentionBanner).find(node => node.props.title === t(title));
        expect(notice).toBeDefined();
        expect(notice?.props.description === t('settingsActions.contributed.removedTargetsBody')).toBe(phase === 'ready');
    });

    it('admits host capture approval changes under Off, Ask and Allowed only for the selected plugin', async () => {
        daemonProjection.byMachineId = {
            'machine-a': { phase: 'ready', inputs: { pluginProjectionById: {
                'acme.viewer': { pluginId: 'acme.viewer', title: 'My viewer', actions: [], resources: [] },
                'acme.other': { pluginId: 'acme.other', title: 'Other viewer', actions: [], resources: [] },
            } } },
        };
        administrationTargetSelection.controller.select('machine-a');
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const { Modal } = await import('@/modal');
        const confirmation = vi.mocked(Modal.confirm).mockClear();
        const alerts = vi.mocked(Modal.alert).mockClear();
        const waived = () => account.persistedSettings.actionsSettingsV1.pluginHostCaptureApprovalWaived;
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            v: 1, actions: { 'actions.policy.set': { disabledSurfaces: ['ui'] } },
            pluginHostCaptureApprovalWaived: ['acme.retained'],
        } }));
        await renderScreen(<ActionSettingsDetailContent actionId="capture.view" />);
        const control = () => renderedProps(SegmentedTabBar).find(bar => (
            bar.testIDPrefix === 'settings-actions:host-capture:acme.viewer:mode'
        ));
        const choose = (value: string) => (control()?.onSelectTab as (value: string) => void)(value);
        expect(control()?.activeTabId).toBe('ask_first');
        expect(control()?.accessibilityLabel).toBe('My viewer');
        expect(storage.getState().settings.actionsSettingsV1.actions['actions.policy.set']?.disabledSurfaces).toEqual(['ui']);
        expect(storage.getState().settings.actionsSettingsV1.approvalWaivedSurfaces?.['actions.policy.set']).toBeUndefined();
        await React.act(async () => { choose('allowed'); });
        expect(account.settingsWrites).toEqual([]);
        expect(confirmation).not.toHaveBeenCalled();
        expect(alerts).toHaveBeenCalledTimes(1);
        const setAdmission = async (ask: boolean) => {
            await React.act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { ...account.persistedSettings.actionsSettingsV1,
                    actions: { 'actions.policy.set': ask ? { approvalRequiredSurfaces: ['ui'] } : {} },
                    approvalWaivedSurfaces: ask ? {} : { 'actions.policy.set': ['ui'] },
                },
            })); });
        };
        await setAdmission(true);
        confirmation.mockResolvedValueOnce(false);
        await React.act(async () => { choose('allowed'); });
        await vi.waitFor(() => expect(confirmation).toHaveBeenCalledTimes(1));
        expect(account.settingsWrites).toEqual([]);
        expect(waived()).toEqual(['acme.retained']);

        confirmation.mockResolvedValueOnce(true);
        await React.act(async () => { choose('allowed'); });
        await vi.waitFor(() => expect(waived()).toEqual(['acme.retained', 'acme.viewer']));
        expect(confirmation).toHaveBeenCalledTimes(2);
        expect(account.artifacts.list()).toEqual([]);

        await setAdmission(false);
        await React.act(async () => { choose('ask_first'); });
        await vi.waitFor(() => expect(waived()).toEqual(['acme.retained']));
        expect(confirmation).toHaveBeenCalledTimes(2);
    });

    // QA-B E9: before the profile's own row is read, the page must not show the Account's values as the profile's.
    it('holds a profile target\'s rows in place until its profile is read, without editable controls', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="review.start"
            target={{ kind: 'profile', id: 'unread-profile' }} />);
        expect(screen.findByTestId('settings-actions:action:review.start:profile-read')).not.toBeNull();
        expect(renderedProps(Item).some((item) => item.testID === 'settings-actions:action:review.start:target:cli')).toBe(false);
        expect(renderedProps(SegmentedTabBar).some((bar) => typeof bar.testIDPrefix === 'string' && bar.testIDPrefix.startsWith('settings-actions:action:review.start:target:'))).toBe(false);
        await screen.unmount();
    });

    it.each([
        { actionId: 'session.user_action.answer', attentionKind: 'decision' },
        { actionId: 'session.permission.respond', attentionKind: 'approval' },
    ] as const)('stores scoped attention responses for $actionId on the profile only and shows a refused edit', async ({ actionId, attentionKind }) => {
        const id = 'attention-profile';
        const projectKey = 'approval-project';
        projectRows = [{ id: 'approval-checkout', serverId: account.scope.serverId, machineId: 'approval-machine',
            rootPath: '/approval-project', projectKey, createdAtMs: 1 }];
        const content = ApprovalProfileArtifactV1Schema.parse({
            kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Attention profile', actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } },
        });
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
            id, isDecrypted: true, title: content.profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
            body: JSON.stringify(content), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, account.scope.accountId));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        expect((await readApprovalProfileCatalog(context)).some(row => row.id === id)).toBe(true);
        const storedRule = () => ApprovalProfileArtifactV1Schema.parse(JSON.parse(account.artifacts.readPlainBody(id)!))
            .profile.actions?.[actionId];
        const prefix = 'settings-actions:session-attention';
        const field = (name: string) => renderedProps(MultiSelectField).find(props => props.testID === `${prefix}:${name}`);
        const danger = () => renderedProps(Switch).find(props => props.testID === `${prefix}:danger`);
        const draft = 'settings-actions:approval-profile-draft';
        const saveDraft = () => screen.pressByTestIdAsync(`${draft}:save`);

        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId={actionId} target={{ kind: 'profile', id }} />);

        await vi.waitFor(() => expect(field('kinds')).toBeDefined());
        expect(danger()?.value).toBe(false);
        expect(danger()?.disabled).toBe(true);
        await screen.pressByTestIdAsync(`${prefix}:projects`);
        await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:project:${projectKey}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${prefix}:project:${projectKey}`);
        await screen.pressByTestIdAsync(`${prefix}:projects:done`);
        await vi.waitFor(() => expect(field('projects')?.selectedIds).toEqual([projectKey]));
        expect(danger()?.disabled).toBe(true);
        await React.act(async () => { await (field('kinds')?.onCommit as (ids: string[]) => Promise<void>)([attentionKind]); });
        await vi.waitFor(() => expect(danger()?.disabled).toBe(false));
        await React.act(async () => { (danger()?.onValueChange as (value: boolean) => void)(true); });
        expect(storedRule()?.sessionAttention).toBeUndefined();
        await saveDraft();
        await vi.waitFor(() => expect(storedRule()).toEqual({
            approvalRequiredSurfaces: ['cli'], sessionAttention: {
                allowedAttentionKinds: [attentionKind], allowedProjectIds: [projectKey], allowDanger: true,
            },
        }));
        expect(account.persistedSettings.actionsSettingsV1.actions?.[actionId]).toBeUndefined();

        // A second client wins the Artifact CAS while this screen narrows the bounds.
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const winner = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { ...content.profile, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'],
                sessionAttention: { allowedAttentionKinds: [], allowedProjectIds: [], allowDanger: false } } } } });
        account.artifacts.beforeNextUpdate(async () => {
            const current = account.artifacts.read(id);
            if (!current) throw new Error('Expected the persisted Attention profile');
            account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
                id, isDecrypted: true, title: winner.profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(winner),
                body: JSON.stringify(winner), headerVersion: current.headerVersion + 1,
                bodyVersion: current.bodyVersion! + 1, seq: 1, createdAt: 1, updatedAt: 2,
            }, account.scope.accountId));
        });
        await React.act(async () => { await (field('kinds')?.onCommit as (ids: string[]) => Promise<void>)([]); });
        await saveDraft();
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledTimes(1));
        const { t } = await import('@/text');
        expect(vi.mocked(Modal.alert).mock.lastCall?.[1]).toBe(t('approvals.conflictFailure'));
        expect(storedRule()?.sessionAttention).toEqual(winner.profile.actions?.[actionId]?.sessionAttention);
        // The edit can't be saved over the winner's rules; cancelling it shows them.
        await vi.waitFor(() => expect(screen.findByTestId(`${draft}:save`)).toBeNull());
        await screen.pressByTestIdAsync(`${draft}:cancel`);
        expect(field('kinds')?.selectedIds).toEqual([]);
        expect(field('projects')?.selectedIds).toEqual([]);
        expect(danger()?.value).toBe(false);
        vi.mocked(Modal.alert).mockClear();
        await React.act(async () => { await (field('kinds')?.onCommit as (ids: string[]) => Promise<void>)([attentionKind]); });
        await saveDraft();
        await vi.waitFor(() => expect(storedRule()?.sessionAttention?.allowedAttentionKinds).toEqual([attentionKind]));
        expect(Modal.alert).not.toHaveBeenCalled();
        expect(storedRule()?.sessionAttention).toEqual({
            allowedAttentionKinds: [attentionKind], allowedProjectIds: [], allowDanger: false,
        });
    });


    it('keeps the inherited Ask and Off when a person saves Decision bounds', async () => {
        const actionId = 'session.user_action.answer';
        const id = 'inherited-ask-bounds-profile';
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            ...account.persistedSettings.actionsSettingsV1,
            actions: { [actionId]: { approvalRequiredSurfaces: ['agent', 'cli'], disabledSurfaces: ['voice'] } },
        } }));
        const content = ApprovalProfileArtifactV1Schema.parse({
            kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Inherited Ask', unlistedDefault: 'inherit' },
        });
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
            id, isDecrypted: true, title: content.profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
            body: JSON.stringify(content), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, account.scope.accountId));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readBoundApprovalProfile, readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
        const { resolveProfiledActionsSettingsV1 } = await import('@happier-dev/protocol/actions/approvalProfiles');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        await readApprovalProfileCatalog(context);
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId={actionId} target={{ kind: 'profile', id }} />);
        const kinds = () => renderedProps(MultiSelectField).find(props => props.testID === 'settings-actions:session-attention:kinds');
        await vi.waitFor(() => expect(kinds()).toBeDefined());
        await React.act(async () => { await (kinds()?.onCommit as (ids: string[]) => Promise<void>)(['decision']); });
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await screen.pressByTestIdAsync('settings-actions:approval-profile-draft:save');
        await vi.waitFor(() => {
            const saved = ApprovalProfileArtifactV1Schema.parse(JSON.parse(account.artifacts.readPlainBody(id)!));
            expect(saved.profile.actions?.[actionId]?.sessionAttention?.allowedAttentionKinds).toEqual(['decision']);
        });
        await screen.unmount();
        const reopened = await readBoundApprovalProfile(context, id);
        const effective = resolveProfiledActionsSettingsV1(account.persistedSettings.actionsSettingsV1, id, { boundProfile: reopened });
        expect(effective.settings.actions[actionId]).toMatchObject({
            approvalRequiredSurfaces: ['agent', 'cli'], disabledSurfaces: ['voice'],
        });
    });

    it.each(['off', 'inherit'] as const)('labels and saves an Action reset for a profile starting %s', async (unlistedDefault) => {
        const actionId = 'review.start';
        const id = 'reset-action-profile';
        const content = ApprovalProfileArtifactV1Schema.parse({
            kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Reset profile', unlistedDefault, actions: { [actionId]: { enabled: true } } },
        });
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
            id, isDecrypted: true, title: content.profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
            body: JSON.stringify(content), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, account.scope.accountId));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { t } = await import('@/text');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        await readApprovalProfileCatalog(context);
        const screen = await renderScreen(<ActionSettingsDetailContent actionId={actionId} target={{ kind: 'profile', id }} />);
        const reset = `settings-actions:action:${actionId}:use-account-setting`;
        const button = () => renderedProps(RoundButton).find(props => props.testID === reset);
        await vi.waitFor(() => expect(button()?.title).toBe(t(unlistedDefault === 'off'
            ? 'approvalProfilePage.remove' : 'workflows.triggers.guided.profile.useAccountSetting')));
        await screen.pressByTestIdAsync(reset);
        await screen.pressByTestIdAsync('settings-actions:approval-profile-draft:save');
        await vi.waitFor(() => {
            const profile = ApprovalProfileArtifactV1Schema.parse(JSON.parse(account.artifacts.readPlainBody(id)!)).profile;
            expect(profile.unlistedDefault).toBe(unlistedDefault);
            expect(profile.actions?.[actionId]).toBeUndefined();
        });
    });

    it('reopens explicit Off separately from inherited approval for automatic Session responses', async () => {
        const actionId = 'session.user_action.answer';
        const inheritedId = 'inherited-attention-profile';
        const configuredId = 'configured-attention-profile';
        for (const id of [inheritedId, configuredId]) {
            const content = ApprovalProfileArtifactV1Schema.parse({
                kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
                profile: {
                    name: id, approvalWaivedSurfaces: { [actionId]: ['agent'] },
                    ...(id === configuredId ? { actions: { [actionId]: {
                        sessionAttention: { allowedAttentionKinds: ['decision'] },
                    } } } : {}),
                },
            });
            account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
                id, isDecrypted: true, title: content.profile.name, rawHeader: buildApprovalProfileArtifactHeaderV1(content),
                body: JSON.stringify(content), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            }, account.scope.accountId));
        }
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readBoundApprovalProfile } = await import('@/sync/engine/settings/approvalProfileCatalog');
        const { resolveActionApprovalRouting } = await import('@happier-dev/protocol/actions/actionApprovalPolicy');
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const { t } = await import('@/text');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        const input = {
            sessionId: 'attention-session', turnId: 'attention-turn', requestId: 'attention-request',
            answers: [{ question: 'Pick', values: ['A'] }],
        };
        const requiresApproval = async (id: string) => resolveActionApprovalRouting({
            actionId, input, spec: getActionSpec(actionId), settings: account.persistedSettings.actionsSettingsV1,
            context: {
                surface: 'agent', authority: 'account_automation', approvalProfileId: id,
                approvalProfile: await readBoundApprovalProfile(context, id),
                workflowAutomationCause: {
                    kind: 'trigger', triggerId: AutomationTriggerIdSchema.parse('attention-trigger'), triggerRevision: 1, triggerKind: 'sessionLifecycle',
                    occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('A'.repeat(43)), occurredAt: 1,
                    evidence: {
                        event: 'userActionRequired', sourceSessionId: input.sessionId, sourceTurnId: input.turnId,
                        requestId: input.requestId, requestKind: 'user_action', attentionKind: 'decision',
                        policy: { kind: 'everyMatch' },
                    },
                },
            },
        }).required;
        const prefix = 'settings-actions:session-attention';
        const kindsSubtitle = () => renderedProps(Item).find(item => item.testID === `${prefix}:kinds`)?.subtitle;
        const open = (id: string) => renderScreen(
            <ActionSettingsDetailContent actionId={actionId} target={{ kind: 'profile', id }} />,
        );

        const inherited = await open(inheritedId);
        await vi.waitFor(() => expect(kindsSubtitle()).toBeDefined());
        const inheritedSubtitle = kindsSubtitle();
        expect(await requiresApproval(inheritedId)).toBe(false);
        await inherited.unmount();

        const configured = await open(configuredId);
        await vi.waitFor(() => expect(kindsSubtitle()).toBe(t('settingsActions.sessionAttention.kinds.decision')));
        await configured.pressByTestIdAsync(`${prefix}:kinds`);
        await vi.waitFor(() => expect(configured.findHostByTestId(`${prefix}:kind:decision`)).not.toBeNull());
        await configured.pressByTestIdAsync(`${prefix}:kind:decision`);
        await configured.pressByTestIdAsync(`${prefix}:kinds:done`);
        await configured.pressByTestIdAsync('settings-actions:approval-profile-draft:save');
        await vi.waitFor(async () => expect(await requiresApproval(configuredId)).toBe(true));
        await configured.unmount();

        const reopened = await open(configuredId);
        await vi.waitFor(() => expect(kindsSubtitle()).toBe(t('common.off')));
        expect(inheritedSubtitle).toBe(t('settingsActions.modes.useDefault'));
        await reopened.unmount();
    });

    // QA-B E13: a hookable Action hosts the shared Automations section, its Workflows facts inside it.
    it('hosts the shared Automations section for a hookable Action, keeping its facts in it', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="machines.storage.trash.move" />);
        const section = screen.findByTestId('subject-triggers');
        expect(section).not.toBeNull();
        expect(section!.findAll((node) => node.props?.testID === 'settings-actions:action:machines.storage.trash.move:fact:automations').length)
            .toBeGreaterThan(0);
        expect(screen.findByTestId('subject-triggers-add')).not.toBeNull();
        await screen.unmount();
    });

    it('renders approval-capable targets as mode tabs and ordinary placements as switches', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        const screen = await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);

        expect(administrationSelectionCalls).not.toContainEqual({
            selectionKey: 'actions.settings',
            options: undefined,
        });
        // The page opens on the action itself (entity header with its on/off switch); the surface
        // filter sits between the header and the surfaces, outside any section sheet.
        expect(renderedProps(CompactSearchField)).toHaveLength(1);
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        expect(screen.findAllByType(ItemGroup).some(group => group.findAllByType(CompactSearchField).length > 0)).toBe(false);
        expect(await screen.findByTestId('settings-actions:action:review.start:summary')).toBeTruthy();
        const summarySwitch = renderedProps(Switch).find((switchProps) =>
            switchProps.testID === 'settings-actions:action:review.start:enabled',
        );
        const { t } = await import('@/text');
        expect(summarySwitch?.accessibilityLabel).toBe(t('scmComparison.startReview'));
        expect(renderedProps(Item).some((item) => item.testID === 'settings-actions:action:review.start:target:cli')).toBe(true);
        expect(renderedProps(Item).some((item) => item.testID === 'settings-actions:action:review.start:target:api')).toBe(true);
        expect(renderedProps(Item).some((item) => item.testID === 'settings-actions:action:review.start:target:plugin')).toBe(true);
        expect(renderedProps(SegmentedTabBar).some((bar) =>
            bar.testIDPrefix === 'settings-actions:action:review.start:target:cli:mode'
            && bar.valueSource === 'inherited',
        )).toBe(true);
        expect(renderedProps(SegmentedTabBar).some((bar) =>
            bar.testIDPrefix === 'settings-actions:action:review.start:target:api:mode'
            && bar.valueSource === 'inherited',
        )).toBe(true);
        expect(renderedProps(SegmentedTabBar).some((bar) =>
            bar.testIDPrefix === 'settings-actions:action:review.start:target:plugin:mode'
            && bar.valueSource === 'inherited',
        )).toBe(true);
        const apiMode = renderedProps(SegmentedTabBar).find((bar) =>
            bar.testIDPrefix === 'settings-actions:action:review.start:target:api:mode',
        );
        const apiRow = renderedProps(Item).find((item) =>
            item.testID === 'settings-actions:action:review.start:target:api',
        );
        expect(apiMode?.accessibilityLabel).toBe(apiRow?.title);
        const commandPaletteSwitch = renderedProps(Switch).find((switchProps) =>
            switchProps.testID === 'settings-actions:action:review.start:target:command_palette:enabled',
        );
        const commandPaletteRow = renderedProps(Item).find((item) =>
            item.testID === 'settings-actions:action:review.start:target:command_palette',
        );
        expect(commandPaletteSwitch?.accessibilityLabel).toBe(commandPaletteRow?.title);
    });

    it('renders dangerous Agent confirmation as the inherited default with explicit overrides', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        const screen = await renderScreen(<ActionSettingsDetailContent actionId="prompt_doc.update" />);

        const sessionAgentMode = renderedProps(SegmentedTabBar).find((bar) =>
            bar.testIDPrefix === 'settings-actions:action:prompt_doc.update:target:agent:mode',
        );
        expect(sessionAgentMode).toBeTruthy();
        expect(sessionAgentMode?.valueSource).toBe('inherited');
        expect((sessionAgentMode?.tabs as Array<{ id: string }>).map((tab) => tab.id)).toEqual([
            'off',
            'ask_first',
            'allowed',
        ]);
    });

    it('says what the Agent default does where it depends on the request', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const subtitleOf = async (actionId: 'artifact.publish_from_file' | 'prompt_doc.update') => {
            await renderScreen(<ActionSettingsDetailContent actionId={actionId} />);
            return renderedProps(Item).find((item) => item.testID === `settings-actions:action:${actionId}:target:agent`)?.subtitle;
        };

        expect(await subtitleOf('artifact.publish_from_file')).toContain('settingsActions.agentDefaultByRequest');
        expect(await subtitleOf('prompt_doc.update')).not.toContain('settingsActions.agentDefaultByRequest');
    });

    it('shows resource safety and automation facts without creating an automation approval control', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        await renderScreen(<ActionSettingsDetailContent actionId="machines.storage.trash.move" />);

        const factIds = renderedProps(Item)
            .map((item) => item.testID)
            .filter((id) => typeof id === 'string' && id.includes(':fact:'));
        expect(factIds).toEqual([
            'settings-actions:action:machines.storage.trash.move:fact:automations',
            'settings-actions:action:machines.storage.trash.move:fact:forbidden',
            'settings-actions:action:machines.storage.trash.move:fact:trash-first',
        ]);
        expect(renderedProps(SegmentedTabBar).some((bar) => String(bar.testIDPrefix).includes('automations'))).toBe(false);
        expect(renderedProps(Item).find((item) => item.testID === factIds[0])?.rightElement).toBeUndefined();
        expect(renderedProps(SegmentedTabBar).find((bar) =>
            bar.testIDPrefix === 'settings-actions:action:machines.storage.trash.move:target:agent:mode',
        )?.tabs).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'allowed' })]));
    });

    it('persists ask-first approval mode through the canonical settings writer', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);

        const cliMode = renderedProps(SegmentedTabBar).find((bar) =>
            bar.testIDPrefix === 'settings-actions:action:review.start:target:cli:mode',
        );
        expect(cliMode).toBeTruthy();

        await React.act(async () => { (cliMode?.onSelectTab as (tabId: string) => void)('ask_first'); });
        await vi.waitFor(() => expect(account.persistedSettings.actionsSettingsV1.actions['review.start']?.approvalRequiredSurfaces).toEqual(['cli']));
    });

    it('keeps the person\'s Allowed for Decide approval request through Off and back', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const actionId = 'approval.request.decide';
        const screen = await renderScreen(<ActionSettingsDetailContent actionId={actionId} />);
        const prefix = `settings-actions:action:${actionId}:target:agent:mode`;
        const checked = (mode: string) => screen.findByTestId(`${prefix}:${mode}`)?.props.accessibilityState.checked;
        const waived = () => account.persistedSettings.actionsSettingsV1.approvalWaivedSurfaces?.[actionId];
        expect(checked('ask_first')).toBe(true);
        await screen.pressByTestIdAsync(`${prefix}:allowed`);
        await vi.waitFor(() => expect(waived()).toEqual(['agent']));
        await screen.pressByTestIdAsync(`${prefix}:off`);
        await vi.waitFor(() => expect(account.persistedSettings.actionsSettingsV1.actions[actionId]?.disabledSurfaces).toEqual(['agent']));
        await screen.pressByTestIdAsync(`${prefix}:allowed`);
        await vi.waitFor(() => expect(account.persistedSettings.actionsSettingsV1.actions[actionId]?.disabledSurfaces ?? []).toEqual([]));
        expect(waived()).toEqual(['agent']);
        await screen.update(<ActionSettingsDetailContent key="readback" actionId={actionId} />);
        expect(checked('allowed')).toBe(true);
    });

    it('persists the MCP Allowed choice for widget rename through the real detail control', async () => {
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            ...account.persistedSettings.actionsSettingsV1,
            actions: { 'widgets.item.rename': { disabledSurfaces: ['agent'] } },
        } }));
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="widgets.item.rename" />);
        const prefix = 'settings-actions:action:widgets.item.rename:target:mcp:mode';
        // Inheriting: no way back to a default it is already on.
        expect(screen.findByTestId(`${prefix}:useDefault`)).toBeNull();
        await screen.pressByTestIdAsync(`${prefix}:allowed`);
        await vi.waitFor(() => expect(account.persistedSettings.actionsSettingsV1).toMatchObject({
            actions: { 'widgets.item.rename': { disabledSurfaces: ['agent'] } },
            approvalWaivedSurfaces: { 'widgets.item.rename': ['mcp'] },
        }));
        // The boundary fixture records persisted bytes; remount reads those acknowledged bytes.
        await screen.update(<ActionSettingsDetailContent key="readback" actionId="widgets.item.rename" />);
        expect(screen.findByTestId(`${prefix}:allowed`)?.props.accessibilityState.checked).toBe(true);
        expect(screen.findByTestId(`${prefix}:useDefault`)).not.toBeNull();
    });

    it('keeps permission-changing Actions on Ask even when a saved waiver requests Allowed', async () => {
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            ...account.persistedSettings.actionsSettingsV1,
            approvalWaivedSurfaces: { ...account.persistedSettings.actionsSettingsV1.approvalWaivedSurfaces,
                'machines.agentIsolation.set': ['agent'], 'widgets.item.rename': ['mcp'] },
        } }));
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="machines.agentIsolation.set" />);
        const notice = 'settings-actions:action:machines.agentIsolation.set:target:agent:loosening';
        // Permission-changing Actions require a person regardless of saved waivers (ISSUE1060 contract 6).
        expect(screen.findByTestId(notice)).toBeNull();
        expect(screen.findByTestId('settings-actions:action:machines.agentIsolation.set:target:agent:mode:ask_first')
            ?.props.accessibilityState.checked).toBe(true);
        expect(screen.findByTestId('settings-actions:action:machines.agentIsolation.set:target:agent:useDefault')).toBeNull();
        expect(account.settingsWrites).toEqual([]);

        // An ordinary Action set to Allowed carries no warning.
        await screen.update(<ActionSettingsDetailContent key="ordinary" actionId="widgets.item.rename" />);
        expect(screen.findByTestId('settings-actions:action:widgets.item.rename:target:mcp:mode:allowed')
            ?.props.accessibilityState.checked).toBe(true);
        expect(screen.findByTestId('settings-actions:action:widgets.item.rename:target:mcp:loosening')).toBeNull();
    });

    it('edits per-Machine agent preferences through the policy owner for an Action that declares Machine scope', async () => {
        const actionId: React.ComponentProps<typeof ActionSettingsDetailContent>['actionId'] = 'session.spawn_new';
        const prefix = `settings-actions:action:${actionId}:machines`;
        const scopedRows = () => account.persistedSettings.actionsSettingsV1.scopedApprovalPreferences ?? [];
        administrationTargetSelection.controller.setMachines([
            { machineId: 'shop-prod', displayName: 'shop-prod' },
            { machineId: 'vps-1', displayName: 'vps-1' },
        ]);
        const isolationRow = { actionId: 'machines.agentIsolation.set', scope: { kind: 'machine', machineId: 'shop-prod' } as const,
            approvalRequiredSurfaces: ['agent' as const], approvalWaivedSurfaces: [] };
        const shopProd = { actionId, scope: { kind: 'machine', machineId: 'shop-prod' } as const,
            approvalRequiredSurfaces: ['agent' as const], approvalWaivedSurfaces: [] };
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            ...account.persistedSettings.actionsSettingsV1,
            scopedApprovalPreferences: [shopProd, { actionId, scope: { kind: 'machine', machineId: 'retired-box' },
                approvalRequiredSurfaces: [], approvalWaivedSurfaces: ['agent'] }],
        } }));
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="machines.agentIsolation.set" />);
        const isolation = 'settings-actions:action:machines.agentIsolation.set:machines';
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            ...account.persistedSettings.actionsSettingsV1,
            scopedApprovalPreferences: [...scopedRows(), isolationRow],
        } }));
        await screen.update(<ActionSettingsDetailContent key="isolated" actionId="machines.agentIsolation.set" />);
        expect(screen.findByTestId(`${isolation}:machine:shop-prod:mode:ask_first`)?.props.accessibilityState.checked).toBe(true);
        expect(screen.findByTestId(`${isolation}:machine:shop-prod:mode:allowed`)).toBeNull();
        account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
            ...account.persistedSettings.actionsSettingsV1,
            scopedApprovalPreferences: scopedRows().filter(row => row.actionId !== isolationRow.actionId),
        } }));
        await screen.update(<ActionSettingsDetailContent key="create" actionId={actionId} />);

        expect(screen.findByTestId(`${prefix}:machine:shop-prod:mode:ask_first`)?.props.accessibilityState.checked).toBe(true);
        // A Machine no longer on the Account keeps only an explicit removal.
        expect(screen.findByTestId(`${prefix}:machine:retired-box:mode:allowed`)).toBeNull();
        await screen.pressByTestIdAsync(`${prefix}:machine:retired-box:remove`);
        await vi.waitFor(() => expect(scopedRows()).toEqual([shopProd]));

        // Add machine shows a Default row that follows the setting above and writes nothing yet.
        const addMenu = renderedProps(DropdownMenu).find(menu => menu.testID === `${prefix}:add`);
        expect((addMenu?.items as Array<{ id: string }>).map(item => item.id)).toEqual(['vps-1']);
        await React.act(async () => { (addMenu?.onSelect as (id: string) => void)('vps-1'); });
        expect(screen.findByTestId(`${prefix}:machine:vps-1:mode:default`)?.props.accessibilityState.checked).toBe(true);
        expect(scopedRows()).toEqual([shopProd]);

        await screen.pressByTestIdAsync(`${prefix}:machine:vps-1:mode:allowed`);
        await vi.waitFor(() => expect(scopedRows()).toEqual([shopProd, { actionId, scope: { kind: 'machine', machineId: 'vps-1' },
            approvalRequiredSurfaces: [], approvalWaivedSurfaces: ['agent'] }]));
        // A fresh mount reads the saved choice through the canonical policy owner.
        await screen.update(<ActionSettingsDetailContent key="readback" actionId={actionId} />);
        expect(screen.findByTestId(`${prefix}:machine:vps-1:mode:allowed`)?.props.accessibilityState.checked).toBe(true);
        await screen.pressByTestIdAsync(`${prefix}:machine:vps-1:mode:default`);
        await vi.waitFor(() => expect(scopedRows()).toEqual([shopProd]));
        // The stored row is gone, so after a fresh mount only the Machine with its own setting remains.
        await screen.update(<ActionSettingsDetailContent key="after-revert" actionId={actionId} />);
        expect(screen.findByTestId(`${prefix}:machine:vps-1:mode:default`)).toBeNull();

        await screen.pressByTestIdAsync(`${prefix}:machine:shop-prod:mode:default`);
        await vi.waitFor(() => expect(scopedRows()).toEqual([]));
        expect(account.persistedSettings.actionsSettingsV1.approvalWaivedSurfaces).toEqual({
            'actions.policy.set': ['ui'], 'settings.set': ['ui'] });

        // An Action without a declared Machine scope has no per-Machine section.
        await screen.update(<ActionSettingsDetailContent key="unscoped" actionId="widgets.item.rename" />);
        expect(screen.findByTestId('settings-actions:action:widgets.item.rename:machines:add')).toBeNull();
    });

    it.each(['session.spawn_new', 'execution.run.start', 'subagents.delegate.start', 'session.message.send'] as const)(
        'offers Machine approval preferences for projected Machine scope on %s', async (actionId) => {
            const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
            const screen = await renderScreen(<ActionSettingsDetailContent actionId={actionId} />);

            expect(screen.findByTestId(`settings-actions:action:${actionId}:machines:others`)).not.toBeNull();
        },
    );

    it('renders tool exposure controls for eligible tool-backed integration surfaces', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        const screen = await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);

        const sessionAgentExposure = renderedProps(DropdownMenu).find((menu) => {
            const itemTrigger = menu.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return itemTrigger?.itemProps?.testID === 'settings-actions:action:review.start:target:agent:tool-exposure';
        });
        const mcpExposure = renderedProps(DropdownMenu).find((menu) => {
            const itemTrigger = menu.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return itemTrigger?.itemProps?.testID === 'settings-actions:action:review.start:target:mcp:tool-exposure';
        });
        const cliExposure = renderedProps(DropdownMenu).find((menu) => {
            const itemTrigger = menu.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return itemTrigger?.itemProps?.testID === 'settings-actions:action:review.start:target:cli:tool-exposure';
        });

        expect(sessionAgentExposure).toMatchObject({
            selectedId: 'default',
        });
        expect(mcpExposure).toMatchObject({
            selectedId: 'default',
        });
        expect(cliExposure).toMatchObject({
            selectedId: 'default',
        });
        expect((sessionAgentExposure?.items as Array<{ testID?: string }>).map((item) => item.testID)).toEqual([
            'settings-actions:action:review.start:target:agent:tool-exposure:default',
            'settings-actions:action:review.start:target:agent:tool-exposure:discoverable_only',
            'settings-actions:action:review.start:target:agent:tool-exposure:direct',
        ]);
        expect(renderedProps(DropdownMenu).some((menu) => {
            const itemTrigger = menu.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return itemTrigger?.itemProps?.testID === 'settings-actions:action:review.start:target:agent_input_chips:tool-exposure';
        })).toBe(false);
        expect(await screen.findByTestId(
            'settings-actions:action:review.start:target:agent:tool-exposure:resolved:discoverable_only',
        )).toBeTruthy();
        // External MCP shares the agent surface's discoverable default (e1269dcdce).
        expect(await screen.findByTestId(
            'settings-actions:action:review.start:target:mcp:tool-exposure:resolved:discoverable_only',
        )).toBeTruthy();
    });

    it('persists direct tool exposure overrides and clears them when default is selected', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);

        const sessionAgentExposure = renderedProps(DropdownMenu).find((menu) => {
            const itemTrigger = menu.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return itemTrigger?.itemProps?.testID === 'settings-actions:action:review.start:target:agent:tool-exposure';
        });
        expect(sessionAgentExposure).toBeTruthy();

        await React.act(async () => { (sessionAgentExposure?.onSelect as (itemId: string) => void)('direct'); });
        await vi.waitFor(() => expect(account.persistedSettings.actionsSettingsV1.actions['review.start']?.toolExposureModes?.agent).toBe('direct'));
        await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);
        const resetSessionAgentExposure = renderedProps(DropdownMenu).find((menu) => {
            const itemTrigger = menu.itemTrigger as { itemProps?: { testID?: string } } | undefined;
            return itemTrigger?.itemProps?.testID === 'settings-actions:action:review.start:target:agent:tool-exposure';
        });
        expect(resetSessionAgentExposure).toBeTruthy();

        await React.act(async () => { (resetSessionAgentExposure?.onSelect as (itemId: string) => void)('default'); });
        await vi.waitFor(() => expect(account.persistedSettings.actionsSettingsV1.actions['review.start']?.toolExposureModes?.agent).toBeUndefined());
    });

    it('renders and persists the shared agent-start policy toggles on Create session', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        await renderScreen(<ActionSettingsDetailContent actionId="session.spawn_new" />);

        const directoryToggle = renderedProps(Switch).find((switchProps) =>
            switchProps.testID === 'settings-actions:session-spawn-policy:allowCustomDirectory',
        );
        expect(directoryToggle).toBeTruthy();
        expect(directoryToggle?.value).toBe(true);

        const onDirectoryToggleChange = directoryToggle?.onValueChange;
        expect(typeof onDirectoryToggleChange).toBe('function');
        await React.act(async () => { (onDirectoryToggleChange as (next: boolean) => void)(false); });
        await vi.waitFor(() => expect(account.persistedSettings.sessionAgentSpawnPolicyV1).toMatchObject({
            allowCustomDirectory: false, machineReach: { kind: 'own_machine' }, allowEnvironmentVariables: false,
        }));
        const written = account.persistedSettings.sessionAgentSpawnPolicyV1;
        expect(written).not.toHaveProperty('allowedRoleIds');
        expect(written).not.toHaveProperty('allowedAgentTargetKeys');
        expect(account.persistedSettings.sessionAgentStartAllowListsV1).toMatchObject({ allowedRoleIds: null, allowedAgentTargetKeys: null });
    });

    it('restores the environment-variables policy toggle and writes it with the rest of the policy', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        await renderScreen(<ActionSettingsDetailContent actionId="session.spawn_new" />);

        const environmentToggle = renderedProps(Switch).find((switchProps) =>
            switchProps.testID === 'settings-actions:session-spawn-policy:allowEnvironmentVariables',
        );
        expect(environmentToggle?.value).toBe(false);
        await React.act(async () => { (environmentToggle?.onValueChange as (next: boolean) => void)(true); });
        await vi.waitFor(() => expect(account.persistedSettings.sessionAgentSpawnPolicyV1).toMatchObject({
            allowEnvironmentVariables: true, machineReach: { kind: 'own_machine' },
        }));
    });

    it('chooses where agents can start work and saves its chosen machines on Home', async () => {
        administrationTargetSelection.controller.setMachines([
            { machineId: 'shop-prod', displayName: 'shop-prod' },
            { machineId: 'vps-1', displayName: 'vps-1' },
        ]);
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="session.spawn_new" />);
        const prefix = 'settings-actions:session-spawn-policy:machineReach';
        const reach = () => homeReach;
        const addMenu = () => renderedProps(DropdownMenu).find(menu => menu.testID === `${prefix}:machines:add`);

        // The stored rule reads back as the chosen segment; only a list shows Machines.
        await vi.waitFor(() => expect(screen.findByTestId(`${prefix}:choice:own_machine`)?.props.accessibilityState.checked).toBe(true));
        expect(addMenu()).toBeUndefined();

        // Chosen machines starts empty: agents can start nowhere until the person adds one.
        await screen.pressByTestIdAsync(`${prefix}:choice:machines`);
        await vi.waitFor(() => expect(reach()).toEqual({ kind: 'machines', machineIds: [] }));
        await vi.waitFor(() => expect((addMenu()?.items as Array<{ id: string }>).map(item => item.id)).toEqual(['shop-prod', 'vps-1']));
        await React.act(async () => { (addMenu()?.onSelect as (id: string) => void)('vps-1'); });
        await vi.waitFor(() => expect(reach()).toEqual({ kind: 'machines', machineIds: ['vps-1'] }));
        expect((addMenu()?.items as Array<{ id: string }>).map(item => item.id)).toEqual(['shop-prod']);

        await screen.pressByTestIdAsync(`${prefix}:machines:machine:vps-1:remove`);
        await vi.waitFor(() => expect(reach()).toEqual({ kind: 'machines', machineIds: [] }));
        await screen.pressByTestIdAsync(`${prefix}:choice:any`);
        await vi.waitFor(() => expect(reach()).toEqual({ kind: 'any' }));
        await vi.waitFor(() => expect(addMenu()).toBeUndefined());
        // One field changes; every neighbouring restriction stays as it was.
        expect(account.persistedSettings.sessionAgentSpawnPolicyV1.allowEnvironmentVariables).toBe(false);
        expect(account.persistedSettings.sessionAgentSpawnPolicyV1.machineReach).toEqual({ kind: 'own_machine' });
    });

    it('leads every other agent-start Action to the one agent-start policy instead of repeating it', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        for (const actionId of ['execution.run.start', 'subagents.delegate.start', 'review.start'] as const) {
            const screen = await renderScreen(<ActionSettingsDetailContent key={actionId} actionId={actionId} />);
            expect(renderedProps(Switch).some(props => props.testID === 'settings-actions:session-spawn-policy:allowCustomDirectory')).toBe(false);
            expect(screen.findByTestId('settings-actions:agent-start-rules')).not.toBeNull();
        }
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="subagents.delegate.start" />);
        await screen.pressByTestIdAsync('settings-actions:agent-start-rules');
        expect(capture.routerPush?.mock.calls.map(call => call[0])).toContain('/settings/actions/session.spawn_new');

        // An Action that starts no agent work carries neither.
        await screen.update(<ActionSettingsDetailContent key="unrelated" actionId="widgets.item.rename" />);
        expect(screen.findByTestId('settings-actions:agent-start-rules')).toBeNull();
    });

    it('writes engine allow-lists only to their separate Account setting', async () => {
        account.replaceSettings(settingsParse({ ...account.persistedSettings,
            sessionAgentStartAllowListsV1: { v: 1, allowedRoleIds: ['builder'], allowedAgentTargetKeys: null },
        }));
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="session.spawn_new" />);
        await screen.pressByTestIdAsync('settings-actions:session-start-allow-lists:agents');
        const menu = renderedProps(DropdownMenu).find((entry) => entry.testID === 'settings-actions:session-start-allow-lists:agents:menu');
        expect(menu).toBeTruthy();
        const select = menu?.onSelect;
        if (typeof select !== 'function') throw new Error('allow-list selection unavailable');
        await React.act(async () => { select('none'); });
        await vi.waitFor(() => expect(account.persistedSettings.sessionAgentStartAllowListsV1).toEqual({ v: 1, allowedRoleIds: ['builder'], allowedAgentTargetKeys: [] }));
        expect(account.persistedSettings.sessionAgentSpawnPolicyV1.allowEnvironmentVariables).toBe(false);
    });

    it('moves approval mode controls into the target text column on narrow mobile widths', async () => {
        capture.windowWidth = 390;
        const native = await import('react-native');
        const viewport = vi.spyOn(native, 'useWindowDimensions').mockReturnValue({
            width: 390, height: 844, scale: 2, fontScale: 1,
        });
        onTestFinished(() => viewport.mockRestore());
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');

        await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);

        const cliTarget = renderedProps(Item).find((item) =>
            item.testID === 'settings-actions:action:review.start:target:cli',
        );
        expect(cliTarget).toBeTruthy();
        expect(cliTarget?.rightElement).toBeFalsy();
        expect(cliTarget?.subtitleAccessory).toBeTruthy();
        expect(renderedProps(SegmentedTabBar).some((bar) =>
            bar.testIDPrefix === 'settings-actions:action:review.start:target:cli:mode'
            && bar.valueSource === 'inherited',
        )).toBe(true);
    });

    it('sets the Action\'s keyboard shortcut on its own page, showing the keys it has', async () => {
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState(state => ({ settings: { ...state.settings,
            keyboardShortcutOverridesV1: { 'action:review.start': [{ binding: 'mod+alt+r' }] } } }));
        const screen = await renderScreen(<ActionSettingsDetailContent actionId="review.start" />);
        const row = renderedProps(Item).find(item => item.testID === 'settings-actions:action:review.start:shortcut');
        expect(row?.onPress).toEqual(expect.any(Function));
        expect(screen.findAllByTestId('settings-actions:action:review.start:shortcut:keys').length).toBeGreaterThan(0);
    });

    it('names itself with the localized Action name and leaves the phone bar to the settings route', async () => {
        const text = await import('@/text/i18n');
        const { ActionSettingsDetailView } = await import('./ActionSettingsDetailView');
        await text.preloadTranslationsForSettings('de');
        text.setPreferredLanguageFromSettings('de');
        onTestFinished(() => text.setPreferredLanguageFromSettings(null));

        const screen = await renderScreen(<ActionSettingsDetailView />);

        const expected = text.t('scmComparison.startReview');
        expect(expected).not.toBe(getActionSpec('review.start').title);
        expect(screen.findAll(node => node.props?.title === expected && node.props?.testID === 'settings-actions:action:review.start:header').length).toBeGreaterThan(0);
        expect(capture.stackOptions?.headerTitle).toBeUndefined();
    });

    it('resolves an encoded qualified contributed id with API and trusted-plugin controls', async () => {
        capture.routeActionId = 'happier.inspector%2Factions%2Fself-check';
        daemonProjection.byMachineId = {
            'machine-a': {
                phase: 'ready',
                inputs: {
                    pluginProjectionById: {
                        'happier.inspector': {
                            pluginId: 'happier.inspector',
                            resources: [],
                            actions: [{
                                id: 'self-check',
                                title: 'Run Inspector self-check',
                                description: 'Checks the Inspector plugin.',
                                icon: null,
                                surfaces: ['ui'],
                                placementBindings: ['toolbar', 'detailsPanel'],
                            }],
                        },
                    },
                },
            },
        };
        administrationTargetSelection.controller.select('machine-a');
        const { ActionSettingsDetailView } = await import('./ActionSettingsDetailView');

        const screen = await renderScreen(<ActionSettingsDetailView />);

        expect(await screen.findByTestId(
            'settings-actions:action:happier.inspector/actions/self-check:summary',
        )).toBeTruthy();
        expect(renderedProps(Item).some((item) => (
            item.testID === 'settings-actions:action:happier.inspector/actions/self-check:target:api'
        ))).toBe(true);
        expect(renderedProps(Item).some((item) => (
            item.testID === 'settings-actions:action:happier.inspector/actions/self-check:target:plugin'
        ))).toBe(true);
        const whereItAppears = renderedProps(Item).filter((item) => (
            item.testID === 'settings-actions:action:happier.inspector/actions/self-check:target:contextual_ui'
        ));
        // "Where it appears" names the contribution's declared bindings by their own names, never their ids.
        const { t } = await import('@/text');
        expect(whereItAppears.map((item) => item.subtitle)).toContain([
            t('settingsActions.targets.contextual_ui.bindings.toolbar'),
            t('settingsActions.targets.contextual_ui.bindings.detailsPanel'),
        ].join(' · '));
        for (const targetId of ['api', 'plugin'] as const) {
            const target = renderedProps(Item).find((item) => (
                item.testID === `settings-actions:action:happier.inspector/actions/self-check:target:${targetId}`
            ));
            const modeControl = renderedProps(SegmentedTabBar).find((bar) => (
                bar.testIDPrefix === `settings-actions:action:happier.inspector/actions/self-check:target:${targetId}:mode`
            ));
            expect(modeControl?.accessibilityLabel).toBe(target?.title);
            expect(modeControl?.valueSource).toBe('inherited');
            expect((modeControl?.tabs as Array<{ id: string }>).map((tab) => tab.id)).toEqual([
                'off',
                'ask_first',
                'allowed',
            ]);
        }
    });

    it('treats direct links to non-configurable runtime actions as invalid', async () => {
        // `devices.simulator.input.orientation` is statically-unbacked (no producer in stock scrcpy),
        // so it stays UNSURFACED / non-configurable — a direct link must be rejected. (The browser
        // diagnostics interaction verbs, incl. `eval`, are now executor-backed and configurable, so
        // they are no longer the canonical non-configurable example.)
        const { getActionSpec} = await import('@happier-dev/protocol/actions/actionSpecs');
        capture.routeActionId = 'devices.simulator.input.orientation';
        const { ActionSettingsDetailView } = await import('./ActionSettingsDetailView');

        await renderScreen(<ActionSettingsDetailView />);

        expect(capture.stackOptions?.headerTitle).not.toBe(getActionSpec('devices.simulator.input.orientation').title);
        expect(renderedProps(Item).some((item) => item.testID === 'settings-actions:action:devices.simulator.input.orientation:summary')).toBe(false);
    });

    it('resolves the single Action entry in O(1) without scanning all catalog entries and mounts Machine chip only when projection is needed', async () => {
        const entriesMod = await import('./buildActionSettingsEntries');
        const fullBuildSpy = vi.spyOn(entriesMod, 'buildActionSettingsEntries');
        const { ActionSettingsDetailContent } = await import('./ActionSettingsDetailView');
        try {
            fullBuildSpy.mockClear();
            administrationSelectionCalls.length = 0;
            const hostScreen = await renderScreen(<ActionSettingsDetailContent actionId="session.spawn_new" />);
            try {
                expect(renderedProps(Item).some((item) => item.testID === 'settings-actions:action:session.spawn_new:target:cli')).toBe(true);
                expect(fullBuildSpy).not.toHaveBeenCalled();
                expect(administrationSelectionCalls).not.toContainEqual({
                    selectionKey: 'actions.settings',
                    options: undefined,
                });
            } finally {
                await hostScreen.unmount();
            }

            administrationSelectionCalls.length = 0;
            const captureScreen = await renderScreen(<ActionSettingsDetailContent actionId="capture.view" />);
            try {
                expect(administrationSelectionCalls).toContainEqual({
                    selectionKey: 'actions.settings',
                    options: undefined,
                });
            } finally {
                await captureScreen.unmount();
            }
        } finally {
            fullBuildSpy.mockRestore();
        }
    });

    it('decodes route actionId via findActionSpec without scanning listActionSpecs, preserving unknown, contributed, and resource fallbacks', async () => {
        const specsMod = await import('@happier-dev/protocol/actions/actionSpecs');
        const listSpy = vi.spyOn(specsMod, 'listActionSpecs');
        daemonProjection.byMachineId = {
            'machine-a': {
                phase: 'ready',
                inputs: {
                    pluginProjectionById: {
                        'happier.inspector': {
                            pluginId: 'happier.inspector',
                            resources: [{ id: 'logs' }],
                            actions: [{
                                id: 'self-check',
                                title: 'Run Inspector self-check',
                                description: 'Checks the Inspector plugin.',
                                icon: null,
                                surfaces: ['ui'],
                                placementBindings: ['toolbar'],
                            }],
                        },
                    },
                },
            },
        };
        administrationTargetSelection.controller.select('machine-a');
        const { ActionSettingsDetailView } = await import('./ActionSettingsDetailView');
        try {
            listSpy.mockClear();
            capture.routeActionId = 'review.start';
            const hostScreen = await renderScreen(<ActionSettingsDetailView />);
            try {
                expect(hostScreen.findByTestId('settings-actions:action:review.start:summary')).not.toBeNull();
                expect(renderedProps(Item).some((item) => item.testID === 'settings-actions:action:review.start:target:cli')).toBe(true);
            } finally {
                await hostScreen.unmount();
            }

            capture.routeActionId = 'happier.inspector/actions/self-check';
            const pluginScreen = await renderScreen(<ActionSettingsDetailView />);
            try {
                expect(pluginScreen.findByTestId('settings-actions:action:happier.inspector/actions/self-check:summary')).not.toBeNull();
            } finally {
                await pluginScreen.unmount();
            }

            capture.routeActionId = 'happier.inspector/resources/logs';
            const resourceScreen = await renderScreen(<ActionSettingsDetailView />);
            try {
                expect(resourceScreen.findByTestId('settings-actions:action:happier.inspector/resources/logs:summary')).not.toBeNull();
            } finally {
                await resourceScreen.unmount();
            }

            capture.routeActionId = 'unknown.nonexistent.action';
            const unknownScreen = await renderScreen(<ActionSettingsDetailView />);
            try {
                expect(unknownScreen.findByTestId('settings-actions:action:unknown.nonexistent.action:summary')).toBeNull();
            } finally {
                await unknownScreen.unmount();
            }

            expect(listSpy).not.toHaveBeenCalled();
        } finally {
            listSpy.mockRestore();
        }
    });
});
