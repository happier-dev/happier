import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createDeploymentReadControllerV1,
    type DeploymentReadTransportV1,
} from '@happier-dev/deployments';
import {
    createDeploymentEnvironmentDetailV1,
    createDeploymentReceiptDetailV1,
} from '@happier-dev/deployments/testing/v1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { AppShellColumnContext } from '@/components/navigation/shell/appRail/appShellColumnContext';

const renderCounts = vi.hoisted(() => ({
    detail: 0,
    telemetry: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }),
);
const router = await vi.hoisted(async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock();
});
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});
vi.mock('@/components/sessions/localServices/LocalServiceCaptureView', () => ({
    LocalServiceCaptureView: () => null,
}));

vi.mock('./DeploymentEnvironmentDetail', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./DeploymentEnvironmentDetail')>();
    const Original = actual.DeploymentEnvironmentDetail;
    const Counted = React.memo(function CountedDeploymentEnvironmentDetail(
        props: React.ComponentProps<typeof Original>,
    ) {
        renderCounts.detail += 1;
        return React.createElement(Original, props);
    });
    return {
        ...actual,
        DeploymentEnvironmentDetail: Counted,
    };
});

vi.mock('./DeploymentTelemetryPanel', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./DeploymentTelemetryPanel')>();
    const Original = actual.DeploymentTelemetryPanel;
    const Counted = React.memo(function CountedDeploymentTelemetryPanel(
        props: React.ComponentProps<typeof Original>,
    ) {
        renderCounts.telemetry += 1;
        return React.createElement(Original, props);
    });
    return {
        ...actual,
        DeploymentTelemetryPanel: Counted,
    };
});

afterEach(() => {
    renderCounts.detail = 0;
    renderCounts.telemetry = 0;
    standardCleanup();
});

const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { useDeploymentPresentationDemand } = await import('./useDeploymentPresentationDemand');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');

function Page(props: Readonly<{ controller: ReturnType<typeof createDeploymentReadControllerV1> }>) {
    const demand = useDeploymentPresentationDemand(false);
    const scope = props.controller.scope;
    const lifetime = React.useMemo(
        () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }),
        [scope],
    );
    return (
        <ProjectDeploymentsView
            controller={props.controller}
            demand={demand}
            lifetime={lifetime as never}
            serverId={scope.serverId}
            accountId={scope.accountId}
            sourceId="source-app"
        />
    );
}

describe('Environment open render budget', () => {
    it('avoids re-rendering DeploymentEnvironmentDetail on unrelated parent collection updates and avoids re-rendering DeploymentTelemetryPanel on unrelated domains/history updates', async () => {
        const baseDetail = createDeploymentEnvironmentDetailV1();
        let detailVersion = baseDetail;
        const receipt = createDeploymentReceiptDetailV1();
        let siblingState: 'succeeded' | 'failed' = 'succeeded';
        let domainCount = 0;
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };

        let listDomainsCalls = 0;
        const transport: DeploymentReadTransportV1 = {
            listEnvironments: async () => ({
                ok: true,
                value: {
                    items: [
                        { environment: detailVersion.environment, title: detailVersion.content.name },
                        {
                            environment: { ...detailVersion.environment, id: 'env-sibling' },
                            title: 'Staging',
                            currentDeployment: { ...receipt.deployment, id: `dep-${siblingState}`, state: siblingState },
                        },
                    ],
                    nextCursor: null,
                },
            }),
            readEnvironment: async () => ({ ok: true, value: detailVersion }),
            readReceipt: async () => ({ ok: true, value: receipt }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
            listDomains: async () => {
                listDomainsCalls += 1;
                return {
                    ok: true,
                    value: {
                        items: domainCount === 0 ? [] : [{
                            domain: {
                                id: 'dom-1',
                                environmentId: detailVersion.environment.id,
                                state: 'active',
                                revision: domainCount,
                                contentArtifactId: 'art-dom-1',
                                createdAtMs: 1,
                                updatedAtMs: 1,
                            },
                            content: {
                                v: 1,
                                hostname: `app-${domainCount}.example.test`,
                                target: { kind: 'host', service: 'web', port: 3000 },
                            },
                        } as never],
                        nextCursor: null,
                    },
                };
            },
        };

        const controller = createDeploymentReadControllerV1({ scope, transport });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };

        const tree = (
            <AccountNoticeInvestigationBoundary>
                <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                    <DestinationInstanceContext.Provider
                        value={{
                            tabId: 'pane-a',
                            ref: {
                                kind: 'route',
                                params: {
                                    deploymentEnvironment: baseDetail.environment.id,
                                    deploymentTab: 'telemetry',
                                },
                            } as never,
                            pathname: '/deployments/source-app',
                            focused: true,
                            visible: true,
                            isFocused: () => true,
                            navigation,
                        }}
                    >
                        <Page controller={controller} />
                    </DestinationInstanceContext.Provider>
                </AppShellColumnContext.Provider>
            </AccountNoticeInvestigationBoundary>
        );

        const screen = await renderScreen(tree);
        try {
            await vi.waitFor(() => {
                expect(renderCounts.telemetry).toBeGreaterThanOrEqual(1);
                expect(listDomainsCalls).toBeGreaterThanOrEqual(1);
            }, { timeout: 10_000 });
            // Drain initial Suspense + receipt/history/domains microtasks so baseline is settled.
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 25));
            });

            // Capture settled baseline counts after initial open.
            const detailAfterOpen = renderCounts.detail;
            const telemetryAfterOpen = renderCounts.telemetry;
            const domainsCallsBeforeUpdate = listDomainsCalls;

            // 1) Unrelated sibling status update in parent ProjectDeploymentsView collection -> 0 extra renders of DeploymentEnvironmentDetail!
            siblingState = 'failed';
            await act(async () => {
                controller.invalidate([{ kind: 'environment', environmentId: 'env-sibling' }]);
                await new Promise((resolve) => setTimeout(resolve, 25));
            });
            expect(renderCounts.detail).toBe(detailAfterOpen);

            // 2) Unrelated domains update on DeploymentEnvironmentDetail while on Telemetry tab -> 0 extra renders of DeploymentTelemetryPanel!
            domainCount = 1;
            await act(async () => {
                controller.invalidate([{ kind: 'domains', environmentId: baseDetail.environment.id }]);
                await new Promise((resolve) => setTimeout(resolve, 25));
            });
            expect(listDomainsCalls).toBeGreaterThan(domainsCallsBeforeUpdate);
            expect(renderCounts.telemetry).toBe(telemetryAfterOpen);

            // 3) Real-change control: genuine Environment detail change DOES update DeploymentEnvironmentDetail and DeploymentTelemetryPanel!
            detailVersion = {
                ...baseDetail,
                environment: { ...baseDetail.environment, revision: baseDetail.environment.revision + 1 },
                content: { ...baseDetail.content, name: 'Production Renamed' },
            };
            await act(async () => {
                controller.invalidate([{ kind: 'environment', environmentId: baseDetail.environment.id }]);
                await Promise.resolve();
            });
            await vi.waitFor(() => {
                expect(renderCounts.telemetry).toBeGreaterThan(telemetryAfterOpen);
            });
        } finally {
            await screen.unmount();
            controller.retire();
        }
    });
});
