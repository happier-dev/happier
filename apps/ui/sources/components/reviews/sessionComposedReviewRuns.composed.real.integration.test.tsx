import * as React from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Server } from 'socket.io';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { createReviewRecordPortV1, type ReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { reviewReviewersForEngineIdsV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { ScmComparisonCaptureInputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { WorkflowRunStartRequestV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { CapturingLegendListMockState } from '@/dev/testkit/mocks/legendList';
import { allowRealServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '@/dev/testkit';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../server/sources/storage/db';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes';
import { registerProjectAccountRowRoutes } from '../../../../server/sources/app/api/routes/projects/registerProjectAccountRowRoutes';
import { changesRoutes } from '../../../../server/sources/app/api/routes/changes/changesRoutes';
import { registerSessionListingRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from '../../../../server/sources/app/api/routes/session/registerSessionReadBatchRoute';
import { registerSessionMessageRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionMessageRoutes';
import { registerReviewReadRoutes } from '../../../../server/sources/app/reviews/readRoutes';
import { registerReviewCommentRoutes } from '../../../../server/sources/app/reviews/comments/routes';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { startSocket } from '../../../../server/sources/app/api/socket';

// The mounted Session's presentation boundaries (renderer, recycler); this Home opts into its
// real loopback server, so authentication, Review persistence, the Review and Session message routes and
// change ingress stay real.
let recycler: CapturingLegendListMockState | null = null;
installSessionFilesViewBoundaries({ platformOS: 'web', onRecycler: state => { recycler = state; }, reactNativeOverrides: {
    useWindowDimensions: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
} });
await prepareSessionFilesViewTestkit();
let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let origin: string;
let realSocket: ReturnType<typeof allowRealServerSocketBoundary>;
beforeAll(async () => { database = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-review-runs-', initAuth: true,
    initEncrypt: true, env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory' } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    artifactsRoutes(app); registerReviewReadRoutes(app); registerReviewCommentRoutes(app); registerAccountEncryptionRoutes(app); registerAccountSettingsRoutes(app); registerProjectAccountRowRoutes(app);
    changesRoutes(app); registerSessionListingRoutes(app); registerSessionReadBatchRoute(app); registerSessionMessageRoutes(app); startSocket(app);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    realSocket = allowRealServerSocketBoundary(origin);
}, 120_000);
afterAll(async () => { standardCleanup(); realSocket?.dispose(); await app?.close(); await database?.close(); });

const SOURCE_SESSION = 'session-a';
const OTHER_SESSION = 'session-b';
const MACHINE = 'review-machine';
const PROJECT = '/workspaces/example-review';

/**
 * The Review owner's start path: Action admission, Review preparation, the mixed-roster compiler and
 * the Review record codec are real, and records persist on the real Home. Machine Session status, SCM
 * capture, the daemon Workflow coordinator and engine launches are the Machine and daemon transports.
 */
function createReviewStartOwner(records: ReviewRecordPortV1) {
    const reviewIds: string[] = [];
    const port: ReviewRecordPortV1 = { ...records, start: async input => { reviewIds.push(input.reviewId); return records.start(input); } };
    const workflowStarts: string[] = [];
    const deps: ActionExecutorDeps = {
        reviewRecords: () => port,
        sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, createdAt: 1, updatedAt: 1,
            active: true, activeAt: 1, encryption: null, path: PROJECT, machineId: MACHINE } }),
        scmActionExecute: async args => {
            if (args.actionId !== 'scm.diffSummary.capture') throw new Error(`Unexpected SCM operation: ${args.actionId}`);
            const input = ScmComparisonCaptureInputSchema.parse(args.input);
            const source = input.source ?? { kind: 'workingTree' as const };
            const id = input.comparisonId ?? 'd'.repeat(64);
            return { success: true, comparison: { id, source, repository: { rootPath: input.cwd }, endpoints: {},
                inventory: { state: 'complete', files: [], reasons: [] } }, metadata: { source, sourceKey: id } };
        },
        reviewEnginesList: async () => ({ items: ['engine-a', 'engine-b'].map(value => ({ value, label: value })) }),
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: MACHINE }),
        executionRunStart: async () => ({ runId: 'session-bound-run', callId: 'call', sidechainId: 'call' }),
        workflowAction: async invocation => {
            if (invocation.actionId !== 'workflow.run.start') throw new Error(`Unexpected Workflow operation: ${invocation.actionId}`);
            const request = WorkflowRunStartRequestV1Schema.parse(invocation.input);
            workflowStarts.push(request.runId);
            return WorkflowRunStartResultV1Schema.parse({ admission: 'created', run: createWorkflowRunSummaryFixture({ id: request.runId }) });
        },
    };
    const executor = createActionExecutor(deps);
    const context = (sessionId: string): ActionExecutorContext => ({ surface: 'ui', defaultSessionId: sessionId,
        defaultSessionMachineId: MACHINE });
    return { reviewIds, workflowStarts,
        start: async (input: unknown, sessionId: string) => {
            const result = await executor.execute('review.start', input, context(sessionId));
            if (!result.ok) throw new Error(JSON.stringify(result));
            return result.result;
        } };
}

/** Four messages; the Session stands at the second when a Review starts, so the later two follow the round. */
async function writeConversation(sessionId: string) {
    const texts = ['Review these changes.', 'Starting the Review.', 'Meanwhile, rename the helper.', 'Renamed.'];
    for (const [index, text] of texts.entries()) {
        const role = index % 2 === 0 ? 'user' : 'agent';
        const content = role === 'user'
            ? { t: 'plain', v: { role, content: { type: 'text', text } } }
            : { t: 'plain', v: { role, content: { type: 'acp', agentId: 'claude', data: { type: 'message', message: text } }, meta: { source: 'cli' } } };
        await db.sessionMessage.create({ data: { sessionId, seq: index + 1, messageRole: role, content } });
    }
    await db.session.update({ where: { id: sessionId }, data: { seq: 2 } });
}

type RecycledRow = Readonly<{ id: string; seq?: number }>;
/** Where the transcript shows the message at a Session position. */
const rowAt = (rows: readonly RecycledRow[], seq: number) => rows.findIndex(row => row.seq === seq);

it('folds a detached Review into its open source Session where it started, once', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    for (const id of [SOURCE_SESSION, OTHER_SESSION]) {
        await db.session.create({ data: { id, accountId: account.id, tag: id, metadata: '{}', encryptionMode: 'plain' } });
    }
    await writeConversation(SOURCE_SESSION);
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    const reviewListBodies: unknown[] = [];
    const fixture = await createSessionFilesViewFixture({ serverUrl: origin, accountId: account.id, credentials: { token },
        serverIdentityId: await getOrCreateServerIdentityId(), machine: null, sessionId: SOURCE_SESSION,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/reviews/list' && typeof init?.body === 'string') reviewListBodies.push(JSON.parse(init.body));
            return path.startsWith('/v1/reviews/') || path.startsWith('/v1/artifacts') || path.startsWith('/v1/account/encryption')
                || path.startsWith('/v1/account/project-rows') || path === '/v2/account/settings' || path.startsWith('/v1/sessions/')
                || path.startsWith('/v2/sessions') || path === '/v2/cursor' || path === '/v2/changes' ? fetch(url, init) : undefined;
        } });
    let screen: Awaited<ReturnType<typeof fixture.render>> | undefined;
    try {
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        await getSyncSingleton().refreshSessionMessages(SOURCE_SESSION);
        // The person has the source Session open before the Review starts.
        const { ChatList } = await import('@/components/sessions/transcript/ChatList');
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        screen = await fixture.render(<AppSessionTranscriptSourceProvider sessionId={SOURCE_SESSION} serverId={fixture.scope.serverId}>
            <ChatList session={fixture.session} sessionSurfaceKey={JSON.stringify([fixture.scope.serverId, SOURCE_SESSION])} />
        </AppSessionTranscriptSourceProvider>);
        await vi.waitFor(() => expect(rowAt(recycler?.props?.data ?? [], 4)).toBeGreaterThanOrEqual(0));
        expect(screen.findAllHostsByTestId('review-summary')).toHaveLength(0);
        const ioServer = app.machineDaemonPresence;
        if (!(ioServer instanceof Server)) throw new Error('Production socket server unavailable');
        await vi.waitFor(() => expect([...ioServer.sockets.sockets.values()].some(socket =>
            socket.rooms.has(`account-stored-content-v3:${account.id}`))).toBe(true));
        const listReadsAtOpen = reviewListBodies.slice();

        const context = await captureLazyActionAccountContext(fixture.scope.serverId);
        const records = createReviewRecordPortV1(context.homeHubArtifactTransport);
        const owner = createReviewStartOwner(records);
        await owner.start({ sessionId: SOURCE_SESSION, scope: 'repository', cwd: PROJECT, instructions: 'Review these changes.',
            reviewers: reviewReviewersForEngineIdsV1(['engine-a', 'engine-b']) }, SOURCE_SESSION);
        const reviewId = owner.reviewIds[0]!;
        const composedRunId = owner.workflowStarts[0]!;
        // Decoys: another Session's detached Review, and this Session's Session-bound Review whose Run publishes its own card.
        await owner.start({ sessionId: OTHER_SESSION, scope: 'repository', cwd: PROJECT, instructions: 'Review the other Session.',
            reviewers: reviewReviewersForEngineIdsV1(['engine-a', 'engine-b']) }, OTHER_SESSION);
        await owner.start({ sessionId: SOURCE_SESSION, scope: 'repository', cwd: PROJECT, instructions: 'Review this Session.',
            reviewers: reviewReviewersForEngineIdsV1(['engine-a']) }, SOURCE_SESSION);
        expect(owner.reviewIds).toHaveLength(3);
        // The Home recorded the association and the Session position from the real Start.
        expect(await db.reviewMetadata.findUnique({ where: { artifactId: reviewId } })).toMatchObject({ sourceSessionId: SOURCE_SESSION,
            sourceSessionSeq: 2, sourceKind: 'direct' });
        expect((await records.read(reviewId))?.rounds).toEqual([expect.objectContaining({ ordinal: 1,
            runs: [{ kind: 'workflow', runId: composedRunId }] })]);

        // Pushed Review changes, with no remount, bring exactly one presenter: the Run's fold where the round started.
        await vi.waitFor(() => expect(screen!.findAllHostsByTestId('review-summary')).toHaveLength(1));
        const rows: readonly RecycledRow[] = recycler?.props?.data ?? [];
        const folds = rows.flatMap((row, index) => row.id === `workflow-run:${composedRunId}` ? [index] : []);
        expect(folds).toHaveLength(1);
        expect(rows.filter(row => row.id.startsWith('workflow-run:'))).toHaveLength(1);
        expect(rows.map(row => row.seq ?? 'review')).toEqual([1, 2, 'review', 3, 4]);
        // Opening the Session read its composed Reviews once: one bounded list page, none per row.
        expect(listReadsAtOpen.filter(body => typeof body === 'object' && body !== null && 'sourceKind' in body
            && body.sourceKind === 'direct')).toEqual([expect.objectContaining({ sourceSessionId: SOURCE_SESSION, limit: 50 })]);
    } finally {
        await screen?.unmount();
        await fixture.dispose();
    }
}, 120_000);
