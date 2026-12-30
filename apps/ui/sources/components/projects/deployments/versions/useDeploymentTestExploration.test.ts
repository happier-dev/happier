import { afterEach, expect, it } from 'vitest';

import type { VersionComparisonInputV1, VersionComparisonResultV1 } from '@happier-dev/database-protocol';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryInputV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { standardCleanup } from '@/dev/testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

import type { DeploymentVersionView } from './deploymentVersionViews';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useDeploymentTestGroupReading, useDeploymentTestBreakdown, useDeploymentTestWay } = await import('./useDeploymentTestReading');

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

it.each([
    { mode: 'plain', funnel: 'saved' },
    { mode: 'e2ee', funnel: 'saved' },
    { mode: 'e2ee', funnel: 'absent' },
    { mode: 'e2ee', funnel: 'stale' },
] as const)('reads each shown exploration on a $mode Home (funnel: $funnel)', async ({ mode, funnel }) => {
    const serverIdentityId = `srv_${'d'.repeat(32)}`;
    const accountId = 'shop-owner';
    const secret = new Uint8Array(32).fill(23);
    const credentials = mode === 'e2ee' ? {
        token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url'),
    } : undefined;
    const serverId = await homes.addHome({ serverIdentityId, currentAccount: true, name: 'Shop Home',
        serverUrl: 'https://test-exploration.test', accountId, accountEncryptionMode: mode, credentials });
    if (credentials) homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId: serverIdentityId, secret }),
    });
    const account = await captureLazyActionAccountContext(serverId);
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'production', serverId: serverIdentityId, projectSourceId: 'site',
        owner: { kind: 'account', accountId: 'shop-owner' }, createdByAccountId: 'shop-owner',
        contentArtifactId: 'art-production', telemetryPlacement: 'hosted',
        ...(funnel === 'stale' ? { contentBodyVersion: 2 } : {}) });
    const first = { id: 'signup', name: 'Signup', steps: [{ event: 'view' }, { event: 'signup' }] };
    const steps = [{ event: 'view', propertyFilter: { key: 'path', value: '/checkout' } }, { event: 'purchase' }, { event: 'receipt' }];
    const content = createDeploymentEnvironmentDetailV1({ environment }).content;
    await account.createArtifactDocument({
        artifactId: environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
        body: JSON.stringify({ ...content, ...(funnel !== 'absent' ? { telemetryFunnel: { revision: 1, steps: first.steps, funnels: [
            first, { id: 'checkout', name: 'Checkout', steps },
        ] } } : {}) }),
    });
    homes.answer(serverId, '/v1/deployments/environments/production', { body: { ok: true, environment, targetLinks: [] } });
    const started = Date.UTC(2026, 11, 29);
    const input: VersionComparisonInputV1 = {
        testId: 'test', round: 1, allocationRevision: 2, enrollmentStartsAt: started, enrollmentEndsAt: started + 1,
        evidenceEndsAt: started + 2, state: 'running', mode: 'concurrent',
        versions: [{ version: 'a', share: 5000, needed: 400 }, { version: 'b', share: 5000, needed: 400 }],
        goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 1, step: { event: 'purchase' } },
        furtherGoals: [], limits: [], gaps: [],
    };
    const comparison: VersionComparisonResultV1 = {
        testId: input.testId, round: input.round, allocationRevision: input.allocationRevision, readAt: input.evidenceEndsAt,
        case: 'exploratory', keepVersion: null, qualifyingVersions: [], gaps: [], versions: [], arrival: [], display: [], goals: [], limits: [], cohorts: [],
    };
    const version: Pick<DeploymentVersionView, 'environmentId' | 'test'> = {
        environmentId: environment.id,
        test: { id: 'test', state: 'running', startedAtMs: started, newVisitorsUntilMs: started + 1, resultOnMs: started + 2,
            endedAtMs: null, keptVersionId: null, shares: [],
            reading: { state: 'settled', choice: { kind: 'ask' }, comparison, operands: input, measures: { goal: { title: 'Purchase', kind: 'rate' } } } },
    };
    homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: raw => {
        const query = HostedAnalyticsQueryInputV1Schema.parse(raw);
        if (query.operation !== 'versionComparison') throw new Error('Expected the version comparison operation');
        const { detail } = TELEMETRY_ANALYTICS_SCHEMAS_V1.versionComparison.hostedInput.parse(query.input);
        const result = detail?.kind === 'breakdown' ? { kind: 'breakdown', status: 'ready', hasMore: false, rows: [] }
            : detail?.kind === 'way' ? { kind: 'way', status: 'no-funnel' } : comparison;
        return { body: { ok: true, result } };
    } });
    const requests = () => homes.requests.filter(request => request.path === HOSTED_ANALYTICS_QUERY_PATH_V1)
        .map(request => HostedAnalyticsQueryInputV1Schema.parse(request.input));
    const address = { projectSourceId: 'site', environmentId: environment.id };
    type Tab = 'none' | 'phones' | 'browsers' | 'way';
    const opened = await renderHook((tab: Tab) => {
        const demand = (visible: boolean) => ({ mounted: true, visible, focused: true });
        return {
            phones: useDeploymentTestGroupReading(account.accountLifetime, address, version, 'phones', demand(tab === 'phones')),
            browsers: useDeploymentTestBreakdown(account.accountLifetime, address, version, 'browser', demand(tab === 'browsers')),
            way: useDeploymentTestWay(account.accountLifetime, address, version, demand(tab === 'way')),
        };
    }, { initialProps: 'none' });
    try {
        expect(requests()).toHaveLength(0);
        if (funnel === 'stale') {
            await opened.rerender('way');
            await waitForHomeGovernance(() => expect(opened.getCurrent().way).toMatchObject({
                status: 'unavailable', failure: { code: 'deployment_conflict' },
            }));
            expect(requests()).toHaveLength(0);
            return;
        }
        await opened.rerender('phones');
        await waitForHomeGovernance(() => expect(opened.getCurrent().phones.reading?.comparison.case).toBe('exploratory'));
        expect(requests()).toHaveLength(1);
        expect(requests()[0]).toMatchObject({ input: { visitorGroup: 'phones' } });
        await opened.rerender('browsers');
        await waitForHomeGovernance(() => expect(opened.getCurrent().browsers.reading?.status).toBe('ready'));
        expect(requests()).toHaveLength(2);
        expect(requests()[1]).toMatchObject({ input: { detail: { kind: 'breakdown', dimension: 'browser' } } });
        await opened.rerender('way');
        await waitForHomeGovernance(() => expect(opened.getCurrent().way.reading?.status).toBe('no-funnel'));
        expect(requests()).toHaveLength(3);
        expect(requests()[2]?.input).toHaveProperty('detail');
        expect(requests()[2]?.input).toMatchObject({ savedEvidence: { readAt: comparison.readAt, assigned: 0 } });
        const way = requests()[2];
        if (way?.operation !== 'versionComparison') throw new Error('Expected the version comparison operation');
        expect(way.input.detail).toEqual(mode === 'e2ee' ? { kind: 'way', steps: funnel === 'saved' ? steps : null } : { kind: 'way' });
    } finally {
        await opened.unmount();
        account.dispose();
    }
});
