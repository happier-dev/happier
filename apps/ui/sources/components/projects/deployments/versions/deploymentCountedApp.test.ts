import { afterEach, describe, expect, it } from 'vitest';
import { AnalyticsVersionComparisonResultV1Schema } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1,
    deploymentVersionWriteHttpPathV1, DeploymentVersionListResultV1Schema, DeploymentVersionStartInputV1Schema, type DeploymentVersionServingV1 } from '@happier-dev/protocol';
import { PROJECT_SOURCES_READ_BATCH_PATH_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { encodeBase64 } from '@/encryption/base64';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { prepareDeploymentTestStart } from './testStartComparison';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { createDeploymentVersionActions } = await import('./deploymentVersionActionDispatch');
const { createDeploymentReadTransport } = await import('../deploymentReadTransport');
const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');

describe('counted Start and its frozen reading at the App front door', () => {
    afterEach(() => {
        homes.reset();
        return standardCleanup();
    });

    it('seals the hosted plan’s private copy and reopens the matching saved round', async () => {
        const accountId = 'effect-owner';
        const projectSourceId = 'effect-project';
        const environmentId = 'effect-environment';
        const key = 'offers';
        const serverIdentityId = `srv_${'5'.repeat(32)}`;
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const { serverId } = await addSealingAccountHomeForTests(homes, {
            name: 'Effect Home', serverUrl: 'https://counted-effects.test', serverIdentityId, accountId,
            credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') },
        });
        const scope = { serverId, accountId };
        const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        await homes.setActionPolicy(serverId, [DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, 'projects.sources.read'], 'ui', 'allowed');
        const source = { ok: true, canManage: true, source: { id: projectSourceId, revision: 1, name: 'Offers',
            owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } };
        homes.answer(serverId, PROJECT_SOURCES_READ_BATCH_PATH_V1, { body: { results: [{ sourceId: projectSourceId, result: source }] } });
        homes.answer(serverId, `/v1/projects/sources/${projectSourceId}`, { body: source });
        homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, { body: { ok: true, targetLinks: [],
            environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId,
                owner: { kind: 'account', accountId } }) } });
        const shares = [{ versionId: 'original', percent: 50 }, { versionId: 'challenger', percent: 50 }];
        const now = 1766831400000;
        const prepared = prepareDeploymentTestStart({
            goal: { title: 'Private purchase title', event: 'purchase', condition: null, count: 'often', withinDays: 2 },
            also: [], limits: [], participation: 100, groupId: null, smallest: 0, startsAtMs: null, weeks: 2, decides: 'person',
        }, shares, null, now)!;
        const startPath = deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_START_ACTION_ID_V1).replace(':environmentId', environmentId);
        const split = { testId: 't', round: 2, allocationRevision: 2 };
        homes.answer(serverId, startPath, { body: { environmentId, key, revision: 2, ...split } });

        const actions = createDeploymentVersionActions(lifetime, projectSourceId);
        const started = await actions.start({ environmentId, key, expectedRevision: 1, shares,
            newVisitorsUntilMs: prepared.dates.newVisitorsUntilMs, resultOnMs: prepared.dates.resultOnMs,
            counted: { kind: 'hosted', plan: prepared, privateDraft: {
                title: 'Private change title', sentence: null, choices: [], pageAddress: 'https://example.test/secret',
            } },
        });
        expect(started, homes.requests.map(({ path }) => path).join(', ')).toEqual({ status: 'done' });
        const write = homes.requests.find(request => request.path === startPath)?.input;
        expect(write).toMatchObject({ counted: { kind: 'hosted', content: {
            artifactId: expect.any(String), headerVersion: expect.any(Number), bodyVersion: expect.any(Number),
        } } });
        expect(JSON.stringify(write)).not.toContain('Private');
        expect(JSON.stringify(write)).not.toContain('example.test');
        expect(JSON.stringify(write)).not.toContain('measures');
        expect(write).toMatchObject({ counted: { decision: 'manual', comparison: prepared.comparison } });
        const content = DeploymentVersionStartInputV1Schema.parse(write).counted?.content;
        expect(content).toBeDefined();
        const result = AnalyticsVersionComparisonResultV1Schema.parse({ ...split,
            readAt: prepared.dates.resultOnMs, case: 'too-few', keepVersion: null, qualifyingVersions: [], gaps: [], versions: [],
            arrival: [], display: [], goals: [], limits: [], cohorts: [],
        });
        const serving: DeploymentVersionServingV1 = { originalVersionId: 'original', versions: [
            { id: 'original', value: { kind: 'text', text: 'first' } },
            { id: 'challenger', value: { kind: 'text', text: 'second' } },
        ], rules: [{ id: 'rollout', versionId: 'original', kind: 'everyone', off: false }], allowedOrigins: [],
        test: { id: split.testId, ruleId: 'rollout', shares, allocationRevision: split.allocationRevision, round: split.round, startedAtMs: now,
            newVisitorsUntilMs: prepared.dates.newVisitorsUntilMs, resultOnMs: prepared.dates.resultOnMs, state: 'finished',
            keptVersionId: null, endedAtMs: prepared.dates.resultOnMs } };
        const saved = DeploymentVersionListResultV1Schema.parse({ items: [
            { mayChange: true, environmentId, environmentName: 'Production', production: true, key, revision: 3, changedAtMs: result.readAt,
                latestPublication: null, lastAskedOnDay: null, serving, content, countedResults: [
                    { choice: { kind: 'record' }, result: { ...result, round: 1, allocationRevision: 1, case: 'one-winner' } },
                    { choice: { kind: 'ask' }, result },
                ] },
        ] });
        homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: saved });
        const controller = createDeploymentReadControllerV1({ scope: { ...scope, projectSourceId }, transport: createDeploymentReadTransport(lifetime) });
        const lease = controller.acquireChanges({ mounted: true, visible: true, focused: true });
        try {
            await lease.refresh();
            expect(lease.getSnapshot()).toMatchObject({ status: 'ready', value: { items: [{ title: 'Private change title',
                environments: [{ pageAddress: 'https://example.test/secret', test: { state: 'decide', reading: {
                    state: 'settled', choice: { kind: 'ask' }, comparison: result,
                    measures: { goal: { kind: 'frequency', title: 'Private purchase title' } },
                } }, countedRounds: [{ comparison: { round: 1 } }, { comparison: { round: 2 } }] }],
            }] } });

            const restartedAt = prepared.dates.resultOnMs + 100;
            const restartedEnrollmentEnd = restartedAt + 86_400_000;
            const restartedResultOn = restartedEnrollmentEnd + 86_400_000;
            const nextSplit = { testId: split.testId, round: 3, allocationRevision: 4 };
            homes.answer(serverId, startPath, { body: { environmentId, key, revision: 4, ...nextSplit } });
            const ordinary = await actions.start({
                environmentId, key, expectedRevision: 3, shares,
                newVisitorsUntilMs: restartedEnrollmentEnd,
                resultOnMs: restartedResultOn,
            });
            expect(ordinary).toEqual({ status: 'done' });
            const previous = saved.items[0];
            if (!previous?.mayChange || !serving.test) throw new Error('Expected the version saved by counted Start');
            homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: DeploymentVersionListResultV1Schema.parse({ items: [{
                ...previous, revision: 4, serving: { ...serving, test: {
                    ...serving.test, allocationRevision: nextSplit.allocationRevision, round: nextSplit.round, state: 'running', endedAtMs: null,
                    startedAtMs: restartedAt,
                    newVisitorsUntilMs: restartedEnrollmentEnd,
                    resultOnMs: restartedResultOn,
                } },
            }] }) });
            await lease.refresh();
            const restarted = lease.getSnapshot().value?.items[0]?.environments[0];
            expect(restarted?.test).toMatchObject({ state: 'running', shares });
            expect(restarted?.test?.reading).toBeUndefined();
            expect(restarted?.countedRounds?.[1]?.measures.goal?.title).toBe('Private purchase title');

            homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: DeploymentVersionListResultV1Schema.parse({ items: [{
                ...previous, revision: 5, countedCloseUnavailable: true, countedResults: [],
                serving: { ...serving, test: { ...serving.test, state: 'running', endedAtMs: null } },
            }] }) });
            await lease.refresh();
            const nobodyCounting = lease.getSnapshot().value?.items[0]?.environments[0]?.test;
            expect(nobodyCounting).toMatchObject({ state: 'running', countedCloseUnavailable: true, shares });
            expect(nobodyCounting?.reading).toBeUndefined();

            homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: DeploymentVersionListResultV1Schema.parse({ items: [{
                ...previous, revision: 6, countedClosePending: true, countedCloseRefusal: 'hosted_analytics_writes_pending', countedResults: [],
                serving: { ...serving, test: { ...serving.test, state: 'running', endedAtMs: null } },
            }] }) });
            await lease.refresh();
            const pending = lease.getSnapshot().value?.items[0]?.environments[0]?.test;
            expect(pending).toMatchObject({ countedClosePending: true, countedCloseRefusal: 'hosted_analytics_writes_pending', shares });
            expect(pending?.countedCloseUnavailable).toBeUndefined();
            expect(pending?.reading).toBeUndefined();

            homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { body: DeploymentVersionListResultV1Schema.parse({ items: [{
                ...previous, revision: 7, countedCloseUnavailable: true, countedCloseRefusal: 'analytics_store_unavailable', countedResults: [],
                serving: { ...serving, test: { ...serving.test, state: 'running', endedAtMs: null } },
            }] }) });
            await lease.refresh();
            const refused = lease.getSnapshot().value?.items[0]?.environments[0]?.test;
            expect(refused).toMatchObject({ countedCloseUnavailable: true, countedCloseRefusal: 'analytics_store_unavailable', shares });
            expect(refused?.countedClosePending).toBeUndefined();
            expect(refused?.reading).toBeUndefined();
        } finally {
            lease.release();
            controller.retire();
        }
        expect(homes.requests.find(request => request.path.includes('version-comparison'))).toBeUndefined();

        const filterRefusal = { ok: false, error: 'counted_filter_requires_plaintext' };
        homes.answer(serverId, startPath, { status: 400, body: filterRefusal });
        const goal = prepared.comparison.goal;
        if (!goal.step) throw new Error('Expected the authored goal event');
        const refused = await actions.start({ environmentId, key, expectedRevision: 7, shares,
            newVisitorsUntilMs: prepared.dates.newVisitorsUntilMs, resultOnMs: prepared.dates.resultOnMs,
            counted: { kind: 'hosted', privateDraft: { title: null, sentence: null, choices: [] }, plan: { ...prepared,
                comparison: { ...prepared.comparison, goal: { ...goal,
                    step: { ...goal.step, propertyFilter: { key: 'tier', value: 'priority' } },
                } },
            } },
        });
        expect(refused).toMatchObject({ status: 'refused', reason: 'countedFilterRequiresPlaintext',
            code: filterRefusal.error, failure: { ok: false, errorCode: filterRefusal.error } });
    });
});
