import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, type DeploymentReadTransportV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
const { View } = await import('react-native');
import type { DestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { AppShellColumnContext } from '@/components/navigation/shell/appRail/appShellColumnContext';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
const router = await vi.hoisted(async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock();
});
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});
afterEach(standardCleanup);
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { useDeploymentPresentationDemand } = await import('./useDeploymentPresentationDemand');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');

/** The route's demand producer under a hosted destination; the shared controller and transport boundary stay real. */
function Page(props: Readonly<{ controller: ReturnType<typeof createDeploymentReadControllerV1>; header?: React.ReactNode }>) {
    const demand = useDeploymentPresentationDemand(false);
    const scope = props.controller.scope;
    const lifetime = React.useMemo(() => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }), [scope]);
    return <ProjectDeploymentsView controller={props.controller} demand={demand} lifetime={lifetime as never}
        serverId={scope.serverId} accountId={scope.accountId} sourceId="source-app" header={props.header} />;
}

const { DeploymentEnvironmentStateMark } = await import('./rows/DeploymentEnvironmentRow');
/** The Project page row's State word (Services row anatomy): its tone says whether it needs the person. */
function stateWord(screen: { findAllByType: (type: unknown) => Array<{ props: Record<string, unknown> }> }, environmentId: string) {
    const mark = screen.findAllByType(DeploymentEnvironmentStateMark)
        .find(node => node.props.testID === `project-deployments.project.environments.row.${environmentId}.stateWord`);
    return mark?.props.state as { tone?: string } | undefined;
}

describe('Environment detail in a split pane', () => {
    it.each([{ services: ['ledger', 'audit'] }, { services: ['audit'] }, { services: [] }])('shows saved database restores from an Environment route ($services)', async ({ services }) => {
        const original = createDeploymentEnvironmentDetailV1();
        const detail = { ...original, content: {
            ...original.content!,
            pendingCopyRestores: services.map(service => ({
                service,
                deploymentId: 'original-release',
                source: { kind: 'repository' as const, snapshotId: `snapshot-${service}`,
                    backupOperationId: `backup-${service}`, origin: { environmentId: 'original', targetLinkId: 'original-link' } },
            })),
        } };
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport: {
            listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        } });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary>
            <DestinationInstanceContext.Provider value={{ tabId: 'pane-a',
                ref: { kind: 'route', params: { deploymentEnvironment: detail.environment.id } } as never,
                pathname: '/deployments/source-app', focused: true, visible: true, isFocused: () => true, navigation }}>
                <Page controller={controller} />
            </DestinationInstanceContext.Provider>
        </AccountNoticeInvestigationBoundary>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.header')).not.toBeNull());
            const banner = screen.findByTestId('project-deployments.environment.copyRestore');
            if (services.length) {
                expect(banner).not.toBeNull();
                for (const service of services) expect(screen.getTextContent()).toContain(service);
                expect(screen.findByTestId('project-deployments.environment.copyRestore.continue')).not.toBeNull();
            } else {
                expect(banner).toBeNull();
            }
            expect(screen.findByTestId('project-deployments.draft.copy.restore')).toBeNull();
        } finally {
            await screen.unmount();
            controller.retire();
        }
    });

    it('clears Workbench routing on a different Environment and keeps it on reselection', async () => {
        const first = createDeploymentEnvironmentDetailV1();
        const second = createDeploymentEnvironmentDetailV1({ environment: { ...first.environment, id: 'environment-production' } });
        const items = [first, second].map((detail, index) => ({ environment: detail.environment, title: index ? 'Production' : 'Staging' }));
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport: {
            listEnvironments: async () => ({ ok: true, value: { items, nextCursor: null } }),
            readEnvironment: async (_scope, id) => ({ ok: true, value: id === first.environment.id ? first : second }),
            readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
            listHistory: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        } });
        const plugin = { deploymentPlugin: 'app.plugin', deploymentPluginPage: 'jobs',
            deploymentPluginPath: '/recent', deploymentPluginView: 'detail' };
        type RouteParams = Parameters<NonNullable<DestinationNavigation['setParams']>>[0];
        let currentParams: RouteParams = {};
        function RoutedPage() {
            const [params, setParams] = React.useState<RouteParams>({
                deploymentEnvironment: first.environment.id, ...plugin,
            });
            React.useLayoutEffect(() => { currentParams = params; }, [params]);
            const navigation = React.useMemo<DestinationNavigation>(() => ({ push() {}, replace() {}, back() {},
                setParams: patch => setParams(current => ({ ...current, ...patch })),
            }), []);
            return <AccountNoticeInvestigationBoundary>
                <AppShellColumnContext.Provider value={{ present: true, columnVisible: false }}>
                    <DestinationInstanceContext.Provider value={{ tabId: 'pane-a', ref: { kind: 'route', params } as never,
                        pathname: '/deployments/source-app', focused: true, visible: true, isFocused: () => true, navigation }}>
                        <Page controller={controller} />
                    </DestinationInstanceContext.Provider>
                </AppShellColumnContext.Provider>
            </AccountNoticeInvestigationBoundary>;
        }
        const screen = await renderScreen(<RoutedPage />);
        try {
            const row = (id: string) => `project-deployments.rail.row.${id}`;
            await vi.waitFor(() => expect(screen.findByTestId(row(second.environment.id))).not.toBeNull());
            await screen.pressByTestIdAsync(row(first.environment.id));
            expect(currentParams).toMatchObject({ deploymentEnvironment: first.environment.id, ...plugin });
            await screen.pressByTestIdAsync(row(second.environment.id));
            expect(currentParams.deploymentEnvironment).toBe(second.environment.id);
            for (const key of Object.keys(plugin)) expect(currentParams[key], key).toBeUndefined();
        } finally { await screen.unmount(); controller.retire(); }
    });

    it('shows the Project Environments when its Services route replaces an open Environment', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport: {
            listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment,
                title: 'Production', currentDeployment: { ...receipt.deployment, state: 'failed' } }], nextCursor: null } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: receipt }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        } });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const page = (params: { deploymentEnvironment?: string }) => <AccountNoticeInvestigationBoundary>
            <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                <DestinationInstanceContext.Provider value={{ tabId: 'pane-a', ref: { kind: 'route', params } as never,
                    pathname: '/deployments/source-app', focused: true, visible: true, isFocused: () => true, navigation }}>
                    <Page controller={controller} />
                </DestinationInstanceContext.Provider>
            </AppShellColumnContext.Provider>
        </AccountNoticeInvestigationBoundary>;
        const screen = await renderScreen(page({ deploymentEnvironment: detail.environment.id }));
        try {
            expect(screen.findByTestId('project-deployments.rail')).toBeNull();
            await screen.update(page({}));
            // Nothing open: the Project page lists its Environments, each with its state (PAGE-ACCEPT-176 R11-D6).
            expect(stateWord(screen, detail.environment.id)?.tone).toBe('danger');
        } finally {
            await screen.unmount();
            controller.retire();
        }
    });

    // PAGE-ACCEPT-176 R12-D3: beside the Services column an open Environment stood in a split layout with an empty rail
    // until the Project's list answered, then the layout flipped to the Environment alone (the detail pane's 0.14 shift).
    it('opens an Environment beside the Services column alone from the first paint, before the list answers', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const pending = new Promise<never>(() => {});
        const controller = createDeploymentReadControllerV1({ scope: { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' },
            transport: {
                listEnvironments: async () => pending,
                readEnvironment: async () => ({ ok: true, value: detail }),
                readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
                listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
            } });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary>
            <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                <DestinationInstanceContext.Provider value={{ tabId: 'pane-a', ref: { kind: 'route', params: { deploymentEnvironment: detail.environment.id } } as never,
                    pathname: '/deployments/source-app', focused: true, visible: true, isFocused: () => true, navigation }}>
                    <Page controller={controller} />
                </DestinationInstanceContext.Provider>
            </AppShellColumnContext.Provider>
        </AccountNoticeInvestigationBoundary>);
        try {
            // The detail keeps one host at every width (R15-D10); beside the app's column that host draws no list.
            expect(screen.findByTestId('project-deployments.rail')).toBeNull();
            expect(screen.findByTestId('project-deployments.environment')).not.toBeNull();
        } finally { await screen.unmount(); controller.retire(); }
    });

    it('withholds the Environment count until the first collection response', async () => {
        const { CollectionList } = await import('@/components/ui/lists/collection/CollectionList');
        const detail = createDeploymentEnvironmentDetailV1();
        const response = { ok: true as const, value: { items: [{ environment: detail.environment, title: 'Staging' }], nextCursor: null } };
        let answer: (value: typeof response) => void = () => {};
        const pending = new Promise<typeof response>(resolve => { answer = resolve; });
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport: {
            listEnvironments: async () => pending,
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        } });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary>
            <DestinationInstanceContext.Provider value={{ tabId: 'pane-a', ref: { kind: 'route', params: { deploymentEnvironment: detail.environment.id } } as never,
                pathname: '/deployments/source-app', focused: true, visible: true, isFocused: () => true, navigation }}>
                <Page controller={controller} />
            </DestinationInstanceContext.Provider>
        </AccountNoticeInvestigationBoundary>);
        const rail = () => screen.findAllByType(CollectionList).find(node => node.props.testID === 'project-deployments.rail');
        try {
            expect(rail(), 'the selected Environment keeps the collection rail mounted').toBeDefined();
            expect(rail()?.props.count ?? null).toBeNull();
            await act(async () => answer(response));
            expect(rail()?.props.count).toBe(1);
        } finally {
            answer(response);
            await screen.unmount();
            controller.retire();
        }
    });

    // A version running without a health check is not trouble here: the Overview's Health says it once (R15-D1).
    it.each(['outcome_unknown', 'failed'] as const)('uses the shared needs-you treatment for a troubled Environment (%s), and removes it when the receipt recovers', async (trouble) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const previousLocalSettings = storage.getState().localSettings;
        storage.getState().applyLocalSettings({ sessionListNeedsYouHighlight: 'accent' });
        const detail = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        let state: typeof receipt.deployment.state = trouble;
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Staging',
                currentDeployment: { ...receipt.deployment, state } }], nextCursor: null } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: receipt }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        };
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport });
        const demand = { mounted: true, visible: true, focused: true };
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary><ProjectDeploymentsView controller={controller}
            demand={demand} lifetime={null} serverId={scope.serverId} accountId={scope.accountId} sourceId={scope.projectSourceId} />
        </AccountNoticeInvestigationBoundary>);
        try {
            // On the Project page the row's State says the trouble, as Services → Apps does, and goes quiet when the
            // receipt recovers (PAGE-ACCEPT-176 R11-D6).
            expect(stateWord(screen, detail.environment.id)?.tone).toMatch(/danger|warning/);
            state = 'succeeded';
            await act(async () => { await controller.refreshDemanded(); });
            expect(stateWord(screen, detail.environment.id)?.tone ?? 'quiet').toBe('quiet');
        } finally {
            await screen.unmount(); controller.retire();
            storage.setState({ localSettings: previousLocalSettings });
        }
    });

    it('keeps a failed Environment\'s state and where it runs on its rail row (lab d1 mixed)', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Staging',
                currentDeployment: { ...receipt.deployment, state: 'failed' } }], nextCursor: null } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: receipt }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        };
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport });
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary><ProjectDeploymentsView controller={controller}
            demand={{ mounted: true, visible: true, focused: true }} lifetime={null} serverId={scope.serverId}
            accountId={scope.accountId} sourceId={scope.projectSourceId} /></AccountNoticeInvestigationBoundary>);
        try {
            expect(stateWord(screen, detail.environment.id)?.tone).toBe('danger');
        } finally {
            await screen.unmount(); controller.retire();
        }
    });

    it('lists preview Environments under their own Previews group, after the Environments it counts (lab d5)', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const preview = { ...detail.environment, id: 'env-preview-142', purpose: 'preview' as const,
            previewTemplateEnvironmentId: detail.environment.id, previewRepositoryId: 'repo-app',
            previewPullRequestId: 'pr-142', previewTargetLinkId: 'link-preview' };
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Staging' },
                { environment: preview, title: 'pr-142' }], nextCursor: null } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        };
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport });
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary><ProjectDeploymentsView controller={controller}
            demand={{ mounted: true, visible: true, focused: true }} lifetime={null} serverId={scope.serverId}
            accountId={scope.accountId} sourceId={scope.projectSourceId} /></AccountNoticeInvestigationBoundary>);
        try {
            const ids = screen.tree.findAll((node: { props: Record<string, unknown> }) => typeof node.props.testID === 'string')
                .map((node: { props: Record<string, unknown> }) => node.props.testID as string);
            const group = ids.indexOf('project-deployments.project.previews');
            expect(group).toBeGreaterThan(ids.indexOf(`project-deployments.project.environments.row.${detail.environment.id}`));
            expect(ids.indexOf('project-deployments.project.previewRows.row.env-preview-142')).toBeGreaterThan(group);
        } finally {
            await screen.unmount(); controller.retire();
        }
    });

    it('pages the standalone Project across Previews and Environments and opens a later row', async () => {
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const detail = createDeploymentEnvironmentDetailV1();
        const environment = { ...detail.environment, id: 'later-environment', projectSourceId: scope.projectSourceId };
        const preview = { ...environment, id: 'preview-142', purpose: 'preview' as const,
            previewTemplateEnvironmentId: environment.id, previewRepositoryId: 'repo-app',
            previewPullRequestId: 'pr-142', previewTargetLinkId: 'link-preview' };
        const cursors: (string | undefined)[] = [];
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async (_scope, query) => {
                cursors.push(query.cursor);
                return { ok: true, value: query.cursor === 'older' ? {
                    items: [{ environment, title: 'Staging' }], nextCursor: null,
                } : {
                    items: [{ environment: preview, title: 'pr-142' }], nextCursor: 'older',
                } };
            },
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        };
        const controller = createDeploymentReadControllerV1({ scope, transport });
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary><ProjectDeploymentsView controller={controller}
            demand={{ mounted: true, visible: true, focused: true }} lifetime={null} serverId={scope.serverId}
            accountId={scope.accountId} sourceId={scope.projectSourceId} /></AccountNoticeInvestigationBoundary>);
        const project = 'project-deployments.project';
        const firstRow = `${project}.previewRows.row.${preview.id}`;
        const laterRow = `${project}.environments.row.${environment.id}`;
        const older = `${project}.paging.older`;
        const newer = `${project}.paging.newer`;
        try {
            await vi.waitFor(() => expect(screen.findByTestId(firstRow)).not.toBeNull());
            expect(screen.findByTestId(older)).not.toBeNull();
            expect(screen.findByTestId(newer)).toBeNull();
            expect(screen.findByTestId(laterRow)).toBeNull();
            expect(screen.findByTestId(`${project}.header-meta`)).toBeNull();
            expect(cursors).toEqual([undefined]);

            await screen.pressByTestIdAsync(older);
            await vi.waitFor(() => expect(screen.findByTestId(laterRow)).not.toBeNull());
            expect(screen.findByTestId(firstRow)).toBeNull();
            expect(screen.findByTestId(older)).toBeNull();
            expect(screen.findByTestId(newer)).not.toBeNull();
            expect(screen.findByTestId(`${project}.header-meta`)).toBeNull();
            expect(cursors.at(-1)).toBe('older');
            await screen.pressByTestIdAsync(laterRow);
            expect(router.spies.push).toHaveBeenLastCalledWith({
                pathname: '/deployments/[projectSourceId]',
                params: { projectSourceId: scope.projectSourceId, serverId: scope.serverId, deploymentEnvironment: environment.id },
            });

            await screen.pressByTestIdAsync(newer);
            await vi.waitFor(() => expect(screen.findByTestId(firstRow)).not.toBeNull());
            expect(screen.findByTestId(laterRow)).toBeNull();
        } finally {
            await screen.unmount();
            controller.retire();
        }
    });

    it.each([true, false])('excludes removed Environments from the Project list and does not request includeDeleted (live sibling %s)', async live => {
        const detail = createDeploymentEnvironmentDetailV1();
        const removed = { ...detail.environment, id: 'env-removed', deletedAtMs: 1_700_000_000_000 };
        const queries: unknown[] = [];
        // The Home returns removed Environments only when a read explicitly asks for `includeDeleted`.
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async (_scope, query) => {
                queries.push(query);
                return { ok: true, value: { items: [...(live ? [{ environment: detail.environment, title: 'Staging' }] : []),
                    ...(query.includeDeleted ? [{ environment: removed, title: 'Production' }] : [])], nextCursor: null } };
            },
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        };
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport });
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary><ProjectDeploymentsView controller={controller}
            demand={{ mounted: true, visible: true, focused: true }} lifetime={null} serverId={scope.serverId}
            accountId={scope.accountId} sourceId={scope.projectSourceId} /></AccountNoticeInvestigationBoundary>);
        try {
            const ids = screen.tree.findAll((node: { props: Record<string, unknown> }) => typeof node.props.testID === 'string')
                .map((node: { props: Record<string, unknown> }) => node.props.testID as string);
            expect(screen.findByTestId('project-deployments.empty') !== null).toBe(!live);
            expect(ids).not.toContain('project-deployments.project.removed');
            expect(ids).not.toContain('project-deployments.project.removedRows.row.env-removed');
            expect(ids).not.toContain('project-deployments.project.environments.row.env-removed');
            expect(ids.includes(`project-deployments.project.environments.row.${detail.environment.id}`)).toBe(live);
            expect(queries.every(query => (query as { includeDeleted?: true }).includeDeleted === undefined)).toBe(true);
        } finally {
            await screen.unmount(); controller.retire();
        }
    });

    it.each([[true, 1], [false, 0]] as const)('reads the selected Environment while its pane is visible (%s) even when another pane has focus', async (visible, reads) => {
        const detail = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        let environmentReads = 0;
        // QA #60: a retained pane beside the focused one stayed on "Loading" with its rail populated.
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Staging' }], nextCursor: null } }),
            readEnvironment: async () => { environmentReads++; return { ok: true, value: detail }; },
            readReceipt: async () => ({ ok: true, value: receipt }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [receipt.deployment], nextCursor: null } }),
        };
        const controller = createDeploymentReadControllerV1({ scope: { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' }, transport });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary>
            <DestinationInstanceContext.Provider value={{ tabId: 'pane-b', ref: { kind: 'route', params: { deploymentEnvironment: detail.environment.id } } as never,
                pathname: '/deployments/source-app', focused: false, visible, isFocused: () => false, navigation }}>
                <Page controller={controller} />
            </DestinationInstanceContext.Provider>
        </AccountNoticeInvestigationBoundary>);
        try {
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            expect(environmentReads).toBe(reads);
            expect(screen.findByTestId('project-deployments.environment') !== null).toBe(visible);
        } finally { await screen.unmount(); controller.retire(); }
    });
    it.each([[true, false], [false, true]] as const)('drops its own Environments list and the hosting Project header where the Services column stands beside it (column %s), keeping the Environment page', async (columnVisible, listShown) => {
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const detail = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Staging' }], nextCursor: null } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            readReceipt: async () => ({ ok: true, value: receipt }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [receipt.deployment], nextCursor: null } }),
        };
        const controller = createDeploymentReadControllerV1({ scope: { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' }, transport });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary>
            <AppShellColumnContext.Provider value={{ present: true, columnVisible }}>
                <DestinationInstanceContext.Provider value={{ tabId: 'pane-a', ref: { kind: 'route', params: { deploymentEnvironment: detail.environment.id } } as never,
                    pathname: '/deployments/source-app', focused: true, visible: true, isFocused: () => true, navigation }}>
                    <Page controller={controller} header={<View testID="hosting-header" />} />
                </DestinationInstanceContext.Provider>
            </AppShellColumnContext.Provider>
        </AccountNoticeInvestigationBoundary>);
        try {
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
            expect(screen.findByTestId('project-deployments.environment')).not.toBeNull();
            expect(screen.findByTestId(`project-deployments.rail.row.${detail.environment.id}`) !== null).toBe(listShown);
            // One title: beside the column the Environment's own header leads; the Project is its meta link.
            expect(screen.findByTestId('hosting-header') !== null).toBe(listShown);
        } finally { await screen.unmount(); controller.retire(); }
    });
});

describe('Project page State column', () => {
    // PAGE-ACCEPT-176 R12-D8: a never-deployed Environment's State said "—"; it says it is not deployed, quietly.
    it('says "Not deployed" for an Environment that has never deployed', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const controller = createDeploymentReadControllerV1({ scope: { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' },
            transport: {
                listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Staging' }], nextCursor: null } }),
                readEnvironment: async () => ({ ok: true, value: detail }),
                readReceipt: async () => ({ ok: false, error: 'not_found' }) as never,
                listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
            } });
        const screen = await renderScreen(<AccountNoticeInvestigationBoundary><ProjectDeploymentsView controller={controller}
            demand={{ mounted: true, visible: true, focused: true }} lifetime={null} serverId="home" accountId="account-owner" sourceId="source-app" />
        </AccountNoticeInvestigationBoundary>);
        try {
            const word = stateWord(screen, detail.environment.id) as { tone?: string; text?: string } | undefined;
            expect(word?.text).toBe('Not deployed');
            expect(word?.tone ?? 'quiet').toBe('quiet');
        } finally { await screen.unmount(); controller.retire(); }
    });
});
