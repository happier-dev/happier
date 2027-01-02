import { describe, expect, it } from 'vitest';
import { buildActivityOverviewSnapshot } from '@/activity/attention/buildActivityOverviewSnapshot';
import { buildInboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { readDeploymentInsightsPath } from '@/components/projects/deployments/deploymentInsightsNavigation';
import { AccountNoticeArtifactBodyV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { reviewTriageRouteV1 } from '@happier-dev/triage-protocol/v1';

import { readAccountNoticeListItems } from '@/sync/domains/artifacts/usageNoticeArtifacts';

import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { createInboxItemRoute, createInboxNoticeListItemRoute, findInboxDeploymentNotice, isFocusedInboxWorkItem, readInboxItemFocus, resolveInboxItemPageRoute, resolveInboxNoticePageRoute, resolveInboxNoticeSubjectRoute } from './inboxItemFocus';

describe('Home-qualified Inbox focus', () => {
    it('opens Review attention on the canonical Review Artifact in the notice Home', () => {
        const { header } = createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'plugin', pluginId: 'happier.triage', itemId: 'review-notice' },
            page: { pageId: 'triage', subPath: reviewTriageRouteV1('review/one') },
        } });
        const route = resolveInboxItemPageRoute({ kind: 'notice', serverId: 'home', id: 'notice' }, { notice: header });
        const url = new URL(route, 'https://happier.test');
        expect(url.pathname).toBe('/reviews/review%2Fone');
        expect(url.searchParams.get('serverId')).toBe('home');
    });
    it.each([
        { open: { kind: 'session', sessionId: 'session-noticed' }, href: '/session/session-noticed?serverId=other-home' },
        { open: { kind: 'workflow_run', runId: 'run-noticed' }, href: '/workflows/runs/run-noticed?serverId=other-home' },
        { open: { kind: 'data_view', artifactId: 'saved-chart', revision: 3 },
            href: '/plugins/happier.analytics-views/saved-view-detail/saved-chart?serverId=other-home' },
    ] as const)('opens a Notify me $open.kind on the notice Home', ({ open, href }) => {
        const { header } = createAccountNoticeArtifactFixture({ header: { page: undefined } });
        const notice = { ...header, source: { kind: 'host', topic: 'notify_me', actionRequestId: 'request-1', open } } as const;
        const focus = { kind: 'notice', serverId: 'other-home', id: 'notice-1' } as const;
        expect(resolveInboxItemPageRoute(focus, { notice })).toBe(href);
    });

    it('opens a number that is on no chart at its check, and leaves every other own notice in the Inbox', () => {
        const { header } = createAccountNoticeArtifactFixture({ header: { page: undefined } });
        const focus = { kind: 'notice', serverId: 'other-home', id: 'notice-1' } as const;
        const told = { kind: 'host', topic: 'notify_me', actionRequestId: 'request-1' } as const;
        const check = AutomationTriggerReferenceV1Schema.parse({ automationId: 'statement', triggerId: 'c0aecc53-6cca-4a2d-b103-f3d0947abedf' });
        expect(resolveInboxItemPageRoute(focus, { notice: { ...header, source: { ...told, check } } }))
            .toBe('/monitoring/check?automation=statement&trigger=c0aecc53-6cca-4a2d-b103-f3d0947abedf&serverId=other-home');
        expect(resolveInboxItemPageRoute(focus, { notice: { ...header, source: told } })).toContain('/inbox?item=');
    });

    it.each(['noticed', 'recovered'] as const)('opens a shared Check %s notice on its Chart without a Run or value', event => {
        const { header } = createAccountNoticeArtifactFixture({ header: { page: undefined, type: 'update' } });
        const notice = { ...header, source: { kind: 'host', topic: 'shared_chart_check', event, occurredAtMs: 42,
            chartRef: { artifactId: 'chart-17' } } } as const;
        const route = resolveInboxItemPageRoute({ kind: 'notice', serverId: 'chart-home', id: 'notice' }, { notice });
        expect(route).toBe('/plugins/happier.analytics-views/saved-view-detail/chart-17?serverId=chart-home');
    });

    it('opens the saved round on the authorizing Home, Environment and version key', () => {
        const source = { kind: 'host', topic: 'deployment_version_result' } as const;
        const page = { kind: 'host', page: 'deployment_version_result', versionKey: 'offer%/new', round: 2,
            environment: { serverId: 'target-home', projectSourceId: 'source', environmentId: 'production' } } as const;
        const { header } = createAccountNoticeArtifactFixture({ header: { source, page, type: 'decision' } });
        const focus = { kind: 'notice', serverId: 'target-home', id: 'notice/999' } as const;
        const url = new URL(resolveInboxItemPageRoute(focus, { notice: header }), 'https://happier.test');
        expect(url.pathname).toBe('/deployments/source');
        expect(url.searchParams.get('serverId')).toBe('target-home');
        expect(url.searchParams.get('deploymentEnvironment')).toBe('production');
        expect(readDeploymentInsightsPath(url.searchParams.get('deploymentInsights') ?? '')).toEqual({
            kind: 'environment', projectSourceId: 'source', environmentId: 'production', lens: 'tests',
            key: 'offer%/new', round: 2,
        });
        // A step of a flag that went back by itself has no test to open.
        const back = createAccountNoticeArtifactFixture({ header: { source: { ...source, warning: 'stepGuardRestored' }, page, type: 'update' } }).header;
        expect(readDeploymentInsightsPath(new URL(resolveInboxItemPageRoute(focus, { notice: back }), 'https://happier.test').searchParams.get('deploymentInsights') ?? ''))
            .toEqual({ kind: 'environment', projectSourceId: 'source', environmentId: 'production', lens: 'flags', key: 'offer%/new' });
        expect(resolveInboxItemPageRoute({ ...focus, serverId: 'other-home' }, { notice: header })).toContain('/inbox?item=');
        expect(AccountNoticeArtifactBodyV1Schema.safeParse({ v: 1, source, type: 'decision', resolved: false,
            page: { ...page, round: 0 } }).success).toBe(false);
    });

    it('opens the exact flag in the Environment named by a deployment question', () => {
        const { header } = createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'host', topic: 'deployment_version_question' }, type: 'decision',
            page: { kind: 'host', page: 'deployment_version_question', versionKey: 'offer%/new', askerAccountId: 'sam',
                environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'production' } },
        } });
        const focus = { kind: 'notice', serverId: 'home', id: 'notice-1' } as const;
        const url = new URL(resolveInboxItemPageRoute(focus, { notice: header }), 'https://happier.test');
        expect(url.pathname).toBe('/deployments/source');
        expect(url.searchParams.get('serverId')).toBe('home');
        expect(readDeploymentInsightsPath(url.searchParams.get('deploymentInsights') ?? '')).toEqual({
            kind: 'environment', projectSourceId: 'source', environmentId: 'production', lens: 'flags', key: 'offer%/new',
        });
        expect(resolveInboxItemPageRoute({ ...focus, serverId: 'other-home' }, { notice: header })).toContain('/inbox?item=');
    });

    it('links the asker to their own change on the correct Home', () => {
        const { header } = createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'host', topic: 'deployment_version_answer' }, type: 'update',
            page: { kind: 'host', page: 'deployment_version_answer', versionKey: 'offer%/new', deciderAccountId: 'nora',
                environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'test-env' } },
        } });
        const focus = { kind: 'notice', serverId: 'home', id: 'notice-1' } as const;
        const url = new URL(resolveInboxItemPageRoute(focus, { notice: header }), 'https://happier.test');
        expect(url.pathname).toBe('/deployments/source');
        expect(url.searchParams.get('serverId')).toBe('home');
        expect(readDeploymentInsightsPath(url.searchParams.get('deploymentInsights') ?? '')).toEqual({
            kind: 'environment', projectSourceId: 'source', environmentId: 'test-env', lens: 'tests', key: 'offer%/new',
        });
        expect(resolveInboxItemPageRoute({ ...focus, serverId: 'other-home' }, { notice: header })).toContain('/inbox?item=');
    });

    it('links the affected Environment from its service-health notice', () => {
        const { header } = createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'host', topic: 'service_health', subject: { kind: 'environment',
                environmentId: 'environment', targetLinkId: 'runtime', condition: 'health' } },
            healthPhase: 'open', page: { kind: 'host', page: 'environment', targetLinkId: 'runtime',
                environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' } },
        } });
        const url = new URL(resolveInboxNoticeSubjectRoute(header)!, 'https://happier.test');
        expect(url.pathname).toBe('/deployments/source');
        expect(url.searchParams.get('deploymentEnvironment')).toBe('environment');
        expect(url.searchParams.get('deployment')).toBeNull();
    });
    it('opens the exact failed receipt from a deployment notice', () => {
        const { header } = createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'host', topic: 'service_health', subject: { kind: 'environment',
                environmentId: 'environment', targetLinkId: 'runtime', condition: 'deployment_failed' } },
            healthPhase: 'open', page: { kind: 'host', page: 'environment',
                environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
                targetLinkId: 'runtime', deploymentId: 'failed/receipt' },
        } });
        const route = resolveInboxItemPageRoute({ kind: 'notice', serverId: 'home', id: 'notice' }, { notice: header });
        const url = new URL(route, 'https://happier.test');
        expect(url.pathname).toBe('/deployments/source');
        expect(url.searchParams.get('deployment')).toBe('failed/receipt');
        expect(url.searchParams.get('deploymentEnvironment')).toBe('environment');
    });
    it('opens a Community report notice on its exact Home moderation report', () => {
        const { header } = createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'host', topic: 'community_index_report' }, communityIndexReportId: 'report/42', page: undefined,
        } });
        expect(resolveInboxNoticePageRoute('notice', header, 'home:a'))
            .toBe('/settings/home/home%3Aa/community-reports?reportId=report%2F42');
    });
    it('opens a budget notice on the Team usage page, and one about the reader on what they share', () => {
        const open = (about: 'team' | 'member' | 'self') => resolveInboxNoticePageRoute('notice', createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'host', topic: 'team_usage_budget' }, page: undefined,
            teamUsageBudget: { teamId: 'team/1', teamName: 'Orchard', about, month: '2026-09', monthlyUsd: 30 },
        } }).header, 'home:a');
        expect(open('team')).toBe('/settings/teams/home%3Aa/team%2F1/usage');
        expect(open('member')).toBe('/settings/teams/home%3Aa/team%2F1/usage');
        expect(open('self')).toBe('/settings/teams/home%3Aa/team%2F1/usage-sharing');
    });
    // A phone keeps a failed deploy's recovery choices: the Inbox hosts the receipt, whose header carries them.
    // One destination per notice: a failed deploy's notice opens its receipt, whose header carries its recovery choices.
    it('opens a deployment notice on its receipt whether or not it offers recovery choices, and finds it by deployment', () => {
        const page = { kind: 'host', page: 'environment', targetLinkId: 'runtime', deploymentId: 'failed',
            environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' } } as const;
        const source = { kind: 'host', topic: 'service_health', subject: { kind: 'environment',
            environmentId: 'environment', targetLinkId: 'runtime', condition: 'deployment_failed' } } as const;
        const bare = createAccountNoticeArtifactFixture({ header: { source, healthPhase: 'open', page } });
        const withChoices = createAccountNoticeArtifactFixture({ header: { source, healthPhase: 'open', page,
            recoveryChoices: [{ actionId: 'deployments.rollback', label: 'Roll back to 309dea9', input: { serverId: 'home',
                environmentId: 'environment', expectedRevision: 1, requestKey: 'recover', targetLinkId: 'runtime',
                expectedTargetLinkRevision: 1, deploymentId: 'good', contentArtifactId: 'content', contentHeaderVersion: 1,
                contentBodyVersion: 1 } }] } });
        const focus = { kind: 'notice', serverId: 'home', id: 'notice' } as const;
        const receipt = resolveInboxItemPageRoute(focus, { notice: bare.header });
        expect(new URL(receipt, 'https://happier.test').searchParams.get('deployment')).toBe('failed');
        expect(resolveInboxItemPageRoute(focus, { notice: withChoices.header })).toBe(receipt);
        expect(findInboxDeploymentNotice([bare, withChoices], 'failed')).toBe(withChoices);
        expect(findInboxDeploymentNotice([bare], 'failed')).toBeNull();
        expect(findInboxDeploymentNotice([withChoices], 'other')).toBeNull();
    });
    it('opens a managed Machine on its exact Home through the existing page presenter', () => {
        const focus = { kind: 'managed_machine', serverId: 'home:b', id: 'box/one' } as const;
        const route = createInboxItemRoute(focus);
        expect(readInboxItemFocus(route.params.item)).toEqual(focus);
        expect(resolveInboxItemPageRoute(focus)).toBe('/settings/machines/managed/box%2Fone?serverId=home%3Ab');
    });
    it('opens an Automation occurrence through the canonical Run route on the row Home', () => {
        const focus = { kind: 'automation_run', serverId: 'home-b', id: 'same-run', automationId: 'same-automation' } as const;
        expect(resolveInboxItemPageRoute(focus))
            .toBe('/workflows/runs/same-run?target=occurrence&automationId=same-automation&serverId=home-b');
    });
    it('opens a private list notice in the Inbox and its exact original Discussion item', () => {
        const source = { kind: 'host', topic: 'notify_me', actionRequestId: 'request-1' } as const;
        const listItem = { id: 'target/row', fields: { question: 'Private request' }, answered: false, open: {
            kind: 'discussion', discussion: { serverId: 'original:home', discussionId: 'source/thread' }, messageId: 'target/row',
        } } as const;
        const artifact = createAccountNoticeArtifactFixture({ header: { source, page: undefined }, body: JSON.stringify({
            v: 1, source, type: 'update', resolved: false, listItems: [listItem],
        }) });
        expect(resolveInboxNoticePageRoute(artifact.id, artifact.header, 'notice-home')).toContain('/inbox?item=');
        expect(readAccountNoticeListItems(artifact, 'different-account')).toBeUndefined();
        const items = readAccountNoticeListItems(artifact, artifact.ownerAccountId);
        expect(items).toEqual([listItem]);
        const itemRoute = createInboxNoticeListItemRoute(items![0]!);
        const focus = readInboxItemFocus(itemRoute.params.item)!;
        expect(resolveInboxItemPageRoute(focus)).toBe('/discussions/source%2Fthread?serverId=original%3Ahome&messageId=target%2Frow');
    });
    it('opens the same qualified committed Discussion root as the Doc', () => {
        const focus = { kind: 'discussion', serverId: 'saved-home', id: 'same-thread', messageId: 'saved-root' } as const;
        const route = createInboxItemRoute(focus);
        expect(readInboxItemFocus(route.params.item)).toEqual(focus);
        expect(resolveInboxItemPageRoute(focus)).toBe('/discussions/same-thread?serverId=saved-home&messageId=saved-root');
        expect(readInboxItemFocus('discussion:saved-home:same-thread')).toBeNull();
    });
    it('carries the canvas and exact reply from its Inbox notice to the destination', () => {
        const focus = { kind: 'discussion', serverId: 'home', id: 'thread', messageId: 'reply' } as const;
        const route = resolveInboxItemPageRoute(focus, { discussionAnchor: {
            kind: 'canvas', canvas: { ref: { serverId: 'home', artifactId: 'studio-kit' },
                revision: { headerVersion: 1, bodyVersion: 1 } },
        } });
        const url = new URL(route, 'https://happier.test');
        expect(url.pathname).toBe('/discussions/thread');
        expect(Object.fromEntries(url.searchParams)).toEqual({ serverId: 'home', messageId: 'reply', canvasArtifactId: 'studio-kit' });
    });
    it('opens a Task comment at that exact comment on its Task', () => {
        const entry = { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task',
            collisionScope: 'personal', entryId: 'paint' };
        const focus = { kind: 'discussion', serverId: 'home', id: 'thread', messageId: 'reply/1' } as const;
        const url = new URL(resolveInboxItemPageRoute(focus, { discussionAnchor: { kind: 'task', entry } }), 'https://happier.test');
        expect(url.pathname).toMatch(/^\/plugins\/happier\.triage\//);
        expect(url.searchParams.get('commentId')).toBe('reply/1');
    });
    it('round-trips an existing positive source jumpSeq anchor without inventing an anchor for missing context', () => {
        const focus = { kind: 'session', serverId: 'home-a', id: 'session-a', jumpSeq: 18 } as const;
        const route = createInboxItemRoute(focus);
        expect(readInboxItemFocus(route.params.item, undefined, route.params.jumpSeq)).toEqual(focus);
        expect(resolveInboxItemPageRoute(focus)).toBe('/session/session-a?serverId=home-a&jumpSeq=18');
        for (const invalid of [undefined, '0', '-1', 'NaN', '1.5']) {
            expect(readInboxItemFocus(route.params.item, undefined, invalid)).toEqual({ kind: 'session', serverId: 'home-a', id: 'session-a' });
        }
    });

    it('selects only the qualified Session when two Homes have the same id', () => {
        const sessions = ['home-a', 'home-b'].map((serverId) => createSessionFixture({
            id: 'same-session', serverId, active: true, pendingPermissionRequestCount: 1, pendingRequestObservedAt: 1_000,
        }));
        const presentation = buildInboxSessionPresentation({ overview: buildActivityOverviewSnapshot({ sessions, nowMs: 1_000 }) });
        const items = buildInboxWorkGroups({ sessionEntries: presentation.sessionsNeedingAttention,
            workflowRuns: [], automationRuns: [], automationServerId: null, openApprovals: [],
            stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null,
        }).flatMap((group) => group.items);
        expect(items).toHaveLength(2);
        const focus = readInboxItemFocus(createInboxItemRoute({ kind: 'session', serverId: 'home-b', id: 'same-session' }).params.item);
        expect(items.filter((item) => isFocusedInboxWorkItem(item, focus)).map((item) => item.key)).toEqual(['session:home-b:same-session']);
    });

    it('round-trips qualified ids and refuses ambiguous legacy or malformed input', () => {
        const focus = { kind: 'session', serverId: 'https://home.example/a:b', id: 'session:with/parts' } as const;
        const route = createInboxItemRoute(focus);
        expect(readInboxItemFocus([route.params.item])).toEqual(focus);
        for (const value of [undefined, '', 'session:legacy', 'run:legacy', 'session::id', 'run:home:', 'session:%XX:id', 'session:home:id:extra']) {
            expect(readInboxItemFocus(value)).toBeNull();
        }
    });

    it('addresses an approval by its artifact, with its Home when the request names one', () => {
        for (const focus of [
            { kind: 'approval', serverId: 'home-a', id: 'artifact:1' },
            { kind: 'approval', serverId: '', id: 'artifact-2' },
        ] as const) {
            expect(readInboxItemFocus(createInboxItemRoute(focus).params.item)).toEqual(focus);
        }
        expect(readInboxItemFocus('approval:home-a:')).toBeNull();
    });

    it('compares the workflow Run focus against the Home that serves the Inbox window', async () => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
        const row = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'same-run' }), null);
        const item = { kind: 'workflow_run', key: 'run:same-run', runId: 'same-run', row,
            heldStepLabel: null, heldStepLaneLabel: null, heldStepNeed: null } as const;
        const focus = readInboxItemFocus(createInboxItemRoute({ kind: 'workflow_run', serverId: 'home-b', id: 'same-run' }).params.item);
        expect(isFocusedInboxWorkItem(item, focus, 'home-a')).toBe(false);
        expect(isFocusedInboxWorkItem(item, focus, 'home-b')).toBe(true);
        expect(isFocusedInboxWorkItem(item, focus, null)).toBe(false);
    });

    it('retains an exact held invocation when opening a Run beside the Inbox', () => {
        const focus = { kind: 'workflow_run', serverId: 'home-a', id: 'run-a',
            invocationId: '33333333-3333-4333-8333-333333333333' } as const;
        const route = createInboxItemRoute(focus);
        expect(readInboxItemFocus(route.params.item, route.params.invocationId)).toEqual(focus);
    });

    it('retains a notice Artifact selection without putting plugin routing authority in the URL', () => {
        expect(readInboxItemFocus('notice:home-a:artifact-42')).toEqual({ kind: 'notice', serverId: 'home-a', id: 'artifact-42' });
    });

    it('opens a notice that points nowhere as its own Inbox item, never the stored document page', () => {
        const focus = { kind: 'notice', serverId: 'home a', id: 'artifact/42' } as const;
        const route = resolveInboxItemPageRoute(focus, { notice: null });
        expect(route.startsWith('/artifacts')).toBe(false);
        const url = new URL(route, 'https://happier.test');
        expect(url.pathname).toBe('/inbox');
        // The phone pushes this route and lands on the same selected notice the wide pane shows.
        expect(readInboxItemFocus(url.searchParams.get('item') ?? undefined)).toEqual(focus);
    });
});
