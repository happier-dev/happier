import { describe, expect, it } from 'vitest';
import {
  readGithubDeploymentReviewCandidateV1,
  projectGithubDeploymentReviewCandidateV1,
} from './githubDeploymentMonitor.js';
import type { GithubAutomationRepositoryEventSourceConfigV1 } from './githubProviderContracts.js';
import {
  createStubGithubTransport,
  type StubHttpResponse,
} from '../triage/testkit/githubTriage.test-support.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

const source: GithubAutomationRepositoryEventSourceConfigV1 = {
  v: 1,
  credentialRef: null,
  repository: {
    v: 1,
    repositoryId: '77',
    owner: 'octo-org',
    name: 'example-app',
    nameWithOwner: 'octo-org/example-app',
  },
  deploymentReview: {
    monitoringMachineId: 'machine-1',
  },
};

describe('readGithubDeploymentReviewCandidateV1', () => {
  it('fetches independent waiting deployment runs in parallel while preserving deterministic map order and localizing per-run failures', async () => {
    const runGates = new Map<string, ReturnType<typeof createDeferred<StubHttpResponse>>>([
      ['81', createDeferred<StubHttpResponse>()],
      ['82', createDeferred<StubHttpResponse>()],
      ['83', createDeferred<StubHttpResponse>()],
    ]);
    const startedRuns: string[] = [];

    const transport = createStubGithubTransport({
      binding: null,
      nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: 'Bearer synthetic' } },
      respond: request => {
        if (request.url.includes('?')) {
          return {
            status: 200,
            headers: { etag: '"census-1"' },
            body: {
              total_count: 3,
              workflow_runs: [
                { id: 81, run_attempt: 1 },
                { id: 82, run_attempt: 1 },
                { id: 83, run_attempt: 1 },
              ],
            },
          };
        }
        const runMatch = /\/actions\/runs\/(\d+)$/u.exec(request.url);
        if (runMatch) {
          const runId = runMatch[1]!;
          startedRuns.push(runId);
          return runGates.get(runId)!.promise;
        }
        const pendingMatch = /\/actions\/runs\/(\d+)\/pending_deployments$/u.exec(request.url);
        if (pendingMatch) {
          const runId = pendingMatch[1]!;
          return {
            status: 200,
            body: [{ environment: { id: Number(runId) * 10, name: `env-${runId}` }, current_user_can_approve: true }],
          };
        }
        return undefined;
      },
    });

    const candidatePromise = readGithubDeploymentReviewCandidateV1(
      { source, previousCursors: [null] },
      transport.context,
    );

    await flush();

    // All three independent run reads must be in flight before any settles.
    expect(startedRuns).toEqual(['81', '82', '83']);

    // Settle out of order: 83 succeeds first, 82 fails with 503, 81 succeeds last.
    runGates.get('83')!.resolve({ status: 200, body: { id: 83, run_attempt: 1, repository: { id: 77 } } });
    runGates.get('82')!.resolve({ status: 503, body: { message: 'unavailable' } });
    runGates.get('81')!.resolve({ status: 200, body: { id: 81, run_attempt: 1, repository: { id: 77 } } });

    const candidate = await candidatePromise;
    expect(candidate.kind).toBe('census');
    // Deterministic insertion order matches census order regardless of settlement order.
    expect([...candidate.runs.keys()]).toEqual(['81', '82', '83']);
    expect(candidate.runs.get('81')?.kind).toBe('value');
    expect(candidate.runs.get('82')?.kind).toBe('failed');
    expect(candidate.runs.get('83')?.kind).toBe('value');

    // Subscriber projection keeps unrelated failures local and throws only for demanded failing runs.
    expect(() => projectGithubDeploymentReviewCandidateV1({ previous: null, candidate })).toThrow();
  });

  it('aborts cleanly when the signal fires while parallel run reads are in flight', async () => {
    const controller = new AbortController();
    const runGates = new Map<string, ReturnType<typeof createDeferred<StubHttpResponse>>>([
      ['81', createDeferred<StubHttpResponse>()],
      ['82', createDeferred<StubHttpResponse>()],
    ]);
    const startedRuns: string[] = [];

    const transport = createStubGithubTransport({
      binding: null,
      signal: controller.signal,
      nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: 'Bearer synthetic' } },
      respond: request => {
        if (request.url.includes('?')) {
          return {
            status: 200,
            body: {
              total_count: 2,
              workflow_runs: [
                { id: 81, run_attempt: 1 },
                { id: 82, run_attempt: 1 },
              ],
            },
          };
        }
        const runMatch = /\/actions\/runs\/(\d+)$/u.exec(request.url);
        if (runMatch) {
          const runId = runMatch[1]!;
          startedRuns.push(runId);
          return runGates.get(runId)!.promise;
        }
        return undefined;
      },
    });

    const candidatePromise = readGithubDeploymentReviewCandidateV1(
      { source, previousCursors: [null] },
      transport.context,
    );
    await flush();
    expect(startedRuns).toEqual(['81', '82']);

    controller.abort(new Error('cancelled-by-caller'));
    runGates.get('81')!.reject(new Error('aborted'));
    runGates.get('82')!.reject(new Error('aborted'));

    await expect(candidatePromise).rejects.toThrow('cancelled-by-caller');
  });
});
