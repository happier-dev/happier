import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import {
  createReviewCommentPrincipalSigningInputV1,
  REVIEW_COMMENT_PRINCIPAL_HEADER_V1,
  ReviewCommentPrincipalHeaderV1Schema,
} from '@happier-dev/protocol/reviews/comments/actions';
import { sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';
import fastify from 'fastify';
import { deriveMachineInstallationMlDsa65PublicKey, verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { expect, it, onTestFinished, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { SIGNED_ROOT_ACTION_EXECUTE_PATH } from '@/daemon/externalActions/signedRootActionPaths';
import { SignedRootActionExecuteRequestSchema } from '@/daemon/externalActions/signedRootActionControl';
import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const accountId = 'review-mcp-owner';
const ownSessionId = 'c111111111111111111111111';
const otherSessionId = 'c222222222222222222222222';
const foreignSessionId = 'c999999999999999999999999';
const reviewId = '7f5b2f0e-3a53-4f51-9d2f-5b8a6f0c1d11';
const headRevision = 'a'.repeat(40);
const pullRequestUrl = 'https://github.com/example/repo/pull/42';
const finding = ReviewCommentV1Schema.parse({
  v: 1, id: 'prior-finding', threadId: 'prior-finding', accountId, reviewId, roundOrdinal: 1,
  finding: { id: 'finding', title: 'Keep the fallback', summary: 'Test the fallback', severity: 'high', category: 'correctness' },
  findingIdentity: 'a'.repeat(64), body: 'Test the fallback', bodyVersion: 1,
  linkedRefs: [{ kind: 'pullRequest', url: pullRequestUrl }],
  edits: [], flags: {}, dispositions: {}, transitions: [], state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1,
  anchor: { kind: 'file', filePath: 'reader.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
  author: { kind: 'user', userId: accountId },
});
const splitFinding = splitReviewCommentV1(finding);
const acceptedFinding = splitReviewCommentV1(ReviewCommentV1Schema.parse({
  ...finding, runId: 'review-run', findingId: 'finding', reviewTriageStatus: 'accept', state: 'open',
}));
const storedAcceptedFinding = { v: 1, structural: acceptedFinding.structural,
  sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...acceptedFinding, mode: 'plain' }) };
const storedFinding = { v: 1, structural: splitFinding.structural,
  sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...splitFinding, mode: 'plain' }) };

/**
 * Home and daemon HTTP are the replaced boundaries. The stdio ingress, the Action
 * executor, Review dispatch and the Review comment signer stay real. The Home
 * stub applies the server's principal contract: an Agent principal must carry
 * a valid installation signature, and its Session must be one this Account can
 * read; other Sessions do not exist for this Account.
 */
async function withStandaloneReviewMcp(
  boundSessionId: string | null,
  test: (
    mcp: Readonly<{
      invoke: (
        actionId: string,
        input: unknown,
      ) => Promise<Readonly<{ isError: boolean; result: unknown }>>;
      callTool: (name: string, args: Record<string, unknown>) => Promise<Readonly<{ isError: boolean; result: unknown }>>;
      commentReads: ReadonlyArray<Readonly<{ actor: unknown; sessionId: unknown; reviewId?: unknown }>>;
      readReviewRequests: () => number;
      findTargets: readonly unknown[];
    }>,
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'happier-stdio-review-comments-'));
  const home = fastify();
  const updates = await createRequesterCurrentnessSocketHarness();
  const client = new Client({
    name: 'review-comments-stdio-test',
    version: '1',
  });
  onTestFinished(async () => {
    await updates.close();
    await home.close();
    resetActiveAccountSettingsSnapshotForTests();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(root, { recursive: true, force: true });
  });
  const claims = {
    sub: accountId,
    provenance: {
      v: 1,
      kind: 'terminal',
      authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal,
    },
  };
  const token = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
  const credentials = {
    token,
    encryption: null,
    credentialProvenance: 'stored_session' as const,
  };
  const features = registerAccountHomeHttp(home, {
    accountId,
    serverId: 'srv_review_comments_mcp',
  });
  home.get('/v1/features', async () => features);
  home.get('/v1/features/authenticated', async () => features);
  home.get<{ Params: { sessionId: string } }>(
    '/v2/sessions/:sessionId',
    async (request, reply) => {
      const { sessionId } = request.params;
      if (sessionId !== ownSessionId && sessionId !== otherSessionId)
        return reply.code(404).send({ error: 'Session not found' });
      return {
        session: createSessionRecordFixture({
          id: sessionId,
          encryptionMode: 'plain',
          share: null,
          metadata: JSON.stringify({
            flavor: 'claude',
            path: '/repo',
            machineId: 'mcp-machine',
          }),
        }),
      };
    },
  );
  let headerVersion = 1;
  let bodyVersion = 1;
  let reviewHeader = encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' });
  let reviewBody = encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [{
    ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [], reviewedHead: headRevision,
  }] }) });
  home.get<{ Params: { artifactId: string } }>(
    '/v1/artifacts/:artifactId',
    async (request, reply) => {
      if (
        request.params.artifactId !== reviewId ||
        request.headers.authorization !== `Bearer ${token}`
      )
        return reply.code(404).send({ error: 'artifact_not_found' });
      return {
        id: reviewId,
        ownerAccountId: accountId,
        access: 'owner',
        encryptionMode: 'plain',
        publicAudience: 'none',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion,
        bodyVersion,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        header: reviewHeader,
        body: reviewBody,
      };
    },
  );
  home.post<{ Body: { header?: string; body?: string } }>(`/v1/artifacts/${reviewId}`, async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}`) return reply.code(404).send({ error: 'artifact_not_found' });
    if (request.body.header !== undefined) {
      reviewHeader = request.body.header;
      headerVersion += 1;
    }
    if (request.body.body !== undefined) {
      reviewBody = request.body.body;
      bodyVersion += 1;
    }
    return { success: true, headerVersion, bodyVersion };
  });
  const commentReads: Array<Readonly<{ actor: unknown; sessionId: unknown; reviewId?: unknown }>> = [];
  let installationPublicKey: Uint8Array | null = null;
  let reviewRequests = 0;
  home.get('/v1/reviews/comments', async (request, reply) => {
    reviewRequests += 1;
    const raw = request.headers[REVIEW_COMMENT_PRINCIPAL_HEADER_V1];
    const query = request.query as Record<string, unknown>;
    if (raw === undefined && query.reviewId === reviewId && request.headers.authorization === `Bearer ${token}`) {
      // Without an Agent principal Home reads as the person who signed in, and only what that person may open.
      commentReads.push({ actor: 'signed-in person', sessionId: query.sessionId, reviewId });
      return { items: query.includeHistory === 'true' ? [storedAcceptedFinding] : [], cursor: null };
    }
    if (typeof raw !== 'string' || !installationPublicKey) {
      return reply
        .code(403)
        .send({ error: 'review_comment_permission_denied' });
    }
    const principal = ReviewCommentPrincipalHeaderV1Schema.parse(
      JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')),
    );
    const { signatureBase64Url, ...proof } = principal.proof ?? {
      signatureBase64Url: '',
    };
    const verified =
      'v' in proof &&
      verifyMachineInstallationStatement(
        createReviewCommentPrincipalSigningInputV1({
          actor: principal.actor,
          proof,
        }),
        signatureBase64Url,
        installationPublicKey,
      );
    if (
      !verified ||
      principal.actor.kind !== 'agent' ||
      (principal.actor.sessionId !== ownSessionId && principal.actor.sessionId !== otherSessionId)
    ) {
      return reply
        .code(403)
        .send({ error: 'review_comment_permission_denied' });
    }
    commentReads.push({ actor: principal.actor, sessionId: query.sessionId });
    const includesFinding = query.reviewId === reviewId && (query.includeHistory === 'true' || query.commentIds !== undefined);
    return { items: includesFinding ? [storedFinding] : [], cursor: null };
  });
  const observeCreate = async (_request: unknown, reply: import('fastify').FastifyReply) => {
    reviewRequests += 1;
    return reply.code(503).send({ error: 'test_home_write_unavailable' });
  };
  home.post('/v1/reviews/comments/mutations/prepare', observeCreate);
  home.post('/v1/reviews/comments', observeCreate);

  const findTargets: unknown[] = [];
  home.post(SIGNED_ROOT_ACTION_EXECUTE_PATH, async request => {
    const action = SignedRootActionExecuteRequestSchema.parse(request.body);
    if (action.actionId === 'session.target.primary.set') {
      const { sessionId } = action.input as { sessionId: string | null };
      return { ok: true, result: { ok: true, status: 'ok', sessionId,
        serverId: sessionId === null ? null : configuration.activeServerId } };
    }
    if (action.actionId === 'ui.find') {
      findTargets.push(action.target);
      return { ok: true, result: { status: 'idle' } };
    }
    throw new Error(`Unexpected daemon Action ${action.actionId}`);
  });

  const endpoint = await home.listen({ port: 0, host: '127.0.0.1' });
  vi.stubEnv('HAPPIER_HOME_DIR', root);
  vi.stubEnv('HAPPIER_SERVER_URL', endpoint);
  vi.stubEnv('HAPPIER_WEBAPP_URL', endpoint);
  vi.stubEnv('HAPPIER_TOKEN', undefined);
  vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
  reloadConfiguration();
  await writeStoredCredentialsForServerId(
    configuration.activeServerId,
    credentials,
  );
  // `mcp serve` registers this installation's Machine before it serves tools.
  const { machineId } = await ensureLocalMachineId({
    accountId,
    initialMachineId: 'mcp-machine',
  });
  installationPublicKey = deriveMachineInstallationMlDsa65PublicKey(Buffer.from(
    (await readOrCreateInstallationIdentity()).privateKey,
    'base64url',
  ));
  publishAccountActionSettings(token, { v: 1, actions: {
    'review.apply': { toolExposureModes: { mcp: 'direct' } },
    'review.publication.preview': { toolExposureModes: { mcp: 'direct' } },
    'review.prepare_round': { toolExposureModes: { mcp: 'direct' } },
    'reviews.comments.list': { toolExposureModes: { mcp: 'direct' } },
    'reviews.comments.create': { toolExposureModes: { mcp: 'direct' } },
  } });
  const { mcp } = createExternalMcpServer({
    credentials,
    defaultSessionId: boundSessionId,
    machineId,
    daemonControlTarget: { pid: process.pid, httpPort: Number(new URL(endpoint).port), controlToken: 'test-daemon' },
    serverFeaturesSnapshot: {
      status: 'ready',
      provenance: 'authenticated',
      features,
    },
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
      const text = reply.content.find((row) => row.type === 'text');
      if (text?.type !== 'text') throw new Error('Missing MCP Action result');
      return { isError: reply.isError === true, result: JSON.parse(text.text) as unknown };
    };
    await test({
      commentReads,
      findTargets,
      readReviewRequests: () => reviewRequests,
      callTool,
      invoke: (actionId, input) => callTool('action_execute', { actionId, input }),
    });
  } finally {
    await client.close();
    await mcp.close();
  }
}

it('keeps the startup Review Agent when the primary target changes or clears', async () => {
  await withStandaloneReviewMcp(
    ownSessionId,
    async ({ invoke, commentReads, findTargets }) => {
      const listed = await invoke('reviews.comments.list', {});
      expect(listed, JSON.stringify(listed)).toEqual({
        isError: false,
        result: { items: [], cursor: null },
      });
      const explicit = await invoke('reviews.comments.list', {
        sessionId: ownSessionId,
      });
      expect(explicit, JSON.stringify(explicit)).toEqual({
        isError: false,
        result: { items: [], cursor: null },
      });
      expect(await invoke('session.target.primary.set', { sessionId: otherSessionId })).toMatchObject({ isError: false });
      expect(await invoke('ui.find', { op: 'read' })).toMatchObject({ isError: false });
      expect(findTargets).toEqual([{ kind: 'session', sessionId: otherSessionId }]);
      expect.soft(await invoke('reviews.comments.list', {})).toEqual(listed);
      expect(await invoke('reviews.comments.list', { sessionId: otherSessionId })).toMatchObject({
        isError: true, result: { errorCode: 'review_comment_permission_denied' },
      });
      expect(await invoke('session.target.primary.set', { sessionId: null })).toMatchObject({ isError: false });
      expect(await invoke('reviews.comments.list', {})).toEqual(listed);
      expect(commentReads).toEqual(Array.from({ length: 4 }, () => ({
        actor: { kind: 'agent', agentId: 'claude', sessionId: ownSessionId },
        sessionId: ownSessionId,
      })));
    },
  );
}, 60_000);

it.each([
  ['with a startup Session', ownSessionId],
  ['without a startup Session', null],
] as const)('uses the selected target for Review Actions and their comment reads %s', async (_title, bound) => {
  await withStandaloneReviewMcp(bound, async ({ invoke, callTool, commentReads }) => {
    expect(await invoke('session.target.primary.set', { sessionId: otherSessionId })).toMatchObject({ isError: false });
    const apply = await callTool('review_apply', { reviewId, destination: 'prompt' });
    expect.soft(apply).toMatchObject({ isError: false, result: { status: 'unchanged' } });
    const preview = await callTool('review_publication_preview', {
      reviewId, roundOrdinal: 1, headRevision, pullRequestUrl, commentIds: [finding.id],
    });
    expect.soft(preview).toMatchObject({ isError: false, result: { status: 'current', commentIds: [finding.id] } });
    const round = await callTool('review_prepare_round', {
      reviewRound: { reviewId, roundOrdinal: 1 },
      reviewInput: { instructions: 'Find bugs.', scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }] },
      previousRoundContext: { runId: 'earlier-run' },
    });
    expect.soft(round).toMatchObject({ isError: false, result: {
      reviewRound: { reviewId, roundOrdinal: 2 }, earlierFindings: [{ id: finding.id, title: finding.finding?.title }],
    } });
    expect(commentReads.map(read => read.actor)).toEqual(Array.from({ length: 3 }, () => ({
      kind: 'agent', agentId: 'claude', sessionId: otherSessionId,
    })));
  });
}, 60_000);

it('refuses every explicit mismatched Session before contacting Home for Review comments', async () => {
  await withStandaloneReviewMcp(ownSessionId, async ({ callTool, readReviewRequests }) => {
    const refusal = { isError: true, result: { errorCode: 'review_comment_permission_denied' } };
    expect.soft(await callTool('reviews_comments_list', { reviewId, sessionId: otherSessionId })).toMatchObject(refusal);
    expect.soft(await callTool('reviews_comments_create', {
      reviewId, roundOrdinal: 1, sessionId: otherSessionId, anchor: { kind: 'file', filePath: 'reader.ts' },
      snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the fallback.', clientMutationId: 'mismatched-session',
    })).toMatchObject(refusal);
    expect.soft(await callTool('reviews_comments_list', { sessionId: otherSessionId })).toMatchObject(refusal);
    expect.soft(await callTool('action_execute', {
      actionId: 'reviews.comments.list', sessionId: otherSessionId, input: {},
    })).toMatchObject(refusal);
    expect.soft(await callTool('action_execute', {
      actionId: 'reviews.comments.list', sessionId: ownSessionId, input: { sessionId: otherSessionId },
    })).toMatchObject(refusal);
    // Some clients send the nested input as JSON text; it is the same request.
    expect.soft(await callTool('action_execute', {
      actionId: 'reviews.comments.list', input: JSON.stringify({ reviewId, sessionId: otherSessionId }),
    })).toMatchObject(refusal);
    expect(readReviewRequests()).toBe(0);
  });
}, 60_000);

it('takes the name of the default Session as the startup Session', async () => {
  await withStandaloneReviewMcp(ownSessionId, async ({ invoke }) => {
    const create = (sessionId: string) => invoke('reviews.comments.create', {
      reviewId, roundOrdinal: 1, sessionId, anchor: { kind: 'file', filePath: 'reader.ts' },
      snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the fallback.', clientMutationId: 'default-session',
    });
    // Both reach Home, whose stand-in takes no writes.
    const reachedHome = { result: { errorCode: 'test_home_write_unavailable' } };
    expect(await create(ownSessionId)).toMatchObject(reachedHome);
    expect(await create('current_session')).toMatchObject(reachedHome);
  });
}, 60_000);

it('routes a whitespace-padded Action id to the startup Review Session', async () => {
  await withStandaloneReviewMcp(ownSessionId, async ({ invoke, commentReads }) => {
    expect(await invoke('session.target.primary.set', { sessionId: otherSessionId })).toMatchObject({ isError: false });
    expect(await invoke('  reviews.comments.list  ', {})).toMatchObject({ isError: false });
    expect(commentReads).toEqual([{ actor: { kind: 'agent', agentId: 'claude', sessionId: ownSessionId }, sessionId: ownSessionId }]);
  });
}, 60_000);

it('refuses a bound Session this Account cannot open before any Review read', async () => {
  await withStandaloneReviewMcp(
    foreignSessionId,
    async ({ invoke, readReviewRequests }) => {
      const listed = await invoke('reviews.comments.list', {});
      expect(listed).toMatchObject({
        isError: true,
        result: { errorCode: 'review_comment_permission_denied' },
      });
      // Naming a Review doesn't turn the unadmitted Agent into the signed-in person.
      expect(await invoke('reviews.comments.list', { reviewId })).toMatchObject({
        isError: true,
        result: { errorCode: 'review_comment_permission_denied' },
      });
      // The unadmitted binding never reaches Home's Review routes.
      expect(readReviewRequests()).toBe(0);
    },
  );
}, 60_000);

it('returns a prompt for the accepted findings of one named Review without a Session', async () => {
  await withStandaloneReviewMcp(null, async ({ callTool, commentReads }) => {
    const prompt = await callTool('review_apply', { reviewId, destination: 'prompt' });
    expect(prompt).toMatchObject({ isError: false, result: {
      status: 'prepared', commentIds: [finding.id], prompt: expect.stringContaining(finding.finding!.title),
    } });
    expect(commentReads).toEqual([{ actor: 'signed-in person', sessionId: undefined, reviewId }]);
    expect(await callTool('review_apply', { reviewId, sessionId: ownSessionId })).toMatchObject({ isError: true });
    expect(await callTool('review_apply', {
      reviewId: '2c1d9a34-6c1e-4d0b-8a55-0f6e1b7c9d22', destination: 'prompt',
    })).toMatchObject({ isError: true });
    expect(commentReads.filter(read => read.actor === 'signed-in person')).toEqual([
      { actor: 'signed-in person', sessionId: undefined, reviewId },
    ]);
  });
}, 60_000);

it('keeps the startup Session for a named Review prompt after the primary target clears', async () => {
  for (const startupSessionId of [ownSessionId, foreignSessionId]) {
    await withStandaloneReviewMcp(startupSessionId, async ({ invoke, callTool, commentReads }) => {
      expect(await invoke('session.target.primary.set', { sessionId: null })).toMatchObject({ isError: false });
      await callTool('review_apply', { reviewId, destination: 'prompt' });
      expect(commentReads.filter(read => read.actor === 'signed-in person')).toEqual([]);
    });
  }
}, 60_000);

it('reads the comments of a named Review as the signed-in person when no Session is bound', async () => {
  await withStandaloneReviewMcp(null, async ({ invoke, commentReads, readReviewRequests }) => {
    const unnamed = await invoke('reviews.comments.list', {});
    expect(unnamed).toMatchObject({ isError: true, result: { errorCode: 'review_comment_permission_denied' } });
    expect(readReviewRequests()).toBe(0);
    const listed = await invoke('reviews.comments.list', { reviewId });
    expect(listed, JSON.stringify(listed)).toEqual({ isError: false, result: { items: [], cursor: null } });
    expect(commentReads).toEqual([{ actor: 'signed-in person', sessionId: undefined, reviewId }]);
    expect(await invoke('session.target.primary.set', { sessionId: otherSessionId })).toMatchObject({ isError: false });
    expect.soft(await invoke('reviews.comments.list', { reviewId })).toEqual(listed);
    expect.soft(commentReads.at(-1)).toEqual({ actor: 'signed-in person', sessionId: undefined, reviewId });
    expect.soft(await invoke('reviews.comments.list', {})).toMatchObject({
      isError: true, result: { errorCode: 'review_comment_permission_denied' },
    });
    // A Review this person can't open stays closed.
    const foreign = await invoke('reviews.comments.list', { reviewId: '2c1d9a34-6c1e-4d0b-8a55-0f6e1b7c9d22' });
    expect(foreign).toMatchObject({ isError: true });
    expect(readReviewRequests()).toBe(2);
  });
}, 60_000);
