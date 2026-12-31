import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { act, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { t } from '@/text';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryInputV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);

const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentInsights } = await import('../DeploymentInsights');

afterEach(async () => {
    standardCleanup();
    router.spies.push.mockClear();
    await homes.reset();
});

async function openPage(lens: 'tests' | 'flags' | 'newTest' | 'newFlag', deploy: boolean, items: readonly unknown[] = [], key?: string, counted = false,
    /** Released to a server; `gate` holds its receipt back. */
    released: Readonly<{ manage: boolean; gate?: Promise<void> }> | null = null) {
    const serverIdentityId = `srv_${'d'.repeat(32)}`;
    const serverId = await homes.addHome({
        serverIdentityId, currentAccount: true, name: 'Shop Home',
        serverUrl: `https://new-${lens.toLowerCase()}.test`, accountId: 'shop-owner', accountEncryptionMode: 'plain',
    });
    const account = await captureLazyActionAccountContext(serverId);
    const owned = createDeploymentEnvironmentHeaderV1({ id: 'production', serverId: serverIdentityId, projectSourceId: 'site',
        owner: { kind: 'account', accountId: 'shop-owner' }, createdByAccountId: 'shop-owner', contentArtifactId: 'art-production', ...(counted ? { telemetryPlacement: 'hosted' } : {}),
        ...(released ? { runtimeTargetLinkId: 'target-link' } : {}) });
    const environment = { ...owned, capabilities: { ...owned.capabilities, deploy, ...(released ? { manage: released.manage } : {}) } };
    await account.createArtifactDocument({
        artifactId: environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
        body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content),
    });
    homes.answer(serverId, '/v1/deployments/environments/production', { body: { ok: true, environment,
        targetLinks: released ? [createDeploymentTargetLinkHeaderV1({ environmentId: 'production', activeDeploymentId: 'deployment-a' })] : [] } });
    if (released) {
        const { content } = createDeploymentReceiptDetailV1();
        const deployment = createDeploymentReceiptHeaderV1({ environmentId: 'production', contentArtifactId: 'art-receipt' });
        await account.createArtifactDocument({ artifactId: 'art-receipt', header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Release', steps: content.steps }, body: JSON.stringify(content) });
        homes.answer(serverId, '/v1/deployments/receipts/deployment-a', { body: { ok: true, deployment, cancellable: false }, ...(released.gate ? { respondAfter: released.gate } : {}) });
        homes.answer(serverId, '/v1/deployments/environments/production/domains', { body: { ok: true, environmentId: 'production', revision: environment.revision, domains: [], nextCursor: null } });
    }
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { select: () => ({ body: { items } }) });
    const queries: string[] = [];
    homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: raw => {
        const { operation } = HostedAnalyticsQueryInputV1Schema.parse(raw);
        queries.push(operation);
        if (operation === 'names') return { body: { ok: true, result: { hasMore: false, events: [
            { name: 'Signup completed', count: 100 }, { name: 'Order confirmed', count: 70 },
            { name: 'Opened basket', count: 65 }, { name: 'Refund requested', count: 60 },
        ] } } };
        return { status: 404, body: { ok: false, code: 'deployment_content_unavailable' } };
    } });
    function Page() {
        const [subPath, open] = React.useState(`environment/site/production/${lens}${key ? `/${key}` : ''}`);
        return (
            <PluginSurfaceFocusEligibilityProvider active>
                <DeploymentInsights lifetime={account.accountLifetime} placement="page" subPath={subPath} columnVisible open={open} />
            </PluginSurfaceFocusEligibilityProvider>
        );
    }
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><modal.module.ModalProvider><Page /></modal.module.ModalProvider></InjectedAuthProvider>);
    return { screen, serverId: account.accountLifetime.scope.serverId, queries, close: async () => { await screen.unmount(); account.dispose(); } };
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

async function layOut(screen: Awaited<ReturnType<typeof openPage>>['screen']) {
    await act(async () => {
        for (const node of screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 904, height: 420 } } });
    });
}

it.each([['newTest', 'agent'], ['newTest', 'self'], ['newFlag', 'self']] as const)('leads from %s to Domains when a released website has no address (%s)', async (lens, card) => {
    const { screen, serverId, close } = await openPage(lens, true, [], undefined, false, { manage: true });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await layOut(screen);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('pageChanges.noDomain')));
        expect(screen.getTextContent()).not.toContain(t('pageChanges.noAddress'));
        await screen.pressByTestIdAsync(`new-change.${card}`);
        expect(router.spies.push.mock.calls.at(-1)?.[0]).toMatchObject({ pathname: '/deployments/[projectSourceId]',
            params: { projectSourceId: 'site', serverId, deploymentEnvironment: 'production', deploymentTab: 'domains' } });
    } finally {
        await close();
    }
});

it('only says that the address is missing to somebody who may not change Domains', async () => {
    const { screen, close } = await openPage('newTest', true, [], undefined, false, { manage: false });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await layOut(screen);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('pageChanges.noDomain')));
        expect(screen.findByTestId('new-change.agent')?.props.accessibilityRole).not.toBe('button');
        expect(screen.findByTestId('new-change.self')?.props.accessibilityRole).not.toBe('button');
    } finally {
        await close();
    }
});

it('still points to the first release while there was none', async () => {
    const { screen, close } = await openPage('newTest', true);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await layOut(screen);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('pageChanges.noAddress')));
        expect(screen.findByTestId('new-change.agent')?.props.accessibilityRole).not.toBe('button');
    } finally {
        await close();
    }
});

it('says nothing about the address while the release is still being read', async () => {
    let answer = () => {};
    const { screen, close } = await openPage('newTest', true, [], undefined, false, { manage: true, gate: new Promise<void>((resolve) => { answer = resolve; }) });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await layOut(screen);
        expect(screen.getTextContent()).toContain(t('pageChanges.versionsBody'));
        answer();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('pageChanges.noDomain')));
    } finally {
        answer();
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

it.each([['stopped', 'visitor-test.again'], ['kept', 'visitor-test.back-to-original']] as const)('still offers the next step of a test that was %s before its date and kept its numbers', async (state, next) => {
    const now = Date.now(), day = 86_400_000;
    const test = { id: 't', ruleId: 'rollout', shares: [{ versionId: 'original', percent: 50 }, { versionId: 'b', percent: 50 }], allocationRevision: 2, round: 1,
        startedAtMs: now - 9 * day, newVisitorsUntilMs: now + 19 * day, resultOnMs: now + 26 * day, state, keptVersionId: state === 'kept' ? 'b' : null, endedAtMs: now - 1000 };
    const goal = { id: 'goal', unit: 'share', direction: 'higher', purpose: 'main', contrasts: [],
        versions: ['original', 'b'].map((version) => ({ version, n: 100, value: 0.04, range: { lower: 0.03, upper: 0.05 } })) };
    const { screen, close } = await openPage('tests', true, [{ mayChange: true, environmentId: 'production', environmentName: 'Production', production: true, key: 'offers', revision: 3, changedAtMs: now, lastAskedOnDay: null, content: null,
        serving: { originalVersionId: 'original', versions: [{ id: 'original', value: { kind: 'text', text: 'first' } }, { id: 'b', value: { kind: 'text', text: 'second' } }],
            rules: [{ id: 'rollout', versionId: state === 'kept' ? 'b' : 'original', kind: 'everyone', off: false }], allowedOrigins: [], test },
        countedResults: [{ choice: { kind: 'record' }, result: { testId: 't', round: 1, allocationRevision: 2, readAt: now, case: 'stopped', keepVersion: null, qualifyingVersions: [], gaps: [],
            versions: [], arrival: [], display: [], goals: [goal], limits: [], cohorts: [] } }] }], 'offers');
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId(next)).not.toBeNull());
    } finally {
        await close();
    }
});

it.each([true, false])('opens the ready change with the right Start options (counted: %s)', async (counted) => {
    const { screen, queries, close } = await openPage('newTest', true, [{
        mayChange: true, environmentId: 'production', environmentName: 'Production', production: true,
        key: 'offers', revision: 1, changedAtMs: Date.now(), lastAskedOnDay: null, content: null,
        serving: {
            originalVersionId: 'original',
            versions: [{ id: 'original', value: { kind: 'text', text: 'first' } }, { id: 'b', value: { kind: 'text', text: 'second' } }],
            rules: [{ id: 'rollout', versionId: 'original', kind: 'everyone', off: false }], allowedOrigins: [], test: null,
        },
    }], undefined, counted);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await act(async () => {
            for (const node of screen.root.findAll(candidate => typeof candidate.props.onLayout === 'function')) {
                node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 904, height: 420 } } });
            }
        });
        await screen.pressByTestIdAsync('new-change.have');
        await screen.pressByTestIdAsync('new-change.ready.offers');
        await waitForHomeGovernance(() => expect(screen.findByTestId(counted ? 'visitor-start.start' : 'visitor-start.insights')).not.toBeNull());
        if (counted) {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Signup completed'));
            await screen.pressByTestIdAsync('visitor-start.limits.open');
            expect(screen.findByTestId('visitor-start.limit.add')).not.toBeNull();
            await screen.pressByTestIdAsync('visitor-start.limit.add');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Refund requested'));
        } else {
            expect(screen.findByTestId('visitor-start.start')).toBeNull();
            expect(screen.getTextContent()).toContain(t('visitorVersions.startNothing'));
            expect(queries).not.toContain('names');
        }
    } finally {
        // A window nobody closed would still stand in the next page.
        await act(async () => { modal.spies.hideAll(); });
        await close();
    }
});
