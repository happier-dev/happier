import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

import { t } from '@/text';
import { standardCleanup } from '@/dev/testkit';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentInsights } = await import('./DeploymentInsights');
const inventoryPath = '/v1/deployments/environments';

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

describe('Deployment Insights inventory', () => {
    it.each(['failed', 'partial', 'paged', 'empty'] as const)('uses the inventory state on the desktop index: %s', async (state) => {
        const homeId = `srv_${'c'.repeat(32)}`;
        const serverId = await homes.addHome({
            serverIdentityId: homeId, currentAccount: true, name: 'Insights Home',
            serverUrl: 'https://insights-index.test', accountId: 'insights-viewer', accountEncryptionMode: 'plain',
        });
        const account = await captureLazyActionAccountContext(serverId);
        const open = vi.fn();
        const environment = createDeploymentEnvironmentHeaderV1({
            id: 'older', serverId: homeId, projectSourceId: 'site', owner: { kind: 'account', accountId: 'insights-viewer' },
            createdByAccountId: 'insights-viewer', contentArtifactId: 'art-older', telemetryPlacement: 'hosted',
        });
        await account.createArtifactDocument({
            artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content),
        });
        homes.answer(serverId, inventoryPath, { select: (_input, request) => {
            if (state === 'failed') return { status: 503, body: { error: 'unavailable' } };
            const older = new URL(request.url).searchParams.has('cursor');
            return { body: { ok: true, coverage: state === 'partial' ? 'partial' : 'complete',
                nextCursor: state === 'paged' && !older ? 'older' : null,
                items: older ? [environment] : [] } };
        } });
        const screen = await renderScreenWithHappierUi(
            <PluginSurfaceFocusEligibilityProvider active>
                <DeploymentInsights lifetime={account.accountLifetime} placement="page" subPath="" columnVisible open={open} />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        try {
            if (state === 'empty') {
                await waitForHomeGovernance(() => expect(screen.findByTestId('telemetry-insights.empty.enable')).not.toBeNull());
                await screen.pressByTestIdAsync('telemetry-insights.empty.enable');
                expect(open).toHaveBeenCalledWith('enable');
            } else if (state === 'paged') {
                await waitForHomeGovernance(() => expect(screen.findByTestId('telemetry-insights.pages.older')).not.toBeNull());
                expect(screen.findByTestId('telemetry-insights.empty.enable')).toBeNull();
                expect(screen.findByTestId('telemetry-insights.enable')).toBeNull();
                await screen.pressByTestIdAsync('telemetry-insights.pages.older');
                await waitForHomeGovernance(() => expect(open).toHaveBeenCalledWith('environment/site/older/product'));
            } else {
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('projects.deployments.allLoadErrorTitle')));
                expect(screen.findByTestId('telemetry-insights.empty.enable')).toBeNull();
                expect(screen.findByTestId('telemetry-insights.enable')).toBeNull();
                if (state === 'partial') expect(screen.getTextContent()).toContain(t('common.retry'));
            }
        } finally {
            await screen.unmount();
            account.dispose();
        }
    });

    it('shows measured counts and admitted zero, and no line for what Home does not know, on the signed inventory page', async () => {
        const homeId = `srv_${'b'.repeat(32)}`;
        const serverId = await homes.addHome({
            serverIdentityId: homeId,
            currentAccount: true,
            name: 'Insights Home',
            serverUrl: 'https://insights-inventory.test',
            accountId: 'insights-viewer',
            accountEncryptionMode: 'plain',
        });
        const account = await captureLazyActionAccountContext(serverId);
        const open = vi.fn();
        const fixtures = [
            { id: 'measured', title: 'Production', product: { status: 'available', events: 12, pageviews: 4 } },
            { id: 'zero', title: 'Preview', product: { status: 'available', events: 0, pageviews: 0 } },
            { id: 'unavailable', title: 'Collector', product: { status: 'unavailable' } },
        ] as const;
        const items = await Promise.all(fixtures.map(async ({ id, title, product }) => {
            const environment = createDeploymentEnvironmentHeaderV1({
                id, serverId: homeId, projectSourceId: 'site', owner: { kind: 'account', accountId: 'insights-viewer' },
                createdByAccountId: 'insights-viewer', contentArtifactId: `art-${id}`,
                telemetryPlacement: id === 'unavailable' ? 'machine' : 'hosted',
                telemetryMachineId: id === 'unavailable' ? 'collector' : null,
            });
            await account.createArtifactDocument({
                artifactId: environment.contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title },
                body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content),
            });
            return { ...environment, insights: { product, errors: { status: 'unavailable' }, regression: null } };
        }));
        homes.answer(serverId, inventoryPath, { select: (_input, request) => ({
            body: {
                ok: true, coverage: 'complete', nextCursor: null,
                items: new URL(request.url).searchParams.get('projection') === 'insights'
                    ? items : items.map(({ insights: _insights, ...environment }) => environment),
            },
        }) });
        const surface = (subPath: string) => (
            <PluginSurfaceFocusEligibilityProvider active>
                <DeploymentInsights lifetime={account.accountLifetime} placement="column" subPath={subPath} columnVisible open={open} />
                <DeploymentInsights lifetime={account.accountLifetime} placement="page" subPath="" columnVisible open={open} />
            </PluginSurfaceFocusEligibilityProvider>
        );
        const screen = await renderScreenWithHappierUi(surface(''));
        try {
            await waitForHomeGovernance(() => expect(open).toHaveBeenCalledWith('environment/site/measured/product'));
            const row = (id: string) => screen.findByTestId(`telemetry-insights.environment.${id}`);
            await waitForHomeGovernance(() => expect(row('measured')).not.toBeNull());
            expect(row('measured')?.props.accessibilityLabel).toEqual(expect.stringMatching(/Production.*Events: 12.*Pageviews: 4/));
            expect(row('zero')?.props.accessibilityLabel).toEqual(expect.stringMatching(/Preview.*Events: 0.*Pageviews: 0/));
            // Home knows nothing about what a computer keeps; the row must not call it unavailable.
            for (const id of ['measured', 'zero', 'unavailable']) expect(row(id)?.props.accessibilityLabel).not.toMatch(/unavailable|No regression/);
            await screen.pressByTestIdAsync('telemetry-insights.environment.zero');
            expect(open).toHaveBeenLastCalledWith('environment/site/zero/product');
            expect(screen.findByTestId('telemetry-insights.lens.flags')).toBeNull();
            await screen.update(surface('environment/site/zero/flags'));
            expect(screen.findByTestId('telemetry-insights.lens.flags')).not.toBeNull();
            expect(screen.findByTestId('telemetry-insights.lens.tests')).not.toBeNull();
            expect(homes.requests.filter(request => request.path.split('?')[0] === inventoryPath)).toHaveLength(1);
        } finally {
            await screen.unmount();
            account.dispose();
        }
    });
});
