import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewCommentCreateRequestV1, ReviewCommentPrincipalHeaderV1 } from '@happier-dev/protocol';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

import {
  createReviewCommentHostActionMaterializer,
  resolveReviewCommentHostPluginAuthority,
  type ReviewCommentHostActionCandidate,
  type ReviewCommentHostPluginAuthority,
} from './hostActionMaterializer';

// Snapshot policy and proposal preparation remain real; only filesystem reads are counted.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

const roots: string[] = [];
const releaseSecrets: Array<() => void> = [];
afterEach(async () => {
  for (const release of releaseSecrets.splice(0)) release();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), 'happier-review-host-action-'));
  roots.push(cwd);
  await writeFile(join(cwd, 'a.ts'), 'one\ntwo\nthree\n', 'utf8');
  return cwd;
}

function candidate(): ReviewCommentHostActionCandidate {
  return {
    actionId: 'reviews.comments.create',
    sessionId: 'session-1',
    runId: 'run-1',
    callId: 'call-1',
    profileId: 'acme.review/review',
    pluginId: 'acme.review',
    agentId: 'claude',
    proposals: [{
      findingId: 'finding-1',
      body: 'Use the canonical owner.',
      anchor: { kind: 'line', filePath: 'a.ts', line: 2 },
      severity: 'warning',
      extensions: { 'acme.review': { source: 'slice-1', evidence: ['native'] } },
    }],
  };
}

function twoProposalCandidate(): ReviewCommentHostActionCandidate {
  return {
    ...candidate(),
    proposals: [
      candidate().proposals[0]!,
      {
        findingId: 'finding-2',
        body: 'Keep the dispatch bounded.',
        anchor: { kind: 'line', filePath: 'a.ts', line: 3 },
      },
    ],
  };
}

const currentPluginAuthority: ReviewCommentHostPluginAuthority = Object.freeze({
  sourceCustody: {
    kind: 'managed',
    immutableGenerationId: 'generation-1',
    installSource: 'archive',
  },
});

function createdComment(input: ReviewCommentCreateRequestV1, id: string, replayed = false) {
  return { ok: true as const, replayed, comment: ReviewCommentV1Schema.parse({
    v: 1, id, accountId: 'account-1', projectId: input.projectId, workspaceId: input.workspaceId,
    anchor: input.anchor, snapshot: input.snapshot, body: input.body,
    bodyVersion: 1, edits: [], author: { kind: 'agent', agentId: 'claude', sessionId: 'session-1' },
    state: 'open', flags: {}, dispositions: {}, threadId: id, transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1,
  }) };
}

describe('createReviewCommentHostActionMaterializer', () => {
  it('reads a shared file once for independent proposals and retains their ordered snapshots', async () => {
    const cwd = await fixture();
    const snapshots: unknown[] = [];
    const materialize = createReviewCommentHostActionMaterializer({
      cwd, isRunActive: () => true, readCurrentCandidate: twoProposalCandidate,
      readCurrentPluginAuthority: async () => currentPluginAuthority,
      resolveWorkspace: async () => ({ projectId: 'project-1', workspaceId: 'workspace-1', serverId: 'server-1' }),
      requestCurrentIntent: async subject => ({ status: 'approved', fingerprint: subject.subjectFingerprint }),
      createBatch: async items => items.map(({ input }) => {
        snapshots.push(input.snapshot);
        return createdComment(input, `comment-${snapshots.length}`);
      }),
    });
    vi.mocked(readFile).mockClear();
    expect(await materialize()).toMatchObject({ ok: true, result: { status: 'created', comments: [
      { findingId: 'finding-1', commentId: 'comment-1' }, { findingId: 'finding-2', commentId: 'comment-2' },
    ] } });
    expect(vi.mocked(readFile).mock.calls.filter(([path]) => String(path) === join(cwd, 'a.ts'))).toHaveLength(1);
    expect(snapshots).toMatchObject([{ selectedLines: ['two'] }, { selectedLines: ['three'] }]);
  });
  it('admits review-comment host effects only through an applied final-policy generation', () => {
    const occurrenceId = createPluginRuntimeOccurrenceId('acme.review-current');
    const current = {
      occurrenceId,
      sourceCustody: currentPluginAuthority.sourceCustody,
      desiredOccurrenceId: occurrenceId,
      appliedOccurrenceId: occurrenceId,
      applied: true,
      selectedAccess: [],
    } as const;

    expect(resolveReviewCommentHostPluginAuthority({
      pluginId: 'acme.review',
      current,
      sourceCustody: currentPluginAuthority.sourceCustody,
    })).toEqual(currentPluginAuthority);
    expect(resolveReviewCommentHostPluginAuthority({
      pluginId: 'acme.review',
      current: {
        ...current,
        applied: false,
        appliedOccurrenceId: null,
      },
      sourceCustody: currentPluginAuthority.sourceCustody,
    })).toBeNull();
    expect(resolveReviewCommentHostPluginAuthority({
      pluginId: 'acme.review',
      current: null,
      sourceCustody: null,
    })).toBeNull();
  });

  it('binds approved intent once and dispatches deterministic canonical host actions', async () => {
    const cwd = await fixture();
    let current: ReviewCommentHostActionCandidate | null = candidate();
    let candidateReads = 0;
    const dispatches: Array<Readonly<{ input: ReviewCommentCreateRequestV1; principal?: ReviewCommentPrincipalHeaderV1 }>> = [];
    const materialize = createReviewCommentHostActionMaterializer({
      cwd,
      isRunActive: () => true,
      readCurrentCandidate: () => { candidateReads += 1; return current; },
      readCurrentPluginAuthority: async () => currentPluginAuthority,
      resolveWorkspace: async () => ({ projectId: 'project-1', workspaceId: 'workspace-1', serverId: 'server-1' }),
      requestCurrentIntent: async (subject) => ({ status: 'approved', fingerprint: subject.subjectFingerprint }),
      createBatch: async items => items.map(({ input, principal }) => {
        dispatches.push({ input, principal });
        return createdComment(input, 'comment-1', dispatches.length > 1);
      }),
    });

    const first = await materialize();
    const second = await materialize();
    expect(first).toEqual({ ok: true, result: { status: 'created', comments: [{ findingId: 'finding-1', commentId: 'comment-1', replayed: false }] } });
    expect(second).toEqual({ ok: true, result: { status: 'created', comments: [{ findingId: 'finding-1', commentId: 'comment-1', replayed: true }] } });
    expect(dispatches).toHaveLength(2);
    expect(candidateReads).toBe(2);
    expect(dispatches[0]?.input).toMatchObject({
      projectId: 'project-1', workspaceId: 'workspace-1', sessionId: 'session-1', runId: 'run-1',
      engineId: 'acme.review', findingId: 'finding-1', authorIntent: 'propose',
      anchor: { kind: 'line', filePath: 'a.ts', line: 2 },
      snapshot: { kind: 'text', selectedLines: ['two'] },
      metadata: { severity: 'warning' },
      extensions: { 'acme.review': { source: 'slice-1', evidence: ['native'] } },
      fingerprint: expect.objectContaining({ engineId: 'acme.review' }),
      linkedRefs: [{ kind: 'executionRun', id: 'run-1' }, { kind: 'session', id: 'session-1' }],
    });
    expect(dispatches[0]?.input.clientMutationId).toMatch(/^review-run:[a-f0-9]{64}$/);
    expect(dispatches[1]?.input.clientMutationId).toBe(dispatches[0]?.input.clientMutationId);
    expect(dispatches[0]?.principal?.actor).toEqual({ kind: 'agent', agentId: 'claude', sessionId: 'session-1' });
    expect(dispatches[0]?.principal?.currentIntent).toEqual({
      v: 1,
      kind: 'execution_run_host_action',
      actionId: 'reviews.comments.create',
      subjectFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      effectBodySha256Base64Url: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      sessionId: 'session-1',
      runId: 'run-1',
      callId: 'call-1',
      profileId: 'acme.review/review',
      pluginId: 'acme.review',
      agentId: 'claude',
      projectId: 'project-1',
      workspaceId: 'workspace-1',
      sourceCustody: currentPluginAuthority.sourceCustody,
    });
    current = null;
  });

  it('creates no comments when intent is denied, its fingerprint differs, or a snapshot is unavailable', async () => {
    const cwd = await fixture();
    let current: ReviewCommentHostActionCandidate | null = candidate();
    let mode: 'denied' | 'fingerprint' | 'missing' = 'denied';
    let dispatchCount = 0;
    const materialize = createReviewCommentHostActionMaterializer({
      cwd,
      isRunActive: () => true,
      readCurrentCandidate: () => mode === 'missing'
        ? {
          ...twoProposalCandidate(),
          proposals: [
            twoProposalCandidate().proposals[0]!,
            { body: 'Missing.', anchor: { kind: 'line', filePath: 'missing.ts', line: 1 } },
          ],
        }
        : current,
      readCurrentPluginAuthority: async () => currentPluginAuthority,
      resolveWorkspace: async () => ({ projectId: 'project-1', workspaceId: 'workspace-1', serverId: 'server-1' }),
      requestCurrentIntent: async (subject) => {
        if (mode === 'denied') return { status: 'rejected', code: 'execution_run_host_action_current_intent_rejected' };
        return { status: 'approved', fingerprint: mode === 'fingerprint' ? 'different-fingerprint' : subject.subjectFingerprint };
      },
      createBatch: async () => {
        dispatchCount += 1;
        return [];
      },
    });

    await expect(materialize()).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_host_action_current_intent_rejected' });
    mode = 'fingerprint';
    await expect(materialize()).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_host_action_current_intent_mismatch' });
    mode = 'missing';
    current = candidate();
    await expect(materialize()).resolves.toMatchObject({ ok: false, errorCode: 'review_comment_snapshot_unavailable' });
    expect(dispatchCount).toBe(0);
  });

  it.each(['source', 'policy', 'candidate'] as const)('writes the exact prepared operands once after an approved %s changes', async (change) => {
    const cwd = await fixture();
    let current = candidate();
    let authority: ReviewCommentHostPluginAuthority | null = currentPluginAuthority;
    const dispatched: ReviewCommentCreateRequestV1[] = [];
    const materialize = createReviewCommentHostActionMaterializer({
      cwd,
      isRunActive: () => true,
      readCurrentCandidate: () => current,
      readCurrentPluginAuthority: async () => authority,
      resolveWorkspace: async () => ({ projectId: 'project-1', workspaceId: 'workspace-1', serverId: 'server-1' }),
      requestCurrentIntent: async (subject) => {
        if (change === 'source') authority = { sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-2', installSource: 'archive' } };
        if (change === 'policy') authority = null;
        if (change === 'candidate') current = { ...candidate(), callId: 'call-2', proposals: [{ ...candidate().proposals[0]!, body: 'A later proposal.' }] };
        await writeFile(join(cwd, 'a.ts'), 'Changed after approval.\n', 'utf8');
        return { status: 'approved', fingerprint: subject.subjectFingerprint };
      },
      createBatch: async items => items.map(({ input }) => {
        dispatched.push(input);
        return createdComment(input, 'comment-1');
      }),
    });

    await expect(materialize()).resolves.toMatchObject({ ok: true, result: { status: 'created', comments: [{ commentId: 'comment-1' }] } });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({ body: 'Use the canonical owner.', runId: 'run-1', snapshot: { selectedLines: ['two'] } });
  });

  it.each(['returned', 'thrown'] as const)('retains a %s typed refusal from the batch transport', async (mode) => {
    const cwd = await fixture();
    const secret = 'synthetic-review-publish-secret';
    releaseSecrets.push(registerTranscriptSecret(secret));
    const failure = { ok: false as const, errorCode: 'review_comment_permission_denied', error: `The reviewer cannot publish with ${secret}.`,
      requestId: 'review-create-request', effectAttempted: false,
      failureCause: { phase: 'review.comments.create', errorClass: 'HttpStatusError' as const,
        errorCode: 'review_comment_permission_denied', httpStatus: 403 } };
    const dispatchedMutationIds: string[] = [];
    const materialize = createReviewCommentHostActionMaterializer({
      cwd,
      isRunActive: () => true,
      readCurrentCandidate: twoProposalCandidate,
      readCurrentPluginAuthority: async () => currentPluginAuthority,
      resolveWorkspace: async () => ({ projectId: 'project-1', workspaceId: 'workspace-1', serverId: 'server-1' }),
      requestCurrentIntent: async (subject) => ({ status: 'approved', fingerprint: subject.subjectFingerprint }),
      createBatch: async items => {
        if (mode === 'thrown') throw createActionExecuteFailureError(failure);
        return items.map(({ input }) => {
          dispatchedMutationIds.push(input.clientMutationId);
          if (input.findingId === 'finding-1') {
            return failure;
          }
          return createdComment(input, 'comment-2');
        });
      },
    });

    const { ok: _ok, ...diagnostic } = failure;
    await expect(materialize()).resolves.toMatchObject({
      ok: true,
      result: {
        status: mode === 'thrown' ? 'failed' : 'partial',
        comments: mode === 'thrown' ? [] : [{ findingId: 'finding-2', commentId: 'comment-2', replayed: false }],
        failures: (mode === 'thrown' ? ['finding-1', 'finding-2'] : ['finding-1'])
          .map(findingId => ({ findingId, ...diagnostic, error: `The reviewer cannot publish with ${TRANSCRIPT_SECRET_REDACTED}.` })),
      },
    });
    expect(dispatchedMutationIds).toHaveLength(mode === 'thrown' ? 0 : 2);
    expect(dispatchedMutationIds.every((id) => id.length <= 191)).toBe(true);
  });

  it('stops remaining proposal effects when the approved run is cancelled during per-item admission', async () => {
    const cwd = await fixture();
    let current: ReviewCommentHostActionCandidate | null = twoProposalCandidate();
    let dispatchCount = 0;
    let activeReads = 0;
    const materialize = createReviewCommentHostActionMaterializer({
      cwd,
      isRunActive: () => { activeReads += 1; return current !== null && activeReads === 1; },
      readCurrentCandidate: () => current,
      readCurrentPluginAuthority: async () => currentPluginAuthority,
      resolveWorkspace: async () => ({ projectId: 'project-1', workspaceId: 'workspace-1', serverId: 'server-1' }),
      requestCurrentIntent: async (subject) => ({ status: 'approved', fingerprint: subject.subjectFingerprint }),
      createBatch: async items => items.map(({ input }) => {
        dispatchCount += 1;
        current = null;
        return createdComment(input, `comment-${input.findingId}`);
      }),
    });

    await expect(materialize()).resolves.toEqual({
      ok: true,
      result: {
        status: 'partial',
        comments: [{ findingId: 'finding-1', commentId: 'comment-finding-1', replayed: false }],
        failures: [{ findingId: 'finding-2', errorCode: 'execution_run_host_action_stale' }],
      },
    });
    expect(dispatchCount).toBe(1);
  });
});


it.each([false, true])('batches admitted proposal effects with ordered partial results (cancel next: %s)', async cancelNext => {
  const cwd = await fixture();
  let activeReads = 0;
  const batches: string[][] = [];
  const materialize = createReviewCommentHostActionMaterializer({
    cwd, readCurrentCandidate: twoProposalCandidate,
    isRunActive: () => { activeReads += 1; return !cancelNext || activeReads === 1; },
    readCurrentPluginAuthority: async () => currentPluginAuthority,
    resolveWorkspace: async () => ({ projectId: 'project-1', workspaceId: 'workspace-1', serverId: 'server-1' }),
    requestCurrentIntent: async subject => ({ status: 'approved', fingerprint: subject.subjectFingerprint }),
    createBatch: async items => {
      batches.push(items.map(item => item.input.findingId!));
      expect(items[0]?.principal?.currentIntent).toMatchObject({ kind: 'execution_run_host_action', runId: 'run-1' });
      return items.map((item, index) => index === 0
        ? { ok: true as const, comment: ReviewCommentV1Schema.parse({
            v: 1, id: 'comment-1', accountId: 'account-1', projectId: 'project-1', workspaceId: 'workspace-1',
            anchor: item.input.anchor, snapshot: item.input.snapshot, body: item.input.body,
            bodyVersion: 1, edits: [], author: { kind: 'agent', agentId: 'claude', sessionId: 'session-1' },
            state: 'open', flags: {}, dispositions: {}, threadId: 'comment-1', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1,
          }), replayed: true }
        : { ok: false as const, errorCode: 'review_comment_conflict', error: 'Conflict', requestId: 'request-2',
          effectAttempted: false, failureCause: { phase: 'review.comments.commit', errorCode: 'review_comment_conflict', httpStatus: 409 } });
    },
  });
  expect(await materialize()).toMatchObject({ ok: true, result: { status: 'partial',
    comments: [{ findingId: 'finding-1', commentId: 'comment-1', replayed: true }],
    failures: [cancelNext ? { findingId: 'finding-2', errorCode: 'execution_run_host_action_stale' }
      : { findingId: 'finding-2', errorCode: 'review_comment_conflict', requestId: 'request-2', effectAttempted: false,
        failureCause: { phase: 'review.comments.commit', errorCode: 'review_comment_conflict', httpStatus: 409 } }],
  } });
  expect(activeReads).toBe(2);
  expect(batches).toEqual([cancelNext ? ['finding-1'] : ['finding-1', 'finding-2']]);
});
