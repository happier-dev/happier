import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { act, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { t } from '@/text';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentInsights } = await import('../DeploymentInsights');

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

async function openPage(lens: 'tests' | 'flags' | 'newTest' | 'newFlag', deploy: boolean) {
    const serverIdentityId = `srv_${'d'.repeat(32)}`;
    const serverId = await homes.addHome({
        serverIdentityId, currentAccount: true, name: 'Shop Home',
        serverUrl: `https://new-${lens.toLowerCase()}.test`, accountId: 'shop-owner', accountEncryptionMode: 'plain',
    });
    const account = await captureLazyActionAccountContext(serverId);
    const owned = createDeploymentEnvironmentHeaderV1({ id: 'production', serverId: serverIdentityId, projectSourceId: 'site',
        owner: { kind: 'account', accountId: 'shop-owner' }, createdByAccountId: 'shop-owner', contentArtifactId: 'art-production' });
    const environment = { ...owned, capabilities: { ...owned.capabilities, deploy } };
    await account.createArtifactDocument({
        artifactId: environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
        body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content),
    });
    homes.answer(serverId, '/v1/deployments/environments/production', { body: { ok: true, environment, targetLinks: [] } });
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { select: () => ({ body: { items: [] } }) });
    function Page() {
        const [subPath, open] = React.useState(`environment/site/production/${lens}`);
        return (
            <PluginSurfaceFocusEligibilityProvider active>
                <DeploymentInsights lifetime={account.accountLifetime} placement="page" subPath={subPath} columnVisible open={open} />
            </PluginSurfaceFocusEligibilityProvider>
        );
    }
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><Page /></InjectedAuthProvider>);
    return { screen, close: async () => { await screen.unmount(); account.dispose(); } };
}

it('asks how to start from the New button of an Environment without any tests, and goes back to the list', async () => {
    const { screen, close } = await openPage('tests', true);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-tests.empty.new')).not.toBeNull());
        await screen.pressByTestIdAsync('visitor-tests.empty.new');
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await screen.pressByTestIdAsync('new-change.back');
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-tests.empty.new')).not.toBeNull());
    } finally {
        await close();
    }
});

it('begins the first flag right on the empty page, and says when no computer holds the folder', async () => {
    const { screen, close } = await openPage('flags', true);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        expect(screen.findByTestId('new-change.back')).toBeNull();
        await act(async () => {
            for (const node of screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 904, height: 420 } } });
        });
        await screen.pressByTestIdAsync('new-change.agent');
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.no-folder-action')).not.toBeNull());
        await screen.pressByTestIdAsync('new-change.back');
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
    } finally {
        await close();
    }
});

it.each([['newTest', 'tests'], ['newFlag', 'flags']] as const)('says who can when somebody without the right to deploy opens %s by a link, and offers no New button in the list', async (link, lens) => {
    const { screen, close } = await openPage(link, false);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.noRight')).not.toBeNull());
        expect(screen.findByTestId('new-change.ask')).toBeNull();
        await screen.pressByTestIdAsync('new-change.noRight-action');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t(lens === 'tests' ? 'visitorVersions.tests' : 'visitorVersions.flags')));
        expect(screen.findByTestId(`visitor-${lens}.empty.new`)).toBeNull();
    } finally {
        await close();
    }
});
