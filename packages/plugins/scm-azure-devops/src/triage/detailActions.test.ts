import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
  isExternalActionResultWithinResponseEnvelopeLimitV1,
} from '@happier-dev/plugin-sdk/actions';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it } from 'vitest';

import { encodeAzureSourceConfiguration } from './configuration.js';
import {
  AZURE_DEVOPS_CONNECTED_ACCOUNT_ID,
  AZURE_DEVOPS_TRIAGE_PURPOSE,
} from './descriptor.js';
import {
  AzureCommitsResultV1Schema,
  AzureIterationChangesResultV1Schema,
  AzureIterationsResultV1Schema,
  AzurePoliciesResultV1Schema,
  AzureThreadsResultV1Schema,
} from './detail/contracts.js';
import { AZURE_BUILD_VALIDATION_POLICY_TYPE_ID_V1 } from './detail/projection.js';
import { buildAzureCollisionScope } from './identity.js';
import {
  listAzureDevOpsCommits,
  listAzureDevOpsIterationChanges,
  readAzureDevOpsIterations,
  readAzureDevOpsPolicies,
  readAzureDevOpsThreads,
} from './detailActions.js';
import { normalizeAzureDevOpsBaseUrl } from './origin.js';

const BASE_URL = 'https://dev.azure.com/acme';
const PROJECT_ID = '5feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d';
const REPOSITORY_ID = 'f4b7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
const PULL_REQUEST_ID = 17;

function accountRef(accountId: string): QualifiedConnectedAccountRef {
  return {
    service: {
      pluginId: 'happier.scm.forge.azure-devops',
      localId: AZURE_DEVOPS_CONNECTED_ACCOUNT_ID,
    },
    accountId,
  };
}

function configuredOrigin() {
  const result = normalizeAzureDevOpsBaseUrl(BASE_URL);
  if (!result.ok) throw new Error('fixture base is not normalizable');
  return result.origin;
}

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
  return {
    v: 1,
    instance: {
      source: { pluginId: 'happier.scm.forge.azure-devops', localId: 'azure-devops-forge' },
      sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
    },
    binding: { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, account: accountRef('account-1') },
    localInstanceKey: BASE_URL,
    configuration: encodeAzureSourceConfiguration(configuredOrigin()),
  };
}

/** The collision scope this source itself mints for the fixture repository. */
function collisionScope(): string {
  const scope = buildAzureCollisionScope({
    origin: configuredOrigin(),
    repositoryId: REPOSITORY_ID,
  });
  if (scope === null) throw new Error('the fixture repository must have a scope');
  return scope;
}

function localRef() {
  return {
    kindId: 'pull-request',
    collisionScope: collisionScope(),
    entryId: String(PULL_REQUEST_ID),
  };
}

function planeInput(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    v: 1,
    instance: configuredInstance(),
    localRef: localRef(),
    routingToken: 'acme/Payments/checkout',
    ...overrides,
  };
}

type Route = Readonly<{
  status?: number;
  headers?: Readonly<Record<string, string>>;
  body: unknown;
}>;

/**
 * The host HTTP service and the generic Connected Accounts service are the two
 * genuine system boundaries these tests cross. Everything below them — route
 * construction, api-version pinning, admission, projection and the published
 * result schema — runs for real.
 */
function harness(respond: (url: string) => Route | undefined) {
  const urls: string[] = [];
  const services = {
    connectedAccounts: {
      // Every authorized read re-confirms its exact configured base against the account's
      // own published bases, so the fixture account publishes the one these tests route by.
      async listAccounts() {
        return {
          status: 'complete' as const,
          accounts: [{
            account: accountRef('account-1'),
            displayName: 'Acme',
            state: 'connected' as const,
            connectedAccountOrigins: ['https://dev.azure.com'],
            connectedAccountBases: [BASE_URL],
          }],
        };
      },
      async getBinding(purpose: string) {
        return {
          purpose,
          service: accountRef('account-1').service,
          account: accountRef('account-1'),
          target: { kind: 'account' as const, displayName: 'Acme' },
        };
      },
      async materializeListedAccount() {
        return { kind: 'httpHeaders' as const, headers: { authorization: 'Basic <pat>' } };
      },
    },
    http: {
      async request(request: Readonly<{ url: string }>) {
        urls.push(request.url);
        const route = respond(request.url) ?? (
          request.url.includes('/Payments/_apis/git/repositories/checkout/pullrequests/17?')
            ? {
              body: {
                pullRequestId: PULL_REQUEST_ID,
                repository: {
                  id: REPOSITORY_ID,
                  name: 'checkout',
                  project: { id: PROJECT_ID, name: 'Payments' },
                  webUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
                },
                title: 'Tighten the completion gate',
                status: 'active',
                isDraft: false,
                createdBy: { id: 'viewer-1', displayName: 'Alex' },
                creationDate: '2026-08-01T00:00:00Z',
                sourceRefName: 'refs/heads/feature',
                targetRefName: 'refs/heads/main',
                mergeStatus: 'succeeded',
                supportsIterations: true,
                lastMergeSourceCommit: { commitId: 'a'.repeat(40) },
                reviewers: [],
              },
            }
            : undefined
        );
        if (route === undefined) throw new Error(`unexpected request: ${request.url}`);
        return {
          status: route.status ?? 200,
          finalUrl: request.url,
          headers: { 'content-type': 'application/json', ...route.headers },
          body: new TextEncoder().encode(
            typeof route.body === 'string' ? route.body : JSON.stringify(route.body),
          ),
        };
      },
    },
  };
  const context = {
    plugin: { id: 'happier.scm.forge.azure-devops', version: '0.0.0' },
    contribution: { id: 'azure-devops-forge', qualifiedId: 'x/contributions/azure-devops-forge' },
    surface: 'background',
    caller: { kind: 'plugin', pluginId: 'happier.triage' },
    signal: new AbortController().signal,
    services: services as unknown as PluginInvocationContext['services'],
  } as unknown as PluginInvocationContext;
  return { context, urls };
}

function collection(values: readonly unknown[]): Route {
  return { body: { count: values.length, value: values } };
}

/* ---------------------------------------------------------------- iterations */

describe('Azure iterations read', () => {
  it('names the highest real iteration and never publishes the comparison baseline', async () => {
    const seam = harness((url) => (
      url.includes('/iterations?') || url.endsWith('/iterations')
        ? collection([
          { id: 1, description: 'first push', createdDate: '2026-08-01T00:00:00Z' },
          { id: 2, description: 'second push', createdDate: '2026-08-02T00:00:00Z' },
          // Azure never returns this, and a projection that accepted it would
          // let a caller path-address a resource that does not exist.
          { id: 0, description: 'baseline' },
        ])
        : undefined
    ));

    const settled = AzureIterationsResultV1Schema.parse(
      await readAzureDevOpsIterations(planeInput(), seam.context),
    );
    if (settled.kind !== 'iterations') throw new Error('the iteration read must settle');
    expect(settled.rows.map((row) => row.id)).toEqual([1, 2]);
    expect(settled.currentIterationId).toBe(2);
    // The `0` row is counted as omitted, not silently discarded.
    expect(settled.omittedRowCount).toBe(1);
    expect(seam.urls.filter(url => new URL(url).pathname.endsWith('/iterations'))).toHaveLength(1);
  });

  it('publishes no current iteration when Azure returned none', async () => {
    const seam = harness((url) => (
      url.includes('/iterations') ? collection([]) : undefined
    ));
    const settled = AzureIterationsResultV1Schema.parse(
      await readAzureDevOpsIterations(planeInput(), seam.context),
    );
    if (settled.kind !== 'iterations') throw new Error('the iteration read must settle');
    // Absent, not `0`: a pull request with no iterations has none to compare.
    expect(settled).not.toHaveProperty('currentIterationId');
  });

  it('keeps the real current iteration after more than one hundred source pushes', async () => {
    const iterations = Array.from({ length: 101 }, (_, index) => ({
      id: index + 1,
      description: `push-${String(index + 1)}`,
    }));
    const seam = harness((url) => (
      url.includes('/iterations') ? collection(iterations) : undefined
    ));

    const settled = AzureIterationsResultV1Schema.parse(
      await readAzureDevOpsIterations(planeInput(), seam.context),
    );

    if (settled.kind !== 'iterations') throw new Error('the iteration read must settle');
    expect(settled.rows).toHaveLength(101);
    expect(settled.currentIterationId).toBe(101);
    expect(settled.omittedRowCount).toBe(0);
    expect(settled.projectionTruncated).toBe(false);
  });

  it('pins its api-version rather than letting the server choose a contract', async () => {
    const seam = harness((url) => (url.includes('/iterations') ? collection([]) : undefined));
    await readAzureDevOpsIterations(planeInput(), seam.context);
    expect(seam.urls.at(-1)).toContain('api-version=7.1');
  });

  it.each([
    ['absent', undefined, 'azure-devops/iteration-support-unknown'],
    ['explicitly unsupported', false, 'azure-devops/iterations-unsupported'],
  ] as const)('refuses %s iteration support and discards any overlapped iteration response', async (
    _label,
    supportsIterations,
    expectedCode,
  ) => {
    const seam = harness((url) => (
      url.includes('/pullrequests/17?')
        ? {
          body: {
            pullRequestId: PULL_REQUEST_ID,
            repository: {
              id: REPOSITORY_ID,
              name: 'checkout',
              project: { id: PROJECT_ID, name: 'Payments' },
            },
            title: 'Tighten the completion gate',
            status: 'active',
            ...(supportsIterations === undefined ? {} : { supportsIterations }),
            isDraft: false,
            createdBy: { id: 'viewer-1', displayName: 'Alex' },
            creationDate: '2026-08-01T00:00:00Z',
            sourceRefName: 'refs/heads/feature',
            targetRefName: 'refs/heads/main',
            lastMergeSourceCommit: { commitId: 'a'.repeat(40) },
            reviewers: [],
          },
        }
        : url.includes('/iterations')
          ? collection([{ id: 1, description: 'should be discarded' }])
          : undefined
    ));

    const settled = AzureIterationsResultV1Schema.parse(
      await readAzureDevOpsIterations(planeInput(), seam.context),
    );

    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('expected unavailable');
    expect(settled.failure.code).toBe(expectedCode);
  });

  it('refuses an unusable routing token before authorizing or contacting Azure', async () => {
    const seam = harness(() => undefined);
    const settled = AzureIterationsResultV1Schema.parse(
      await readAzureDevOpsIterations(
        planeInput({ routingToken: `${REPOSITORY_ID}/${String(PULL_REQUEST_ID)}` }),
        seam.context,
      ),
    );

    expect(settled.kind).toBe('unavailable');
    expect(seam.urls).toHaveLength(0);
  });
});

/* --------------------------------------------------------- iteration changes */

describe('Azure iteration changes plane', () => {
  const CHANGE = Object.freeze({
    changeType: 'edit',
    item: { path: '/src/a.ts', objectId: 'a'.repeat(40), isFolder: false },
  });

  it('follows Azure iteration changes only through response-issued nextSkip and nextTop', async () => {
    const seam = harness((url) => (
      url.includes('/iterations/2/changes')
        ? { body: { changeEntries: [CHANGE], nextSkip: 100, nextTop: 100 } }
        : undefined
    ));

    const settled = AzureIterationChangesResultV1Schema.parse(
      await listAzureDevOpsIterationChanges(planeInput({ iterationId: 2 }), seam.context),
    );
    if (settled.kind !== 'iterationChanges') throw new Error('the changes page must settle');
    // The next window is exactly what Azure issued. Nothing here adds to the
    // offset it was given.
    expect(settled.nextSkip).toBe(100);
    expect(settled.nextTop).toBe(100);
    expect(seam.urls.at(-1)).toContain('$skip=0');
    expect(seam.urls.at(-1)).toContain('$compareTo=0');
  });

  it('ends the walk when Azure issues two zeroes rather than inventing the next offset', async () => {
    const seam = harness((url) => (
      url.includes('/iterations/2/changes')
        ? { body: { changeEntries: [CHANGE], nextSkip: 0, nextTop: 0 } }
        : undefined
    ));
    const settled = AzureIterationChangesResultV1Schema.parse(
      await listAzureDevOpsIterationChanges(planeInput({ iterationId: 2 }), seam.context),
    );
    if (settled.kind !== 'iterationChanges') throw new Error('the changes page must settle');
    expect(settled).not.toHaveProperty('nextSkip');
    expect(settled).not.toHaveProperty('nextTop');
  });

  it('refuses a caller-supplied half-position before contacting Azure DevOps', async () => {
    const seam = harness(() => undefined);
    const settled = AzureIterationChangesResultV1Schema.parse(
      await listAzureDevOpsIterationChanges(
        planeInput({ iterationId: 2, skip: 100 }),
        seam.context,
      ),
    );
    expect(settled.kind).toBe('unavailable');
    expect(seam.urls).toHaveLength(0);
  });

  it('refuses a provider-issued half-position rather than manufacturing its missing member', async () => {
    const seam = harness((url) => (
      url.includes('/iterations/2/changes')
        ? { body: { changeEntries: [CHANGE], nextSkip: 100 } }
        : undefined
    ));
    const settled = AzureIterationChangesResultV1Schema.parse(
      await listAzureDevOpsIterationChanges(planeInput({ iterationId: 2 }), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    expect(settled).not.toHaveProperty('nextSkip');
    expect(settled).not.toHaveProperty('nextTop');
  });

  it('answers a Review comparison with every changed file between the exact commits', async () => {
    const pinned = { baseOid: 'c'.repeat(40), headOid: 'a'.repeat(40) };
    const seam = harness((url) => {
      if (new URL(url).pathname.endsWith('/iterations')) return collection([
        { id: 1, sourceRefCommit: { commitId: 'd'.repeat(40) }, commonRefCommit: { commitId: 'e'.repeat(40) } },
        { id: 2, sourceRefCommit: { commitId: pinned.headOid }, commonRefCommit: { commitId: 'b'.repeat(40) } },
      ]);
      if (!url.includes('/iterations/2/changes')) return undefined;
      return url.includes('$skip=0')
        ? { body: { changeEntries: [
          { changeType: 'edit', item: { path: '/src/a.ts' } }, { changeType: 'add', item: { path: '/src', isFolder: true } },
        ], nextSkip: 100, nextTop: 100 } }
        : { body: { changeEntries: [{ changeType: 'add', item: { path: '/src/b.ts' } }], nextSkip: 0, nextTop: 0 } };
    });
    const read = async (comparison: unknown) => AzureIterationChangesResultV1Schema.parse(
      await listAzureDevOpsIterationChanges(planeInput({ comparison }), seam.context),
    );
    const locator = { providerId: 'azure-devops', repository: 'acme/Payments/checkout', number: PULL_REQUEST_ID };
    expect(await read(pinned)).toMatchObject({
      kind: 'changedFiles', rows: [{ path: 'src/a.ts', status: 'modified' }, { path: 'src/b.ts', status: 'added' }],
      comparison: { locator, ...pinned, url: `https://dev.azure.com/acme/Payments/_git/checkout/pullrequest/${PULL_REQUEST_ID}`,
        beforeOid: 'b'.repeat(40), totalFileCount: 2, enumeratedFileCount: 2,
        freshness: 'current', inventory: 'complete', content: 'incomplete' },
    });
    expect(await read('head')).toEqual({ kind: 'pullRequestHead', locator, headOid: 'a'.repeat(40) });
    expect(await read({ ...pinned, headOid: 'f'.repeat(40) })).toMatchObject({ kind: 'unavailable' });
  });

  it('uses the recorded target for two iterations with the same source commit', async () => {
    const headOid = 'a'.repeat(40);
    const earlierBase = 'b'.repeat(40);
    const retargetedBase = 'c'.repeat(40);
    const earlierCommon = 'd'.repeat(40);
    const retargetedCommon = 'e'.repeat(40);
    const seam = harness((url) => {
      if (new URL(url).pathname.endsWith('/iterations')) return collection([
        { id: 1, sourceRefCommit: { commitId: headOid }, targetRefCommit: { commitId: earlierBase }, commonRefCommit: { commitId: earlierCommon } },
        { id: 2, sourceRefCommit: { commitId: headOid }, targetRefCommit: { commitId: retargetedBase }, commonRefCommit: { commitId: retargetedCommon }, reason: 'retarget' },
      ]);
      if (url.includes('/iterations/1/changes')) {
        return { body: { changeEntries: [{ changeType: 'edit', item: { path: '/src/before.ts' } }] } };
      }
      if (url.includes('/iterations/2/changes')) {
        return { body: { changeEntries: [{ changeType: 'edit', item: { path: '/src/after.ts' } }] } };
      }
      return undefined;
    });
    const read = async (baseOid: string) => AzureIterationChangesResultV1Schema.parse(
      await listAzureDevOpsIterationChanges(planeInput({ comparison: { baseOid, headOid } }), seam.context),
    );

    expect(await read(earlierBase)).toMatchObject({
      kind: 'changedFiles', rows: [{ path: 'src/before.ts' }],
      comparison: { baseOid: earlierBase, headOid, beforeOid: earlierCommon },
    });
    expect(await read(retargetedBase)).toMatchObject({
      kind: 'changedFiles', rows: [{ path: 'src/after.ts' }],
      comparison: { baseOid: retargetedBase, headOid, beforeOid: retargetedCommon },
    });
    const advancedBase = 'f'.repeat(40);
    expect(await read(advancedBase)).toMatchObject({
      kind: 'changedFiles', rows: [{ path: 'src/after.ts' }],
      comparison: { baseOid: advancedBase, headOid, beforeOid: retargetedCommon },
    });
  });

  it('uses compareTo=0 while never path-addressing iteration 0', async () => {
    const seam = harness(() => undefined);
    // A `0` iteration id is refused by the published input shape, before a URL
    // could name it as a resource.
    const settled = AzureIterationChangesResultV1Schema.parse(
      await listAzureDevOpsIterationChanges(planeInput({ iterationId: 0 }), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    expect(seam.urls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ policies */

describe('Azure policies plane', () => {
  const PULL_REQUEST = Object.freeze({
    pullRequestId: PULL_REQUEST_ID,
    repository: {
      id: REPOSITORY_ID,
      name: 'checkout',
      project: { id: PROJECT_ID, name: 'Payments' },
    },
  });

  function respondWith(evaluations: Route): (url: string) => Route | undefined {
    return (url) => {
      if (url.includes('/policy/evaluations')) return evaluations;
      if (url.includes('/statuses')) {
        return collection([
          { id: 4, state: 'succeeded', description: 'Ran the gate', context: { genre: 'ci', name: 'gate' } },
        ]);
      }
      if (url.includes('/pullRequests/17') || url.includes('/pullrequests/17')) {
        return { body: PULL_REQUEST };
      }
      return undefined;
    };
  }

  it('takes enforcement only from a returned evaluation, never from a status', async () => {
    const seam = harness(respondWith(collection([
      {
        evaluationId: 'e1',
        status: 'approved',
        configuration: { isBlocking: true, type: { id: 'aaaaaaaa-0000-0000-0000-000000000000', displayName: 'Reviewers' } },
      },
    ])));

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );
    if (settled.kind !== 'policies') throw new Error('the policies read must settle');
    // A succeeded status is informational; the blocking fact came from the
    // evaluation's own configuration.
    expect(settled.statuses).toHaveLength(1);
    expect(settled.evaluations[0]?.isBlocking).toBe(true);
    expect(settled.evaluations[0]?.isBuildValidation).toBe(false);
  });

  it('fetches statuses and the first page of policy evaluations concurrently', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const seam = harness(respondWith(collection([
      {
        evaluationId: 'e1',
        status: 'approved',
        configuration: { isBlocking: true, type: { id: 'aaaaaaaa-0000-0000-0000-000000000000', displayName: 'Reviewers' } },
      },
    ])));
    const baseRequest = seam.context.services.http.request;
    seam.context.services.http.request = async (request) => {
      const isPolicyFetch = request.url.includes('/statuses') || request.url.includes('/policy/evaluations');
      if (isPolicyFetch) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
      }
      return baseRequest(request);
    };

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );
    expect(settled.kind).toBe('policies');
    expect(maxInFlight).toBe(2);
  });

  it('classifies a build validation only by its documented configuration type id', async () => {
    const seam = harness(respondWith(collection([
      {
        evaluationId: 'e1',
        status: 'running',
        // Named "Build" but a different policy type: display text must not
        // reclassify a customer policy as a build validation.
        configuration: { isBlocking: false, type: { id: 'bbbbbbbb-0000-0000-0000-000000000000', displayName: 'Build' } },
      },
      {
        evaluationId: 'e2',
        status: 'approved',
        configuration: {
          isBlocking: true,
          type: { id: AZURE_BUILD_VALIDATION_POLICY_TYPE_ID_V1, displayName: 'Something else' },
        },
      },
    ])));

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );
    if (settled.kind !== 'policies') throw new Error('the policies read must settle');
    expect(settled.evaluations.map((row) => row.isBuildValidation)).toEqual([false, true]);
  });

  it('renders a missing evaluation time as unknown rather than a zero duration', async () => {
    const seam = harness(respondWith(collection([
      {
        evaluationId: 'e1',
        status: 'running',
        startedDate: '2026-08-01T00:00:00Z',
        // No completedDate: this evaluation has not finished.
        configuration: { isBlocking: true, type: { id: 'cccccccc-0000-0000-0000-000000000000' } },
      },
    ])));

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );
    if (settled.kind !== 'policies') throw new Error('the policies read must settle');
    const evaluation = settled.evaluations[0];
    expect(evaluation?.startedAtMs).toBeTypeOf('number');
    expect(evaluation).not.toHaveProperty('completedAtMs');
  });

  it('keeps the statuses when only the evaluation read fails', async () => {
    const seam = harness(respondWith({ status: 403, body: { message: 'forbidden' } }));

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );
    if (settled.kind !== 'policies') throw new Error('the policies read must settle');
    // The statuses are real and stay; only the evaluation half is short.
    expect(settled.statuses).toHaveLength(1);
    expect(settled.evaluations).toHaveLength(0);
    expect(settled.evaluationsPartial).toBe(true);
  });

  it('reports the evaluation half short when Azure returns an unrecognized collection', async () => {
    // `sources/SCM.md` §2.9: the page envelope is strict. An unknown body shape is not evidence
    // that this pull request has no policy evaluations, and reading it as an empty page also ends
    // the walk without ever saying the plane is short.
    const seam = harness(respondWith({ body: { unexpected: 'not a collection' } }));

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );

    if (settled.kind !== 'policies') throw new Error('the statuses are real and stay');
    expect(settled.statuses).toHaveLength(1);
    expect(settled.evaluations).toHaveLength(0);
    expect(settled.evaluationsPartial).toBe(true);
  });

  it('does not publish stale statuses as partial when cancellation wins during evaluation paging', async () => {
    const caller = new AbortController();
    const otherRoutes = respondWith(collection([]));
    const seam = harness((url) => {
      if (!url.includes('/policy/evaluations')) return otherRoutes(url);
      // The transport race is deliberate: an already-started request can still resolve after
      // navigation. A cancellation is not an ordinary later-page failure the Policies tab may
      // retain as partial evidence.
      caller.abort();
      return collection([]);
    });
    const context = { ...seam.context, signal: caller.signal } as PluginInvocationContext;

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), context),
    );

    if (settled.kind !== 'unavailable') throw new Error('cancellation must prevent publication');
    expect(settled.failure.code).toBe('azure-devops/cancelled');
  });

  it('addresses policy evaluations through the project, not the Git repository', async () => {
    const seam = harness(respondWith(collection([])));
    await readAzureDevOpsPolicies(planeInput(), seam.context);
    const evaluationUrl = seam.urls.find((url) => url.includes('/policy/evaluations'));
    expect(evaluationUrl).toContain('/Payments/_apis/policy/evaluations');
    expect(evaluationUrl).toContain(
      encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${PROJECT_ID}/17`),
    );
  });

  it('reads every policy-evaluation page before reporting the plane complete', async () => {
    const evaluations = Array.from({ length: 101 }, (_, index) => ({
      evaluationId: `evaluation-${String(index + 1)}`,
      status: 'approved',
      configuration: { isBlocking: false, type: { id: `type-${String(index + 1)}` } },
    }));
    const otherRoutes = respondWith(collection([]));
    const seam = harness((url) => {
      if (!url.includes('/policy/evaluations')) return otherRoutes(url);
      const skip = Number(new URL(url).searchParams.get('$skip') ?? '0');
      return collection(evaluations.slice(skip, skip === 0 ? 100 : undefined));
    });

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );

    if (settled.kind !== 'policies') throw new Error('the policies read must settle');
    expect(settled.evaluations).toHaveLength(101);
    expect(settled.evaluationsPartial).toBe(false);
    expect(settled.omittedRowCount).toBe(0);
    expect(settled.projectionTruncated).toBe(false);
    expect(seam.urls.filter((url) => url.includes('/policy/evaluations'))).toHaveLength(2);
    expect(seam.urls.some((url) => url.includes('$skip=100'))).toBe(true);
    expect(seam.urls.filter((url) => url.includes('/policy/evaluations')).every((url) => (
      url.includes('$top=100')
    ))).toBe(true);
  });

  it('settles a policy walk that repeats a full page without accumulating duplicates', async () => {
    const evaluations = Array.from({ length: 100 }, (_, index) => ({
      evaluationId: `evaluation-${String(index + 1)}`,
      status: 'approved',
      configuration: { isBlocking: false, type: { id: `type-${String(index + 1)}` } },
    }));
    const otherRoutes = respondWith(collection([]));
    let evaluationReads = 0;
    const seam = harness((url) => {
      if (!url.includes('/policy/evaluations')) return otherRoutes(url);
      evaluationReads += 1;
      if (evaluationReads > 2) return { status: 503, body: { message: 'loop guard did not settle' } };
      return collection(evaluations);
    });

    const settled = AzurePoliciesResultV1Schema.parse(
      await readAzureDevOpsPolicies(planeInput(), seam.context),
    );

    if (settled.kind !== 'policies') throw new Error('the policies read must settle');
    expect(evaluationReads).toBe(2);
    expect(settled.evaluations).toHaveLength(100);
    expect(settled.evaluationsPartial).toBe(true);
  });
});

/* ------------------------------------------------------------------- threads */

describe('Azure threads read', () => {
  it('omits deleted threads and comments without counting malformed rows', async () => {
    const seam = harness((url) => url.includes('/threads') ? collection([
      { id: 7, comments: [
        { id: 1, content: 'Live comment' },
        { id: 2, isDeleted: true, content: 'Deleted comment' },
        { isDeleted: true },
      ] },
      { id: 8, isDeleted: true, comments: [{ id: 1, content: 'Deleted thread' }] },
    ]) : undefined);

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );

    if (settled.kind !== 'threads') throw new Error('the threads read must settle');
    expect(settled.rows).toEqual([{ id: '7', comments: [{ id: '1', content: 'Live comment' }], omittedCommentCount: 0 }]);
    expect(settled.omittedRowCount).toBe(0);
  });

  it('keeps an unanchored remark instead of dropping it', async () => {
    const seam = harness((url) => (
      url.includes('/threads')
        ? collection([
          {
            id: 1,
            status: 'active',
            threadContext: { filePath: '/src/a.ts', rightFileStart: { line: 12 } },
            comments: [{ id: 1, content: 'anchored', author: { displayName: 'Ada' } }],
          },
          {
            id: 2,
            status: 'active',
            // No threadContext at all: a remark about the pull request itself.
            comments: [{ id: 1, content: 'unanchored', author: { displayName: 'Grace' } }],
          },
        ])
        : undefined
    ));

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );
    if (settled.kind !== 'threads') throw new Error('the threads read must settle');
    expect(settled.rows).toHaveLength(2);
    expect(settled.rows[0]?.path).toBe('/src/a.ts');
    expect(settled.rows[1]).not.toHaveProperty('path');
    expect(settled.omittedRowCount).toBe(0);
  });

  it('refuses an unrecognized thread collection instead of publishing an empty conversation', async () => {
    // A malformed provider or intermediary answer must attribute a failure (REQ-04), never
    // present itself as a healthy, complete, empty discussion.
    const seam = harness((url) => (
      url.includes('/threads') ? { body: { unexpected: 'not a collection' } } : undefined
    ));

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );

    if (settled.kind !== 'unavailable') throw new Error('an unknown envelope is not an empty list');
    expect(settled.failure.code).toBe('azure-devops/malformed-response');
  });

  it('keeps every admitted embedded comment from the one thread response', async () => {
    const comments = Array.from({ length: 101 }, (_, index) => ({
      id: index + 1,
      content: `reply-${String(index + 1)}`,
      author: { displayName: 'Reviewer' },
    }));
    const seam = harness((url) => (
      url.includes('/threads')
        ? collection([{ id: 1, status: 'active', comments }])
        : undefined
    ));

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );

    if (settled.kind !== 'threads') throw new Error('the threads read must settle');
    expect(settled.rows[0]?.comments).toHaveLength(101);
    expect(settled.rows[0]?.comments[0]?.content).toBe('reply-1');
    expect(settled.rows[0]?.comments.slice(-2).map((comment) => comment.content))
      .toEqual(['reply-100', 'reply-101']);
    expect(settled.rows[0]?.omittedCommentCount).toBe(0);
  });

  it('keeps every returned thread instead of applying a source-invented row ceiling', async () => {
    const threads = Array.from({ length: 201 }, (_, index) => ({
      id: index + 1,
      status: 'active',
      comments: [{ id: 1, content: `thread-${String(index + 1)}` }],
    }));
    const seam = harness((url) => (
      url.includes('/threads') ? collection(threads) : undefined
    ));

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );

    if (settled.kind !== 'threads') throw new Error('the threads read must settle');
    expect(settled.rows).toHaveLength(201);
    expect(settled.rows.at(-1)?.comments[0]?.content).toBe('thread-201');
    expect(settled.omittedRowCount).toBe(0);
    expect(settled.projectionTruncated).toBe(false);
  });

  it('keeps a provider comment body beyond the old local byte ceiling', async () => {
    const content = '🧪'.repeat(3_000);
    const seam = harness((url) => (
      url.includes('/threads')
        ? collection([{ id: 1, status: 'active', comments: [{ id: 1, content }] }])
        : undefined
    ));

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );

    if (settled.kind !== 'threads') throw new Error('the threads read must settle');
    expect(settled.rows[0]?.comments[0]?.content).toBe(content);
    expect(settled.rows[0]?.comments[0]).not.toHaveProperty('truncated');
  });

  it('fits returned threads to the canonical Action envelope without rejecting the whole plane', async () => {
    const oversizedContent = 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    const seam = harness((url) => (
      url.includes('/threads')
        ? collection([
          { id: 1, status: 'active', comments: [{ id: 1, content: 'retained' }] },
          { id: 2, status: 'active', comments: [{ id: 1, content: oversizedContent }] },
        ])
        : undefined
    ));

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );

    if (settled.kind !== 'threads') throw new Error('the threads read must settle');
    expect(settled.rows).toHaveLength(1);
    expect(settled.rows[0]?.comments[0]?.content).toBe('retained');
    expect(settled.omittedRowCount).toBe(1);
    expect(settled.projectionTruncated).toBe(true);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(settled)).toBe(true);
  });

  it('publishes no cursor, because the documented endpoint issues none', async () => {
    const seam = harness((url) => (url.includes('/threads') ? collection([]) : undefined));
    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );
    // A continuation member here would be pagination this product invented.
    expect(settled).not.toHaveProperty('continuation');
    expect(seam.urls.at(-1)).not.toContain('top=');
    expect(seam.urls.at(-1)).not.toContain('continuationToken');
  });

  it('sends the iteration lens with its literal dollar signs', async () => {
    const seam = harness((url) => (url.includes('/threads') ? collection([]) : undefined));
    await readAzureDevOpsThreads(
      planeInput({ iteration: 2, baseIteration: 1 }),
      seam.context,
    );
    // Dropping the `$` is how every thread comes back unfiltered while the
    // caller believes the lens was applied.
    expect(seam.urls.at(-1)).toContain('$iteration=2');
    expect(seam.urls.at(-1)).toContain('$baseIteration=1');
  });

  it('refuses half an iteration lens rather than applying a broken comparison', async () => {
    // The route IS stubbed, so an implementation that silently dropped the
    // half-lens and read unfiltered would settle successfully. That is the
    // outcome this test exists to reject.
    const seam = harness((url) => (url.includes('/threads') ? collection([]) : undefined));
    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput({ iteration: 2 }), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    expect(seam.urls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------- commits */

describe('Azure commits plane', () => {
  it('carries the continuation token Azure issued in its response header', async () => {
    const seam = harness((url) => (
      url.includes('/commits')
        ? {
          headers: { 'x-ms-continuationtoken': 'opaque-token' },
          body: {
            count: 1,
            value: [{
              commitId: 'c'.repeat(40),
              comment: 'Fix the thing',
              author: { name: 'Ada', date: '2026-08-01T00:00:00Z' },
            }],
          },
        }
        : undefined
    ));

    const settled = AzureCommitsResultV1Schema.parse(
      await listAzureDevOpsCommits(planeInput(), seam.context),
    );
    if (settled.kind !== 'commits') throw new Error('the commits page must settle');
    expect(settled.continuationToken).toBe('opaque-token');
    expect(settled.rows[0]?.comment).toBe('Fix the thing');
    expect(seam.urls.at(-1)).toContain('$top=30');
  });

  it('carries an opaque provider continuation beyond the old local byte ceiling', async () => {
    const continuationToken = 'cursor'.repeat(300);
    const seam = harness((url) => (
      url.includes('/commits')
        ? {
          headers: { 'x-ms-continuationtoken': continuationToken },
          body: { count: 0, value: [] },
        }
        : undefined
    ));

    const settled = AzureCommitsResultV1Schema.parse(
      await listAzureDevOpsCommits(planeInput(), seam.context),
    );

    if (settled.kind !== 'commits') throw new Error('the commits read must settle');
    expect(settled.continuationToken).toBe(continuationToken);
  });

  it('omits a provider continuation that alone exceeds the canonical Action envelope', async () => {
    const continuationToken = 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    const seam = harness((url) => (
      url.includes('/commits')
        ? {
          headers: { 'x-ms-continuationtoken': continuationToken },
          body: { count: 0, value: [] },
        }
        : undefined
    ));

    const settled = AzureCommitsResultV1Schema.parse(
      await listAzureDevOpsCommits(planeInput(), seam.context),
    );

    if (settled.kind !== 'commits') throw new Error('the commits read must settle');
    expect(settled).not.toHaveProperty('continuationToken');
    expect(settled.incomplete).toBe('continuationUnavailable');
    expect(settled.projectionTruncated).toBe(false);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(settled)).toBe(true);
  });

  it('ends the walk when Azure issues no continuation token', async () => {
    const seam = harness((url) => (url.includes('/commits') ? collection([]) : undefined));
    const settled = AzureCommitsResultV1Schema.parse(
      await listAzureDevOpsCommits(planeInput(), seam.context),
    );
    if (settled.kind !== 'commits') throw new Error('the commits page must settle');
    expect(settled).not.toHaveProperty('continuationToken');
  });
});

/* ----------------------------------------------------------------- admission */

describe('Azure detail admission', () => {
  it('routes through the source locator and validates its returned repository identity', async () => {
    const wrongRepositoryId = '11111111-2222-4333-8444-555555555555';
    const seam = harness((url) => {
      if (url.includes('/pullrequests/17?')) {
        return {
          body: {
            pullRequestId: PULL_REQUEST_ID,
            repository: {
              id: wrongRepositoryId,
              name: 'checkout',
              project: { id: PROJECT_ID, name: 'Payments' },
            },
            title: 'Different repository',
            status: 'active',
            createdBy: { id: 'viewer-1' },
            creationDate: '2026-08-01T00:00:00Z',
            sourceRefName: 'refs/heads/feature',
            targetRefName: 'refs/heads/main',
            reviewers: [],
          },
        };
      }
      return url.includes('/threads') ? collection([]) : undefined;
    });

    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );

    expect(settled.kind).toBe('unavailable');
    expect(seam.urls[0]).toContain('/Payments/_apis/git/repositories/checkout/pullrequests/17?');
    expect(seam.urls[0]).not.toContain(REPOSITORY_ID);
  });

  it('refuses an entry keyed against another deployment before any provider call', async () => {
    const seam = harness(() => undefined);
    const settled = AzureThreadsResultV1Schema.parse(await readAzureDevOpsThreads(planeInput({
      localRef: { ...localRef(), collisionScope: `azure-devops:b3RoZXI:${REPOSITORY_ID}` },
    }), seam.context));
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('azure-devops/entry-outside-configured-instance');
    expect(seam.urls).toHaveLength(0);
  });

  it('does not spend a connectionData request on a detail read', async () => {
    const seam = harness((url) => (url.includes('/threads') ? collection([]) : undefined));
    const settled = AzureThreadsResultV1Schema.parse(
      await readAzureDevOpsThreads(planeInput(), seam.context),
    );
    // The read really happened — otherwise this test would pass by asserting
    // the absence of a request nobody made.
    expect(settled.kind).toBe('threads');
    expect(seam.urls.some((url) => url.includes('/threads'))).toBe(true);
    // No detail plane consumes provider account identity, so paying for it per
    // mounted panel read would buy nothing.
    expect(seam.urls.some((url) => url.includes('connectionData'))).toBe(false);
  });
});

/* ------------------------------------------------------------------ deadline */

describe('the mounted detail lifetime', () => {
  /** A provider that accepts the request and then settles only when its caller cancels. */
  function silentHarness(options: Readonly<{ silentListing?: true }> = {}) {
    let aborted = 0;
    const services = {
      connectedAccounts: {
        // The configured-base currentness gate runs BEFORE any provider request, so a
        // harness that could not answer it never reached the provider request at all and
        // proved nothing about it. `silentListing` is the other half: the LISTING is what
        // never answers, which is the case that would otherwise be reported as a listing
        // that refused rather than as the deadline that actually fired.
        async listAccounts(
          _request: unknown,
          listingOptions?: Readonly<{ signal?: AbortSignal }>,
        ) {
          if (options.silentListing === true) {
            const signal = listingOptions?.signal;
            return await new Promise<never>((_resolve, reject) => {
              if (signal === undefined) return;
              signal.addEventListener('abort', () => {
                aborted += 1;
                reject(signal.reason);
              }, { once: true });
            });
          }
          return {
            status: 'complete' as const,
            accounts: [{
              account: accountRef('account-1'),
              displayName: 'Acme',
              state: 'connected' as const,
              connectedAccountOrigins: ['https://dev.azure.com'],
              connectedAccountBases: [BASE_URL],
            }],
          };
        },
        async getBinding(purpose: string) {
          return {
            purpose,
            service: accountRef('account-1').service,
            account: accountRef('account-1'),
            target: { kind: 'account' as const, displayName: 'Acme' },
          };
        },
        async materializeListedAccount() {
          return { kind: 'httpHeaders' as const, headers: { authorization: 'Basic <pat>' } };
        },
      },
      http: {
        async request(
          _request: Readonly<{ url: string }>,
          options: Readonly<{ signal: AbortSignal }>,
        ) {
          return await new Promise<never>((_resolve, reject) => {
            options.signal.addEventListener('abort', () => {
              aborted += 1;
              reject(options.signal.reason);
            }, { once: true });
          });
        },
      },
    };
    const caller = new AbortController();
    const context = {
      plugin: { id: 'happier.scm.forge.azure-devops', version: '0.0.0' },
      contribution: { id: 'azure-devops-forge', qualifiedId: 'x/contributions/azure-devops-forge' },
      surface: 'background',
      caller: { kind: 'plugin', pluginId: 'happier.triage' },
      signal: caller.signal,
      services: services as unknown as PluginInvocationContext['services'],
    } as unknown as PluginInvocationContext;
    return { caller, context, abortedCount: () => aborted };
  }

  it('settles a silent detail read when its caller cancels', async () => {
    const seam = silentHarness();

    const settling = readAzureDevOpsIterations(planeInput(), seam.context);
    // Nothing has settled yet: the request is genuinely outstanding, so a pass
    // here would be the assertion racing the read rather than the deadline
    // doing anything.
    const pending = Symbol('pending');
    expect(await Promise.race([settling, Promise.resolve(pending)])).toBe(pending);

    seam.caller.abort(new DOMException('The mounted reader was closed.', 'AbortError'));

    const settled = AzureIterationsResultV1Schema.parse(await settling);
    if (settled.kind !== 'unavailable') throw new Error('the read must settle unavailable');
    // The closed shared class is transient; the source-local code retains cancellation truth.
    expect(settled.failure.class).toBe('transient');
    expect(settled.failure.code).toBe('azure-devops/cancelled');
    // Cancellation may win before admission reaches the provider boundary or after the
    // overlapped proof + subresource requests start; either way the invocation settles
    // and no provider result is published afterward.
    expect(seam.abortedCount()).toBeLessThanOrEqual(2);
  });

  it('propagates caller cancellation through the Policies preliminary pull-request read', async () => {
    const seam = silentHarness();

    const settling = readAzureDevOpsPolicies(planeInput(), seam.context);
    seam.caller.abort(new DOMException('The mounted reader was closed.', 'AbortError'));

    const settled = AzurePoliciesResultV1Schema.parse(await settling);
    if (settled.kind !== 'unavailable') throw new Error('the read must settle unavailable');
    expect(settled.failure.class).toBe('transient');
    expect(settled.failure.code).toBe('azure-devops/cancelled');
  });

  /**
   * The currentness gate is the FIRST thing every authorized read does, so it is also
   * the first thing cancellation can land on. It reads the Connected Accounts listing, and
   * a listing that never answers looks exactly like one that refused — unless the abort
   * is classified by the same owner every other request already defers to. Reporting it
   * as `account-listing-failed` would tell the reader their accounts are unreadable when
   * what actually happened is that this panel ran out of time.
   */
  it('reports caller cancellation at the currentness gate rather than a listing failure', async () => {
    const seam = silentHarness({ silentListing: true });

    const settling = readAzureDevOpsIterations(planeInput(), seam.context);
    seam.caller.abort(new DOMException('The mounted reader was closed.', 'AbortError'));

    const settled = AzureIterationsResultV1Schema.parse(await settling);
    if (settled.kind !== 'unavailable') throw new Error('the read must settle unavailable');
    expect(settled.failure.class).toBe('transient');
    expect(settled.failure.code).toBe('azure-devops/cancelled');
  });

  it('leaves a caller cancellation reported as a cancellation, not as a deadline', async () => {
    const seam = silentHarness();
    const caller = new AbortController();
    const context = { ...seam.context, signal: caller.signal } as PluginInvocationContext;

    const settling = readAzureDevOpsIterations(planeInput(), context);
    caller.abort(new DOMException('The mounted reader was closed.', 'AbortError'));

    const settled = AzureIterationsResultV1Schema.parse(await settling);
    if (settled.kind !== 'unavailable') throw new Error('the read must settle unavailable');
    expect(settled.failure.code).toBe('azure-devops/cancelled');
  });
});

describe('Azure detail entity-proof + subresource overlap', () => {
  async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
    }
  }

  function createDeferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
  }

  function createDeferredHarness(
    respond: (url: string) => Promise<Route> | Route | undefined,
  ) {
    const startedUrls: string[] = [];
    const services = {
      connectedAccounts: {
        async listAccounts() {
          return {
            status: 'complete' as const,
            accounts: [{
              account: accountRef('account-1'),
              displayName: 'Acme',
              state: 'connected' as const,
              connectedAccountOrigins: ['https://dev.azure.com'],
              connectedAccountBases: [BASE_URL],
            }],
          };
        },
        async getBinding(purpose: string) {
          return {
            purpose,
            service: accountRef('account-1').service,
            account: accountRef('account-1'),
            target: { kind: 'account' as const, displayName: 'Acme' },
          };
        },
        async materializeListedAccount() {
          return { kind: 'httpHeaders' as const, headers: { authorization: 'Basic <pat>' } };
        },
      },
      http: {
        async request(request: Readonly<{ url: string }>) {
          startedUrls.push(request.url);
          const route = await respond(request.url);
          if (route === undefined) throw new Error(`unexpected request: ${request.url}`);
          return {
            status: route.status ?? 200,
            finalUrl: request.url,
            headers: { 'content-type': 'application/json', ...route.headers },
            body: new TextEncoder().encode(
              typeof route.body === 'string' ? route.body : JSON.stringify(route.body),
            ),
          };
        },
      },
    };
    const context = {
      plugin: { id: 'happier.scm.forge.azure-devops', version: '0.0.0' },
      contribution: { id: 'azure-devops-forge', qualifiedId: 'x/contributions/azure-devops-forge' },
      surface: 'background',
      caller: { kind: 'plugin', pluginId: 'happier.triage' },
      signal: new AbortController().signal,
      services: services as unknown as PluginInvocationContext['services'],
    } as unknown as PluginInvocationContext;
    return { context, startedUrls };
  }

  const PROVEN_PR_ROUTE: Route = {
    body: {
      pullRequestId: PULL_REQUEST_ID,
      repository: {
        id: REPOSITORY_ID,
        name: 'checkout',
        project: { id: PROJECT_ID, name: 'Payments' },
      },
      title: 'Tighten the completion gate',
      status: 'active',
      isDraft: false,
      createdBy: { id: 'viewer-1', displayName: 'Alex' },
      creationDate: '2026-08-01T00:00:00Z',
      sourceRefName: 'refs/heads/feature',
      targetRefName: 'refs/heads/main',
      mergeStatus: 'succeeded',
      supportsIterations: true,
      lastMergeSourceCommit: { commitId: 'a'.repeat(40) },
      reviewers: [],
    },
  };

  it.each([
    {
      name: 'readAzureDevOpsIterations',
      invoke: (ctx: PluginInvocationContext) => readAzureDevOpsIterations(planeInput(), ctx),
      subresourceFragment: '/iterations',
      reply: collection([{ id: 1, description: 'push 1' }]),
      expectedKind: 'iterations',
    },
    {
      name: 'listAzureDevOpsCommits',
      invoke: (ctx: PluginInvocationContext) => listAzureDevOpsCommits(planeInput(), ctx),
      subresourceFragment: '/commits',
      reply: collection([]),
      expectedKind: 'commits',
    },
    {
      name: 'listAzureDevOpsIterationChanges',
      invoke: (ctx: PluginInvocationContext) => listAzureDevOpsIterationChanges(planeInput({ iterationId: 1 }), ctx),
      subresourceFragment: '/iterations/1/changes',
      reply: { body: { changeEntries: [] } },
      expectedKind: 'iterationChanges',
    },
    {
      name: 'readAzureDevOpsThreads',
      invoke: (ctx: PluginInvocationContext) => readAzureDevOpsThreads(planeInput(), ctx),
      subresourceFragment: '/threads',
      reply: collection([]),
      expectedKind: 'threads',
    },
  ])('$name overlaps pull-request proof with subresource GET', async ({
    invoke,
    subresourceFragment,
    reply,
    expectedKind,
  }) => {
    const prGate = createDeferred<Route>();
    const seam = createDeferredHarness((url) => {
      if (url.includes('/pullrequests/17?')) return prGate.promise;
      if (url.includes(subresourceFragment)) return reply;
      return undefined;
    });

    const pending = invoke(seam.context);
    await flushMicrotasks();

    expect(seam.startedUrls.some((url) => url.includes('/pullrequests/17?'))).toBe(true);
    expect(seam.startedUrls.some((url) => url.includes(subresourceFragment))).toBe(true);

    prGate.resolve(PROVEN_PR_ROUTE);
    const settled = await pending;
    expect(settled.kind).toBe(expectedKind);
  });
});
