import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DeploymentVersionListResultV1Schema } from '@happier-dev/protocol';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const { push } = vi.hoisted(() => ({ push: vi.fn<(href: unknown) => void>() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push } }).module;
});
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
    await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { t } = await import('@/text');
const { DeploymentInsights } = await import('../deployments/DeploymentInsights');
const { ProjectExperimentsBody } = await import('./ProjectExperimentsBody');

afterEach(async () => {
    standardCleanup();
    push.mockClear();
    await homes.reset();
});

it('reopens the selected Environment test from Project Experiments in the same detail as Insights', async () => {
    const serverIdentityId = `srv_${'9'.repeat(32)}`;
    const accountId = 'shop-owner';
    const projectSourceId = 'site';
    const serverId = await homes.addHome({
        serverIdentityId, currentAccount: true, name: 'Shop Home',
        serverUrl: 'https://experiments-project.test', accountId, accountEncryptionMode: 'plain',
    });
    const account = await captureLazyActionAccountContext(serverId);
    const key = 'checkout-offer';
    const now = Date.now();
    const environments = [
        { id: 'preview', name: 'Preview', choice: 'Preview offer' },
        { id: 'production', name: 'Production', choice: 'Production offer' },
    ];
    const headers: ReturnType<typeof createDeploymentEnvironmentHeaderV1>[] = [];
    for (const { id, name } of environments) {
        const environment = createDeploymentEnvironmentHeaderV1({ id, serverId: serverIdentityId, projectSourceId,
            owner: { kind: 'account', accountId }, createdByAccountId: accountId, contentArtifactId: `art-${id}` });
        const { revision } = await account.createArtifactDocument({
            artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content),
        });
        const header = { ...environment, contentHeaderVersion: revision.headerVersion, contentBodyVersion: revision.bodyVersion };
        headers.push(header);
        homes.answer(serverId, `/v1/deployments/environments/${id}`, { body: { ok: true, environment: header, targetLinks: [] } });
    }
    homes.answer(serverId, '/v1/deployments/environments', { select: (_input, request) => {
        const requested = new URL(request.url).searchParams.get('environmentIds')?.split(',');
        return { body: { ok: true, coverage: 'complete', nextCursor: null, items: headers.filter(({ id }) => !requested || requested.includes(id)) } };
    } });
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, {
        body: DeploymentVersionListResultV1Schema.parse({ items: environments.map(({ id, name, choice }) => ({
            environmentId: id, environmentName: name, production: id === 'production', key, mayChange: true,
            revision: 3, changedAtMs: now, content: null, lastAskedOnDay: null,
            serving: {
                originalVersionId: 'original', allowedOrigins: [],
                versions: [{ id: 'original', value: { kind: 'text', text: 'Original' } }, { id: 'challenger', value: { kind: 'text', text: choice } }],
                rules: [{ id: 'everyone', kind: 'everyone', versionId: 'challenger', off: false }],
                test: { id: `test-${id}`, round: 1, allocationRevision: 2, ruleId: 'everyone',
                    shares: [{ versionId: 'original', percent: 40 }, { versionId: 'challenger', percent: 60 }],
                    startedAtMs: now - 60_000, newVisitorsUntilMs: null, resultOnMs: null,
                    state: 'kept', endedAtMs: now, keptVersionId: 'challenger' },
            },
        })) }),
    });
    function Project() {
        const state = useServerCredentialAccountScopeBinding(serverId);
        return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
            <ProjectExperimentsBody isFocused workspaceRef={{ id: 'shop', serverId, machineId: 'local', rootPath: '/shop',
                createdAtMs: now, source: { sourceId: projectSourceId, revision: 1 } }} />
        </ServerCredentialAccountScopeBindingProvider>;
    }
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><ModalProvider><Project /></ModalProvider></InjectedAuthProvider>);
    try {
        // The window belongs to the Home of this Project, so it can also be saved there with days.
        await waitForHomeGovernance(() => expect(screen.findByTestId('experiments-new'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('experiments-new');
        await waitForHomeGovernance(() => expect(screen.findByTestId('experiment-start-options')).not.toBeNull());
        await screen.pressByTestIdAsync('experiment-start-measured:script');
        await screen.pressByTestIdAsync('experiment-start-options');
        await waitForHomeGovernance(() => expect(screen.findAllByTestId('experiment-start-when').length).toBeGreaterThan(0));
        const previewRow = () => screen.findAll((node) => (
            typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(key) && node.props.accessibilityLabel.endsWith(', Preview') && typeof node.props.onPress === 'function'
        )).at(-1);
        await waitForHomeGovernance(() => expect(previewRow(), screen.getTextContent()).toBeDefined());
        // Two places of one change read apart by what each one ended with.
        expect(screen.getTextContent()).toContain(t('visitorVersions.keptName', { name: 'Preview offer' }));
        expect(screen.getTextContent()).toContain(t('visitorVersions.keptName', { name: 'Production offer' }));
        await pressTestInstanceAsync(previewRow(), 'Preview visitor test');
        const href = push.mock.lastCall?.[0];
        expect(typeof href).toBe('string');
        const opened = new URL(String(href), 'https://experiments-project.test');
        expect(opened.searchParams.get('serverId')).toBe(serverIdentityId);
        expect(opened.searchParams.get('deploymentEnvironment')).toBe('preview');
        await screen.update(<InjectedAuthProvider credentials={null}><PluginSurfaceFocusEligibilityProvider active>
            <DeploymentInsights lifetime={account.accountLifetime} placement="page"
                subPath={opened.searchParams.get('deploymentInsights') ?? ''} columnVisible open={() => {}} />
        </PluginSurfaceFocusEligibilityProvider></InjectedAuthProvider>);
        await waitForHomeGovernance(() => {
            const choice = screen.findByTestId('visitor-test.version.challenger')?.props.accessibilityLabel;
            expect(choice, screen.getTextContent()).toContain('Preview offer');
        });
    } finally {
        await screen.unmount();
        account.dispose();
    }
});
