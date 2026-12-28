import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { SOCIAL_SCHEDULED_POST_ACTION_V1, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social';
import * as social from '@happier-dev/plugins-social/manifest';
import { scheduledPosts, SOCIAL_WEEKLY_LEARNING } from '@happier-dev/plugins-social/scheduled-posts';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { executeSocialScheduledPostActionV1 } from '@happier-dev/protocol/growth/socialScheduledPostClientV1';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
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
