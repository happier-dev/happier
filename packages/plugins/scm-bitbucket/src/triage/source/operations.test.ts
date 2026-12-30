import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { BITBUCKET_PLUGIN } from '../../manifest.js';
import { activate as activateAccount } from '../../accountRuntime.js';
import { BITBUCKET_TRIAGE_ACTION_IDS } from './actions.js';
import { runTriageScanPass } from '../../../../triage/src/projection/scanPass.js';
import { createTriageListWindowStore } from '../../../../triage/src/projection/listWindowStore.js';
import { MAX_TRIAGE_LIST_WINDOW_ROWS_V1, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../../../triage/src/projection/listWindow.js';
import { createNoPersistenceTriageFixture } from '../../../../triage/src/projection/noPersistence.test-support.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../triage/src/corpus/collections/ids.js';
import { toCorpusStoredValue } from '../../../../triage/src/corpus/collections/rowCodec.js';
import {
  TriageDetailSurfaceInputV1Schema,
  TriageGetResultV1Schema,
  TriageListInstancesResultV1Schema,
  TriageScanInputV1Schema,
  TriageScanResultV1Schema,
  isTriageSourceSortFallbackV1,
  TRIAGE_SOURCE_SORT_UNSUPPORTED_CODE_V1,
  type TriageConfiguredSourceInstanceV1,
  type TriageScanInputV1,
} from '@happier-dev/triage-protocol/v1';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { afterEach, describe, expect, it, vi } from 'vitest';

import currentUser from '../fixtures/currentUser.json' with { type: 'json' };
import errorNotFound from '../fixtures/errorNotFound.json' with { type: 'json' };
import pageOne from '../fixtures/pullRequestsPageOne.json' with { type: 'json' };
import pageTwo from '../fixtures/pullRequestsPageTwo.json' with { type: 'json' };
import pullRequestSelf from '../fixtures/pullRequestSelf.json' with { type: 'json' };
import reviewPage from '../fixtures/pullRequestsReviewPage.json' with { type: 'json' };
import repositoriesPage from '../fixtures/workspaceRepositoriesPage.json' with { type: 'json' };
import workspacesPage from '../fixtures/userWorkspacesPage.json' with { type: 'json' };
import { decodeBitbucketConfiguration, encodeBitbucketConfiguration } from '../instance.js';
import {
  buildBitbucketScanContinuationScope,
  decodeBitbucketScanContinuation,
} from '../scanContinuation.js';
import { scanBitbucketSourceAction } from './actions.js';
import { projectBitbucketDetailOverview } from './detail.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE, BITBUCKET_PULL_REQUEST_KIND_ID, BITBUCKET_TRIAGE_DESCRIPTOR } from './descriptor.js';
import { getBitbucketSourceEntry } from './get.js';
import { listBitbucketSourceInstances } from './listInstances.js';
import { scanBitbucketSource } from './scan.js';
import {
  accountRef,
  createConnectedAccountsStub,
  createHttpStub,
  createInvocationContext,
  createRuntime,
  type StubReply,
} from './testSupport.js';

afterEach(() => {
  vi.useRealTimers();
});

const WORKSPACE_UUID = '{4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44}';
const REPOSITORY_UUID = '{1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9}';
/** The credential's own provider-native identity, as `fixtures/currentUser.json` reports it. */
const VIEWER_UUID = '{9f1c2a44-5d0e-4c8b-8b0a-1d7e6f3a2c19}';
const SOURCE_CONTRIBUTION = Object.freeze({
  pluginId: 'happier.scm.forge.bitbucket',
  localId: 'bitbucket-forge',
});

it('reads unknown retained Bitbucket configuration fields and preserves canonical encoded output', () => {
  const canonical = { v: 1 as const, workspaceUuid: WORKSPACE_UUID };
  const read = decodeBitbucketConfiguration({ v: 1, token: JSON.stringify({ ...canonical, retired: true }) });
  expect(read).toEqual(canonical);
  if (read === null) throw new Error('stored configuration was unreadable');
  expect(encodeBitbucketConfiguration(read)).toMatchObject({ ok: true, token: JSON.stringify(canonical) });
  expect(decodeBitbucketConfiguration({ v: 1, token: JSON.stringify({ ...canonical, workspaceUuid: 'invalid', retired: true }) })).toBeNull();
});

function configurationToken(workspaceUuid: string): string {
  const encoded = encodeBitbucketConfiguration({ v: 1, workspaceUuid });
  if (!encoded.ok) throw new Error('fixture configuration must encode');
  return encoded.token;
}

function configuredInstance(
  overrides: Partial<{ localInstanceKey: string; workspaceUuid: string }> = {},
): TriageConfiguredSourceInstanceV1 {
  const workspaceUuid = overrides.workspaceUuid ?? WORKSPACE_UUID;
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
    localInstanceKey: overrides.localInstanceKey ?? workspaceUuid,
    configuration: { v: 1, token: configurationToken(workspaceUuid) },
    locator: { v: 1, displayLabel: 'Example Workspace' },
  } as TriageConfiguredSourceInstanceV1;
}

function pageUrl(url: string, page: number): string {
  const next = new URL(url);
  next.searchParams.set('page', String(page));
  return next.toString();
}

function routeBitbucket(overrides: Readonly<Record<string, StubReply>> = {}) {
  return (url: string): StubReply | undefined => {
    for (const [fragment, reply] of Object.entries(overrides)) {
      if (url.includes(fragment)) return reply;
    }
    if (url.includes('/2.0/user/workspaces')) return { body: workspacesPage };
    if (url.includes('/2.0/user')) return { body: currentUser };
    if (url.includes('/pullrequests/42')) return { body: pullRequestSelf };
    if (url.includes('/2.0/repositories/') && url.includes('/pullrequests')) {
      return { body: { pagelen: 10, page: 1, values: [] } };
    }
    if (url.includes('/2.0/repositories/')) return { body: repositoriesPage };
    if (url.includes('/pullrequests/')) {
      return url.includes('page=2')
        ? { body: pageTwo }
        : { body: { ...pageOne, next: pageUrl(url, 2) } };
    }
    return undefined;
  };
}

describe('Bitbucket listInstances', () => {
  it('refuses a native credential binding before scan authorization or provider access', async () => {
    const { connectedAccounts, materializations } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());
    const instance = configuredInstance();
    const result = await scanBitbucketSource(createRuntime(connectedAccounts, http), {
      v: 1,
      instance: { ...instance, binding: {
        purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE,
        source: 'native',
        service: accountRef('account-1').service,
      } },
      page: { kind: 'initial', limit: 10 },
    });
    expect(result).toMatchObject({ kind: 'failed', failure: { class: 'unsupportedContract' } });
    expect(materializations).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('emits one candidate per exact account and workspace UUID', async () => {
    const { connectedAccounts, materializations } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }, { accountId: 'account-2' }],
    });
    const { http } = createHttpStub(routeBitbucket());

    const result = TriageListInstancesResultV1Schema.parse(
      await listBitbucketSourceInstances(createRuntime(connectedAccounts, http)),
    );

    expect(result.kind).toBe('complete');
    if (result.kind === 'failed') return;
    expect(materializations).toEqual(['account-1', 'account-2']);
    expect(result.candidates.map((candidate) => [
      candidate.binding.account.accountId,
      candidate.localInstanceKey,
    ])).toEqual([
      ['account-1', WORKSPACE_UUID],
      ['account-1', '{6d4a1f8b-2c93-4e05-b71a-8f2c5d09e364}'],
      ['account-2', WORKSPACE_UUID],
      ['account-2', '{6d4a1f8b-2c93-4e05-b71a-8f2c5d09e364}'],
    ]);
    // Two accounts reaching one workspace stay two candidates on the same source-native key: the
    // exact binding is a separate tuple member, so the key never re-encodes account identity.
    expect(result.candidates[0]?.localInstanceKey).toBe(result.candidates[2]?.localInstanceKey);
    expect(result.candidates[0]?.keyStability).toBe('stable');
    expect(JSON.stringify(result.candidates)).not.toContain('Basic ');
  });

  it('overlaps workspace discovery across multiple connected accounts while preserving deterministic order', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }, { accountId: 'account-2' }],
    });
    let resolveFirst!: () => void;
    const firstGate = new Promise<void>((res) => { resolveFirst = res; });
    const startedAuthHeaders: string[] = [];
    const http = {
      async request(input: { url: string; headers: Record<string, string> }) {
        const auth = input.headers['Authorization'] ?? '';
        startedAuthHeaders.push(auth);
        if (auth.includes('account-1')) {
          await firstGate;
        }
        return {
          status: 200,
          finalUrl: input.url,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify(workspacesPage)),
        };
      },
    } as unknown as HttpService;

    const pending = listBitbucketSourceInstances(createRuntime(connectedAccounts, http));
    for (let i = 0; i < 12; i += 1) await Promise.resolve();

    // account-2 must start before account-1 resolves.
    expect(startedAuthHeaders).toEqual([
      'Basic test-account-1',
      'Basic test-account-2',
    ]);

    resolveFirst();
    const result = TriageListInstancesResultV1Schema.parse(await pending);
    expect(result.kind).toBe('complete');
    if (result.kind === 'failed') return;
    expect(result.candidates.map((candidate) => [
      candidate.binding.account.accountId,
      candidate.localInstanceKey,
    ])).toEqual([
      ['account-1', WORKSPACE_UUID],
      ['account-1', '{6d4a1f8b-2c93-4e05-b71a-8f2c5d09e364}'],
      ['account-2', WORKSPACE_UUID],
      ['account-2', '{6d4a1f8b-2c93-4e05-b71a-8f2c5d09e364}'],
    ]);
  });

  it('carries every discovered workspace candidate instead of imposing a local thirty-two-instance ceiling', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: Array.from({ length: 17 }, (_unused, index) => ({ accountId: `account-${index + 1}` })),
    });
    const { http } = createHttpStub(routeBitbucket());

    const result = TriageListInstancesResultV1Schema.parse(
      await listBitbucketSourceInstances(createRuntime(connectedAccounts, http)),
    );

    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') throw new Error('expected a complete result');
    expect(result.candidates).toHaveLength(34);
  });

  it('never reports a truncated account listing as a complete enumeration', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
      status: 'truncated',
    });
    const { http } = createHttpStub(routeBitbucket());

    const result = await listBitbucketSourceInstances(createRuntime(connectedAccounts, http));

    expect(result.kind).toBe('incomplete');
    if (result.kind !== 'incomplete') return;
    expect(result.candidates).toHaveLength(2);
    expect(result.failure).toEqual({
      class: 'unsupportedContract',
      code: 'account-listing-truncated',
    });
  });

  it('preserves an account-listing deadline instead of reporting caller cancellation', async () => {
    const { connectedAccounts, bindingReads } = createConnectedAccountsStub({
      accounts: [],
      listError: new DOMException('deadline elapsed', 'TimeoutError'),
    });
    const { http } = createHttpStub(routeBitbucket());

    const result = await listBitbucketSourceInstances(createRuntime(connectedAccounts, http));

    expect(result).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'invocation-deadline-exceeded' },
    });
    expect(bindingReads).toEqual([]);
  });

  it('attributes one account failure to its exact binding without failing the enumeration', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [
        { accountId: 'account-1', state: 'reconnectRequired' },
        { accountId: 'account-2' },
      ],
    });
    const { http } = createHttpStub(routeBitbucket());

    const result = await listBitbucketSourceInstances(createRuntime(connectedAccounts, http));

    expect(result.kind).toBe('complete');
    if (result.kind === 'failed') return;
    expect(result.failures).toEqual([{
      binding: {
        purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE,
        account: accountRef('account-1'),
      },
      failure: {
        class: 'authentication',
        code: 'account-not-connected',
        detail: 'reconnectRequired',
      },
    }]);
    expect(result.candidates.every((candidate) => (
      candidate.binding.account.accountId === 'account-2'
    ))).toBe(true);
  });

  it('keeps a failed workspace walk attributed and refuses to call its candidate set complete', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(routeBitbucket({
      '/2.0/user/workspaces': { status: 503, body: errorNotFound },
    }));

    const result = TriageListInstancesResultV1Schema.parse(
      await listBitbucketSourceInstances(createRuntime(connectedAccounts, http)),
    );

    expect(result.kind).toBe('incomplete');
    if (result.kind !== 'incomplete') return;
    expect(result.candidates).toEqual([]);
    expect(result.failures[0]?.failure).toMatchObject({ class: 'transient' });
    expect(result.failure).toMatchObject({ class: 'transient' });
  });
});

describe('Bitbucket scan', () => {
  it('uses the caller signal across successive provider requests without inventing a timeout', async () => {
    vi.useFakeTimers();
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    let requests = 0;
    const http = {
      async request(input: Parameters<HttpService['request']>[0], options?: Readonly<{ signal?: AbortSignal }>) {
        requests += 1;
        expect(input.timeoutMs).toBeUndefined();
        return await new Promise<Awaited<ReturnType<HttpService['request']>>>((resolve, reject) => {
          const timer = setTimeout(() => {
            const body = input.url.includes('/2.0/user')
              ? currentUser
              : { pagelen: 50, page: 1, values: [] };
            resolve({
              status: 200,
              finalUrl: input.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify(body)),
            });
          }, 15_000);
          options?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(options.signal?.reason);
          }, { once: true });
        });
      },
      openWebSocket() {
        throw new Error('not used');
      },
    } as unknown as HttpService;

    const caller = new AbortController();
    const pending = scanBitbucketSourceAction(
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 32 },
      }),
      createInvocationContext(connectedAccounts, http, caller.signal),
    );

    await vi.advanceTimersByTimeAsync(16_000);
    expect(requests).toBe(2);
    caller.abort(new DOMException('The caller stopped the scan.', 'AbortError'));
    const result = await pending;
    expect(result).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'invocation-cancelled' },
    });
  });

  it('keeps valid pull requests beside independently malformed raw provider rows', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const { http } = createHttpStub(routeBitbucket({ '/pullrequests/': { body: {
      ...pageOne, next: undefined, values: [...pageOne.values,
        { ...pageOne.values[0], id: null }, { ...pageOne.values[0], destination: null }],
    } } }));
    const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({ v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 10 } }),
    ));
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(result.observations.map(row => row.localRef.entryId)).toEqual(['42', '41']);
    expect(result.evidence).toMatchObject({ kind: 'partial', omittedItemCount: 2 });
  });

  it('projects the authored lane and reports unavailable native lanes as partial', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());

    const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 32 },
      }),
    ));

    // The budget held one native page, and the repository lanes are still open, so the walk
    // settles as a page and hands its own frontier back rather than claiming to have finished.
    expect(result.kind).toBe('page');
    if (result.kind !== 'page') return;
    expect(result.observations.map((observation) => (
      observation.kind === 'present' ? observation.localRef.entryId : observation.kind
    ))).toEqual(['42', '41']);
    // Three of the five canonical lanes cannot be served here, so the walk still lowers to a
    // bounded partial outcome rather than presenting empty lanes as successful.
    expect(result.evidence).toMatchObject({ kind: 'partial', reason: 'lane-unavailable' });
    // The continuation carries its admitted route scope and frontier, never credentials or rows.
    expect(result.continuation.token).not.toContain('Basic ');
    expect(JSON.parse(result.continuation.token).s).toBe(
      buildBitbucketScanContinuationScope(configuredInstance(), WORKSPACE_UUID),
    );
    expect(result.continuation.token).not.toContain('\"42\"');
    // Every request is origin-checked and carries the invocation's own page geometry.
    expect(requests.every(({ url }) => url.startsWith('https://api.bitbucket.org/2.0/'))).toBe(true);
    expect(requests.some(({ url }) => url.includes('/pullrequests/%7B9f1c2a44'))).toBe(true);
  });

  it('settles a repeated pull-request next without minting an identical Load More continuation', async () => {
    const route = (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/workspaces/') && url.includes('/pullrequests/')) {
        return { body: { ...pageOne, next: url } };
      }
      return { body: { pagelen: 100, page: 1, values: [] } };
    };
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(route);

    const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 32 },
      }),
    ));

    expect(result.kind).toBe('page');
    if (result.kind !== 'page') return;
    expect(result.observations.map((observation) => (
      observation.kind === 'present' ? observation.localRef.entryId : observation.kind
    ))).toEqual(['42', '41']);
    expect(result.evidence).toMatchObject({ kind: 'partial', reason: 'lane-unresolved' });
    expect((decodeBitbucketScanContinuation(
      result.continuation,
      buildBitbucketScanContinuationScope(configuredInstance(), WORKSPACE_UUID),
    ))?.authored)
      .toMatchObject({ nextUrl: null, ended: true });

    const settled = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: result.continuation },
      }),
    ));
    expect(settled.kind).toBe('complete');
    expect(settled.kind !== 'failed' && settled.evidence)
      .toMatchObject({ kind: 'partial', reason: 'lane-unresolved' });
    expect(requests.filter(({ url }) => url.includes('/workspaces/') && url.includes('/pullrequests/')))
      .toHaveLength(1);
  });

  it('settles an authored A-B-A cursor cycle across Load More calls', async () => {
    let authoredRequests = 0;
    let firstUrl = '';
    const route = (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/workspaces/') && url.includes('/pullrequests/')) {
        authoredRequests += 1;
        if (authoredRequests === 1) {
          firstUrl = url;
          return { body: { ...pageOne, next: `${url}&page=2` } };
        }
        return { body: { ...pageOne, next: firstUrl } };
      }
      return { body: { pagelen: 100, page: 1, values: [] } };
    };
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(route);
    const runtime = createRuntime(connectedAccounts, http);
    const initial = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      runtime,
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 32 },
      }),
    ));
    expect(initial.kind).toBe('page');
    if (initial.kind !== 'page') return;

    const cycled = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      runtime,
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: initial.continuation },
      }),
    ));
    expect(cycled.kind).toBe('complete');
    expect(cycled.kind !== 'failed' && cycled.observations).toHaveLength(2);
    expect(cycled.kind !== 'failed' && cycled.evidence)
      .toMatchObject({ kind: 'partial', reason: 'lane-unresolved' });
    expect(authoredRequests).toBe(2);
  });

  it('walks authored and per-repository review lanes to exhaustion across continuation pages', async () => {
    const REPOSITORY_B_UUID = '{2b3c4d5e-6f70-4182-93a4-b5c6d7e8f901}';
    const repositoriesUrl = `https://api.bitbucket.org/2.0/repositories/%7B4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44%7D`;
    // One repository per page, so the lane set genuinely grows while the walk runs — the shape a
    // fixed N-way budget split cannot serve, because N is unknown when the budget is bound.
    const repositoryPage = (uuid: string, next: string | null) => ({
      pagelen: 10,
      page: next === null ? 2 : 1,
      values: [{ type: 'repository', uuid, name: 'repo', full_name: `example-workspace/${uuid}` }],
      ...(next === null ? {} : { next }),
    });
    // The walk is unfiltered, so a row reaches a review lane only by carrying the viewer's own
    // reviewer or participant evidence; the projection is what puts that evidence on a list page.
    const reviewRow = (id: number, repositoryUuid: string) => ({
      id,
      title: `Review me ${id}`,
      state: 'OPEN',
      destination: { repository: { uuid: repositoryUuid, full_name: 'example-workspace/repo' } },
      reviewers: [{ type: 'user', uuid: VIEWER_UUID }],
      participants: [],
    });

    let repositoryRequests = 0;
    const route = (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/2.0/repositories/') && !url.includes('/pullrequests')) {
        repositoryRequests += 1;
        return url.includes('page=2')
          ? { body: repositoryPage(REPOSITORY_B_UUID, null) }
          : { body: repositoryPage(REPOSITORY_UUID, `${repositoriesUrl}?page=2&pagelen=100`) };
      }
      if (url.includes('/workspaces/')) {
        return url.includes('page=2')
          ? { body: pageTwo }
          : { body: { ...pageOne, next: pageUrl(url, 2) } };
      }
      if (url.includes(encodeURIComponent(REPOSITORY_UUID))) {
        return { body: { pagelen: 10, page: 1, values: [reviewRow(101, REPOSITORY_UUID)] } };
      }
      if (url.includes(encodeURIComponent(REPOSITORY_B_UUID))) {
        return { body: { pagelen: 10, page: 1, values: [reviewRow(102, REPOSITORY_B_UUID)] } };
      }
      return undefined;
    };

    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(route);
    const runtime = createRuntime(connectedAccounts, http);

    const seen: string[] = [];
    let page = TriageScanInputV1Schema.parse({
      v: 1,
      instance: configuredInstance(),
      page: { kind: 'initial', limit: 10 },
    });
    let arms = 0;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(runtime, page));
      if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
      arms += 1;
      for (const observation of result.observations) {
        if (observation.kind === 'present') seen.push(observation.localRef.entryId);
      }
      // Every page respects the submitted limit, counting the rows it admits to having omitted.
      const omitted = result.evidence.kind === 'partial'
        ? result.evidence.omittedItemCount ?? 0
        : 0;
      expect(result.observations.length + omitted).toBeLessThanOrEqual(10);
      if (result.kind === 'complete') break;
      page = TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: result.continuation },
      });
    }

    // Every seeded lane contributed before the walk ended: the authored lane across both of its
    // pages, and each repository review lane including the one discovered mid-walk.
    expect([...seen].sort()).toEqual(['101', '102', '17', '41', '42']);
    expect(arms).toBeGreaterThan(1);
    // The repository listing is continued, never re-enumerated: two pages, two requests, no matter
    // how many scan pages the walk took.
    expect(repositoryRequests).toBe(2);
    expect(requests.every(({ url }) => url.startsWith('https://api.bitbucket.org/2.0/'))).toBe(true);

    // An interruption is not a resume point: a later attempt starts again at the initial page.
    const restarted = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      runtime,
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 10 },
      }),
    ));
    expect(restarted.kind !== 'failed' && restarted.observations.map((observation) => (
      observation.kind === 'present' ? observation.localRef.entryId : observation.kind
    ))).toEqual(['42', '41']);
  });

  it('serves the reviewed lane from participant approval a reviewers filter would have missed', async () => {
    const route = (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/2.0/repositories/') && !url.includes('/pullrequests')) {
        return {
          body: {
            pagelen: 100,
            page: 1,
            values: [{
              type: 'repository',
              uuid: REPOSITORY_UUID,
              name: 'deploy-tools',
              full_name: 'example-workspace/deploy-tools',
            }],
          },
        };
      }
      if (url.includes('/workspaces/')) return { body: { pagelen: 10, page: 1, values: [] } };
      return { body: reviewPage };
    };

    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(route);

    const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 50 },
      }),
    ));

    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    const present = result.observations.flatMap((observation) => (
      observation.kind === 'present' ? [observation] : []
    ));
    // 5421 is the case the cheap shape cannot reach: the viewer approved it without ever being a
    // requested reviewer, so its `reviewers` list is empty and no participant holds the REVIEWER
    // role. Appending the projection to the old `reviewers.uuid`-filtered walk would have returned
    // a correct subset that silently excluded exactly this pull request. 5423 is someone else's
    // pull request with someone else's approval: the unfiltered walk returns it, and nothing about
    // it involves this credential, so it is not published as this account's triage row.
    expect(present.map((observation) => observation.localRef.entryId)).toEqual(['5421', '5422']);
    expect(present[0]?.viewer.involvement).toEqual(['participating']);
    expect(present[1]?.viewer.involvement).toEqual(['reviewRequested']);
    // The native verdict survives as its own word rather than collapsing into the canonical token.
    expect(present[0]?.snapshot.facts).toContainEqual({
      id: 'bitbucket/your-review',
      importance: 'primary',
      value: { kind: 'status', value: 'Approved', tone: 'success' },
    });
    expect(present[0]?.snapshot.facts.length).toBeGreaterThan(4);
    expect(present[0]?.snapshot.projectionTruncated).not.toBe(true);
    // Server-side narrowing is unavailable — Bitbucket refuses every `participants.*` predicate —
    // so the identity/approval correlation happens here, on evidence the row itself carries.
    const laneRequests = requests.filter(({ url }) => (
      url.includes('/2.0/repositories/') && url.includes('/pullrequests')
    ));
    expect(laneRequests).toHaveLength(1);
    expect(laneRequests[0]?.url).not.toContain('reviewers.uuid');
    expect(laneRequests[0]?.url).toContain('values.participants');
  });

  it('reports malformed nested review evidence without inventing a reviewed verdict or dropping independent involvement', async () => {
    const malformedReviewPage = {
      ...reviewPage,
      values: reviewPage.values.map((row, index) => ({
        ...row,
        participants: index === 0
          ? row.participants.map((participant) => (
            participant.user.uuid === VIEWER_UUID
              ? { ...participant, approved: 'true' }
              : participant
          ))
          : index === 1
            ? [{
              type: 'participant',
              role: 'PARTICIPANT',
              approved: 'true',
              state: 'approved',
              participated_on: null,
              user: { type: 'user', uuid: VIEWER_UUID },
            }]
            : row.participants,
      })),
    };
    const route = (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/2.0/repositories/') && !url.includes('/pullrequests')) {
        return {
          body: {
            pagelen: 100,
            page: 1,
            values: [{
              type: 'repository',
              uuid: REPOSITORY_UUID,
              name: 'deploy-tools',
              full_name: 'example-workspace/deploy-tools',
            }],
          },
        };
      }
      if (url.includes('/workspaces/')) return { body: { pagelen: 10, page: 1, values: [] } };
      return { body: malformedReviewPage };
    };

    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(route);
    const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 50 },
      }),
    ));

    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    const present = result.observations.flatMap((observation) => (
      observation.kind === 'present' ? [observation] : []
    ));
    expect(present.map((observation) => observation.localRef.entryId)).toEqual(['5422']);
    expect(present[0]?.viewer.involvement).toEqual(['reviewRequested']);
    expect(present[0]?.snapshot.facts).not.toContainEqual(expect.objectContaining({
      id: 'bitbucket/your-review',
    }));
    expect(result.evidence).toEqual({
      kind: 'partial',
      reason: 'undecodable-items',
      omittedItemCount: 1,
    });
  });

  it('refuses a limit below the provider page minimum before any provider request', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());

    const result = await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 5 },
      }),
    );

    expect(result).toEqual({
      kind: 'failed',
      failure: {
        class: 'unsupportedContract',
        code: 'scan-limit-below-provider-page-minimum',
      },
    });
    // Two reads precede the walk — the viewer and the workspace repositories — but no lane page.
    expect(requests.some(({ url }) => url.includes('state=OPEN'))).toBe(false);
  });

  it('refuses a malformed continuation', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());

    const result = await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: { v: 1, token: 'not-ours' } },
      }),
    );

    expect(result).toEqual({
      kind: 'failed',
      failure: { class: 'unsupportedContract', code: 'continuation-not-issued' },
    });
    expect(requests).toEqual([]);
  });

  it('encodes one current repository rather than the workspace inventory in its continuation', async () => {
    const repositoriesUrl = 'https://api.bitbucket.org/2.0/repositories/%7B4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44%7D';
    const repositoryUuid = (index: number) => (
      `{1a2b3c4d-5e6f-4071-8293-${String(index).padStart(12, '0')}}`
    );
    const workspaceOf = (count: number) => (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/2.0/repositories/') && !url.includes('/pullrequests')) {
        return {
          body: {
            pagelen: 100,
            page: 1,
            values: Array.from({ length: count }, (_unused, index) => ({
              type: 'repository',
              uuid: repositoryUuid(index),
              name: `repo-${index}`,
              full_name: `example-workspace/repo-${index}`,
            })),
            next: `${repositoriesUrl}?page=${Number(new URL(url).searchParams.get('page') ?? '1') + 1}&pagelen=100`,
          },
        };
      }
      // The workspace-wide authored lane ends immediately and costs nothing, so the walk reaches
      // the repository frontier inside the first call.
      if (url.includes('/workspaces/')) return { body: { pagelen: 10, page: 1, values: [] } };
      // Every repository review lane stays open, which is what a frontier holding one entry per
      // repository would have to encode.
      return {
        body: {
          pagelen: 10,
          page: 1,
          values: [{
            id: 900,
            title: 'Review me',
            state: 'OPEN',
            destination: { repository: { uuid: REPOSITORY_UUID, full_name: 'example-workspace/repo' } },
            reviewers: [{ type: 'user', uuid: VIEWER_UUID }],
            participants: [],
          }],
          next: pageUrl(url, 2),
        },
      };
    };

    const frontierFor = async (repositoryCount: number) => {
      const { connectedAccounts } = createConnectedAccountsStub({
        accounts: [{ accountId: 'account-1' }],
      });
      const { http } = createHttpStub(workspaceOf(repositoryCount));
      const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(
        createRuntime(connectedAccounts, http),
        TriageScanInputV1Schema.parse({
          v: 1,
          instance: configuredInstance(),
          page: { kind: 'initial', limit: 64 },
        }),
      ));
      if (result.kind !== 'page') throw new Error(`expected a page arm, received ${result.kind}`);
      const frontier = decodeBitbucketScanContinuation(
        result.continuation,
        buildBitbucketScanContinuationScope(configuredInstance(), WORKSPACE_UUID),
      );
      if (frontier === null) throw new Error('expected this source to decode its own continuation');
      return frontier;
    };

    // A repository the enumeration has not entered is pending, not open: it is not part of the
    // rotation and costs the token nothing. A frontier holding one entry per workspace repository
    // would exceed the paging bound on exactly the accounts the fairness rule exists to serve, and
    // would degrade that walk to a `complete` arm it never earned.
    const small = await frontierFor(2);
    const large = await frontierFor(2_000);
    expect(small.currentRepository?.lanes).toHaveLength(1);
    expect(large.currentRepository?.lanes).toHaveLength(1);
    expect(Object.keys(small).sort()).toEqual(Object.keys(large).sort());
  });

  it('carries walk health observed on an early Bitbucket page to the page that settles the walk', async () => {
    const authoredRow = (id: number) => ({
      id,
      title: `Authored ${id}`,
      state: 'OPEN',
      destination: { repository: { uuid: REPOSITORY_UUID, full_name: 'example-workspace/repo' } },
    });
    const route = (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/workspaces/') && url.includes('/pullrequests/')) {
        return url.includes('page=2')
          ? { body: { pagelen: 50, page: 2, values: [] } }
          : {
            body: {
              pagelen: 50,
              page: 1,
              // One row cannot be given a valid identity, so it is dropped tolerantly and charged
              // to the budget: the page still cost its raw provider cardinality.
              values: [
                { id: 'not-a-number', title: 'Broken', state: 'OPEN' },
                ...Array.from({ length: 49 }, (_unused, index) => authoredRow(index + 1)),
              ],
              next: pageUrl(url, 2),
            },
          };
      }
      // An empty workspace ends the repository enumeration without a second listing page.
      return { body: { pagelen: 100, page: 1, values: [] } };
    };

    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(route);
    const runtime = createRuntime(connectedAccounts, http);

    const first = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      runtime,
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 64 },
      }),
    ));
    expect(first.kind).toBe('page');
    if (first.kind !== 'page') return;
    expect(first.evidence).toEqual({
      kind: 'partial',
      reason: 'undecodable-items',
      omittedItemCount: 1,
    });
    // The reason travels in the frontier as a name, never as a count: `omittedItemCount` stays a
    // per-call number so the target's `observations + omittedItemCount <= limit` check is exact.
    expect((decodeBitbucketScanContinuation(
      first.continuation,
      buildBitbucketScanContinuationScope(configuredInstance(), WORKSPACE_UUID),
    ))?.walkHealth)
      .toContain('undecodable-items');

    const settled = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      runtime,
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: first.continuation },
      }),
    ));

    expect(settled.kind).toBe('complete');
    // A walk that skipped a row on page one has not finished cleanly on page three. A frontier
    // carrying no walk-level health would report `walkFinished` for a walk it never witnessed
    // whole — the same silent-completeness failure the sticky set exists to prevent.
    expect(settled.kind !== 'failed' && settled.evidence)
      .toEqual({ kind: 'partial', reason: 'undecodable-items' });
  });

  it.each([undefined, { field: 'updated', direction: 'desc' }] as const)(
    'reports a skipped repository from an earlier listing page (sort %j)',
    async (sort) => {
      const repository = { type: 'repository', uuid: REPOSITORY_UUID, name: 'repo', full_name: 'example-workspace/repo' };
      const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
      const { http } = createHttpStub((url) => {
        if (url.endsWith('/2.0/user')) return { body: currentUser };
        if (url.includes('/repositories/') && !url.includes('/pullrequests')) {
          return new URL(url).searchParams.has('page')
            ? { body: { values: [repository] } }
            : { body: { values: [{ type: 'repository' }], next: pageUrl(url, 2) } };
        }
        if (url.includes(encodeURIComponent(REPOSITORY_UUID))) {
          return { body: { values: [{
            ...pullRequestSelf, id: 101, reviewers: [{ type: 'user', uuid: VIEWER_UUID }], participants: [],
          }] } };
        }
        return { body: {
          values: [],
          ...(sort === undefined && !new URL(url).searchParams.has('page') ? { next: pageUrl(url, 2) } : {}),
        } };
      });
      const runtime = createRuntime(connectedAccounts, http);
      const request = { v: 1 as const, instance: configuredInstance(), ...(sort === undefined ? {} : { sort }) };
      let result = await scanBitbucketSource(runtime, { ...request, page: { kind: 'initial', limit: 10 } });
      if (sort === undefined) {
        expect(result.kind).toBe('page');
        if (result.kind !== 'page') throw new Error('Expected the authored lane to remain open');
        expect(decodeBitbucketScanContinuation(result.continuation, buildBitbucketScanContinuationScope(
          configuredInstance(), WORKSPACE_UUID,
        ))?.walkHealth).toContain('repository-enumeration-incomplete');
      }
      const seen = result.kind === 'failed' ? [] : result.observations.map((row) => row.localRef.entryId);
      for (let step = 0; result.kind === 'page' && step < 4; step += 1) {
        result = await scanBitbucketSource(runtime, { ...request, page: { kind: 'continuation', continuation: result.continuation } });
        if (result.kind !== 'failed') seen.push(...result.observations.map((row) => row.localRef.entryId));
      }
      expect(seen).toEqual(['101']);
      expect(result).toMatchObject({
        kind: 'complete', evidence: { kind: 'partial', reason: 'repository-enumeration-incomplete' },
      });
    },
  );

  it('never reports a finished walk after an incomplete Bitbucket repository enumeration', async () => {
    const repositoriesUrl = 'https://api.bitbucket.org/2.0/repositories/%7B4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44%7D';
    let repositoryPages = 0;
    const route = (url: string): StubReply | undefined => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/2.0/repositories/') && !url.includes('/pullrequests')) {
        repositoryPages += 1;
        // The first listing page promises more, and the continuation of that listing fails. The
        // walk can end its lanes, but it can never call the workspace whole.
        return repositoryPages === 1
          ? {
            body: {
              pagelen: 100,
              page: 1,
              values: [{ type: 'repository', uuid: REPOSITORY_UUID, name: 'repo', full_name: 'example-workspace/repo' }],
              next: `${repositoriesUrl}?page=2&pagelen=100`,
            },
          }
          : { status: 500, body: { error: { message: 'listing unavailable' } } };
      }
      return { body: { pagelen: 64, page: 1, values: [] } };
    };

    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(route);

    const result = TriageScanResultV1Schema.parse(await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 64 },
      }),
    ));

    expect(result.kind).toBe('complete');
    // The unenumerated repositories could hold review requests this result does not contain, so a
    // finished walk is exactly the claim this arm may not make.
    expect(result.kind !== 'failed' && result.evidence.kind).toBe('partial');
    expect(repositoryPages).toBe(2);
  });

  it('refuses a configured instance whose key and routing disagree', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());

    const result = await scanBitbucketSource(
      createRuntime(connectedAccounts, http),
      TriageScanInputV1Schema.parse({
        v: 1,
        instance: configuredInstance({
          localInstanceKey: '{6d4a1f8b-2c93-4e05-b71a-8f2c5d09e364}',
        }),
        page: { kind: 'initial', limit: 32 },
      }),
    );

    expect(result).toEqual({
      kind: 'failed',
      failure: { class: 'unsupportedContract', code: 'configuration-instance-mismatch' },
    });
    expect(requests).toEqual([]);
  });
});

describe('Bitbucket get', () => {
  it.each([
    { name: 'empty', states: [], expected: null },
    { name: 'passing', states: ['SUCCESSFUL'], expected: { value: 'All passing', tone: 'success' } },
    { name: 'failing', states: ['FAILED', 'ERROR', 'SUCCESSFUL'], expected: { value: '2 failing', tone: 'danger' } },
    { name: 'running', states: ['SUCCESSFUL', 'INPROGRESS'], expected: { value: 'Running', tone: 'info' } },
    { name: 'stopped', states: ['STOPPED'], expected: { value: 'Builds unavailable', tone: 'warning' } },
    { name: 'passing and stopped', states: ['SUCCESSFUL', 'STOPPED'], expected: { value: 'Builds unavailable', tone: 'warning' } },
    { name: 'unknown state', states: ['NEW_NATIVE_STATE'], expected: { value: 'Builds unavailable', tone: 'warning' } },
    { name: 'partial', states: ['SUCCESSFUL'], next: true, expected: { value: 'Builds unavailable', tone: 'warning' } },
    { name: 'forbidden', states: [], status: 403, expected: { value: 'Builds unavailable', tone: 'warning' } },
    { name: 'unprojectable', states: ['SUCCESSFUL'], malformed: true, expected: { value: 'Builds unavailable', tone: 'warning' } },
  ])('publishes opening builds from one native status page: $name', async scenario => {
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const next = 'https://api.bitbucket.org/2.0/repositories/example/deploy-tools/pullrequests/42/statuses?page=2';
    const { http, requests } = createHttpStub(routeBitbucket({
      '/pullrequests/42/statuses': {
        status: scenario.status,
        body: {
          values: [
            ...scenario.states.map((state, index) => ({ key: `build-${index}`, state })),
            ...(scenario.malformed ? [{ state: 'FAILED' }] : []),
          ],
          ...(scenario.next ? { next } : {}),
        },
      },
    }));
    const result = TriageGetResultV1Schema.parse(await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      { v: 1, instance: configuredInstance(), localRef: {
        kindId: 'pull-request', collisionScope: `bitbucket:${REPOSITORY_UUID}`, entryId: '42',
      }, lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' } },
    ));
    expect(result.kind).toBe('present');
    if (result.kind !== 'present') throw new Error('the authoritative PR remains available');
    const builds = result.snapshot.facts.find(fact => fact.id === 'bitbucket/builds');
    if (scenario.expected === null) expect(builds).toBeUndefined();
    else expect(builds).toMatchObject({ importance: 'primary', value: { kind: 'status', ...scenario.expected } });
    // Keep the existing PR status route rather than guessing a commit route in
    // the destination repository, and leave later pages to the explicit Builds reader.
    expect(requests.filter(request => request.url.includes('/statuses'))).toMatchObject([
      { method: 'GET', url: expect.stringContaining(`/repositories/${encodeURIComponent(WORKSPACE_UUID)}/deploy-tools/pullrequests/42/statuses`) },
    ]);
    expect(requests.some(request => request.url === next || /\/commit\/[^/]+\//u.test(request.url))).toBe(false);
  });

  it('names the exact comparison a Review of this pull request reads', async () => {
    const pinned = { baseOid: `c07d5b21f4ae${'0'.repeat(28)}`, headOid: `3f6c1a8e9b24${'0'.repeat(28)}` };
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const { http } = createHttpStub(routeBitbucket({
      '/commit/c07d5b21f4ae': { body: { hash: pinned.baseOid } }, '/commit/3f6c1a8e9b24': { body: { hash: pinned.headOid } },
    }));
    const result = TriageGetResultV1Schema.parse(await getBitbucketSourceEntry(createRuntime(connectedAccounts, http), {
      v: 1, instance: configuredInstance(),
      localRef: { kindId: 'pull-request', collisionScope: `bitbucket:${REPOSITORY_UUID}`, entryId: '42' },
      lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
    }));
    expect(result).toMatchObject({ kind: 'present', viewer: { accountName: 'Example Author' }, comparisonSource: { kind: 'pullRequest', locator: {
      repository: 'example-workspace/deploy-tools', number: 42, ...pinned,
      sourceAction: { action: { localId: 'triage-read-diff' }, input: { comparison: pinned } },
    } } });
  });

  it('reads one pull request authoritatively through its exact configured instance', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());

    const result = TriageGetResultV1Schema.parse(await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      {
        v: 1,
        instance: configuredInstance(),
        localRef: {
          kindId: 'pull-request',
          collisionScope: `bitbucket:${REPOSITORY_UUID}`,
          entryId: '42',
        },
        lastKnownLocator: {
          v: 1,
          routingToken: 'example-workspace/deploy-tools',
        },
      },
    ));

    expect(result.kind).toBe('present');
    if (result.kind !== 'present') return;
    expect(result.localRef).toEqual({
      kindId: 'pull-request',
      collisionScope: `bitbucket:${REPOSITORY_UUID}`,
      entryId: '42',
    });
    // The authoritative `self` shape carries the description and complete reviewer roster needed
    // by the detail launch. Both survive as bounded projection rather than forcing the mounted
    // Overview to pretend the list-page omission was an authoritative empty answer.
    expect(result.snapshot.facts.find((fact) => fact.id === 'bitbucket/reviewers'))
      .toMatchObject({ value: { kind: 'text', value: 'Example Maintainer, Example Reviewer' } });
    expect(result.snapshot.summary).toBe(pullRequestSelf.summary.raw);
    // The routing token is the repository locator, so the entry stays addressable without the
    // caller re-deriving a path from identity.
    expect(result.locator.routingToken).toBe('example-workspace/deploy-tools');
    expect(requests.some(({ url }) => (
      url.includes(`/repositories/${encodeURIComponent(WORKSPACE_UUID)}/deploy-tools/pullrequests/42`)
    ))).toBe(true);
    expect(requests.some(({ url }) => url.includes(encodeURIComponent(REPOSITORY_UUID)))).toBe(false);
  });

  it('refuses a read without a source-owned repository locator before authorization', async () => {
    const { connectedAccounts, materializations } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());

    const result = await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      {
        v: 1,
        instance: configuredInstance(),
        localRef: {
          kindId: 'pull-request',
          collisionScope: `bitbucket:${REPOSITORY_UUID}`,
          entryId: '42',
        },
      },
    );

    expect(result).toMatchObject({
      kind: 'unresolved',
      failure: { class: 'unsupportedContract', code: 'locator-routing-token-invalid' },
    });
    expect(materializations).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('refuses a locator whose repository segment can change URL path semantics', async () => {
    const { connectedAccounts, materializations } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http, requests } = createHttpStub(routeBitbucket());

    const result = await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      {
        v: 1,
        instance: configuredInstance(),
        localRef: {
          kindId: 'pull-request',
          collisionScope: `bitbucket:${REPOSITORY_UUID}`,
          entryId: '42',
        },
        lastKnownLocator: { v: 1, routingToken: 'example-workspace/..' },
      },
    );

    expect(result).toMatchObject({
      kind: 'unresolved',
      failure: { class: 'unsupportedContract', code: 'locator-routing-token-invalid' },
    });
    expect(materializations).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('never concludes absence from a 404 under one credential', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(routeBitbucket({
      '/pullrequests/42': { status: 404, body: errorNotFound },
    }));

    const result = await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      {
        v: 1,
        instance: configuredInstance(),
        localRef: {
          kindId: 'pull-request',
          collisionScope: `bitbucket:${REPOSITORY_UUID}`,
          entryId: '42',
        },
        lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
      },
    );

    expect(result.kind).toBe('unresolved');
    if (result.kind !== 'unresolved') return;
    expect(result.failure).toMatchObject({ class: 'unknown', code: 'route-not-found' });
  });

  it('refuses an entry id outside the provider grammar, exactly as the detail path does', async () => {
    // `get` and the detail/mutation path admit the SAME invocation, so they must
    // answer the same question the same way. `invocationAdmission.ts` gates on
    // `isBitbucketEntryId`; `get` carried its own inline copy of the admission
    // sequence that had never grown that gate, so a ref the detail path refused
    // was accepted here and reached the provider as a malformed route.
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(routeBitbucket());

    const result = await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      {
        v: 1,
        instance: configuredInstance(),
        localRef: {
          kindId: 'pull-request',
          collisionScope: `bitbucket:${REPOSITORY_UUID}`,
          entryId: '0042',
        },
        lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
      },
    );

    expect(result).toMatchObject({
      kind: 'unresolved',
      failure: { class: 'unsupportedContract', code: 'entry-id-invalid' },
    });
  });

  it('refuses a collision scope this source did not mint', async () => {
    const { connectedAccounts, materializations } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(routeBitbucket());

    const result = await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      {
        v: 1,
        instance: configuredInstance(),
        localRef: {
          kindId: 'pull-request',
          collisionScope: 'github:owner/name',
          entryId: '42',
        },
        lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
      },
    );

    expect(result).toMatchObject({
      kind: 'unresolved',
      failure: { class: 'unsupportedContract', code: 'collision-scope-invalid' },
    });
    expect(materializations).toEqual([]);
  });
});

describe('Bitbucket detail projection', () => {
  it('renders the applied observation and preserves an unavailable linked Session', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const { http } = createHttpStub(routeBitbucket());
    const observation = await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      {
        v: 1,
        instance: configuredInstance(),
        localRef: {
          kindId: 'pull-request',
          collisionScope: `bitbucket:${REPOSITORY_UUID}`,
          entryId: '42',
        },
        lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
      },
    );
    expect(observation.kind).toBe('present');
    if (observation.kind !== 'present') return;

    const detailInput = TriageDetailSurfaceInputV1Schema.parse({
      v: 1,
      instance: configuredInstance(),
      observation: {
        entryRef: { source: SOURCE_CONTRIBUTION, ...observation.localRef },
        observedAtMs: 1_760_000_700_000,
        locator: observation.locator,
        snapshot: observation.snapshot,
        viewer: observation.viewer,
        ...(observation.sourceUpdatedAtMs === undefined
          ? {}
          : { sourceUpdatedAtMs: observation.sourceUpdatedAtMs }),
      },
      linkedSessions: [{ sessionId: 'session-1' }],
    });

    const overview = projectBitbucketDetailOverview(detailInput);
    expect(detailInput.observation.snapshot).toMatchObject({
      scopeLabel: 'example-workspace/deploy-tools',
      scopeDisplayName: pullRequestSelf.destination.repository.name,
    });

    expect(overview).toMatchObject({
      title: 'Bound the deployment poller to its invocation deadline',
      scopeLabel: 'example-workspace/deploy-tools',
      state: { presentation: 'active', nativeLabel: 'Open' },
      webUrl: 'https://bitbucket.org/example-workspace/deploy-tools/pull-requests/42',
      projectionTruncated: false,
    });
    // The entry's Session relationship belongs to the Triage common header, so this source-owned
    // projection publishes none of it. `linkedSessions` on the launch input above is what makes
    // this discriminating: a projection that still carried it would have something to copy.
    expect(overview).not.toHaveProperty('linkedSessions');
    expect(overview.summary).toBe(pullRequestSelf.summary.raw);
    expect(overview.fields.find((field) => field.id === 'bitbucket/reviewers'))
      .toMatchObject({ kind: 'text', value: 'Example Maintainer, Example Reviewer' });
  });
});

/**
 * A reader with no connected Bitbucket account has configured nothing. The host
 * declines to list an unbound purpose, and reporting that decline as a Bitbucket
 * failure accuses a provider this source never contacted.
 */
describe('Bitbucket listInstances with no connected account', () => {


  it('reports an unbound purpose as a complete empty candidate set', async () => {
    const { connectedAccounts, bindingReads } = createConnectedAccountsStub({
      accounts: [],
      listError: new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' } }),
      binding: null,
    });
    const http = createHttpStub({});

    const result = await listBitbucketSourceInstances(createRuntime(connectedAccounts, http));

    expect(TriageListInstancesResultV1Schema.parse(result)).toEqual(result);
    expect(result).toEqual({ kind: 'complete', candidates: [], failures: [] });
    expect(bindingReads).toEqual([]);
  });

  it('still fails a refused listing while the purpose is bound', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [],
      listError: new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'target_unavailable' } }),
    });
    const http = createHttpStub({});

    const result = await listBitbucketSourceInstances(createRuntime(connectedAccounts, http));

    expect(result.kind).toBe('failed');
  });
});


it('discovers workspaces through Account registration and selected credentials over HTTP without a Machine', async () => {
  const boundary = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const { http, requests } = createHttpStub(url => url.includes('/2.0/user/workspaces')
    ? { body: workspacesPage } : undefined);
  const kit = await createPluginTestkit({ manifest: BITBUCKET_PLUGIN.manifest,
    module: { activate: BITBUCKET_PLUGIN.activate, activateAccount }, services: {
      connectedAccounts: boundary.connectedAccounts, http,
    },
  });
  try {
    expect(await kit.invokeAction(BITBUCKET_TRIAGE_ACTION_IDS.listInstances, { v: 1 }))
      .toMatchObject({ kind: 'complete', candidates: [
        { binding: { account: accountRef('account-1') }, localInstanceKey: WORKSPACE_UUID },
        { binding: { account: accountRef('account-1') } },
      ] });
    expect(boundary.materializations).toEqual(['account-1']);
    expect(requests).toHaveLength(1);
  } finally { await kit.dispose(); }
});


const SORT_PEER_WORKSPACE = '{6c170c17-2457-4e16-89f2-f0df14867983}';

function createLargeSortedWorkspace(summary: string, repositoryCount = 4, authored: readonly unknown[] = []) {
  const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const repositories = Array.from({ length: repositoryCount }, (_, index) => ({
    ...repositoriesPage.values[0]!,
    uuid: `{1a2b3c4d-5e6f-4071-8293-${String(index).padStart(12, '0')}}`,
  }));
  const { http, requests } = createHttpStub(url => {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname);
    if (path === '/2.0/user') return { body: currentUser };
    if (path === `/2.0/repositories/${WORKSPACE_UUID}`) return { body: { values: repositories } };
    if (path === `/2.0/repositories/${SORT_PEER_WORKSPACE}`) return { body: { values: [] } };
    if (path.startsWith(`/2.0/workspaces/${WORKSPACE_UUID}/pullrequests/`)) {
      const size = Number(parsed.searchParams.get('pagelen'));
      const page = Number(parsed.searchParams.get('page') ?? 1);
      return { body: { values: authored.slice((page - 1) * size, page * size), ...(page * size < authored.length ? { next: pageUrl(url, page + 1) } : {}) } };
    }
    if (path.startsWith(`/2.0/workspaces/${SORT_PEER_WORKSPACE}/pullrequests/`)) {
      const peer = pageOne.values[0]!;
      return { body: { values: [
        { ...peer, id: 1002, created_on: '2026-09-01T00:00:00Z', updated_on: '2026-09-01T00:00:00Z' },
        { ...peer, id: 1001, created_on: '2026-08-01T00:00:00Z', updated_on: '2026-08-01T00:00:00Z' },
      ] } };
    }
    const repoIndex = repositories.findIndex(repo => path.endsWith(`/${repo.uuid}/pullrequests`));
    if (repoIndex === -1) return undefined;
    const pageSize = Number(parsed.searchParams.get('pagelen'));
    const page = Number(parsed.searchParams.get('page') ?? 1);
    const offset = (page - 1) * pageSize;
    const seed = reviewPage.values[0]!;
    const values = Array.from({ length: Math.min(pageSize, 50 - offset) }, (_, index) => {
      const id = repoIndex * 50 + 50 - offset - index;
      const date = new Date(Date.UTC(2026, 7, 1, 0, id)).toISOString();
      return {
        ...seed, id, created_on: date, updated_on: date,
        title: `Change ${id}: ${'stabilize the publishing pipeline and update deployment checks. '.repeat(5)}`,
        summary: { raw: summary },
        destination: { ...seed.destination, repository: { ...seed.destination.repository, uuid: repositories[repoIndex]!.uuid } },
      };
    });
    return { body: { values, ...(offset + pageSize < 50 ? { next: pageUrl(url, page + 1) } : {}) } };
  });
  return { connectedAccounts, http, requests };
}

describe('Bitbucket source-global field ordering', () => {
  it('resumes an empty sorted page and falls back before losing the later continuation', async () => {
    const { connectedAccounts, http, requests } = createLargeSortedWorkspace('Improve the deployment checks. '.repeat(42));
    const runtime = createRuntime(connectedAccounts, http);
    const input = {
      v: 1 as const, instance: configuredInstance(), sort: { field: 'updated', direction: 'desc' } as const,
    };
    let result = await scanBitbucketSource(runtime, { ...input, page: { kind: 'initial', limit: MAX_TRIAGE_LIST_WINDOW_ROWS_V1 } });
    expect(result).toMatchObject({ kind: 'page', observations: [] });
    if (result.kind !== 'page') throw new Error('First sorted continuation did not fit');
    const ordinaryIds: string[] = [];
    for (let step = 0; result.kind === 'page' && step < 8; step += 1) {
      result = TriageScanResultV1Schema.parse(await scanBitbucketSource(runtime, {
        ...input, page: { kind: 'continuation', continuation: result.continuation },
      }));
      if (result.kind === 'failed') throw new Error(result.failure.code);
      if (result.observations.length > 0) {
        expect(result.evidence).toMatchObject({ kind: 'partial', failure: { code: TRIAGE_SOURCE_SORT_UNSUPPORTED_CODE_V1 } });
      }
      ordinaryIds.push(...result.observations.map(row => row.localRef.entryId));
    }
    expect(result.kind).toBe('complete');
    expect(ordinaryIds).toHaveLength(200);
    expect(ordinaryIds).toEqual(Array.from({ length: 4 }, (_, repo) =>
      Array.from({ length: 50 }, (_, row) => String(repo * 50 + 50 - row))).flat());
    expect(requests.filter(({ url }) => url.includes('/pullrequests') && !new URL(url).searchParams.has('sort')))
      .toHaveLength(5);
  });

  // `afterRows`: short descriptions fit and are shown, then a page of long ones no longer fits the position.
  it.each([
    { field: 'updated', peer: false, afterRows: false },
    { field: 'created', peer: true, afterRows: false },
    { field: 'updated', peer: true, afterRows: false },
    { field: 'updated', peer: true, afterRows: true },
  ] as const)('keeps Load More after sorted cursor overflow ($field, peer=$peer, afterRows=$afterRows)', async ({ field, peer, afterRows }) => {
    const repositoryCount = afterRows ? 2 : peer ? 8 : 4;
    const authoredRow = (id: number, date: number, raw: string) => ({
      ...pageOne.values[0]!, id, created_on: new Date(date).toISOString(), updated_on: new Date(date).toISOString(), summary: { raw },
    });
    const authored = afterRows ? [
      ...Array.from({ length: 28 }, (_, index) => authoredRow(400 - index, Date.UTC(2026, 8, 20, 0, 50 - index), '')),
      ...Array.from({ length: 50 }, (_, index) => authoredRow(350 - index, Date.UTC(2026, 6, 1, 0, 50 - index), 'Improve the deployment checks. '.repeat(100))),
    ] : [];
    const { connectedAccounts, http, requests } = createLargeSortedWorkspace('', repositoryCount, authored);
    const fixture = createNoPersistenceTriageFixture({ seedSourceInstances: false, externalOnly: true });
    Object.assign(fixture.admitted, {
      contributor: { ...fixture.admitted.contributor, pluginId: SOURCE_CONTRIBUTION.pluginId, contributionId: SOURCE_CONTRIBUTION.localId },
      descriptor: BITBUCKET_TRIAGE_DESCRIPTOR,
    });
    const first = configuredInstance();
    const second = configuredInstance({ workspaceUuid: SORT_PEER_WORKSPACE });
    const sources = peer ? [first, { ...second, instance: { ...second.instance, sourceInstanceId: SORT_PEER_WORKSPACE.slice(1, -1) } }] : [first];
    for (const [index, configured] of sources.entries()) {
      fixture.control.sourceInstances.seed(toCorpusStoredValue({
        instanceTag: `${index === 0 ? 'a' : 'b'}${'0'.repeat(42)}`,
        sourceQualifiedId: `${SOURCE_CONTRIBUTION.pluginId}/${SOURCE_CONTRIBUTION.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: index + 1, configured,
      }));
    }
    const kit = await createPluginTestkit({ manifest: BITBUCKET_PLUGIN.manifest,
      module: { activate: BITBUCKET_PLUGIN.activate, activateAccount }, services: { connectedAccounts, http } });
    fixture.setScan(async (_operation, input: TriageScanInputV1) =>
      TriageScanResultV1Schema.parse(await kit.invokeAction(BITBUCKET_TRIAGE_ACTION_IDS.scan, input)));
    const store = createTriageListWindowStore({
      readEntries: fixture.readEntries, nowMs: () => Date.UTC(2026, 9, 1),
      lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, sort: { field, direction: 'desc' } },
    });
    try {
      await store.refresh('view');
      expect(store.getSnapshot()).toMatchObject({ window: { rows: [] }, loadMore: { kind: 'available' } });
      let shownInDateOrder = 0;
      for (let index = 0; index < 32 && store.getSnapshot().loadMore?.kind === 'available'; index += 1) {
        await store.loadMore();
        const window = store.getSnapshot().window;
        if (window?.lanes.every(lane => !isTriageSourceSortFallbackV1(lane.health))) shownInDateOrder = window.rows.length;
      }
      expect(shownInDateOrder > 0).toBe(afterRows);
      const rows = store.getSnapshot().window?.rows.map(row => row.entryRef.entryId);
      const ordinary = [
        ...authored.map(row => String(row.id)),
        ...Array.from({ length: repositoryCount }, (_, repo) =>
          Array.from({ length: 50 }, (_, row) => String(repo * 50 + 50 - row))).flat(),
      ];
      if (afterRows) {
        // Everything arrives once, also from the other source.
        expect([...rows ?? []].sort()).toEqual(['1002', '1001', ...ordinary].sort());
      } else expect(rows).toHaveLength(ordinary.length + (peer ? 2 : 0));
      if (!afterRows) expect(rows).toEqual(peer ? ['1002', '1001', ...ordinary] : ordinary);
      expect(store.getSnapshot().window?.lanes.find(lane => lane.sourceInstanceId === first.instance.sourceInstanceId)?.health)
        .toMatchObject({ kind: 'partial', failure: { code: TRIAGE_SOURCE_SORT_UNSUPPORTED_CODE_V1 } });
      expect(requests.filter(({ url }) => decodeURIComponent(url).includes(SORT_PEER_WORKSPACE) && url.includes('/pullrequests'))
        .every(({ url }) => new URL(url).searchParams.get('sort') === (field === 'created' ? '-created_on' : '-updated_on'))).toBe(true);
    } finally {
      store.dispose();
      await kit.dispose();
    }
  });
  it.each(['finished', 'unresolved'] as const)('uses the %s empty workspace evidence in a mixed date-sorted scan', async (state) => {
    const populatedWorkspace = '{6c170c17-2457-4e16-89f2-f0df14867983}';
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const first = pageOne.values[0]!;
    const second = { ...first, id: 43, created_on: '2026-08-13T10:00:00Z' };
    const { http, requests } = createHttpStub((url) => {
      const path = decodeURIComponent(new URL(url).pathname);
      if (path === '/2.0/user') return { body: currentUser };
      if (path.startsWith('/2.0/repositories/')) return { body: { values: [] } };
      if (path.startsWith(`/2.0/workspaces/${populatedWorkspace}/pullrequests/`)) {
        return { body: { values: [first, second] } };
      }
      if (path.startsWith(`/2.0/workspaces/${WORKSPACE_UUID}/pullrequests/`)) {
        return { body: { values: [], ...(state === 'unresolved' ? { next: 'https://api.bitbucket.org/2.0/user' } : {}) } };
      }
      return undefined;
    });
    const runtime = createRuntime(connectedAccounts, http);
    const sort = { field: 'created', direction: 'asc' } as const;
    const pass = await runTriageScanPass({
      lanes: [WORKSPACE_UUID, populatedWorkspace].map((workspaceUuid) => {
        const configured = configuredInstance({ workspaceUuid });
        const sourceInstanceId = workspaceUuid.slice(1, -1);
        return {
          sourceInstanceId,
          source: configured.instance.source,
          declaredKindIds: [BITBUCKET_PULL_REQUEST_KIND_ID],
          configured: { ...configured, instance: { ...configured.instance, sourceInstanceId } },
          sort,
          scan: (input) => scanBitbucketSource(runtime, input),
        };
      }),
      pageLimit: 10,
      observationBudget: 10,
      nowMs: () => Date.UTC(2026, 7, 20),
    });

    expect(pass.observations.map((observation) => observation.entryRef.entryId))
      .toEqual(state === 'finished' ? ['42', '43'] : []);
    expect(pass.lanes[0]).toMatchObject(state === 'finished'
      ? { exhausted: true, health: { kind: 'walkFinished' } }
      : { exhausted: false, health: { kind: 'partial', reason: 'lane-unresolved' } });
    expect(pass.stopped).toEqual([]);
    expect(requests.map(({ url }) => decodeURIComponent(new URL(url).pathname)).sort()).toEqual([
      '/2.0/user',
      '/2.0/user',
      ...[WORKSPACE_UUID, populatedWorkspace].flatMap((workspaceUuid) => [
        `/2.0/repositories/${workspaceUuid}`,
        `/2.0/workspaces/${workspaceUuid}/pullrequests/${VIEWER_UUID}`,
      ]),
    ].sort());
  });

  it('uses the ordinary walk when a large workspace cannot return a sorted first page or its continuation', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const row = (id: number) => ({
      ...pageOne.values[0], id, created_on: new Date(Date.UTC(2026, 7, id)).toISOString(),
    });
    const repositories = Array.from({ length: 800 }, (_, index) => ({
      ...repositoriesPage.values[0], uuid: `{1a2b3c4d-5e6f-4071-8293-${String(index).padStart(12, '0')}}`,
    }));
    const { http, requests } = createHttpStub((url) => {
      const query = new URL(url).searchParams;
      const page = Number(query.get('page') ?? 1);
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/repositories/') && !url.includes('/pullrequests')) {
        const offset = (page - 1) * 100;
        return { body: { values: repositories.slice(offset, offset + 100),
          ...(offset + 100 < repositories.length ? { next: pageUrl(url, page + 1) } : {}) } };
      }
      if (url.includes('/repositories/') && url.includes('/pullrequests')) {
        const late = decodeURIComponent(new URL(url).pathname).includes(repositories.at(-1)!.uuid);
        return { body: { values: late ? reviewPage.values : [] } };
      }
      if (url.includes('/pullrequests/')) {
        if (query.has('sort')) return { body: { values: Array.from({ length: 10 }, (_, index) => row(index + 1)) } };
        return page === 1
          ? { body: { values: Array.from({ length: 10 }, (_, index) => row(10 - index)), next: pageUrl(url, 2) } }
          : { body: { values: [row(11), row(12)] } };
      }
      return undefined;
    });
    const runtime = createRuntime(connectedAccounts, http);
    const input = { v: 1 as const, instance: configuredInstance(), sort: { field: 'created', direction: 'asc' } as const };
    const first = TriageScanResultV1Schema.parse(await scanBitbucketSource(runtime, {
      ...input, page: { kind: 'initial', limit: 10 },
    }));
    expect(first).toMatchObject({ kind: 'page', evidence: { kind: 'partial',
      failure: { class: 'unsupportedContract', code: 'sort-field-unsupported' } } });
    if (first.kind !== 'page') throw new Error('ordinary first page did not return a continuation');
    expect(first.observations.map((observation) => observation.localRef.entryId)).toEqual(
      Array.from({ length: 10 }, (_, index) => String(10 - index)),
    );
    const sortedRequests = requests.filter((request) => new URL(request.url).searchParams.has('sort')).length;
    expect(sortedRequests).toBeGreaterThan(0);
    const second = TriageScanResultV1Schema.parse(await scanBitbucketSource(runtime, {
      ...input, page: { kind: 'continuation', continuation: first.continuation },
    }));
    expect(second).toMatchObject({ evidence: { kind: 'partial',
      failure: { class: 'unsupportedContract', code: 'sort-field-unsupported' } } });
    if (second.kind !== 'page') throw new Error('ordinary continuation did not reach the repository walk');
    expect(second.observations.map((observation) => observation.localRef.entryId)).toEqual(['11', '12']);
    const last = TriageScanResultV1Schema.parse(await scanBitbucketSource(runtime, {
      ...input, page: { kind: 'continuation', continuation: second.continuation },
    }));
    if (last.kind === 'failed') throw new Error('ordinary repository continuation was refused');
    expect(last.observations.map((observation) => observation.localRef.entryId)).toContain('5421');
    expect(requests.filter((request) => new URL(request.url).searchParams.has('sort'))).toHaveLength(sortedRequests);
  });

  it.each([['updated', 'desc'], ['updated', 'asc'], ['created', 'desc'], ['created', 'asc']] as const)('merges native %s %s lane heads and retains the rest across source pages', async (field, direction) => {
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const row = (id: number, day: number) => ({ ...pageOne.values[0], id, created_on: new Date(Date.UTC(2026, 7, day)).toISOString(), updated_on: new Date(Date.UTC(2026, 7, day)).toISOString() });
    const authored = Array.from({ length: 10 }, (_, i) => row(i + 1, 20 - i * 2));
    const reviewed = Array.from({ length: 10 }, (_, i) => row(i + 11, 21 - i * 2));
    if (direction === 'asc') { authored.reverse(); reviewed.reverse(); }
    const { http, requests } = createHttpStub((url) => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/repositories/') && !url.includes('/pullrequests')) return { body: { values: [repositoriesPage.values[0]] } };
      if (url.includes('/repositories/') && url.includes('/pullrequests')) return { body: { values: reviewed } };
      if (url.includes('/pullrequests/')) {
        if (new URL(url).searchParams.get('page') === '2') return { body: { values: [row(21, direction === 'desc' ? 1 : 22)] } };
        const next = new URL(url);
        next.searchParams.set('page', '2');
        return { body: { values: authored, next: next.toString() } };
      }
      return undefined;
    });
    const instance = configuredInstance();
    const sort = { field, direction };
    const preparation = await scanBitbucketSource(createRuntime(connectedAccounts, http), { v: 1, instance, sort, page: { kind: 'initial', limit: 10 } });
    expect(preparation.kind).toBe('page');
    if (preparation.kind !== 'page') return;
    expect(preparation.observations).toEqual([]);
    expect(requests.filter((request) => request.url.includes('/pullrequests'))).toHaveLength(1);
    const first = await scanBitbucketSource(createRuntime(connectedAccounts, http), { v: 1, instance, sort, page: { kind: 'continuation', continuation: preparation.continuation } });
    expect(first.kind).toBe('page');
    if (first.kind !== 'page') return;
    expect(first.observations.map((entry) => entry.localRef.entryId)).toEqual(direction === 'desc' ? ['11','1','12','2','13','3','14','4','15','5'] : ['10','20','9','19','8','18','7','17','6','16']);
    const second = await scanBitbucketSource(createRuntime(connectedAccounts, http), { v: 1, instance, sort, page: { kind: 'continuation', continuation: first.continuation } });
    expect(second.kind).toBe('page');
    if (second.kind === 'failed') return;
    expect(second.observations.map((entry) => entry.localRef.entryId)).toEqual(direction === 'desc' ? ['16','6','17','7','18','8','19','9','20','10'] : ['5','15','4','14','3','13','2','12','1','11']);
    expect(requests.filter((request) => request.url.includes('/pullrequests'))).toHaveLength(direction === 'desc' ? 2 : 3);
    if (second.kind !== 'page') return;
    const third = await scanBitbucketSource(createRuntime(connectedAccounts, http), { v: 1, instance, sort, page: { kind: 'continuation', continuation: second.continuation } });
    expect(third.kind).toBe('complete');
    if (third.kind === 'failed') return;
    expect(third.observations.map((entry) => entry.localRef.entryId)).toEqual(['21']);
    const nativeQueries = requests.filter((request) => request.url.includes('/pullrequests'));
    expect(nativeQueries).toHaveLength(3);
    for (const request of nativeQueries) expect(new URL(request.url).searchParams.get('sort')).toBe((direction === 'desc' ? '-' : '') + (field === 'created' ? 'created_on' : 'updated_on'));
    for (const request of nativeQueries) expect(new URL(request.url).searchParams.get('pagelen')).toBe('10');
    expect(TriageScanResultV1Schema.safeParse(third).success).toBe(true);
  });
});

it.each([['malformed', 10, 10], ['advancing empty', 100, 0]] as const)('source-global field budget charges %s native positions before following another page', async (_shape, limit, rawCount) => {
  const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const { http, requests } = createHttpStub((url) => {
    if (url.includes('/2.0/user')) return { body: currentUser };
    if (url.includes('/repositories/') && !url.includes('/pullrequests')) return { body: { values: [] } };
    if (url.includes('/pullrequests/')) {
      const next = new URL(url);
      next.searchParams.set('page', '2');
      return { body: { values: Array.from({ length: rawCount }, () => ({ id: 'unreadable' })), next: next.toString() } };
    }
    return undefined;
  });
  const result = await scanBitbucketSource(createRuntime(connectedAccounts, http), { v: 1, instance: configuredInstance(), sort: { field: 'updated', direction: 'desc' }, page: { kind: 'initial', limit } });
  expect(result).toMatchObject({ kind: 'page', observations: [], evidence: { kind: 'partial' } });
  expect(requests.filter((request) => request.url.includes('/pullrequests'))).toHaveLength(1);
});

describe('Bitbucket concurrency cost contracts (P7 + P8)', () => {
  it('runs viewer, pull request, and builds reads concurrently in get while preserving viewer error precedence', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    let inFlight = 0;
    let maxInFlight = 0;
    const base = createHttpStub(routeBitbucket({
      '/statuses': { body: { values: [{ state: 'SUCCESSFUL', key: 'ci', name: 'CI' }] } },
    }));
    const http = {
      async request(input: Parameters<HttpService['request']>[0]) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return base.http.request(input);
      },
    } as unknown as HttpService;

    const localRef = {
      kindId: 'pull-request',
      collisionScope: `bitbucket:${REPOSITORY_UUID}`,
      entryId: '42',
    } as const;
    const result = await getBitbucketSourceEntry(createRuntime(connectedAccounts, http), {
      v: 1,
      instance: configuredInstance(),
      localRef,
      lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
    });
    expect(result.kind).toBe('present');
    expect(maxInFlight).toBe(3);

    // Viewer failure takes precedence over pull request failure when both fail concurrently.
    const failedStub = createHttpStub(routeBitbucket({
      '/2.0/user': { status: 401, body: { error: { message: 'Unauthorized' } } },
      '/pullrequests/42': { status: 404, body: errorNotFound },
    }));
    const failed = await getBitbucketSourceEntry(createRuntime(connectedAccounts, failedStub.http), {
      v: 1,
      instance: configuredInstance(),
      localRef,
      lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
    });
    expect(failed).toMatchObject({ kind: 'unresolved', failure: { class: 'authentication' } });
  });

  it('batches eligible empty lanes concurrently in sorted scan while preserving deterministic lane order', async () => {
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    let inFlight = 0;
    let maxInFlight = 0;
    const row = (id: number, day: number) => ({
      ...pageOne.values[0],
      id,
      created_on: new Date(Date.UTC(2026, 7, day)).toISOString(),
      updated_on: new Date(Date.UTC(2026, 7, day)).toISOString(),
    });
    const base = createHttpStub((url) => {
      if (url.includes('/2.0/user')) return { body: currentUser };
      if (url.includes('/repositories/') && !url.includes('/pullrequests')) {
        return { body: { values: [repositoriesPage.values[0]] } };
      }
      if (url.includes('/repositories/') && url.includes('/pullrequests')) {
        return { body: { values: [row(11, 21)] } };
      }
      if (url.includes('/pullrequests/')) {
        return { body: { values: [row(1, 20)] } };
      }
      return undefined;
    });
    const http = {
      async request(input: Parameters<HttpService['request']>[0]) {
        const isLaneFetch = input.url.includes('/pullrequests');
        if (isLaneFetch) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 10));
          inFlight -= 1;
        }
        return base.http.request(input);
      },
    } as unknown as HttpService;

    const result = await scanBitbucketSource(createRuntime(connectedAccounts, http), {
      v: 1,
      instance: configuredInstance(),
      sort: { field: 'updated', direction: 'desc' },
      page: { kind: 'initial', limit: 100 },
    });
    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') return;
    expect(maxInFlight).toBe(2);
    expect(result.observations.map((entry) => entry.localRef.entryId)).toEqual(['11', '1']);
  });
});
