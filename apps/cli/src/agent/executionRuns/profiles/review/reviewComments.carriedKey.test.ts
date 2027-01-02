import { encodeArtifactRevisionDetailsFrameV1, readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import axios, { AxiosError } from 'axios';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { bindHeldWorkflowRun } from '@/persistence';
import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { requesterAccountEncryptionMode, requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { bindRequesterReviewRunPorts, createReviewRunCommentService } from './reviewComments';

const reviewId = 'discussion-1';
const dataEncryptionKey = 'discussion-key-wrapped-for-guest';
const guestToken = `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`;
const round = { reviewId, title: 'Review', startedAt: 1, reviewerIds: ['reviewer'], subjectKind: 'comparison' as const, sourceKind: 'direct' as const };

afterEach(() => vi.restoreAllMocks());

/** The Home's HTTP boundary: it keeps what was saved, and drops an author note when a new body comes without one. */
function serveHome() {
  const rows = new Map<string, { id: string } & Record<string, unknown>>();
  const mutations: Record<string, unknown>[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
    const row = rows.get(pathname.split('/')[3] ?? '');
    return { status: row ? 200 : 404, data: row ?? {} };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, value) => {
    if (new URL(url).pathname === '/v1/artifacts/read') return artifactReadResponse(value, id => rows.get(id) ?? null);
    const mutation = readCarrierMutation(value);
    mutations.push(mutation);
    const next = { ...rows.get(reviewId), id: reviewId, header: mutation.header, body: mutation.body, provenance: mutation.provenance ?? null,
      headerVersion: 2, bodyVersion: 2 };
    rows.set(reviewId, next);
    return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
  });
  return { rows, mutations };
}

describe('an encrypted guest’s Review on somebody else’s computer, which holds only the key of its Discussion', () => {
  it.each([
    ['saved without an author note', false, undefined],
    ['the guest’s App saved with a private author note', true, undefined],
    ['the guest’s Workflow received for its Review', false, 'workflow'],
  ] as const)('writes the next round to a Discussion %s, and sends only details its readers can open', async (_name, hasAuthorNote, custody) => {
    const home = serveHome();
    const reviewDataKey = new Uint8Array(randomBytes(32));
    const credentials = { token: guestToken, encryption: null };
    const serverHttpBaseUrl = 'http://home.test';
    const machineId = 'machine-1';
    const reviewRunKey = { discussionId: reviewId, reviewDataKey: encodeBase64(reviewDataKey), dataEncryptionKey };
    const { reviewRecords } = bindRequesterReviewRunPorts(custody === 'workflow' ? { bootstrap: {
      credentials: bindHeldWorkflowRun(credentials, { runId: 'workflow-1', birth: {
        runDataKey: encodeBase64(randomBytes(32)), dataEncryptionKey: 'workflow-key-wrapped-for-guest',
        launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
        reviewKey: reviewRunKey,
      } }),
      serverHttpBaseUrl, attribution: { serverId: 'home', accountId: 'guest', machineId, installationId: 'installation-1' },
    } } : { held: { credentials, serverHttpBaseUrl, machineId, reviewRunKey } })!;
    const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, reviewDataKey), 'base64');
    const authorNote = hasAuthorNote ? {
      provenance: encodeArtifactRevisionDetailsFrameV1('e2ee', { managers: { t: 'encrypted',
        c: encodeBase64(encryptWithDataKey({ v: 1, artifactId: reviewId, bodyVersion: 1, part: 'managers',
          facts: { savedBySessionId: 'guest-author-session' } }, randomBytes(32)), 'base64') } }),
      provenanceDataEncryptionKey: 'note-key-wrapped-for-guest',
    } : {};
    // The guest's own device saved the Discussion with its first round.
    home.rows.set(reviewId, { id: reviewId, access: 'owner', ownerAccountId: 'guest', publicAudience: 'none', encryptionMode: 'e2ee', dataEncryptionKey,
      kindHint: null, seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1, bodyVersion: 1,
      header: seal({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' }),
      body: seal({ body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 1, reviewerIds: ['reviewer'], runs: [] }] }) }),
      ...authorNote });

    await expect(reviewRecords.start({ ...round, startedAt: 2, newRound: true })).resolves.toMatchObject({
      reviewRound: { reviewId, roundOrdinal: 2 } });

    expect((await reviewRecords.read(reviewId))?.rounds).toHaveLength(2);
    expect(home.mutations).toHaveLength(1);
    const details = readArtifactRevisionDetailsFrameV1({ mode: 'e2ee', provenance: String(home.mutations[0]?.provenance) });
    expect(details?.managers).toBeUndefined();
    expect(details?.readers?.t === 'encrypted' && decryptWithDataKey(decodeBase64(details.readers.c, 'base64'), reviewDataKey))
      .toMatchObject({ artifactId: reviewId, bodyVersion: 2, part: 'readers', facts: { savedBy: { accountId: 'guest' } } });
    expect(home.mutations[0]?.provenanceDataEncryptionKey).toBeUndefined();
    if (custody === 'workflow') {
      const wrongId = 'different-discussion';
      home.rows.set(wrongId, { ...home.rows.get(reviewId), id: wrongId,
        header: seal({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: wrongId, title: 'Different Review' }) });
      await expect(reviewRecords.read(wrongId)).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    }
  });

  it.each(['link failure', 503] as const)('settles an ended guest round after %s with only its Discussion key', async (failure) => {
    const home = serveHome();
    const reviewDataKey = new Uint8Array(randomBytes(32));
    const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, reviewDataKey));
    const machineId = 'installed-machine';
    const runId = 'guest-run';
    const sessionId = 'guest-session';
    const serverHttpBaseUrl = 'http://guest-home.test';
    const requesterReviewPorts = bindRequesterReviewRunPorts({ held: {
      credentials: { token: guestToken, encryption: null }, serverHttpBaseUrl, machineId,
      reviewRunKey: { discussionId: reviewId, reviewDataKey: encodeBase64(reviewDataKey), dataEncryptionKey },
    } })!;
    home.rows.set(reviewId, { id: reviewId, access: 'owner', ownerAccountId: 'guest', publicAudience: 'none',
      encryptionMode: 'e2ee', dataEncryptionKey, kindHint: null, seq: 1, createdAt: 1, updatedAt: 1,
      headerVersion: 1, bodyVersion: 1,
      header: seal({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' }),
      body: seal({ body: JSON.stringify({ v: 1, rounds: [{
        ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: ['reviewer'],
        runs: [{ kind: 'execution', runId, machineId, sessionId }],
      }] }) }),
    });
    let recovering = true;
    let unavailableWrites = 0;
    const read = vi.mocked(axios.get).getMockImplementation()!;
    const write = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      expect(new URL(url).origin).toBe(serverHttpBaseUrl);
      expect(config?.headers).toMatchObject({ Authorization: `Bearer ${guestToken}` });
      if (recovering && failure === 'link failure') throw new AxiosError('Test Machine link is down', 'ECONNREFUSED');
      return read(url, config);
    });
    vi.mocked(axios.post).mockImplementation(async (url, input, config) => {
      expect(new URL(url).origin).toBe(serverHttpBaseUrl);
      expect(config?.headers).toMatchObject({ Authorization: `Bearer ${guestToken}` });
      if (recovering && failure === 503 && new URL(url).pathname === `/v1/artifacts/${reviewId}`) {
        unavailableWrites++;
        return { status: 503, data: 'Service Unavailable' };
      }
      return write(url, input, config);
    });

    const reviewComments = createReviewRunCommentService({
      cwd: '/repo', scope: { workspace: { machineId, path: '/repo' } },
      execute: async () => { throw new Error('The installed Account cannot write to the guest Review'); },
    });
    const resume = Promise.withResolvers<void>();
    let delivery: Promise<void> | undefined;
    const signal = new AbortController().signal;
    const settlement = await reviewComments.settleRound({
      runId, sessionId, callId: 'guest-call', sidechainId: 'guest-sidechain', depth: 0,
      status: 'succeeded', startedAtMs: 1, finishedAtMs: 2, summary: 'Guest result',
      latestToolResult: { reviewOutcome: 'complete', materialization: { kind: 'complete' } },
      backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      intent: 'review', instructions: 'Review', permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      installedReviewCustody: 'refused', requesterReviewPorts,
      intentInput: { reviewRoundSettlement: 'execution', reviewRound: { reviewId, roundOrdinal: 1 }, reviewReviewerId: 'reviewer' },
    }, {
      signal,
      repeatUntilHomeAnswers: async (_id, exchange) => {
        delivery = resume.promise.then(() => exchange(signal));
        await delivery;
      },
    });
    expect(home.mutations).toHaveLength(0);
    const deliver = settlement?.deliver;
    expect(deliver).toBeTypeOf('function');
    deliver?.();
    if (failure === 503) expect(unavailableWrites).toBeGreaterThan(0);
    recovering = false;
    resume.resolve();
    await delivery;
    expect((await requesterReviewPorts.reviewRecords.read(reviewId))?.rounds[0]).toMatchObject({
      state: 'completed', finishedAt: 2, summary: 'Guest result', runs: [{ kind: 'execution', runId, machineId, sessionId }],
    });
    expect(home.mutations).toHaveLength(1);
    expect(home.mutations[0]?.body).not.toContain('Guest result');
  });

  it.each([
    ['with the request that named its Review', { reviewId, roundOrdinal: 2 }],
    ['with the guest’s own sign-in when the request named none', undefined],
  ] as const)('sends the findings of a new round %s', async (_name, reviewNewRound) => {
    const home = serveHome();
    const reviewDataKey = new Uint8Array(randomBytes(32));
    const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, reviewDataKey), 'base64');
    home.rows.set(reviewId, { id: reviewId, access: 'owner', ownerAccountId: 'guest', publicAudience: 'none', encryptionMode: 'e2ee', dataEncryptionKey,
      kindHint: null, seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1, bodyVersion: 1,
      header: seal({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Review' }), body: seal({ body: '{}' }) });
    const sent: unknown[] = [];
    const answer = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, value, config) => {
      const path = new URL(url).pathname;
      if (!path.startsWith('/v1/reviews/comments/')) return answer(url, value, config);
      sent.push({ path, headers: config?.headers });
      return { status: 401, data: { error: 'invalid_token' } };
    });
    const serverHttpBaseUrl = 'http://home.test';
    // The signature itself is the installed request projection's; here it only shows what it was asked to sign.
    const authorization = {
      v: 1, token: 'signed-request', binding: { accountId: 'guest', actionId: 'review.new_round', machineId: 'machine-1',
        ...(reviewNewRound ? { reviewNewRound } : {}) },
      requesterHttpProjection: { serverHttpBaseUrl, createRequestHeaders: async (request: Readonly<{ method: string; path: string; effectActionId: string }>) => ({
        [requesterAccountEncryptionMode]: 'e2ee', 'x-signed': `${request.method.toUpperCase()} ${request.path} ${request.effectActionId}` }) },
      requesterAccountProjection: {},
    } as unknown as ExternalActionExecutionAuthorizationV1;
    Object.assign(authorization.requesterAccountProjection!, { [requesterActionContext]: { authorization, serverHttpBaseUrl,
      credentials: { token: guestToken, encryption: null },
      reviewRunKey: { discussionId: reviewId, reviewDataKey: encodeBase64(reviewDataKey), dataEncryptionKey } } });
    const { execute } = bindRequesterReviewRunPorts({ authorization })!;

    await expect(execute.createBatch!([{ input: { workspace: { machineId: 'machine-1', path: '/repo' }, reviewId,
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the failure path.',
      clientMutationId: 'finding-1' } }])).rejects.toThrow('review_comment_request_failed:401');

    const path = '/v1/reviews/comments/mutations/prepareBatch';
    expect(sent).toEqual([{ path, headers: reviewNewRound
      ? expect.objectContaining({ 'x-signed': `POST ${path} review.new_round` })
      : expect.objectContaining({ Authorization: `Bearer ${guestToken}` }) }]);
  });
});
