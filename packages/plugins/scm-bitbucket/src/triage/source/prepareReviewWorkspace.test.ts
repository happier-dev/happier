import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk';
import {
  TriagePrepareReviewWorkspaceInputV1Schema,
  TriagePrepareReviewWorkspaceResultV1Schema,
  TriageVerifyReviewWorkspaceInputV1Schema,
  TriageVerifyReviewWorkspaceResultV1Schema,
  type TriageConfiguredSourceInstanceV1,
} from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import pullRequestSelf from '../fixtures/pullRequestSelf.json' with { type: 'json' };
import { decodeBitbucketPullRequestRow } from '../entries.js';
import { encodeBitbucketConfiguration } from '../instance.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE } from './descriptor.js';
import { toBitbucketPresentObservation } from './observations.js';
import {
  prepareBitbucketReviewWorkspace,
  verifyBitbucketReviewWorkspace,
} from './prepareReviewWorkspace.js';
import {
  accountRef,
  createConnectedAccountsStub,
  createHttpStub,
  createRuntime,
} from './testSupport.js';

const WORKSPACE_UUID = '{4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44}';
const REPOSITORY_UUID = '{1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9}';
const SOURCE_CONTRIBUTION = Object.freeze({
  pluginId: 'happier.scm.forge.bitbucket',
  localId: 'bitbucket-forge',
});
const BASE_SHA = 'c07d5b21f4ae';
const HEAD_SHA = '3f6c1a8e9b24';

function configurationToken(): string {
  const encoded = encodeBitbucketConfiguration({ v: 1, workspaceUuid: WORKSPACE_UUID });
  if (!encoded.ok) throw new Error('fixture configuration must encode');
  return encoded.token;
}

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
  return {
    v: 1,
    instance: {
      source: SOURCE_CONTRIBUTION,
      sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
    },
    binding: {
      purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE,
      account: accountRef('account-1'),
    },
    localInstanceKey: WORKSPACE_UUID,
    configuration: { v: 1, token: configurationToken() },
    locator: { v: 1, displayLabel: 'Example Workspace' },
  };
}

function preparationInput(input: Readonly<{
  workspace?: Readonly<{ serverId: string; machineId: string; rootPath: string }> | null;
  observed?: Partial<Readonly<{ baseSha: string; headSha: string; nativeRevision: string; pinnedOccurrence: true }>>;
  lastKnownLocator?: Readonly<{ v: 1; routingToken?: string }>;
}> = {}) {
  const instance = configuredInstance();
  return TriagePrepareReviewWorkspaceInputV1Schema.parse({
    v: 1,
    instance,
    entryRef: {
      source: instance.instance.source,
      kindId: 'pull-request',
      collisionScope: `bitbucket:${REPOSITORY_UUID}`,
      entryId: '42',
    },
    lastKnownLocator: input.lastKnownLocator ?? {
      v: 1,
      routingToken: 'example-workspace/deploy-tools',
    },
    observed: {
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      nativeRevision: HEAD_SHA,
      observedAtMs: 1_760_000_000_000,
      ...input.observed,
    },
    workspace: input.workspace === undefined
      ? { serverId: 'server-1', machineId: 'machine-1', rootPath: '/selected/repository' }
      : input.workspace,
  });
}

function verificationInput(input: Readonly<{
  observed?: Partial<Readonly<{ baseSha: string; headSha: string; nativeRevision: string; pinnedOccurrence: true }>>;
  lastKnownLocator?: Readonly<{ v: 1; routingToken?: string }>;
  repositoryPath?: string;
  pullRequest?: unknown;
  acceptedCheckout?: boolean;
}> = {}) {
  const prepared = preparationInput({
    ...(input.observed === undefined ? {} : { observed: input.observed }),
    ...(input.lastKnownLocator === undefined ? {} : {
      lastKnownLocator: input.lastKnownLocator,
    }),
  });
  if (prepared.workspace === undefined) throw new Error('verification fixture requires a workspace');
  return TriageVerifyReviewWorkspaceInputV1Schema.parse({
    ...prepared,
    workspace: prepared.workspace,
    prepared: input.acceptedCheckout ? {
      kind: 'acceptedCheckout',
      repositoryPath: input.repositoryPath ?? '/selected/repository/.happier/review/fork-tools',
    } : {
      repositoryPath: input.repositoryPath ?? '/selected/repository/.happier/review/fork-tools',
      pullRequest: input.pullRequest ?? { number: 42 },
    },
  });
}

function pullRequestFromFork(): Record<string, unknown> {
  const result = structuredClone(pullRequestSelf) as Record<string, unknown>;
  const source = result.source as Record<string, unknown>;
  const repository = source.repository as Record<string, unknown>;
  source.repository = {
    ...repository,
    uuid: '{8f3f4e1d-b55d-4bd1-af79-8b8a0c8dfd7c}',
    name: 'fork-tools',
    full_name: 'contributor/fork-tools',
    links: {
      clone: [
        { name: 'ssh', href: 'git@bitbucket.org:contributor/fork-tools.git' },
        { name: 'https', href: 'https://bitbucket.org/contributor/fork-tools.git' },
      ],
    },
  };
  return result;
}

function pullRequestWithDestination(repository: Readonly<{ uuid?: string; full_name?: string }>) {
  const result = pullRequestFromFork();
  const destination = result.destination as Record<string, unknown>;
  destination.repository = { ...(destination.repository as Record<string, unknown>), ...repository };
  return result;
}

function workspaceRuntime(input: Readonly<{
  pullRequest?: unknown;
  providerReply?: Readonly<{ status?: number; body?: unknown }>;
  onProviderRead?: () => void;
  readMergeBase?: (url: string) => unknown;
  execute: ReturnType<typeof vi.fn>;
  signal?: AbortSignal;
}>) {
  const { connectedAccounts, materializations } = createConnectedAccountsStub({
    accounts: [{ accountId: 'account-1' }],
  });
  const { http, requests } = createHttpStub((url) => {
    if (url.includes('/pullrequests/42')) {
      input.onProviderRead?.();
      return input.providerReply ?? { body: input.pullRequest ?? pullRequestFromFork() };
    }
    if (url.includes('/merge-base/') && input.readMergeBase) return { body: input.readMergeBase(url) };
    throw new Error(`unexpected provider request: ${url}`);
  });
  return {
    runtime: {
      ...createRuntime(connectedAccounts, http),
      actions: { execute: input.execute } as unknown as ActionsService,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
    materializations,
    requests,
  };
}

describe('Bitbucket selected-PR review workspace preparation', () => {
  it.each([true, false])('uses an admitted historical comparison only if both endpoints belong to the still-authorized PR (%s)', async belongs => {
    const baseSha = 'b'.repeat(40);
    const headSha = 'a'.repeat(40);
    const pullRequest = pullRequestFromFork();
    const baseNow = 'd'.repeat(40);
    const headNow = 'c'.repeat(40);
    Object.assign(pullRequest.destination as object, { commit: { hash: baseNow } });
    Object.assign(pullRequest.source as object, { commit: { hash: headNow } });
    const execute = vi.fn(async (_id: string, _request: unknown) => ({ success: true, targetPath: '/selected/repository/historical', branchName: `review/pr-42/${headSha}`,
      created: true, currentness: { kind: 'currentAtObservedHead' } }));
    const seam = workspaceRuntime({ pullRequest, execute, readMergeBase: url => {
      if (url.includes(`${baseSha}..${baseNow}`)) return { hash: baseSha };
      if (url.includes(`${headSha}..${headNow}`)) return { hash: belongs ? headSha : 'e'.repeat(40) };
      throw new Error(`Unexpected comparison URL ${url}`);
    } });
    const input = preparationInput({ observed: { baseSha, headSha, nativeRevision: headSha, pinnedOccurrence: true } });
    const result = TriagePrepareReviewWorkspaceResultV1Schema.parse(await prepareBitbucketReviewWorkspace(input, seam.runtime));
    if (!belongs) {
      expect(result).toMatchObject({ kind: 'refused', reason: 'observedHeadMoved' });
      expect(execute).not.toHaveBeenCalled();
      return;
    }
    expect(result).toMatchObject({ kind: 'prepared', comparisonSource: { kind: 'pullRequest', locator: {
      providerId: 'bitbucket', repository: 'example-workspace/deploy-tools', number: 42, baseOid: baseSha, headOid: headSha,
      sourceAction: {
        action: { pluginId: SOURCE_CONTRIBUTION.pluginId },
        input: expect.objectContaining({ instance: input.instance, lastKnownLocator: input.lastKnownLocator }),
      },
    } } });
    expect(execute.mock.calls[0]?.[1]).toMatchObject({ sourceTip: {
      sourceHeadSha: headSha, fetchRef: headSha, branch: `review/pr-42/${headSha}`,
    } });
  });

  it('retains typed HTTP refusal at the source result', async () => {
    const failure = new PluginError({ code: 'plugin_http_origin_denied', details: { requestId: 'request-bitbucket-http' } });
    const seam = workspaceRuntime({ execute: vi.fn(), onProviderRead: () => { throw failure; } });
    const result = TriagePrepareReviewWorkspaceResultV1Schema.parse(await prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime));
    expect(result).toMatchObject({ kind: 'unavailable', reason: 'account', failure: { code: failure.code, requestId: 'request-bitbucket-http' } });
  });

  it.each(['prepare', 'verify'] as const)('retains structured SCM refusal through %s result', async (operation) => {
    const execute = vi.fn(async () => ({
      success: false as const,
      errorCode: 'REMOTE_AUTH_REQUIRED' as const,
      error: 'private provider context',
      failureCause: { phase: 'scm.hosting_provider', errorClass: 'Error' as const, errorCode: 'credential_scope_denied', httpStatus: null },
    }));
    const seam = workspaceRuntime({ execute });
    const result = operation === 'prepare'
      ? TriagePrepareReviewWorkspaceResultV1Schema.parse(await prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      : TriageVerifyReviewWorkspaceResultV1Schema.parse(await verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime));
    expect(result).toEqual({ kind: 'unavailable', reason: 'scmResolver', failure: { class: 'unknown', code: 'credential_scope_denied' } });
  });

  it.each(['prepare', 'verify'] as const)('retains configured-account refusal through %s result', async (operation) => {
    const error = new PluginError({ code: 'plugin_account_refused', retryable: false, details: { requestId: 'request-bitbucket-workspace' } });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1', materializationError: error }] });
    const { http, requests } = createHttpStub(() => undefined);
    const execute = vi.fn();
    const runtime = { ...createRuntime(connectedAccounts, http), actions: { execute } as unknown as ActionsService };
    const result = operation === 'prepare'
      ? TriagePrepareReviewWorkspaceResultV1Schema.parse(await prepareBitbucketReviewWorkspace(preparationInput(), runtime))
      : TriageVerifyReviewWorkspaceResultV1Schema.parse(await verifyBitbucketReviewWorkspace(verificationInput(), runtime));
    expect(result).toMatchObject({ kind: 'unavailable', reason: 'account', failure: { code: error.code, requestId: 'request-bitbucket-workspace' } });
    expect(requests).toHaveLength(0);
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(['prepare', 'verify'] as const)('can %s the same PR after its workspace display name changes', async (operation) => {
    const execute = vi.fn(async () => operation === 'prepare' ? {
      success: true as const,
      targetPath: '/selected/repository/.happier/review/fork-tools',
      branchName: 'fix/poller-deadline',
      created: true,
      currentness: { kind: 'currentAtObservedHead' as const },
    } : {
      success: true as const,
      verification: {
        targetPath: '/selected/repository/.happier/review/fork-tools',
        sourceHeadSha: HEAD_SHA,
      },
    });
    const seam = workspaceRuntime({
      execute,
      pullRequest: pullRequestWithDestination({ full_name: 'renamed-workspace/deploy-tools' }),
    });
    const result = operation === 'prepare'
      ? await prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime)
      : await verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime);
    expect(result).toMatchObject({ kind: operation === 'prepare' ? 'prepared' : 'verified' });
  });

  it('reauthorizes, rereads, and delegates only the fork source tip at the selected root', async () => {
    const execute = vi.fn(async () => ({
      success: true as const,
      targetPath: '/selected/repository/.happier/review/fork-tools',
      branchName: 'fix/poller-deadline',
      created: true,
      currentness: { kind: 'currentAtObservedHead' as const },
    }));
    const signal = new AbortController().signal;
    const seam = workspaceRuntime({ execute, signal });

    const result = await prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime);

    expect(TriagePrepareReviewWorkspaceResultV1Schema.parse(result)).toEqual(result);
    expect(result).toEqual({
      kind: 'prepared',
      repositoryPath: '/selected/repository/.happier/review/fork-tools',
      branch: 'fix/poller-deadline',
      created: true,
      currentness: { kind: 'currentAtObservedHead' },
      // Bitbucket's existing SCM adapter owns this opaque reference shape.
      pullRequest: { number: 42 },
    });
    expect(seam.materializations).toEqual(['account-1']);
    expect(seam.requests.map((request) => request.url)).toEqual([
      `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(WORKSPACE_UUID)}`
        + '/deploy-tools/pullrequests/42',
    ]);
    // The destination repository addresses the reread only. A fork's source
    // repository, branch and clone link are the sole editable checkout facts.
    expect(execute).toHaveBeenCalledWith(
      'scm.reviewWorkspace.materializePrepared',
      {
        cwd: '/selected/repository',
        displayName: 'fix/poller-deadline',
        sourceTip: {
          repository: {
            kind: 'bitbucket',
            deployment: 'https://bitbucket.org',
            repository: 'contributor/fork-tools',
          },
          cloneUrl: 'https://bitbucket.org/contributor/fork-tools.git',
          branch: 'fix/poller-deadline',
          sourceHeadSha: HEAD_SHA,
          fetchRef: 'refs/heads/fix/poller-deadline',
        },
      },
      { signal },
    );
  });

  it('accepts the full commits an exact entry read reports for the same abbreviated pull request', async () => {
    const execute = vi.fn(async () => ({ success: true, targetPath: '/selected/repository/fork', branchName: 'fix/poller-deadline',
      created: true, currentness: { kind: 'currentAtObservedHead' } }));
    const seam = workspaceRuntime({ execute });
    const headSha = HEAD_SHA.padEnd(40, '0');
    await expect(prepareBitbucketReviewWorkspace(preparationInput({
      observed: { baseSha: BASE_SHA.padEnd(40, '0'), headSha, nativeRevision: headSha },
    }), seam.runtime)).resolves.toMatchObject({ kind: 'prepared' });
  });

  it.each([
    ['baseSha', 'ffffffffffff'],
    ['headSha', 'eeeeeeeeeeee'],
    ['nativeRevision', 'dddddddddddd'],
  ] as const)('refuses a reread whose observed %s moved before local materialization', async (field, value) => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute });

    await expect(prepareBitbucketReviewWorkspace(
      preparationInput({ observed: { [field]: value } }),
      seam.runtime,
    )).resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a missing provider source clone link instead of falling back to the destination', async () => {
    const execute = vi.fn();
    const raw = pullRequestFromFork();
    const source = raw.source as Record<string, unknown>;
    const sourceRepository = source.repository as Record<string, unknown>;
    source.repository = { ...sourceRepository, links: { clone: [] } };
    const seam = workspaceRuntime({ execute, pullRequest: raw });

    await expect(prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a provider clone link that redirects checkout identity to another host', async () => {
    const execute = vi.fn();
    const raw = pullRequestFromFork();
    const source = raw.source as Record<string, unknown>;
    const sourceRepository = source.repository as Record<string, unknown>;
    source.repository = {
      ...sourceRepository,
      links: {
        clone: [{ name: 'https', href: 'https://attacker.invalid/contributor/fork-tools.git' }],
      },
    };
    const seam = workspaceRuntime({ execute, pullRequest: raw });

    await expect(prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a route reassigned to a different immutable repository before preparation', async () => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute, pullRequest: pullRequestWithDestination({
      uuid: '{11111111-1111-4111-8111-111111111111}',
    }) });

    await expect(prepareBitbucketReviewWorkspace(
      preparationInput({ lastKnownLocator: { v: 1, routingToken: 'other/repository' } }),
      seam.runtime,
    )).resolves.toMatchObject({ kind: 'refused', reason: 'pullRequestMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a 404 reread instead of treating it as a usable or substituted pull request', async () => {
    const execute = vi.fn();
    const seam = workspaceRuntime({
      execute,
      providerReply: { status: 404, body: { error: { message: 'not found' } } },
    });

    await expect(prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      .resolves.toMatchObject({ kind: 'refused', reason: 'pullRequestMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('requires a selected workspace before provider authorization or local materialization', async () => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute });
    const { workspace: _workspace, ...withoutWorkspace } = preparationInput();

    await expect(prepareBitbucketReviewWorkspace(
      withoutWorkspace,
      seam.runtime,
    )).resolves.toEqual({ kind: 'workspaceRequired' });

    expect(seam.materializations).toEqual([]);
    expect(seam.requests).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_REPOSITORY', { kind: 'workspaceMismatch' }],
    ['INVALID_PATH', { kind: 'workspaceMismatch' }],
    ['REMOTE_NOT_FOUND', { kind: 'workspaceMismatch' }],
    ['COMMAND_FAILED', { kind: 'unavailable', reason: 'scmResolver' }],
  ] as const)('projects generic SCM failure %s through the published source result', async (errorCode, expected) => {
    const execute = vi.fn(async () => ({
      success: false as const,
      error: 'materialization failed',
      errorCode,
    }));
    const seam = workspaceRuntime({ execute });

    await expect(prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      .resolves.toEqual({ ...expected, failure: { class: 'unknown', code: errorCode } });
  });

  it.each([
    ['cancellation', Object.assign(new Error('cancelled'), { name: 'AbortError' })],
    ['typed host refusal', new PluginError({
      code: 'credential_scope_denied',
      details: { requestId: 'review-workspace-host-request', scope: 'scm' },
      remediation: { kind: 'openSettings', path: 'connected-accounts' },
    })],
  ])('preserves generic Action %s rather than converting it to a source result', async (_kind, failure) => {
    const execute = vi.fn(async () => {
      throw failure;
    });
    const seam = workspaceRuntime({ execute, signal: new AbortController().signal });

    await expect(prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      .rejects.toBe(failure);
  });

  it('projects a non-cancellation preparation dispatch failure through the source contract', async () => {
    const execute = vi.fn(async () => {
      throw new Error('SCM backend unavailable');
    });
    const seam = workspaceRuntime({ execute });

    await expect(prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'unavailable', reason: 'scmResolver' });
  });

  it('fails closed when preparation receives the verification success arm', async () => {
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/repository/.happier/review/fork-tools',
        sourceHeadSha: HEAD_SHA,
      },
    }));
    const seam = workspaceRuntime({ execute });

    await expect(prepareBitbucketReviewWorkspace(preparationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'unavailable', reason: 'scmResolver' });
  });

  it('publishes all three source-owned revision facts together when a PR read proves them', () => {
    const decoded = decodeBitbucketPullRequestRow(pullRequestFromFork());
    if (!decoded.ok) throw new Error('fixture pull request must decode');

    const observation = toBitbucketPresentObservation(decoded.entry, {
      viewerAccountUuid: '{9f1c2a44-5d0e-4c8b-8b0a-1d7e6f3a2c19}',
    });

    expect(observation.snapshot.reviewRevision).toEqual({
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      nativeRevision: HEAD_SHA,
    });
  });
});

describe('Bitbucket final review workspace verification', () => {
  it('refuses an entry kind this source does not declare before provider or SCM access', async () => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute });
    const input = verificationInput();

    await expect(verifyBitbucketReviewWorkspace({
      ...input,
      entryRef: { ...input.entryRef, kindId: 'issue' },
    }, seam.runtime)).resolves.toEqual({
      kind: 'refused', reason: 'pullRequestMoved',
      failure: { class: 'unsupportedContract', code: 'kind-not-declared' },
    });

    expect(seam.requests).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([false, true])('rereads the exact PR and verifies the path through the canonical SCM Action (accepted checkout: %s)', async (acceptedCheckout) => {
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/repository/.happier/review/fork-tools',
        sourceHeadSha: HEAD_SHA,
      },
    }));
    const signal = new AbortController().signal;
    const seam = workspaceRuntime({ execute, signal });

    const result = await verifyBitbucketReviewWorkspace(verificationInput({ acceptedCheckout }), seam.runtime);

    expect(TriageVerifyReviewWorkspaceResultV1Schema.parse(result)).toEqual({
      kind: 'verified',
      pullRequest: { number: 42 },
    });
    expect(seam.requests.map((request) => request.url)).toEqual([
      `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(WORKSPACE_UUID)}`
        + '/deploy-tools/pullrequests/42',
    ]);
    expect(execute).toHaveBeenCalledWith(
      'scm.reviewWorkspace.materializePrepared',
      {
        cwd: '/selected/repository',
        displayName: 'fix/poller-deadline',
        sourceTip: {
          repository: {
            kind: 'bitbucket',
            deployment: 'https://bitbucket.org',
            repository: 'contributor/fork-tools',
          },
          cloneUrl: 'https://bitbucket.org/contributor/fork-tools.git',
          branch: 'fix/poller-deadline',
          sourceHeadSha: HEAD_SHA,
          fetchRef: 'refs/heads/fix/poller-deadline',
        },
        verification: {
          targetPath: '/selected/repository/.happier/review/fork-tools',
        },
      },
      { signal },
    );
  });

  it.each([
    ['baseSha', 'ffffffffffff'],
    ['headSha', 'eeeeeeeeeeee'],
    ['nativeRevision', 'dddddddddddd'],
  ] as const)('refuses a changed provider %s before local verification', async (field, value) => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute });

    await expect(verifyBitbucketReviewWorkspace(
      verificationInput({ observed: { [field]: value } }),
      seam.runtime,
    )).resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a prepared pull-request reference that no longer names the exact reread', async () => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute });

    await expect(verifyBitbucketReviewWorkspace(
      verificationInput({ pullRequest: { number: 41 } }),
      seam.runtime,
    )).resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a prepared pull-request reference with extra opaque fields', async () => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute });

    await expect(verifyBitbucketReviewWorkspace(
      verificationInput({ pullRequest: { number: 42, repository: 'other/repository' } }),
      seam.runtime,
    )).resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a route reassigned to a different immutable repository before verification', async () => {
    const execute = vi.fn();
    const seam = workspaceRuntime({ execute, pullRequest: pullRequestWithDestination({
      uuid: '{11111111-1111-4111-8111-111111111111}',
    }) });

    await expect(verifyBitbucketReviewWorkspace(verificationInput({
      lastKnownLocator: { v: 1, routingToken: 'other/repository' },
    }), seam.runtime)).resolves.toMatchObject({ kind: 'refused', reason: 'pullRequestMoved' });

    expect(execute).not.toHaveBeenCalled();
  });

  it('does not accept a local verifier result for another path', async () => {
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/repository/.happier/review/other',
        sourceHeadSha: HEAD_SHA,
      },
    }));
    const seam = workspaceRuntime({ execute });

    await expect(verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'workspaceMismatch' });
  });

  it('fails closed when verification receives the materialization success arm', async () => {
    const execute = vi.fn(async () => ({
      success: true as const,
      targetPath: '/selected/repository/.happier/review/fork-tools',
      branchName: 'fix/poller-deadline',
      created: false,
      currentness: { kind: 'currentAtObservedHead' as const },
    }));
    const seam = workspaceRuntime({ execute });

    await expect(verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'unavailable', reason: 'scmResolver' });
  });

  it('treats a changed locally resolved source head as provider revision drift', async () => {
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/repository/.happier/review/fork-tools',
        sourceHeadSha: 'ffffffffffff',
      },
    }));
    const seam = workspaceRuntime({ execute });

    await expect(verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
  });

  it.each([
    ['cancellation', Object.assign(new Error('cancelled'), { name: 'AbortError' })],
    ['typed host refusal', new PluginError({
      code: 'credential_scope_denied',
      details: { requestId: 'review-workspace-host-request', scope: 'scm' },
      remediation: { kind: 'openSettings', path: 'connected-accounts' },
    })],
  ])('preserves %s from canonical local verification', async (_kind, failure) => {
    const execute = vi.fn(async () => {
      throw failure;
    });
    const seam = workspaceRuntime({ execute, signal: new AbortController().signal });

    await expect(verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime))
      .rejects.toBe(failure);
  });

  it('preserves cancellation that races the authoritative provider reread', async () => {
    const caller = new AbortController();
    const cancellation = new DOMException('cancelled', 'AbortError');
    const execute = vi.fn();
    const seam = workspaceRuntime({
      execute,
      signal: caller.signal,
      onProviderRead: () => caller.abort(cancellation),
    });

    await expect(verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime))
      .rejects.toBe(cancellation);
    expect(execute).not.toHaveBeenCalled();
  });

  it('projects a non-cancellation SCM dispatch failure without losing the provider proof', async () => {
    const execute = vi.fn(async () => {
      throw new Error('SCM backend unavailable');
    });
    const seam = workspaceRuntime({ execute });

    await expect(verifyBitbucketReviewWorkspace(verificationInput(), seam.runtime))
      .resolves.toEqual({ kind: 'unavailable', reason: 'scmResolver' });
  });
});
