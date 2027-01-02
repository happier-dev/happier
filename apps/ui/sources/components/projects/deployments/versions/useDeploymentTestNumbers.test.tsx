import * as React from 'react';
import type { VersionComparisonInputV1 } from '@happier-dev/database-protocol';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryInputV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChanges, createVisitorReading, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { t } = await import('@/text');
const { readDeploymentReadRefusalRecovery } = await import('../deploymentPresentation');
const { useDeploymentTestStartNumbers } = await import('./useDeploymentTestStartNumbers');
const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
const { DeploymentTestPage } = await import('./DeploymentTestPage');

afterEach(async () => { standardCleanup(); await homes.reset(); });

it('shows who stands behind the numbers and the way to the goal, reads another kind when it is picked, and opens Product on this test', async () => {
    const serverIdentityId = `srv_${'e'.repeat(32)}`;
    const serverId = await homes.addHome({ serverIdentityId, currentAccount: true, name: 'Shop Home', serverUrl: 'https://numbers.test', accountId: 'sam', accountEncryptionMode: 'plain' });
    const account = await captureLazyActionAccountContext(serverId);
    const change = createVisitorChanges()[1]!, four = change.environments[0]!;
    const environment = createDeploymentEnvironmentHeaderV1({ id: four.environmentId, serverId: serverIdentityId, projectSourceId: 'site', owner: { kind: 'account', accountId: 'sam' },
        createdByAccountId: 'sam', contentArtifactId: 'art-production', telemetryPlacement: 'hosted' });
    await account.createArtifactDocument({ artifactId: environment.contentArtifactId, header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
        body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content) });
    homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
    const ids = four.choices.map(({ id }) => id), started = VISITOR_VERSIONS_NOW - 9 * 86_400_000;
    const comparison: VersionComparisonInputV1 = { testId: four.test!.id, round: 1, allocationRevision: 1, enrollmentStartsAt: started, enrollmentEndsAt: started + 28 * 86_400_000, evidenceEndsAt: started + 35 * 86_400_000,
        state: 'running', mode: 'concurrent', versions: ids.map((version) => ({ version, share: 2500, needed: 400 })),
        goal: { id: 'signup', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 1, step: { event: 'signed_up' } }, furtherGoals: [], limits: [], gaps: [] };
    const reading = createVisitorReading('collecting', ids);
    const version = { ...four, test: { ...four.test!, startedAtMs: started, reading: { state: 'live' as const, comparison, measures: { signup: { title: 'Sign-ups', kind: 'rate' as const } } } },
        pageEvents: [{ ruleId: 'field', name: 'field_pressed', meaning: 'Pressed the field', address: 'https://shop.test/' }] } as unknown as typeof four;
    const kinds: string[] = [];
    let wayRefused = true;
    homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: (raw) => {
        const query = HostedAnalyticsQueryInputV1Schema.parse(raw);
        if (query.operation !== 'versionComparison') throw new Error('Expected the version comparison operation');
        const { detail } = TELEMETRY_ANALYTICS_SCHEMAS_V1.versionComparison.hostedInput.parse(query.input);
        if (detail?.kind === 'way' && wayRefused) return { status: 404, body: { ok: false, code: 'deployment_content_unavailable' } };
        if (detail?.kind === 'way') return { body: { ok: true, result: { kind: 'way', status: 'ready', steps: [['$pageview', 900], ['field_pressed', 300], ['signed_up', 90]].map(([event, reached]) =>
            ({ step: { event }, versions: ids.map((id) => ({ version: id, reached })) })) } } };
        if (detail?.kind !== 'breakdown') throw new Error('Expected a detail');
        kinds.push(detail.dimension);
        return { body: { ok: true, result: { kind: 'breakdown', status: 'ready', hasMore: false, rows: [{ key: detail.dimension === 'device' ? 'mobile' : `a ${detail.dimension}`, versions: ids.map((id) => ({ version: id, assigned: 400, value: 0.04 })) }] } } };
    } });
    const nothing = () => {};
    const screen = await renderScreen(<DeploymentTestPage lifetime={account.accountLifetime} projectSourceId="site" demand={{ mounted: true, visible: true, focused: true }} change={change} version={version}
        reading={reading} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW} onBack={nothing} onStart={nothing} onTurnOnInsights={nothing} onOpenApproval={nothing} />);
    const shown = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
    try {
        await shown(() => expect(screen.getTextContent()).toContain(t('visitorVersions.phones')));
        // Refused steps say why in their own card; every number stays, and trying again reads only the steps.
        await shown(() => expect(screen.findByTestId('visitor-test.way.retry')).not.toBeNull());
        expect(screen.getTextContent()).toContain(readDeploymentReadRefusalRecovery('deployment_content_unavailable')!.remedy);
        expect(screen.findByTestId('visitor-test.goals')).not.toBeNull();
        expect(screen.findByTestId('visitor-test.part.devices.row.mobile')).not.toBeNull();
        wayRefused = false;
        await screen.pressByTestIdAsync('visitor-test.way.retry');
        await shown(() => expect(screen.getTextContent()).toContain(t('visitorVersions.sawPage')));
        expect(screen.findByTestId('visitor-test.way.retry')).toBeNull();
        // The page is said once, a step in the words somebody gave it, the goal as the test calls it.
        expect(screen.getTextContent()).toContain(t('visitorVersions.sawPage'));
        expect(screen.getTextContent()).toContain('Pressed the field');
        expect(screen.getTextContent()).not.toContain('$pageview');
        expect(kinds.sort()).toEqual(['device', 'entry', 'referrer']);
        await screen.pressByTestIdAsync('visitor-test.part.devices:browser');
        await shown(() => expect(screen.findByTestId('visitor-test.part.devices.row.a browser')).not.toBeNull());
        await screen.pressByTestIdAsync('visitor-test.part.devices.row.a browser');
        const href = String(router.spies.push.mock.lastCall?.[0]);
        const product = new URL(href, 'https://app.test');
        expect(JSON.parse(product.searchParams.get('productFilters')!)).toEqual([
            { dimension: 'test', operator: 'is', value: four.test!.id }, { dimension: 'browser', operator: 'is', value: 'a browser' }]);
        const { WorkspaceRouteBody } = await import('@/app/(app)/deployments/[projectSourceId]');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
        await screen.update(<AccountNoticeInvestigationBoundary><AppPaneProvider><DestinationInstanceContext.Provider value={{
            tabId: 'deployments', pathname: product.pathname, focused: true, visible: true, isFocused: () => true,
            navigation: { push: () => {}, replace: () => {}, back: () => {} },
            ref: { kind: 'route', params: { projectSourceId: 'site', ...Object.fromEntries(product.searchParams) } },
        }}><WorkspaceRouteBody /></DestinationInstanceContext.Provider></AppPaneProvider></AccountNoticeInvestigationBoundary>);
        await shown(() => expect(screen.findByTestId('project-deployments.telemetry.product'), screen.getTextContent()).not.toBeNull());
    } finally {
        await screen.unmount();
        account.dispose();
    }
});

it('tells a failed, refused and empty catalog apart, and keeps the name of a saved page event alongside arrived events', async () => {
    const serverIdentityId = `srv_${'f'.repeat(32)}`;
    const serverId = await homes.addHome({ serverIdentityId, currentAccount: true, name: 'Shop Home', serverUrl: 'https://start-numbers.test', accountId: 'sam', accountEncryptionMode: 'plain' });
    const account = await captureLazyActionAccountContext(serverId);
    const baseVersion = createVisitorChanges()[1]!.environments[0]!;
    const version = { ...baseVersion, pageEvents: [
        { versionId: 'original', ruleId: 'internal-rule', name: 'field_pressed', meaning: 'Pressed the field', address: 'https://shop.test/', pathIndex: 0 },
    ] };
    const environment = createDeploymentEnvironmentHeaderV1({ id: version.environmentId, serverId: serverIdentityId, projectSourceId: 'site',
        owner: { kind: 'account', accountId: 'sam' }, createdByAccountId: 'sam', contentArtifactId: 'art-production', telemetryPlacement: 'hosted' });
    await account.createArtifactDocument({ artifactId: environment.contentArtifactId, header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
        body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content) });
    homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
    let answer: Readonly<{ status?: number; body: object }> = { status: 503, body: { ok: false, code: 'analytics_store_unavailable' } };
    const propertyReads: { key: string; offset: number }[] = [];
    homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: (raw) => {
        const query = HostedAnalyticsQueryInputV1Schema.parse(raw);
        if (query.operation === 'properties') {
            return { body: { ok: true, result: { propertyKeys: ['order_id', 'total'], hasMore: false } } };
        }
        if (query.operation === 'breakdown') {
            const { dimension, offset } = TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(query.input);
            if (dimension.kind === 'utm_campaign') return { body: { ok: true, result: { rows: [{ key: 'spring-letter', events: 4, uniqueActors: 2 }], hasMore: false } } };
            if (dimension.kind !== 'property') throw new Error('Expected a property breakdown');
            const { key } = dimension;
            propertyReads.push({ key, offset: offset ?? 0 });
            const propertyValue = key === 'order_id' && !offset ? 'order-1' : 12;
            const row = { key: String(propertyValue), events: 3, uniqueActors: 3, propertyValue };
            return { body: { ok: true, result: { rows: [row], hasMore: key === 'order_id' && !offset } } };
        }
        if (query.operation === 'trend') {
            TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.input.parse(query.input);
            return { body: { ok: true, result: { totalEvents: 9, buckets: [], uniqueActors: 8 } } };
        }
        return answer;
    } });
    const demand = { mounted: true, visible: true, focused: true };
    const read = () => useDeploymentTestStartNumbers(account.accountLifetime, { projectSourceId: 'site', environmentId: version.environmentId },
        version, demand);
    const hook = await renderHook(read);
    try {
        const numbers = () => { const read = hook.getCurrent(); return read.status === 'ready' ? read.numbers : null; };
        const again = () => act(async () => { const read = hook.getCurrent(); if (read.status === 'unavailable') read.retry(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('unavailable'));
        // Nothing arrived yet is not a failure: what somebody added can be the goal.
        answer = { body: { ok: true, result: { events: [], hasMore: false } } };
        await again();
        await waitForHomeGovernance(() => expect(numbers()).toMatchObject({ events: [], announced: [{ name: 'field_pressed', title: 'Pressed the field' }] }));
    } finally {
        await hook.unmount();
    }
    answer = { status: 403, body: { ok: false, code: 'deployment_access_denied' } };
    const refused = await renderHook(read);
    try {
        await waitForHomeGovernance(() => expect(refused.getCurrent().status).toBe('denied'));
    } finally {
        await refused.unmount();
    }
    answer = { body: { ok: true, result: { events: [{ name: 'signed_up', count: 9 }, { name: 'field_pressed', count: 3 }], hasMore: false } } };
    const arrived = await renderHook(read);
    try {
        await waitForHomeGovernance(() => expect(arrived.getCurrent()).toMatchObject({ status: 'ready', numbers: { events: [
            { name: 'signed_up', title: 'signed_up', meaning: null, perWeek: 9, conditions: [] },
            { name: 'field_pressed', title: 'Pressed the field', meaning: null, perWeek: 3, conditions: [] },
        ] } }));
        const current = arrived.getCurrent();
        if (current.status !== 'ready') throw new Error('Expected the event catalog');
        const choices = await current.numbers.events.find(event => event.name === 'signed_up')
            ?.loadNumericProperties?.(new AbortController().signal);
        expect.soft(choices).toEqual(['total']);
        expect(propertyReads).toEqual([{ key: 'order_id', offset: 0 }, { key: 'total', offset: 0 }]);
        expect(await current.numbers.loadVisitorChoices?.('campaign', 0)).toEqual({ choices: [{ visitors: { campaign: 'spring-letter' }, share: 25 }], nextOffset: null });
    } finally {
        await arrived.unmount();
        account.dispose();
    }
});
