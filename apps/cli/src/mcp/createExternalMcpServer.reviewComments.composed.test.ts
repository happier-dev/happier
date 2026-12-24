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
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { ensureLocalMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const accountId = 'review-mcp-owner';
const ownSessionId = 'c111111111111111111111111';
const foreignSessionId = 'c999999999999999999999999';
const reviewId = '7f5b2f0e-3a53-4f51-9d2f-5b8a6f0c1d11';

/**
 * Home HTTP is the only replaced boundary. The stdio ingress, the Action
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
      commentReads: ReadonlyArray<Readonly<{ actor: unknown; sessionId: unknown; reviewId?: unknown }>>;
      readReviewRequests: () => number;
    }>,
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'happier-stdio-review-comments-'));
  const home = fastify();
  const client = new Client({
    name: 'review-comments-stdio-test',
    version: '1',
  });
  onTestFinished(async () => {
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
      if (request.params.sessionId !== ownSessionId)
        return reply.code(404).send({ error: 'Session not found' });
      return {
        session: createSessionRecordFixture({
          id: ownSessionId,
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
        headerVersion: 1,
        bodyVersion: 1,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        header: encodePlainArtifactStoredContent({
          kind: REVIEW_ARTIFACT_KIND_V1,
          v: 1,
          reviewId,
          title: 'Review',
        }),
        body: encodePlainArtifactStoredContent({
          body: JSON.stringify({ v: 1, rounds: [] }),
        }),
      };
    },
  );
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
      return { items: [], cursor: null };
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
      tweetnacl.sign.detached.verify(
        createReviewCommentPrincipalSigningInputV1({
          actor: principal.actor,
          proof,
        }),
        Buffer.from(signatureBase64Url, 'base64url'),
        installationPublicKey,
      );
    if (
      !verified ||
      principal.actor.kind !== 'agent' ||
      principal.actor.sessionId !== ownSessionId
    ) {
      return reply
        .code(403)
        .send({ error: 'review_comment_permission_denied' });
    }
    commentReads.push({ actor: principal.actor, sessionId: query.sessionId });
    return { items: [], cursor: null };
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
  installationPublicKey = Buffer.from(
    (await readOrCreateInstallationIdentity()).publicKey,
    'base64url',
  );
  const { mcp } = createExternalMcpServer({
    credentials,
    defaultSessionId: boundSessionId,
    machineId,
    daemonControlTarget: null,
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
    await test({
      commentReads,
      readReviewRequests: () => reviewRequests,
      invoke: async (actionId, input) => {
        const reply = CallToolResultSchema.parse(
          await client.callTool({
            name: 'action_execute',
            arguments: { actionId, input },
          }),
        );
        const text = reply.content.find((row) => row.type === 'text');
        if (text?.type !== 'text') throw new Error('Missing MCP Action result');
        return {
          isError: reply.isError === true,
          result: JSON.parse(text.text) as unknown,
        };
      },
    });
  } finally {
    await client.close();
    await mcp.close();
  }
}

it('reads Review comments as the bound Session Agent through standalone stdio MCP', async () => {
  await withStandaloneReviewMcp(
    ownSessionId,
    async ({ invoke, commentReads }) => {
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
      expect(commentReads).toEqual([
        {
          actor: { kind: 'agent', agentId: 'claude', sessionId: ownSessionId },
          sessionId: ownSessionId,
        },
        {
          actor: { kind: 'agent', agentId: 'claude', sessionId: ownSessionId },
          sessionId: ownSessionId,
        },
      ]);
    },
  );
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

it('reads the comments of a named Review as the signed-in person when no Session is bound', async () => {
  await withStandaloneReviewMcp(null, async ({ invoke, commentReads, readReviewRequests }) => {
    const unnamed = await invoke('reviews.comments.list', {});
    expect(unnamed).toMatchObject({ isError: true, result: { errorCode: 'review_comment_permission_denied' } });
    expect(readReviewRequests()).toBe(0);
    const listed = await invoke('reviews.comments.list', { reviewId });
    expect(listed, JSON.stringify(listed)).toEqual({ isError: false, result: { items: [], cursor: null } });
    expect(commentReads).toEqual([{ actor: 'signed-in person', sessionId: undefined, reviewId }]);
    // A Review this person can't open stays closed.
    const foreign = await invoke('reviews.comments.list', { reviewId: '2c1d9a34-6c1e-4d0b-8a55-0f6e1b7c9d22' });
    expect(foreign).toMatchObject({ isError: true });
    expect(readReviewRequests()).toBe(1);
  });
}, 60_000);
