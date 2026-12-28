import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { SOCIAL_SCHEDULED_POST_ACTION_V1, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social';
import * as social from '@happier-dev/plugins-social/manifest';
import { scheduledPosts, SOCIAL_WEEKLY_LEARNING } from '@happier-dev/plugins-social/scheduled-posts';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { executeSocialScheduledPostActionV1 } from '@happier-dev/protocol/growth/socialScheduledPostClientV1';
import { createClickHouseAnalyticsStore } from '@happier-dev/plugins-telemetry/analytics';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HostedAnalyticsQueryInputV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { hostedAnalyticsPartition } from '@/app/deployments/hostedAnalyticsPartitionReads';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { removeTeamMemberForActorInTx } from '@/app/teams/memberships/memberAdministration';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerCloudScheduledSocialPostRoutes } from './cloudScheduledSocialPostRoutes';
import { createHostedGrowthStore, type CloudScheduledSocialPost } from './growthStore';
import { executeCloudGrowthLearning, freezeCloudGrowthLearningOccurrence } from './verifiedCloudGrowthJobs';

it('reports readable Team publications on Cloud and Machine before and after the author leaves the Team', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-social-learning-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) },
    });
    try {
        const author = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const teammate = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Social team', paidSeats: 2 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: teammate.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: author.id, role: 'member' } });

        const store = createHostedGrowthStore(author.id);
        const siteId = randomUUID();
        expect(await store.createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });
        const invokedAtMs = Date.now();
        const publishedAt = invokedAtMs - 3 * 24 * 60 * 60 * 1000;
        const publisher = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'publisher' };
        const teamUrl = 'https://x.example/team-post';
        const personalUrl = 'https://x.example/personal-post';

        async function retainPublication(url: string, teamId?: string) {
            const post: CloudScheduledSocialPost = {
                id: randomUUID(), siteId, ...(teamId ? { teamId } : {}),
                account: publisher, scheduledAt: publishedAt, automationId: null,
                parts: [{ text: 'A scheduled publication' }], cloudCredential: { resourceId: randomUUID(), revision: 1 },
                outcome: null,
            };
            const created = await store.createScheduledSocialPost(post);
            if (!created.ok) throw new Error(created.error);
            // A receipt stands in for the social provider's response to publication.
            expect(await store.putScheduledSocialPost({
                ...post, outcome: { status: 'published', publishedAt, posts: [{ id: post.id, url }] },
            }, created.revision)).toMatchObject({ ok: true });
        }

        await retainPublication(teamUrl, team.id);
        await retainPublication(personalUrl);

        const workflow = formatWorkflowDefinitionRefV1({
            kind: 'plugin', contribution: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_WEEKLY_LEARNING },
        });
        const occurrence = await freezeCloudGrowthLearningOccurrence({
            automationId: randomUUID(), workflow, target: { jobKind: 'workflow_template', siteId, workflow },
        });
        if (!occurrence) throw new Error('Social workflow was not admitted');
        const cloudReport = (requesterAccountId: string) => executeCloudGrowthLearning({
            occurrence, requesterAccountId, invokedAtMs, env: harness.envBase, signal: new AbortController().signal,
        });

        await withAuthenticatedTestApp(registerCloudScheduledSocialPostRoutes, async app => {
            const home = await app.listen({ host: '127.0.0.1', port: 0 });
            async function machineReport(accountId: string) {
                const authorization = 'Bearer ' + await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
                const local = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
                let markdown: string | undefined;
                // The Machine-local collection, provider feedback and artifact sink are fixtures.
                const services = {
                    storage: { account: { collection: () => local } },
                    actions: { async execute(action: string | PluginContributionRef, raw: unknown, options?: ActionExecutionOptions) {
                        if (typeof action !== 'string' && action.pluginId === SOCIAL_PLUGIN_ID && action.localId === SOCIAL_ACTIONS.metrics) {
                            return { status: 'unsupported' };
                        }
                        if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.list) {
                            return executeSocialScheduledPostActionV1({
                                actionId: action, input: raw, transfer: options?.cloudSocialPost,
                                async request({ path, method }) {
                                    const response = await fetch(new URL(path, home), { method, headers: { authorization } });
                                    return { status: response.status, body: await response.json() };
                                },
                            });
                        }
                        if (action === 'artifact.create') {
                            const artifact = ArtifactActionInputSchemasV1[action].parse(raw);
                            if (typeof artifact !== 'object' || artifact === null || !('body' in artifact) || typeof artifact.body !== 'string') throw new Error('Expected a Markdown artifact');
                            markdown = artifact.body;
                            return { artifactId: randomUUID() };
                        }
                        throw new Error('Unexpected artifact or Action');
                    } },
                } as unknown as PluginInvocationContext['services'];
                const host = await createPluginTestkit({ manifest: social.manifest, module: social.plugin, services });
                try {
                    const result = await host.invokeAction(SOCIAL_ACTIONS.weeklyLearning, {}, {
                        surface: 'ui', requesterAccount: { accountId },
                    });
                    return { result, markdown };
                } finally {
                    await host.dispose();
                }
            }

            const authorOnMachine = await machineReport(author.id);
            expect(authorOnMachine.result).toMatchObject({ posts: 2 });
            expect(authorOnMachine.markdown).toContain(teamUrl);
            expect(authorOnMachine.markdown).toContain(personalUrl);
            const teammateOnMachine = await machineReport(teammate.id);
            expect(teammateOnMachine.result).toMatchObject({ posts: 0 });
            expect(teammateOnMachine.markdown).not.toContain(teamUrl);

            const activeAuthorOnCloud = await cloudReport(author.id);
            const teammateOnCloud = await cloudReport(teammate.id);
            expect(teammateOnCloud.result).toEqual({ posts: 0 });
            expect(teammateOnCloud.document?.markdown).not.toContain(teamUrl);

            await expect(inTx(tx => removeTeamMemberForActorInTx(tx, {
                teamId: team.id, actorAccountId: teammate.id, membershipId: membership.id,
            }))).resolves.toMatchObject({ ok: true, value: { status: 'removed' } });

            const removedAuthorOnMachine = await machineReport(author.id);
            expect(removedAuthorOnMachine.result).toMatchObject({ posts: 2 });
            expect(removedAuthorOnMachine.markdown).toContain(teamUrl);
            const removedAuthorOnCloud = await cloudReport(author.id);

            for (const report of [activeAuthorOnCloud, removedAuthorOnCloud]) {
                expect(report.document?.markdown).toContain(personalUrl);
                expect.soft(report.document?.markdown).toContain(teamUrl);
                expect.soft(report.result).toEqual({ posts: 2 });
            }
        }, { authentication: 'real' });
    } finally {
        await harness.close();
    }
});

const analyticsUrl = process.env.ANALYTICS_TEST_CH_URL;
it.skipIf(!analyticsUrl).each(['Machine', 'Cloud'] as const)(
    'excludes pre-publication visits from %s learning alone and in a batch', async (placement) => {
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-learning-attribution-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) },
        });
        const clickhouse = createClickHouseAnalyticsStore({ url: analyticsUrl! });
        const fetch = vi.spyOn(globalThis, 'fetch');
        let partition: string | undefined;
        try {
            const env = { ...harness.envBase, HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: analyticsUrl };
            const serverId = await getOrCreateServerIdentityId(env);
            const owner = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Learning analytics', audience: [],
            }));
            if (!source.ok) throw new Error(source.error);
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
                kind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
            const environment = await db.deploymentEnvironment.create({ data: {
                contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
                projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
                purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
            } });
            partition = hostedAnalyticsPartition(source.source.id, environment.id);
            const invokedAtMs = Date.now();
            const day = 86_400_000;
            const siteId = randomUUID();
            const account = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'publisher' };
            const local = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID }).collection;
            const cloud = createHostedGrowthStore(owner.id);
            if (placement === 'Cloud') {
                expect(await cloud.createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });
            }
            async function publish(id: string, publishedAt: number) {
                const post: CloudScheduledSocialPost = {
                    id: randomUUID(), siteId, attributionSiteId: siteId, publicToken: `post.${id}`,
                    account, scheduledAt: publishedAt, automationId: null,
                    parts: [{ text: `https://site.example/?happier_post=post.${id}` }],
                    cloudCredential: { resourceId: randomUUID(), revision: 1 }, outcome: null,
                };
                const outcome = { status: 'published' as const, publishedAt, posts: [{ id, url: `https://social.example/${id}` }] };
                if (placement === 'Machine') {
                    await local.put({ ...post, outcome }, { expectedRevision: 'absent' });
                } else {
                    const created = await cloud.createScheduledSocialPost(post);
                    if (!created.ok) throw new Error(created.error);
                    expect(await cloud.putScheduledSocialPost({ ...post, outcome }, created.revision)).toMatchObject({ ok: true });
                }
            }
            const newer = invokedAtMs - 3 * day;
            await publish('newer', newer);
            await clickhouse.ingest(partition, [
                { id: 'preview', name: '$pageview', at: newer - day, actorId: 'visitor', properties: { happier_post: 'post.newer' } },
                { id: 'goal', name: 'subscription', at: newer + 1, actorId: 'visitor' },
                { id: 'untagged', name: '$pageview', at: newer + 2 },
            ]);
            const signal = new AbortController().signal;
            const workflow = formatWorkflowDefinitionRefV1({
                kind: 'plugin', contribution: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_WEEKLY_LEARNING },
            });
            async function cloudReport() {
                const occurrence = await freezeCloudGrowthLearningOccurrence({
                    automationId: randomUUID(), workflow, target: { jobKind: 'workflow_template', siteId, workflow,
                        siteAnalytics: [{ siteId, environmentId: environment.id, goalEvent: 'subscription' }] },
                });
                if (!occurrence) throw new Error('Social workflow was not admitted');
                return (await executeCloudGrowthLearning({ occurrence, requesterAccountId: owner.id, invokedAtMs, env, signal })).document?.markdown;
            }
            const analytics = createHostedAnalyticsService(env);
            async function machineReport() {
                let markdown: string | undefined;
                const services = {
                    storage: { account: { collection: () => local } },
                    actions: { async execute(action: string | PluginContributionRef, raw: unknown, options?: ActionExecutionOptions) {
                        if (typeof action !== 'string' && action.localId === SOCIAL_ACTIONS.metrics) return { status: 'unsupported' };
                        if (typeof action !== 'string' && action.localId === 'sites/list') return { items: [{ id: siteId,
                            baseUrl: 'https://site.example', serverId, environmentId: environment.id, conversionGoalEvent: 'subscription' }] };
                        if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
                            return { ok: true, environment: { telemetryPlacement: 'hosted' } };
                        }
                        if (action === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) {
                            const query = HostedAnalyticsQueryInputV1Schema.parse(raw);
                            return (await analytics.queryHostedAnalytics(owner.id, { authenticationAuthority: 'present_user' },
                                query.operation, query.input, signal)).body;
                        }
                        if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.list) {
                            options?.cloudSocialPost?.openedPage?.({ rows: [] });
                            return { count: 0 };
                        }
                        if (action === 'artifact.create') {
                            const artifact = ArtifactActionInputSchemasV1[action].parse(raw);
                            if (typeof artifact !== 'object' || artifact === null || !('body' in artifact) || typeof artifact.body !== 'string') throw new Error('Expected a Markdown artifact');
                            markdown = artifact.body;
                            return { artifactId: randomUUID() };
                        }
                        throw new Error('Unexpected Action');
                    } },
                } as unknown as PluginInvocationContext['services'];
                const host = await createPluginTestkit({ manifest: social.manifest, module: social.plugin, services });
                try {
                    await host.invokeAction(SOCIAL_ACTIONS.weeklyLearning, {}, { surface: 'ui', invokedAtMs, requesterAccount: { accountId: owner.id } });
                    return markdown;
                } finally { await host.dispose(); }
            }
            const report = placement === 'Cloud' ? cloudReport : machineReport;
            const measured = (markdown: string | undefined, id: string) => {
                expect(markdown).toContain(`https://social.example/${id} · Provider metrics unavailable · 0 site clicks, subscription 0`);
            };
            const readCount = () => fetch.mock.calls.filter(([url]) => url instanceof URL && url.searchParams.has('param_postKeys')).length;
            measured(await report(), 'newer');
            expect(readCount()).toBe(1);
            await publish('older', invokedAtMs - 5 * day);
            const batch = await report();
            measured(batch, 'newer');
            measured(batch, 'older');
            expect(readCount()).toBe(2);
        } finally {
            fetch.mockRestore();
            try {
                if (partition) await clickhouse.clear(partition);
            } finally {
                await clickhouse.close();
                await harness.close();
            }
        }
    });
