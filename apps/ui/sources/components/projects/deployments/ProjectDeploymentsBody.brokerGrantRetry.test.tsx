import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentBrokerCredentialWithdrawResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentBrokerGrantCloseV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => viewport, Dimensions: { get: () => viewport } });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
const router = await vi.hoisted(async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: { deploymentEnvironment: 'environment-staging' } });
});
vi.mock('expo-router', () => router.module);
const modal = await vi.hoisted(async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true, confirmResult: true });
});
vi.mock('@/modal', () => modal.module);
afterEach(standardCleanup);
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
const { createDeploymentActions } = await import('./deploymentActions');
const { t } = await import('@/text');
const wait = { timeout: 15_000 };

describe('Project deployments removal', () => {
    it('offers Retry for the Broker grant closes an Environment delete left pending', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
        const controller = createDeploymentReadControllerV1({ scope, transport: {
            listEnvironments: async () => ({ ok: true, value: {
                items: [{ environment: detail.environment, title: 'Preview' }], nextCursor: null,
            } }),
            readEnvironment: async () => ({ ok: true, value: detail }),
            listDomains: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
            listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
            readReceipt: async () => ({ ok: false as const, failure: { code: 'deployment_unavailable', retryable: true } }),
        } });
        const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const close: DeploymentBrokerGrantCloseV1 = { operation: 'grant.close', homeId: scope.serverId, accountId: scope.accountId,
            resourceId: 'broker:grant:6f1d0c52-8d3e-4b7a-9f61-2c4e5a7b8d90', projectSourceId: scope.projectSourceId,
            environmentId: detail.environment.id, targetLinkId: detail.targetLinks[0]!.targetLink.id };
        // The Home answered the delete but its Broker did not acknowledge the grant close.
        const deleteEnvironment = vi.fn(async () => ({ ok: true as const, environmentId: detail.environment.id,
            revision: detail.environment.revision + 1, detached: false, pendingBrokerGrantCloses: [close] }));
        const closeBrokerGrants = vi.fn(async () => ({ pending: [] }));
        const actions = { ...createDeploymentActions(lifetime, scope.projectSourceId), deleteEnvironment, closeBrokerGrants };
        router.resetParams();
        const { ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<ModalProvider><AccountNoticeInvestigationBoundary>
            <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                <ProjectDeploymentsView controller={controller} actions={actions as never}
                    demand={{ mounted: true, visible: true, focused: true }} lifetime={lifetime}
                    serverId={scope.serverId} accountId={scope.accountId} sourceId={scope.projectSourceId} />
            </AppShellColumnContext.Provider>
        </AccountNoticeInvestigationBoundary></ModalProvider>);
        try {
            await vi.waitFor(() => { expect(screen.findByTestId('project-deployments.environment.menu')).not.toBeNull(); }, wait);
            await screen.pressByTestIdAsync('project-deployments.environment.menu');
            await vi.waitFor(() => { expect(screen.findByTestId('project-deployments.environment.menu.delete')).not.toBeNull(); }, wait);
            await screen.pressByTestIdAsync('project-deployments.environment.menu.delete');
            await vi.waitFor(() => {
                expect(screen.findByTestId('project-deployments.disposition.confirm')?.props.disabled).toBe(false);
            }, wait);
            await screen.pressByTestIdAsync('project-deployments.disposition.confirm');
            await vi.waitFor(() => { expect(deleteEnvironment).toHaveBeenCalledOnce(); }, wait);
            await vi.waitFor(() => {
                expect(modal.module.Modal.confirm).toHaveBeenCalledWith(t('projects.deployments.platformLink.grantClosePendingTitle'),
                    t('projects.deployments.platformLink.grantClosePendingBody'), expect.anything());
            }, wait);
            await vi.waitFor(() => { expect(closeBrokerGrants).toHaveBeenCalledWith([close]); }, wait);
        } finally {
            await screen.unmount();
            controller.retire();
        }
    });
});

it('carries a detailed withdrawal refusal through Retry, and leaves canceled review idle', async () => {
    const { DeploymentBrokerGrantWithdrawRow } = await import('./DeploymentBrokerGrantWithdrawal');
    const close: DeploymentBrokerGrantCloseV1 = { operation: 'grant.close', homeId: 'home', accountId: 'account-owner',
        resourceId: 'broker:grant:6f1d0c52-8d3e-4b7a-9f61-2c4e5a7b8d90', projectSourceId: 'source-app',
        environmentId: 'environment-staging', targetLinkId: 'target-link' };
    const withdraw = vi.fn<React.ComponentProps<typeof DeploymentBrokerGrantWithdrawRow>['withdrawBrokerGrant']>()
        .mockResolvedValue(DeploymentBrokerCredentialWithdrawResultV1Schema.parse({
            status: 'withdrawn', resourceRevision: 2, localEnrollment: 'removed',
        }))
        .mockRejectedValueOnce(createActionExecuteFailureError({ ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' }))
        .mockRejectedValueOnce(createActionExecuteFailureError({ ok: false, errorCode: 'secret_missing', error: 'secret_missing',
            details: { deployable: false, missingRequiredSecretNames: ['GRANT_KEY'] } }));
    const screen = await renderScreen(<DeploymentBrokerGrantWithdrawRow close={close} withdrawBrokerGrant={withdraw} platform="Example" testID="withdraw" />);
    try {
        await screen.pressByTestIdAsync('withdraw');
        expect(screen.getTextContent()).toContain(t('projects.deployments.platformLink.grantWithdraw'));
        await screen.pressByTestIdAsync('withdraw');
        expect(screen.getTextContent()).toContain('GRANT_KEY');
        await screen.pressByTestIdAsync('withdraw');
        expect(screen.findHostByTestId('withdraw.done')).not.toBeNull();
    } finally { await screen.unmount(); }
});
