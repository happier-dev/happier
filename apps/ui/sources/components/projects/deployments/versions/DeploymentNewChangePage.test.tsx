import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol';
import { deploymentVersionOriginalRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { act, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { t } from '@/text';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryInputV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { TelemetryCaptureTransportContext } from '../telemetryCaptureReads';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal),
);

const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => route.params }));
vi.mock('expo-router', () => router.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentInsights } = await import('../DeploymentInsights');

afterEach(async () => {
    standardCleanup();
    route.params = {};
    router.spies.push.mockClear();
    await homes.reset();
});

async function openPage(lens: 'tests' | 'flags' | 'newTest' | 'newFlag' | 'events', deploy: boolean, items: readonly unknown[] = [], key?: string, counted = false,
    /** Released to a server; `gate` holds its receipt back. */
    released: Readonly<{ manage: boolean; gate?: Promise<void> }> | null = null,
    events: boolean | 'check' = false) {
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
    let rows = items;
    if (events === true) {
        const { artifactId, revision } = await account.createArtifactDocument({
            header: { environmentId: 'production', kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: 'Checkout comparison' },
            body: JSON.stringify({ title: 'Checkout comparison', sentence: null, choices: [], pageEvents: [
                { versionId: 'original', ruleId: 'order', name: 'Order confirmed', meaning: 'Order confirmed', address: 'https://shop.test/checkout', pathIndex: 0 },
            ], testReading: { decision: 'manual', allocationRevision: 1, comparison: {
                versions: [{ version: 'original', share: 5000, needed: null }, { version: 'b', share: 5000, needed: null }],
                goal: { id: 'goal', kind: 'frequency', unit: 'count', direction: 'higher', windowMs: 1000, step: { event: 'Signup completed' } },
                furtherGoals: [], limits: [],
            } } }),
        });
        rows = [...items, {
            ...readyRow, key: 'checkout-test', content: { artifactId, ...revision },
            serving: { ...readyRow.serving, test: { id: 'checkout-test', ruleId: 'rollout', shares: [{ versionId: 'original', percent: 50 }, { versionId: 'b', percent: 50 }],
                allocationRevision: 1, round: 1, startedAtMs: Date.now() - 1000, newVisitorsUntilMs: Date.now() + 86400000, resultOnMs: Date.now() + 172800000, state: 'running', endedAtMs: null, keptVersionId: null } },
        }];
    }
    if (events === 'check') await saveEventChecks(serverId, serverIdentityId, account);
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { select: () => ({ body: { items: rows } }) });
    let orderArrived = false;
    let invalidate = () => {};
    const eventTransport: React.ContextType<typeof TelemetryCaptureTransportContext> = {
        observeHostedChanges: (_scope, changed) => { invalidate = changed; changed(); return () => {}; },
    };
    const queries: string[] = [];
    homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: raw => {
        const { operation, input } = HostedAnalyticsQueryInputV1Schema.parse(raw);
        queries.push(operation);
        if (operation === 'names' && 'arrivalHistory' in input && input.arrivalHistory) {
            return { body: { ok: true, result: { hasMore: false, events: [
                { name: 'Signup completed', count: 100, days: [0, 0, 0, 0, 0, 0, 100], lastArrivedAtMs: Date.now() },
                ...(orderArrived ? [{ name: 'Order confirmed', count: 1, days: [0, 0, 0, 0, 0, 0, 1], lastArrivedAtMs: Date.now() }] : []),
            ] } } };
        }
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
                <TelemetryCaptureTransportContext.Provider value={eventTransport}>
                    <DeploymentInsights lifetime={account.accountLifetime} placement="page" subPath={subPath} columnVisible open={open} />
                </TelemetryCaptureTransportContext.Provider>
            </PluginSurfaceFocusEligibilityProvider>
        );
    }
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><modal.module.ModalProvider><Page /></modal.module.ModalProvider></InjectedAuthProvider>);
    return { screen, serverId: account.accountLifetime.scope.serverId, queries, arrive: () => act(async () => { orderArrived = true; invalidate(); }), close: async () => { await screen.unmount(); account.dispose(); } };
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

it('opens the code change page while the original is still the only version served', async () => {
    // The Design handoff tells the builder to save these alternatives before opening the pull request.
    // The Home installs the original rule from the empty rules list on that first save.
    const { screen, close } = await openPage('newTest', true, [{
        ...readyRow,
        key: 'checkout-design',
        serving: {
            ...readyRow.serving,
            versions: ['original', 'design-1'].map(id => ({ id, value: { kind: 'branch', name: id } })),
            rules: [deploymentVersionOriginalRuleV1('original')],
        },
    }], undefined, true);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await layOut(screen);
        await screen.pressByTestIdAsync('new-change.have');
        await screen.pressByTestIdAsync('new-change.ready.checkout-design');
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-flag.header')).not.toBeNull());
        // Nobody recorded a pull request: starting stays the person's choice, with what it means beside it.
        expect(screen.findByTestId('visitor-next.unknown')).not.toBeNull();
        expect(screen.findByTestId('visitor-start.start')).toBeNull();
    } finally {
        await act(async () => { modal.spies.hideAll(); });
        await close();
    }
});

it.each([['values', true], ['values', false], ['an already serving code flag', true]] as const)('opens Start for %s (counted: %s)', async (kind, counted) => {
    const row = kind === 'values' ? readyRow : {
        ...readyRow,
        serving: {
            ...readyRow.serving,
            versions: ['original', 'b'].map(id => ({ id, value: { kind: 'branch', name: id } })),
            rules: [{ id: 'team', versionId: 'b', kind: 'team', off: false }, ...readyRow.serving.rules],
        },
    };
    const { screen, queries, close } = await openPage('newTest', true, [row], undefined, counted);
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

const readyRow = {
    mayChange: true, environmentId: 'production', environmentName: 'Production', production: true,
    key: 'offers', revision: 1, changedAtMs: Date.now(), lastAskedOnDay: null, content: null,
    serving: {
        originalVersionId: 'original',
        versions: [{ id: 'original', value: { kind: 'text', text: 'first' } }, { id: 'b', value: { kind: 'text', text: 'second' } }],
        rules: [{ id: 'rollout', versionId: 'original', kind: 'everyone', off: false }], allowedOrigins: [], test: null,
    },
};

it('uses the arriving event as the editable goal when starting a ready change', async () => {
    const { screen, arrive, close } = await openPage('events', true, [readyRow], undefined, true, null, true);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-events.Order confirmed'), screen.getTextContent()).not.toBeNull());
        await arrive();
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-events.Order confirmed.use')).not.toBeNull());
        await screen.pressByTestIdAsync('visitor-events.Order confirmed.use');
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        await layOut(screen);
        await screen.pressByTestIdAsync('new-change.have');
        await screen.pressByTestIdAsync('new-change.ready.offers');
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('visitor-start.goal')?.props.accessibilityLabel).toContain('Order confirmed');
        });
        await screen.pressByTestIdAsync('visitor-start.goal');
        await waitForHomeGovernance(() => expect(screen.findByTestId('dropdown-option-Signup_completed'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('dropdown-option-Signup_completed');
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-start.goal')?.props.accessibilityLabel).toContain('Signup completed'));
    } finally {
        await close();
    }
});

it('returns from New test to the event that opened it', async () => {
    const { screen, arrive, close } = await openPage('events', true, [readyRow], undefined, true, null, true);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-events.Order confirmed')).not.toBeNull());
        await arrive();
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-events.Order confirmed.use')).not.toBeNull());
        await screen.pressByTestIdAsync('visitor-events.Order confirmed.use');
        await waitForHomeGovernance(() => expect(screen.findByTestId('new-change.ask')).not.toBeNull());
        expect.soft(screen.findByTestId('new-change.back')?.props.accessibilityLabel).toBe(t('visitorVersions.events'));
        await screen.pressByTestIdAsync('new-change.back');
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-events.Order confirmed')).not.toBeNull());
        expect(screen.findByTestId('visitor-events.Signup completed')).toBeNull();
    } finally {
        await close();
    }
});

it('opens the test that counts on the event and returns to that event', async () => {
    const { screen, close } = await openPage('events', true, [readyRow], undefined, true, null, true);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-events.Signup completed.test.checkout-test'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('visitor-events.Signup completed.test.checkout-test');
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-test.header')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Checkout comparison');
        await screen.pressByTestIdAsync('visitor-test.back');
        await waitForHomeGovernance(() => expect(screen.findByTestId('visitor-events.Signup completed')).not.toBeNull());
        expect(screen.findByTestId('visitor-events.Order confirmed')).toBeNull();
    } finally {
        await close();
    }
});

const CHECK_TRIGGER = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';

async function saveEventChecks(serverId: string, serverIdentityId: string, account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>) {
    const home = createWorkflowAutomationHttpBoundary();
    for (const [id, title, event] of [['signup-check', 'Signup floor', 'Signup completed'], ['order-check', 'Order floor', 'Order confirmed']]) {
        const artifactId = `${id}-view`;
        await account.createArtifactDocument({ artifactId, ...encodeAnalyticsViewArtifact({
            title, source: { kind: 'product-analytics', query: { operation: 'trend',
                input: { serverId: serverIdentityId, environmentId: 'production', since: 0, until: 100, bucketMs: 10, event },
            } }, presentation: { kind: 'chart', measure: 'events' },
        }) });
        const { executionRecipe: _recipe, ...stored } = createWorkflowAutomationDetailFixture({ id, revision: 1, triggerId: CHECK_TRIGGER });
        home.rows.set(id, AutomationDefinitionDetailSchema.parse({ ...stored, name: title, assignments: [], hostedDataViewArtifactId: artifactId,
            observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: {
                condition: { kind: 'threshold', threshold: 25, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
                    series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
                destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16', endpoint: { kind: 'direct', audience: 'direct', id: '12345' } },
            } },
        }));
    }
    await homes.setActionPolicy(serverId, WORKFLOW_TRIGGER_LIST_ACTION_ID, 'ui', 'allowed');
    for (const read of ['POST /v3/automations/query', 'GET /v3/automations/signup-check']) homes.answer(serverId, read, { select: async (_body, request) => {
        const response = await home.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected the Home Automation query');
        return { status: response.status, body: await response.json() };
    } });
}

it('opens the saved Check that uses the event', async () => {
    const { screen, close } = await openPage('events', true, [], undefined, true, null, 'check');
    try {
        const link = 'visitor-events.Signup completed.check.signup-check';
        await waitForHomeGovernance(() => expect(screen.findByTestId(link), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync(link);
        const destination = new URL(String(router.spies.push.mock.lastCall?.[0] ?? ''), 'https://app.test');
        expect(destination.pathname).toBe('/monitoring/check');
        route.params = Object.fromEntries(destination.searchParams);
        const { NumberCheckPage } = await import('@/components/workflows/checks/NumberCheckPage');
        const detail = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><NumberCheckPage /></InjectedAuthProvider>);
        try {
            await waitForHomeGovernance(() => expect(detail.getTextContent()).toContain('Signup floor'));
            expect(detail.getTextContent()).not.toContain('Order floor');
        } finally {
            await detail.unmount();
        }
    } finally {
        await close();
    }
});
