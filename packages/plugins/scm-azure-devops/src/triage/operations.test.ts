import { createPluginTestkit, createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { PluginError } from '@happier-dev/plugin-sdk';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import { AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID } from '../detection/adapter.js';
import { AZURE_DEVOPS_PLUGIN } from '../manifest.js';
import { activate as activateAccount } from '../accountRuntime.js';
import { AZURE_DEVOPS_TRIAGE_ACTION_IDS } from './actions.js';
import type {
  ConnectedAccountMetadataList,
  ConnectedAccountMaterialization,
  QualifiedConnectedAccountRef,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import {
  TriageGetResultV1Schema,
  TriageListInstancesResultV1Schema,
  TriagePrepareReviewWorkspaceResultV1Schema,
  TriageScanResultV1Schema,
  TriageVerifyReviewWorkspaceResultV1Schema,
  type TriageConfiguredSourceInstanceV1,
  type TriagePrepareReviewWorkspaceInputV1,
  type TriageVerifyReviewWorkspaceInputV1,
} from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { normalizeAzureDevOpsWebhookDelivery } from '../events.js';
import { encodeAzureSourceConfiguration } from './configuration.js';
import { AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS } from './detailActions.js';
import {
  AZURE_DEVOPS_CONNECTED_ACCOUNT_ID,
  AZURE_DEVOPS_TRIAGE_PURPOSE,
} from './descriptor.js';
import {
  runAzureTriageGet,
  runAzureTriageListInstances,
  runAzureTriagePrepareReviewWorkspace,
  runAzureTriageScan,
  runAzureTriageVerifyReviewWorkspace,
  type AzureTriageAccountService,
  type AzureTriageReadServices,
} from './operations.js';
import { normalizeAzureDevOpsBaseUrl } from './origin.js';
import type { AzureDevOpsHttpRequest, AzureDevOpsHttpResponse } from './types.js';

const BASE_URL = 'https://dev.azure.com/acme';
/** The bare origin HostAccess governs by. It is never the value a REST path is built beneath. */
const SERVICES_ORIGIN = 'https://dev.azure.com';
/** An Azure DevOps Server deployment: an arbitrary host plus a case-bearing collection path. */
const SERVER_ORIGIN = 'https://server.example';
const SERVER_BASE_URL = 'https://server.example/tfs/DefaultCollection';
const VIEWER_ID = 'a0d31c2e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
const PROJECT_ID = '5feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d';
const REPOSITORY_ID = 'f4b7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
const FORK_REPOSITORY_ID = '4dc8d8ef-4a33-4179-9e5e-4774e4e84b77';
const FULL_PAGE_FIXTURE_SIZE = 30;

function accountRef(accountId: string): QualifiedConnectedAccountRef {
  return {
    service: {
      pluginId: 'happier.scm.forge.azure-devops',
      localId: AZURE_DEVOPS_CONNECTED_ACCOUNT_ID,
    },
    accountId,
  };
}

function configuredOrigin(raw = BASE_URL) {
  const result = normalizeAzureDevOpsBaseUrl(raw);
  if (!result.ok) throw new Error('fixture base is not normalizable');
  return result.origin;
}

function configuredInstance(
  overrides: Partial<TriageConfiguredSourceInstanceV1> = {},
): TriageConfiguredSourceInstanceV1 {
  return {
    v: 1,
    instance: {
      source: { pluginId: 'happier.scm.forge.azure-devops', localId: 'azure-devops-forge' },
      sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
    },
    binding: { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, account: accountRef('account-1') },
    localInstanceKey: BASE_URL,
    configuration: encodeAzureSourceConfiguration(configuredOrigin()),
    ...overrides,
  };
}

const CONNECTION_DATA = {
  authenticatedUser: { id: VIEWER_ID, providerDisplayName: 'Ada' },
  deploymentType: 'hosted',
  instanceId: '9d0f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b',
};

function project(id = PROJECT_ID, name = 'Payments') {
  return { id, name, state: 'wellFormed' };
}

function repository(id = REPOSITORY_ID, name = 'checkout') {
  return {
    id,
    name,
    project: { id: PROJECT_ID, name: 'Payments' },
    defaultBranch: 'refs/heads/main',
    isDisabled: false,
    webUrl: `https://dev.azure.com/acme/Payments/_git/${name}`,
  };
}

function pullRequest(pullRequestId: number, overrides: Record<string, unknown> = {}) {
  return {
    pullRequestId,
    repository: repository(),
    title: `Change ${pullRequestId}`,
    status: 'active',
    isDraft: false,
    createdBy: { id: VIEWER_ID, displayName: 'Ada' },
    creationDate: '2026-08-01T10:00:00Z',
    sourceRefName: 'refs/heads/feature',
    targetRefName: 'refs/heads/main',
    mergeStatus: 'succeeded',
    lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4' },
    lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6' },
    reviewers: [],
    labels: [],
    url: `https://dev.azure.com/acme/_apis/git/pullRequests/${pullRequestId}`,
    ...overrides,
  };
}

type Route = Readonly<{
  status?: number;
  headers?: Readonly<Record<string, string>>;
  body: unknown;
}>;

type Recorder = Readonly<{
  services: AzureTriageReadServices;
  urls: string[];
  materializedAccounts: QualifiedConnectedAccountRef[];
  /** The origin each materialization was requested for — the fact HostAccess governs by. */
  materializedOrigins: string[];
}>;

/**
 * The bases the fixture account publishes.
 *
 * Both deployments the read tests exercise are listed, because every authorized read
 * re-confirms its exact configured base against this listing before a credential is
 * materialized: an account that no longer publishes the base is a stale configured
 * instance, not a reader who should silently get org A's rows with org B's token.
 */
const PUBLISHED_BASES: readonly string[] = [BASE_URL, SERVER_BASE_URL];

function createRecorder(
  respond: (request: AzureDevOpsHttpRequest) => Route,
  options: Readonly<{
    now?: number;
    publishedBases?: readonly string[] | (() => readonly string[]);
    accountListing?: ConnectedAccountMetadataList;
    onMaterialize?: () => void;
  }> = {},
): Recorder {
  const urls: string[] = [];
  const materializedAccounts: QualifiedConnectedAccountRef[] = [];
  const materializedOrigins: string[] = [];
  return {
    urls,
    materializedAccounts,
    materializedOrigins,
    services: {
      connectedAccounts: {
        async listAccounts() {
          return options.accountListing ?? {
            status: 'complete' as const,
            accounts: [{
              account: accountRef('account-1'),
              displayName: 'Acme',
              state: 'connected' as const,
              connectedAccountOrigins: [SERVICES_ORIGIN, SERVER_ORIGIN],
              connectedAccountBases: typeof options.publishedBases === 'function'
                ? options.publishedBases()
                : options.publishedBases ?? PUBLISHED_BASES,
            }],
          };
        },
        async getBinding(purpose) {
          return {
            purpose,
            service: accountRef('account-1').service,
            account: accountRef('account-1'),
            target: { kind: 'account' as const, displayName: 'Acme' },
          };
        },
        async materializeListedAccount(request): Promise<ConnectedAccountMaterialization> {
          materializedAccounts.push(request.account);
          if (request.materialization.kind !== 'httpHeaders') {
            throw new Error('the source must ask for HTTP headers');
          }
          materializedOrigins.push(request.materialization.origin);
          options.onMaterialize?.();
          return { kind: 'httpHeaders', headers: { authorization: 'Basic <pat>' } };
        },
      },
      async transport(request: AzureDevOpsHttpRequest): Promise<AzureDevOpsHttpResponse> {
        urls.push(request.url);
        const route = respond(request);
        return {
          status: route.status ?? 200,
          headers: { 'content-type': 'application/json', ...route.headers },
          bodyText: typeof route.body === 'string' ? route.body : JSON.stringify(route.body),
        };
      },
      now: () => options.now ?? 1_760_000_000_000,
    },
  };
}

function page(values: readonly unknown[]): Route {
  return { body: { count: values.length, value: values } };
}

function happyPath(pullRequests: Readonly<{
  authored?: readonly unknown[];
  reviewer?: readonly unknown[];
}> = {}): (request: AzureDevOpsHttpRequest) => Route {
  return (request) => {
    if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
    if (request.url.includes('_apis/projects')) return page([project()]);
    if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
    if (request.url.includes('searchCriteria.creatorId')) {
      return page(pullRequests.authored ?? [pullRequest(17)]);
    }
    if (request.url.includes('searchCriteria.reviewerId')) {
      return page(pullRequests.reviewer ?? []);
    }
    throw new Error(`unexpected request: ${request.url}`);
  };
}

describe('Azure DevOps Triage listInstances', () => {
  /**
   * One listed account exactly as the host publishes it.
   *
   * The two facts are deliberately different values here, because the host owner makes them
   * different: `connectedAccountOrigins` is admitted only as a bare `scheme://host[:port]`, while
   * `connectedAccountBases` carries the organization or collection path segment beneath it. A
   * fixture that repeated one value in both fields could not tell a source that routes by the base
   * apart from one that routes by the origin.
   */
  function listedAccount(input: Readonly<{
    accountId: string;
    displayName?: string;
    origins?: readonly string[];
    bases?: readonly string[];
  }>) {
    return {
      account: accountRef(input.accountId),
      displayName: input.displayName ?? 'Acme',
      state: 'connected' as const,
      connectedAccountOrigins: input.origins ?? [SERVICES_ORIGIN],
      connectedAccountBases: input.bases ?? [BASE_URL],
    };
  }

  function lister(
    result: unknown,
    calls: string[] = [],
    /** `null` is a purpose the host holds no selection for. */
    binding: Awaited<ReturnType<AzureTriageAccountService['getBinding']>> | undefined = undefined,
  ): AzureTriageAccountService {
    return {
      async listAccounts(request) {
        calls.push(request.purpose);
        if (result instanceof Error) throw result;
        return result as Awaited<ReturnType<AzureTriageAccountService['listAccounts']>>;
      },
      async getBinding(purpose) {
        calls.push(`getBinding:${purpose}`);
        return binding === undefined
          ? ({ purpose } as Awaited<ReturnType<AzureTriageAccountService['getBinding']>>)
          : binding;
      },
      async materializeListedAccount() {
        throw new Error('listInstances must not materialize a credential');
      },
    };
  }

  /**
   * A reader with no connected Azure DevOps account has configured nothing. The
   * host declines to list an unbound purpose, and reporting that decline as
   * `account-listing-failed` accuses a provider this source never contacted.
   */
  it('reports an unbound purpose as a complete empty candidate set', async () => {
    const calls: string[] = [];

    const result = await runAzureTriageListInstances({
      connectedAccounts: lister(
        new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' } }),
        calls,
        null,
      ),
      signal: new AbortController().signal,
    });

    expect(TriageListInstancesResultV1Schema.parse(result)).toEqual(result);
    expect(result).toEqual({ kind: 'complete', candidates: [], failures: [] });
    expect(calls).toEqual([AZURE_DEVOPS_TRIAGE_PURPOSE]);
  });

  it('still fails a refused listing while the purpose is bound', async () => {
    const result = await runAzureTriageListInstances({
      connectedAccounts: lister(new Error('listing unavailable')),
      signal: new AbortController().signal,
    });

    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('expected a failed result');
    expect(result.failure.code).toBe('azure-devops/account-listing-failed');
  });

  it('preserves deadline and cancellation reasons from Connected Accounts listing', async () => {
    const timedOut = await runAzureTriageListInstances({
      connectedAccounts: lister(new DOMException('deadline elapsed', 'TimeoutError')),
      signal: new AbortController().signal,
    });
    const cancelled = await runAzureTriageListInstances({
      connectedAccounts: lister(new DOMException('cancelled', 'AbortError')),
      signal: new AbortController().signal,
    });

    expect(timedOut).toMatchObject({
      kind: 'failed',
      failure: { class: 'transient', code: 'azure-devops/timed-out' },
    });
    expect(cancelled).toMatchObject({
      kind: 'failed',
      failure: { class: 'transient', code: 'azure-devops/cancelled' },
    });
  });

  it('projects two purpose-scoped account rows into two candidates with their exact binding refs', async () => {
    const calls: string[] = [];
    const result = await runAzureTriageListInstances({
      connectedAccounts: lister({
        status: 'complete',
        accounts: [
          listedAccount({ accountId: 'account-1' }),
          listedAccount({ accountId: 'account-2', displayName: 'Acme (bot)' }),
        ],
      }, calls),
      signal: new AbortController().signal,
    });

    expect(TriageListInstancesResultV1Schema.parse(result)).toEqual(result);
    expect(calls).toEqual([AZURE_DEVOPS_TRIAGE_PURPOSE]);
    if (result.kind !== 'complete') throw new Error('expected a complete result');
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map((candidate) => candidate.binding.account.accountId))
      .toEqual(['account-1', 'account-2']);
    for (const candidate of result.candidates) {
      expect(candidate.binding.purpose).toBe(AZURE_DEVOPS_TRIAGE_PURPOSE);
      // §3.1: the local key is the source-native scope only; re-encoding the account there
      // would create a second account-identity carrier.
      expect(candidate.localInstanceKey).toBe(BASE_URL);
      expect(candidate.configuration.token).not.toContain('account-');
      expect(candidate.keyStability).toBe('locatorDerived');
    }
  });

  it.each([
    { scenario: 'alone', healthy: [] },
    { scenario: 'beside a connected account at the same base', healthy: [listedAccount({ accountId: 'healthy' })] },
  ])('reports a signed-out account $scenario as an authentication failure', async ({ healthy }) => {
    const signedOut = { ...listedAccount({ accountId: 'old' }), state: 'reconnectRequired' };
    const result = await runAzureTriageListInstances({
      connectedAccounts: lister({ status: 'complete', accounts: [signedOut, ...healthy] }),
      signal: new AbortController().signal,
    });

    expect(TriageListInstancesResultV1Schema.parse(result)).toEqual(result);
    expect(result).toMatchObject({
      kind: 'complete',
      candidates: healthy.map(({ account }) => ({ binding: { account }, localInstanceKey: BASE_URL })),
      failures: [{
        binding: { account: signedOut.account },
        failure: { class: 'authentication', code: 'azure-devops/account-not-connected' },
      }],
    });
  });

  it('carries every configured-base candidate instead of imposing a local thirty-two-instance ceiling', async () => {
    const result = await runAzureTriageListInstances({
      connectedAccounts: lister({
        status: 'complete',
        accounts: Array.from({ length: 33 }, (_unused, index) => listedAccount({
          accountId: `account-${index + 1}`,
        })),
      }),
      signal: new AbortController().signal,
    });

    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') throw new Error('expected a complete result');
    expect(result.candidates).toHaveLength(33);
  });

  it('maps a truncated listing to incomplete and a listing failure to failed, never complete', async () => {
    const truncated = await runAzureTriageListInstances({
      connectedAccounts: lister({
        status: 'truncated',
        accounts: [listedAccount({ accountId: 'account-1' })],
      }),
      signal: new AbortController().signal,
    });
    expect(TriageListInstancesResultV1Schema.parse(truncated)).toEqual(truncated);
    expect(truncated.kind).toBe('incomplete');
    if (truncated.kind !== 'incomplete') throw new Error('expected incomplete');
    expect(truncated.candidates).toHaveLength(1);
    expect(truncated.failure?.code).toBe('azure-devops/account-listing-truncated');

    const failed = await runAzureTriageListInstances({
      connectedAccounts: lister(new Error('listing unavailable')),
      signal: new AbortController().signal,
    });
    expect(TriageListInstancesResultV1Schema.parse(failed)).toEqual(failed);
    expect(failed.kind).toBe('failed');
  });

  it('names configured modern, legacy and Server deployments', async () => {
    const legacyBase = 'https://acme.visualstudio.com';
    const result = await runAzureTriageListInstances({
      connectedAccounts: lister({
        status: 'complete',
        accounts: [
          listedAccount({ accountId: 'services-account' }),
          listedAccount({ accountId: 'legacy-account', origins: [legacyBase], bases: [legacyBase] }),
          listedAccount({
            accountId: 'server-account',
            displayName: 'Contoso TFS',
            origins: [SERVER_ORIGIN],
            bases: [SERVER_BASE_URL],
          }),
        ],
      }),
      signal: new AbortController().signal,
    });

    expect(TriageListInstancesResultV1Schema.parse(result)).toEqual(result);
    if (result.kind !== 'complete') throw new Error('expected a complete result');
    expect(result.failures).toEqual([]);
    expect(result.candidates.map((candidate) => candidate.localInstanceKey))
      .toEqual([BASE_URL, legacyBase, SERVER_BASE_URL]);
    // The display label is the deployment's own organization or collection segment, and the
    // configured base — never the bare origin — is what the candidate routes and links by.
    expect(result.candidates.map((candidate) => candidate.locator.displayLabel))
      .toEqual(['acme', 'acme', 'DefaultCollection']);
    expect(result.candidates.map((candidate) => candidate.locator.displayPath))
      .toEqual([BASE_URL, legacyBase, SERVER_BASE_URL]);
    for (const candidate of result.candidates) {
      expect(candidate.configuration.token).toContain(candidate.localInstanceKey);
    }
  });

  it('records an exact-binding failure instead of omitting an account with no configured base', async () => {
    const result = await runAzureTriageListInstances({
      connectedAccounts: lister({
        status: 'complete',
        accounts: [listedAccount({ accountId: 'account-1', origins: [], bases: [] })],
      }),
      signal: new AbortController().signal,
    });
    expect(TriageListInstancesResultV1Schema.parse(result)).toEqual(result);
    if (result.kind !== 'complete') throw new Error('expected a complete result');
    expect(result.candidates).toHaveLength(0);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.binding.account.accountId).toBe('account-1');
    expect(result.failures[0]?.failure.code).toBe('azure-devops/configured-base-unavailable');
  });

  it('refuses to mint a candidate from a base that names no organization or collection', async () => {
    // A configured base may legitimately be a bare origin — the host's base normalizer accepts a
    // pathless value — but every Azure DevOps REST path lives beneath an organization (Services) or
    // collection (Server) path segment, so such a base cannot address `_apis/projects` at all.
    // Emitting a candidate anyway would put a row in Settings whose every scan fails with a routing
    // error the user cannot act on; the exact-binding failure names the missing fact instead.
    const result = await runAzureTriageListInstances({
      connectedAccounts: lister({
        status: 'complete',
        accounts: [listedAccount({ accountId: 'account-1', bases: [SERVICES_ORIGIN] })],
      }),
      signal: new AbortController().signal,
    });

    expect(TriageListInstancesResultV1Schema.parse(result)).toEqual(result);
    if (result.kind !== 'complete') throw new Error('expected a complete result');
    expect(result.candidates).toHaveLength(0);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.localInstanceKey).toBe(SERVICES_ORIGIN);
    expect(result.failures[0]?.failure.code).toBe('azure-devops/organization-scope-unavailable');
    expect(result.failures[0]?.failure.class).toBe('unsupportedContract');
  });
});

describe('Azure DevOps Triage scan', () => {
  it('refuses a native credential binding before account or provider access', async () => {
    const recorder = createRecorder(() => page([]));
    const result = await runAzureTriageScan({
      request: {
        v: 1,
        instance: configuredInstance({ binding: {
          purpose: AZURE_DEVOPS_TRIAGE_PURPOSE,
          source: 'native',
          service: accountRef('account-1').service,
        } }),
        page: { kind: 'initial', limit: 30 },
      },
      services: recorder.services,
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ kind: 'failed', failure: { class: 'unsupportedContract' } });
    expect(recorder.materializedAccounts).toEqual([]);
    expect(recorder.urls).toEqual([]);
  });

  it('walks projects, then repositories, then the two viewer lanes, with every URL version-pinned', async () => {
    const recorder = createRecorder(happyPath());
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 32 },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(result.observations).toHaveLength(1);
    const observation = result.observations[0];
    if (observation?.kind !== 'present') throw new Error('expected a present observation');
    expect(observation.localRef.entryId).toBe('17');
    expect(observation.viewer.involvement).toEqual(['author']);

    // Azure has no organization-wide pull-request list: the walk is projects → repositories →
    // per-repository lanes, and both lanes are distinct provider queries.
    expect(recorder.urls.some((url) => url.includes('_apis/projects'))).toBe(true);
    expect(recorder.urls.some((url) => url.includes('_apis/git/repositories?'))).toBe(true);
    expect(recorder.urls.filter((url) => url.includes('searchCriteria.creatorId'))).toHaveLength(1);
    expect(recorder.urls.filter((url) => url.includes('searchCriteria.reviewerId'))).toHaveLength(1);
    expect(recorder.urls.find((url) => url.includes('searchCriteria.creatorId'))).toContain('$top=30');
    for (const url of recorder.urls) expect(url).toContain('api-version=');
    // Every request is built beneath the configured organization base, while the credential is
    // materialized for the bare origin HostAccess admits.
    for (const url of recorder.urls) expect(url.startsWith(`${BASE_URL}/`)).toBe(true);
    expect([...new Set(recorder.materializedOrigins)]).toEqual([SERVICES_ORIGIN]);
    // §3.1/§5: only the exact configured binding account is reauthorized.
    expect(recorder.materializedAccounts).toEqual([accountRef('account-1')]);
    expect(JSON.stringify(result)).not.toContain('Basic');
  });

  it.each([2, 12])('reads one repository inventory per project while walking %i repositories', async (repositoryCount) => {
    const projectIds = [PROJECT_ID, 'abcdef01-2345-4678-9abc-def012345678'];
    const repositoriesByProject = projectIds.map((projectId) => (
      Array.from({ length: repositoryCount }, (_unused, index) => ({
        ...repository(`${String(index + 1).padStart(8, '0')}-2222-4333-8444-555555555555`),
        project: { id: projectId, name: projectId },
        isDisabled: repositoryCount === 12 && index === 0,
      }))
    ));
    const recorder = createRecorder((request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (url.pathname.endsWith('_apis/projects')) {
        const projectIndex = url.searchParams.has('continuationToken') ? 1 : 0;
        return {
          ...page([project(projectIds[projectIndex], projectIds[projectIndex])]),
          headers: projectIndex === 0 ? { 'x-ms-continuationtoken': 'next-project' } : {},
        };
      }
      const projectIndex = projectIds.findIndex((projectId) => url.pathname.includes(projectId));
      if (url.pathname.endsWith('_apis/git/repositories')) {
        return page([...(repositoriesByProject[projectIndex] ?? [])].reverse());
      }
      if (url.pathname.endsWith('/pullrequests')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 64 } },
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({
      kind: 'complete',
      observations: [],
      evidence: repositoryCount === 12
        ? { kind: 'partial', reason: 'lane-unavailable' }
        : { kind: 'walkFinished' },
    });
    for (const [projectIndex, projectId] of projectIds.entries()) {
      const projectUrls = recorder.urls.filter((url) => url.includes(projectId));
      expect(projectUrls.filter((url) => url.includes('_apis/git/repositories?'))).toHaveLength(1);
      const laneUrls = projectUrls.filter((url) => url.includes('searchCriteria.'));
      expect(laneUrls.map((url) => new URL(url).pathname.split('/').at(-2))).toEqual(
        repositoriesByProject[projectIndex]?.filter((row) => !row.isDisabled).flatMap((row) => [row.id, row.id]),
      );
    }
  });

  /**
   * The highest-severity currentness case this source has.
   *
   * A credential is minted for an ORIGIN, and every Azure DevOps Services organization shares
   * `https://dev.azure.com`. So origin admission alone cannot tell an account configured for
   * `…/acme` from that same account reconnected to a different organization: the configured
   * instance keeps routing `…/acme` paths and authorizing them with the new organization's
   * credential. Nothing after discovery looked at the path again.
   */
  it('refuses a configured base its account no longer publishes, before any credential or request', async () => {
    const recorder = createRecorder(happyPath(), {
      // The account was reconnected to another organization. Same host, same admitted origin.
      publishedBases: ['https://dev.azure.com/other-org'],
    });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 32 },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind !== 'failed') throw new Error('a stale configured base must not be read');
    expect(result.failure.code).toBe('azure-devops/configured-base-stale');
    expect(result.failure.class).toBe('unsupportedContract');
    // Zero of both: no credential was minted for the new organization, and no path under the
    // old one was requested.
    expect(recorder.materializedAccounts).toHaveLength(0);
    expect(recorder.urls).toHaveLength(0);
  });

  it('checks configured base currency once at admission rather than re-checking after materialization', async () => {
    let listAccountCalls = 0;
    const recorder = createRecorder(happyPath());
    const baseListAccounts = recorder.services.connectedAccounts.listAccounts.bind(recorder.services.connectedAccounts);
    recorder.services.connectedAccounts.listAccounts = async (...args) => {
      listAccountCalls += 1;
      return baseListAccounts(...args);
    };

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 32 },
      },
      signal: new AbortController().signal,
    });

    expect(result.kind).toBe('complete');
    expect(listAccountCalls).toBe(1);
  });

  it('does not report a configured account disconnected when a truncated listing omitted it', async () => {
    const recorder = createRecorder(happyPath(), {
      accountListing: { status: 'truncated', accounts: [] },
    });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 8 } },
      signal: new AbortController().signal,
    });

    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('expected an attributed incomplete listing');
    expect(result.failure.code).toBe('azure-devops/configured-account-listing-truncated');
    expect(result.failure.class).toBe('transient');
    expect(result.failure.code).not.toBe('azure-devops/configured-account-unavailable');
    expect(recorder.materializedAccounts).toHaveLength(0);
  });

  it('walks an Azure DevOps Server collection base while still authorizing by its bare origin', async () => {
    // Server differs from Services only in the base the user configured: an arbitrary host plus a
    // case-bearing collection path. Nothing classifies the deployment; the same walk runs beneath
    // whichever base the account published.
    const recorder = createRecorder(happyPath());
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance({
          localInstanceKey: SERVER_BASE_URL,
          configuration: encodeAzureSourceConfiguration(configuredOrigin(SERVER_BASE_URL)),
        }),
        page: { kind: 'initial', limit: 32 },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(result.observations).toHaveLength(1);
    expect(recorder.urls.length).toBeGreaterThan(0);
    for (const url of recorder.urls) expect(url.startsWith(`${SERVER_BASE_URL}/`)).toBe(true);
    // The collection path routes; it is never folded into the origin the host admits.
    expect([...new Set(recorder.materializedOrigins)]).toEqual([SERVER_ORIGIN]);
  });

  it('attributes a failed repository frontier as partial health rather than an empty lane', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) {
        return { status: 403, body: { message: 'Access denied.', typeKey: 'AccessDenied' } };
      }
      throw new Error(`unexpected request: ${request.url}`);
    });
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 32 } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('expected failed');
    expect(result.failure.class).toBe('permission');
    expect(recorder.urls.some((url) => url.includes('searchCriteria'))).toBe(false);
  });

  it('keeps already-observed rows and reports partial when a later frontier read fails', async () => {
    const secondProjectId = 'abcdef01-2345-4678-9abc-def012345678';
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) {
        return request.url.includes('continuationToken=')
          ? page([project(secondProjectId, 'Billing')])
          : { ...page([project()]), headers: { 'x-ms-continuationtoken': 'next-project' } };
      }
      if (request.url.includes('_apis/git/repositories?')) {
        return request.url.includes(secondProjectId)
          ? { status: 500, body: { message: 'Server error.' } }
          : page([repository()]);
      }
      if (request.url.includes('searchCriteria.creatorId')) return page([pullRequest(17)]);
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 32 } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind === 'failed') throw new Error('a partial read must not discard observations');
    expect(result.observations).toHaveLength(1);
    expect(result.evidence.kind).toBe('partial');
  });

  it('reports moving offset-paging once a lane needed more than one page', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        const skip = Number(new URL(request.url).searchParams.get('$skip') ?? '0');
        return skip === 0
          ? page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
            pullRequest(100 + index)
          )))
          : skip === FULL_PAGE_FIXTURE_SIZE ? page([pullRequest(200)]) : page([]);
      }
      if (request.url.includes('searchCriteria.reviewerId')) {
        const skip = Number(new URL(request.url).searchParams.get('$skip') ?? '0');
        return skip === 0
          ? page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
            pullRequest(500 + index)
          )))
          : page([]);
      }
      throw new Error(`unexpected request: ${request.url}`);
    });
    const first = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 64 } },
      signal: new AbortController().signal,
    });
    if (first.kind !== 'page') throw new Error('expected a resumable first page');
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: first.continuation },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(first.observations).toHaveLength(60);
    expect(result.observations).toHaveLength(1);
    // $top/$skip over a mutating list skips and duplicates by construction, so a lane that
    // needed a second page can only claim `moving`.
    expect(result.evidence.kind).toBe('moving');
    const advanced = recorder.urls.filter((url) => (
      url.includes('searchCriteria.creatorId') && url.includes('$skip=30')
    ));
    expect(advanced.length).toBe(1);
  });

  it('reports a single-page lane as a finished walk rather than moving', async () => {
    const recorder = createRecorder(happyPath());
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 64 } },
      signal: new AbortController().signal,
    });
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(result.evidence.kind).toBe('walkFinished');
  });

  it('keeps reporting a walk as moving after the repository that offset-paged is behind it', async () => {
    // `sources/SCM.md` §6.5: the frontier's lanes hold only the repository being walked now, so
    // the moment the walk advances past the repository whose lane offset-paged, the sticky set is
    // the only record that this walk paged an offset at all. A per-call evidence computation
    // reports `walkFinished` here, because the call that settles the walk never paged itself.
    const SECOND_REPOSITORY_ID = 'ffb7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) {
        return page([repository(), repository(SECOND_REPOSITORY_ID, 'billing')]);
      }
      const walkingSecond = request.url.includes(SECOND_REPOSITORY_ID);
      if (request.url.includes('searchCriteria.creatorId')) {
        if (walkingSecond) {
          return page([
            pullRequest(900, { repository: repository(SECOND_REPOSITORY_ID, 'billing') }),
          ]);
        }
        const skip = Number(new URL(request.url).searchParams.get('$skip') ?? '0');
        return skip === 0
          ? page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
            pullRequest(100 + index)
          )))
          : skip === FULL_PAGE_FIXTURE_SIZE ? page([pullRequest(200)]) : page([]);
      }
      if (request.url.includes('searchCriteria.reviewerId')) {
        if (walkingSecond) return page([]);
        const skip = Number(new URL(request.url).searchParams.get('$skip') ?? '0');
        return skip === 0
          ? page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
            pullRequest(500 + index)
          )))
          : page([]);
      }
      throw new Error(`unexpected request: ${request.url}`);
    });

    const first = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 64 } },
      signal: new AbortController().signal,
    });
    if (first.kind !== 'page') throw new Error('expected a resumable first page');
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: first.continuation },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(result.kind).toBe('complete');
    expect(recorder.urls.some((url) => url.includes(SECOND_REPOSITORY_ID))).toBe(true);
    expect(result.evidence).toEqual({ kind: 'moving', reason: 'offset-paging' });
  });

  it('keeps one native page geometry across calls instead of shrinking top to the remainder', async () => {
    // `sources/SCM.md` §2.8b: lane selection is round-robin over the lanes still open — one
    // native page from each open lane before any lane deep-pages again. With a first lane that
    // always has another page, a first-open-lane walk never reaches the reviewer lane at all.
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        return page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
          pullRequest(100 + index)
        )));
      }
      if (request.url.includes('searchCriteria.reviewerId')) {
        const top = Number(new URL(request.url).searchParams.get('$top'));
        return page(Array.from({ length: top }, (_unused, index) => (
          pullRequest(500 + index)
        )));
      }
      throw new Error(`unexpected request: ${request.url}`);
    });

    // Two native pages leave a four-row remainder. The source must stop without shrinking
    // `$top`, then resume the next lane at the same provider-native geometry.
    const first = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 64 } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(first)).toEqual(first);
    if (first.kind !== 'page') throw new Error('expected a resumable first page');
    expect(recorder.urls.filter((url) => url.includes('searchCriteria.creatorId'))).toHaveLength(1);
    expect(recorder.urls.filter((url) => url.includes('searchCriteria.reviewerId'))).toHaveLength(1);
    expect(recorder.urls.find((url) => url.includes('searchCriteria.creatorId'))).toContain('$top=30');
    expect(recorder.urls.find((url) => url.includes('searchCriteria.reviewerId'))).toContain('$top=30');
    expect(JSON.parse(first.continuation.token)).toMatchObject({
      scanLimit: 64,
      nativePageSize: 30,
    });

    const resumed = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        const top = Number(new URL(request.url).searchParams.get('$top'));
        return page(Array.from({ length: top }, (_unused, index) => pullRequest(700 + index)));
      }
      throw new Error(`unexpected request: ${request.url}`);
    });
    const second = await runAzureTriageScan({
      services: resumed.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: first.continuation },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(second)).toEqual(second);
    expect(resumed.urls.find((url) => url.includes('searchCriteria.creatorId')))
      .toContain('$top=30');
  });

  it('refuses provider overdelivery before advancing the fixed native frontier', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        return page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE + 1 }, (_unused, index) => (
          pullRequest(100 + index)
        )));
      }
      if (request.url.includes('searchCriteria.reviewerId')) {
        return page([]);
      }
      throw new Error(`unexpected request: ${request.url}`);
    });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 64 } },
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({
      kind: 'failed',
      failure: {
        class: 'unsupportedContract',
        code: 'azure-devops/provider-overdelivery',
      },
    });
    expect(recorder.urls.some((url) => url.includes('%24skip=30') || url.includes('$skip=30'))).toBe(false);
  });

  it('refuses a continuation replayed against another configured base before provider reads', async () => {
    const firstRecorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        return page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
          pullRequest(100 + index)
        )));
      }
      throw new Error(`unexpected request: ${request.url}`);
    });
    const first = await runAzureTriageScan({
      services: firstRecorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: FULL_PAGE_FIXTURE_SIZE },
      },
      signal: new AbortController().signal,
    });
    if (first.kind !== 'page') throw new Error('expected a continuation page');

    const replay = createRecorder(() => {
      throw new Error('a foreign continuation must be refused before provider reads');
    });
    const result = await runAzureTriageScan({
      services: replay.services,
      request: {
        v: 1,
        instance: configuredInstance({
          localInstanceKey: SERVER_BASE_URL,
          configuration: encodeAzureSourceConfiguration(configuredOrigin(SERVER_BASE_URL)),
        }),
        page: { kind: 'continuation', continuation: first.continuation },
      },
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({
      kind: 'failed',
      failure: { class: 'unsupportedContract', code: 'azure-devops/continuation-undecodable' },
    });
    expect(replay.urls).toEqual([]);
    expect(replay.materializedAccounts).toEqual([]);
  });

  it('resumes the lane rotation the continuation carried instead of restarting at the first lane', async () => {
    // The rotation position is serialized precisely because a walk this deep spans pages: with a
    // budget that admits exactly one native page per call, a resumed walk that restarted at lane
    // zero would re-query the authored lane on every call and never reach the reviewer lane —
    // which is the same monopoly the in-call round-robin exists to prevent.
    const respond = (request: AzureDevOpsHttpRequest): Route => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        return page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
          pullRequest(100 + index)
        )));
      }
      if (request.url.includes('searchCriteria.reviewerId')) {
        return page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
          pullRequest(500 + index)
        )));
      }
      throw new Error(`unexpected request: ${request.url}`);
    };

    const first = createRecorder(respond);
    const firstResult = await runAzureTriageScan({
      services: first.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: FULL_PAGE_FIXTURE_SIZE },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(firstResult)).toEqual(firstResult);
    if (firstResult.kind !== 'page') throw new Error('expected a resumable page');
    expect(first.urls.filter((url) => url.includes('searchCriteria.creatorId'))).toHaveLength(1);
    expect(first.urls.filter((url) => url.includes('searchCriteria.reviewerId'))).toHaveLength(0);

    const second = createRecorder(respond);
    const secondResult = await runAzureTriageScan({
      services: second.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: firstResult.continuation },
      },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(secondResult)).toEqual(secondResult);
    if (secondResult.kind === 'failed') {
      throw new Error(`unexpected failure: ${secondResult.failure.code}`);
    }
    expect(second.urls.filter((url) => url.includes('searchCriteria.reviewerId'))).toHaveLength(1);
    expect(second.urls.filter((url) => url.includes('searchCriteria.creatorId'))).toHaveLength(0);
    const resumedIds = secondResult.observations.map((observation) => (
      observation.kind === 'present' ? Number(observation.localRef.entryId) : -1
    ));
    expect(resumedIds.every((entryId) => entryId >= 500 && entryId < 600)).toBe(true);
  });

  it('keeps resumed lane offsets bound to the active repository when another repository is inserted', async () => {
    const INSERTED_REPOSITORY_ID = '11111111-2222-4333-8444-555555555555';
    const first = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        return page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
          pullRequest(100 + index)
        )));
      }
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });
    const firstResult = await runAzureTriageScan({
      services: first.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: FULL_PAGE_FIXTURE_SIZE },
      },
      signal: new AbortController().signal,
    });
    if (firstResult.kind !== 'page') throw new Error('expected a resumable first page');

    const second = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/git/repositories?')) {
        return page([
          repository(INSERTED_REPOSITORY_ID, 'inserted'),
          repository(),
        ]);
      }
      if (request.url.includes('searchCriteria.creatorId')) return page([]);
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });
    const secondResult = await runAzureTriageScan({
      services: second.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: firstResult.continuation },
      },
      signal: new AbortController().signal,
    });

    if (secondResult.kind === 'failed') throw new Error(secondResult.failure.code);
    const firstResumedLaneUrl = second.urls.find((url) => url.includes('searchCriteria.'));
    expect(firstResumedLaneUrl).toContain(REPOSITORY_ID);
    expect(firstResumedLaneUrl).toContain('searchCriteria.reviewerId');
    expect(firstResumedLaneUrl).not.toContain(INSERTED_REPOSITORY_ID);
  });

  it('does not replay an inserted repository when the active continuation repository disappeared', async () => {
    const INSERTED_REPOSITORY_ID = '11111111-2222-4333-8444-555555555555';
    const LATER_REPOSITORY_ID = 'ffb7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
    const first = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        return page(Array.from({ length: FULL_PAGE_FIXTURE_SIZE }, (_unused, index) => (
          pullRequest(100 + index)
        )));
      }
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });
    const firstResult = await runAzureTriageScan({
      services: first.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: FULL_PAGE_FIXTURE_SIZE },
      },
      signal: new AbortController().signal,
    });
    if (firstResult.kind !== 'page') throw new Error('expected a resumable first page');

    const second = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/git/repositories?')) {
        return page([
          repository(INSERTED_REPOSITORY_ID, 'inserted'),
          repository(LATER_REPOSITORY_ID, 'later'),
        ]);
      }
      if (request.url.includes('searchCriteria.creatorId')) return page([]);
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });
    const secondResult = await runAzureTriageScan({
      services: second.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: firstResult.continuation },
      },
      signal: new AbortController().signal,
    });

    if (secondResult.kind === 'failed') throw new Error(secondResult.failure.code);
    expect(secondResult.evidence).toMatchObject({ kind: 'partial', reason: 'lane-unresolved' });
    const firstResumedLaneUrl = second.urls.find((url) => url.includes('searchCriteria.'));
    expect(firstResumedLaneUrl).toContain(LATER_REPOSITORY_ID);
    expect(second.urls.some((url) => url.includes(INSERTED_REPOSITORY_ID))).toBe(false);
  });

  it('charges the page budget in raw provider rows so omitted rows cannot overfill the page', async () => {
    // `sources/SCM.md` §6.5 budget accounting: an undecodable pull-request row has still
    // consumed provider position, so it costs budget and appears in `omittedItemCount`.
    // Charging only mapped observations lets a lane of undecodable rows leave the budget
    // unspent, after which the next page overfills and CONTRACT §5.1 rejects the whole result.
    const undecodableRow = { pullRequestId: null, repository: { id: REPOSITORY_ID } };
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        const skip = Number(new URL(request.url).searchParams.get('$skip') ?? '0');
        return skip === 0
          ? page(Array.from({ length: 4 }, () => undecodableRow))
          : page(Array.from({ length: 4 }, (_unused, index) => pullRequest(700 + index)));
      }
      if (request.url.includes('searchCriteria.reviewerId')) {
        return page(Array.from({ length: 4 }, (_unused, index) => pullRequest(800 + index)));
      }
      throw new Error(`unexpected request: ${request.url}`);
    });

    const limit = 4;
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    const omitted = result.evidence.kind === 'partial' ? result.evidence.omittedItemCount ?? 0 : 0;
    expect(omitted).toBe(4);
    expect(result.observations.length + omitted).toBeLessThanOrEqual(limit);
  });

  it('keeps every valid sibling when a provider page contains independently malformed pull requests', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) return page([
        pullRequest(701), { pullRequestId: null, repository: { id: REPOSITORY_ID } },
        pullRequest(702), pullRequest(703, { repository: { id: null } }),
      ]);
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });
    const result = TriageScanResultV1Schema.parse(await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 4 } },
      signal: new AbortController().signal,
    }));
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(result.observations.map(row => row.localRef.entryId)).toEqual(['701', '702']);
    expect(result.evidence).toMatchObject({ kind: 'partial', omittedItemCount: 2 });
  });

  it('attributes an undecodable repository row as partial health without charging the entry omission count', async () => {
    // A repository is a scope the walk could not enter, not an entry it omitted: the number of
    // pull requests lost is unknown, and counting it as an omitted entry would break the
    // `observations.length + omittedItemCount <= limit` bound the target enforces. The reason
    // name is `sources/SCM.md` §2.8b's closed sticky vocabulary — the same one Bitbucket's
    // bespoke repository-enumeration boolean folded into — rather than a source-local word.
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) {
        return page([repository(), { id: 'not-a-guid', name: 'broken' }]);
      }
      if (request.url.includes('searchCriteria.creatorId')) return page([pullRequest(17)]);
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 1 } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind === 'failed') throw new Error(`unexpected failure: ${result.failure.code}`);
    expect(result.evidence.kind).toBe('partial');
    if (result.evidence.kind !== 'partial') throw new Error('expected partial evidence');
    expect(result.evidence.reason).toBe('repository-enumeration-incomplete');
    expect(result.evidence.omittedItemCount).toBeUndefined();
    expect(result.observations.length).toBeLessThanOrEqual(1);
  });

  it('binds the submitted limit into the continuation and restarts on an undecodable token', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) {
        const token = new URL(request.url).searchParams.get('continuationToken');
        return token === null
          ? { headers: { 'x-ms-continuationtoken': 'project-2' }, body: { count: 1, value: [project()] } }
          : page([]);
      }
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) {
        return page(Array.from({ length: 2 }, (_unused, index) => pullRequest(300 + index)));
      }
      if (request.url.includes('searchCriteria.reviewerId')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });

    const first = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 2 } },
      signal: new AbortController().signal,
    });
    expect(TriageScanResultV1Schema.parse(first)).toEqual(first);
    if (first.kind !== 'page') throw new Error('a saturated projection budget must return a page');
    expect(first.observations).toHaveLength(2);
    expect(first.continuation.token).not.toContain('Basic');
    expect(first.continuation.token).not.toContain('account-1');

    const rejected = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'continuation', continuation: { v: 1, token: '{"v":9}' } },
      },
      signal: new AbortController().signal,
    });
    expect(rejected.kind).toBe('failed');
    if (rejected.kind !== 'failed') throw new Error('expected failed');
    expect(rejected.failure.class).toBe('unsupportedContract');
  });

  it('settles partial when Azure repeats the project position just consumed', async () => {
    let projectReads = 0;
    const repeated = 'same-project-position';
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) {
        projectReads += 1;
        if (projectReads > 2) throw new Error('the repeated project position must not spin');
        return {
          headers: { 'x-ms-continuationtoken': repeated },
          body: {
            count: 1,
            value: [project(
              projectReads === 1
                ? PROJECT_ID
                : '6feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5e',
              `Project ${String(projectReads)}`,
            )],
          },
        };
      }
      if (request.url.includes('_apis/git/repositories?')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 8 } },
      signal: new AbortController().signal,
    });

    expect(projectReads).toBe(2);
    expect(result.kind).toBe('complete');
    if (result.kind === 'failed') throw new Error('the walk should settle with evidence');
    expect(result.evidence).toMatchObject({ kind: 'partial', reason: 'lane-unresolved' });
  });

  it('settles partial when Azure cycles between previously consumed project positions', async () => {
    const issued = ['project-a', 'project-b', 'project-a'] as const;
    let projectReads = 0;
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) {
        if (projectReads >= issued.length) throw new Error('the project-position cycle must settle');
        const continuationToken = issued[projectReads];
        projectReads += 1;
        return {
          headers: { 'x-ms-continuationtoken': continuationToken },
          body: {
            count: 1,
            value: [project(
              `${String(projectReads)}feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d`,
              `Project ${String(projectReads)}`,
            )],
          },
        };
      }
      if (request.url.includes('_apis/git/repositories?')) return page([]);
      throw new Error(`unexpected request: ${request.url}`);
    });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 8 } },
      signal: new AbortController().signal,
    });

    expect(projectReads).toBe(3);
    if (result.kind === 'failed') throw new Error('the walk should settle with evidence');
    expect(result.evidence).toMatchObject({ kind: 'partial', reason: 'lane-unresolved' });
  });

  it('settles a throttled provider response as failed with its own absolute deadline', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) {
        return { status: 429, headers: { 'retry-after': '30' }, body: { message: 'Throttled.' } };
      }
      throw new Error(`unexpected request: ${request.url}`);
    }, { now: 1_760_000_000_000 });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 8 } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    if (result.kind !== 'failed') throw new Error('expected failed');
    expect(result.failure.class).toBe('rateLimit');
    expect(result.failure.retryNotBeforeMs).toBe(1_760_000_030_000);
  });

  it('still reports the provider retry deadline when a lane throttles after observed rows', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) return page([pullRequest(17)]);
      if (request.url.includes('searchCriteria.reviewerId')) {
        return { status: 429, headers: { 'retry-after': '60' }, body: { message: 'Throttled.' } };
      }
      throw new Error(`unexpected request: ${request.url}`);
    }, { now: 1_760_000_000_000 });

    // Wide enough that the reviewer lane is actually reached after the authored lane's row,
    // rather than the walk settling on its own projection budget first.
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 32 } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    // `CONTRACT.md` §5.1/§5.2: no successful arm can express a retry deadline, so settling this
    // walk as a partial `complete` would silently delete the provider's own retry floor.
    if (result.kind !== 'failed') throw new Error('a throttled walk must state its retry floor');
    expect(result.failure.class).toBe('rateLimit');
    expect(result.failure.retryNotBeforeMs).toBe(1_760_000_060_000);
  });

  it('still fails a lane throttled after observed rows when no header states a deadline', async () => {
    const recorder = createRecorder((request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('_apis/projects')) return page([project()]);
      if (request.url.includes('_apis/git/repositories?')) return page([repository()]);
      if (request.url.includes('searchCriteria.creatorId')) return page([pullRequest(17)]);
      if (request.url.includes('searchCriteria.reviewerId')) {
        // Azure throttles without `Retry-After` and without a usable reset header.
        return { status: 429, headers: {}, body: { message: 'Throttled.' } };
      }
      throw new Error(`unexpected request: ${request.url}`);
    }, { now: 1_760_000_000_000 });

    const result = await runAzureTriageScan({
      services: recorder.services,
      request: { v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 32 } },
      signal: new AbortController().signal,
    });

    expect(TriageScanResultV1Schema.parse(result)).toEqual(result);
    // Being throttled and being told when to come back are separate facts. The
    // resolver correctly invents no deadline here, and that absence must not
    // convert a rate limit into a partial success the next view retries at once.
    if (result.kind !== 'failed') throw new Error('a throttled walk must state its rate limit');
    expect(result.failure.class).toBe('rateLimit');
    expect(result.failure.retryNotBeforeMs).toBeUndefined();
  });

  it('refuses a configuration token that does not decode rather than guessing a route', async () => {
    const recorder = createRecorder(happyPath());
    const result = await runAzureTriageScan({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance({ configuration: { v: 1, token: '{"v":1,"baseUrl":"nope"}' } }),
        page: { kind: 'initial', limit: 8 },
      },
      signal: new AbortController().signal,
    });
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('expected failed');
    expect(result.failure.class).toBe('unsupportedContract');
    expect(recorder.urls).toHaveLength(0);
  });
});

describe('Azure DevOps Triage get', () => {
  function pullRequestRoute(response: Route): (request: AzureDevOpsHttpRequest) => Route {
    return (request) => {
      if (request.url.includes('_apis/connectionData')) return { body: CONNECTION_DATA };
      if (request.url.includes('/pullrequests/')) return response;
      throw new Error(`unexpected request: ${request.url}`);
    };
  }

  const localRef = {
    kindId: 'pull-request',
    collisionScope: '',
    entryId: '17',
  };

  async function get(route: (request: AzureDevOpsHttpRequest) => Route, scope: string) {
    const recorder = createRecorder(route);
    const result = await runAzureTriageGet({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        localRef: { ...localRef, collisionScope: scope },
        lastKnownLocator: { v: 1, routingToken: 'acme/Payments/checkout' },
      },
      signal: new AbortController().signal,
    });
    return { result, recorder };
  }

  function scopeFor(base = BASE_URL): string {
    const origin = configuredOrigin(base);
    return `azure-devops:${encodeBase64UrlForTest(origin.baseUrl)}:${REPOSITORY_ID}`;
  }

  function encodeBase64UrlForTest(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64url');
  }

  it('returns the exact input local ref as present and never absent for an ambiguous 404', async () => {
    const present = await get(pullRequestRoute({ body: pullRequest(17) }), scopeFor());
    expect(TriageGetResultV1Schema.parse(present.result)).toEqual(present.result);
    expect(present.result.kind).toBe('present');
    expect(present.result.localRef).toEqual({ ...localRef, collisionScope: scopeFor() });
    // A supplied locator selects the project/repository route.
    expect(present.recorder.urls.join('\n')).toContain(
      '/Payments/_apis/git/repositories/checkout/pullrequests/17?',
    );

    const missing = await get(
      pullRequestRoute({ status: 404, body: { message: 'Not found.', typeKey: 'NotFound' } }),
      scopeFor(),
    );
    expect(TriageGetResultV1Schema.parse(missing.result)).toEqual(missing.result);
    // Azure documents 404 as nonexistent OR not permitted to view; concluding absence would
    // delete a row the user simply cannot see.
    expect(missing.result.kind).toBe('unresolved');
    if (missing.result.kind !== 'unresolved') throw new Error('expected unresolved');
    expect(missing.result.failure.code).toBe('azure-devops/not-found-or-forbidden');
  });

  it('names the exact comparison a Review of this pull request reads', async () => {
    const pinned = { baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) };
    const { result } = await get(pullRequestRoute({ body: pullRequest(17, {
      lastMergeSourceCommit: { commitId: pinned.headOid }, lastMergeTargetCommit: { commitId: pinned.baseOid },
    }) }), scopeFor());
    if (result.kind !== 'present') throw new Error('expected present');
    expect(result.comparisonSource).toMatchObject({ kind: 'pullRequest', locator: {
      providerId: 'azure-devops', repository: 'acme/Payments/checkout', number: 17, ...pinned,
      sourceAction: { action: { localId: 'triage-list-iteration-changes' }, input: { comparison: pinned } },
    } });
  });

  it('reports no involvement for a viewer who neither authored nor was asked to review', async () => {
    const { result } = await get(
      pullRequestRoute({
        body: pullRequest(17, { createdBy: { id: '11111111-2222-4333-8444-555555555555' } }),
      }),
      scopeFor(),
    );
    expect(TriageGetResultV1Schema.parse(result)).toEqual(result);
    if (result.kind !== 'present') throw new Error('expected present');
    expect(result.viewer.involvement).toEqual([]);
  });

  it('maps a non-zero returned reviewer vote to participating and retains the native vote fact', async () => {
    const { result } = await get(
      pullRequestRoute({
        body: pullRequest(17, {
          createdBy: { id: '11111111-2222-4333-8444-555555555555' },
          reviewers: [{ id: VIEWER_ID, displayName: 'Ada', vote: 10, isRequired: true }],
        }),
      }),
      scopeFor(),
    );
    if (result.kind !== 'present') throw new Error('expected present');
    expect(result.viewer.involvement).toEqual(['participating']);
    expect(result.snapshot.facts.map((fact) => fact.id)).toContain('azure-devops/reviewer-vote');
  });

  it('refuses a local ref minted against a different configured base without calling the provider', async () => {
    const { result, recorder } = await get(
      pullRequestRoute({ body: pullRequest(17) }),
      scopeFor('https://dev.azure.com/other'),
    );
    expect(TriageGetResultV1Schema.parse(result)).toEqual(result);
    if (result.kind !== 'unresolved') throw new Error('expected unresolved');
    expect(result.failure.class).toBe('unsupportedContract');
    expect(recorder.urls).toHaveLength(0);
  });

  it('refuses a response whose repository or number is not the one that was requested', async () => {
    const { result } = await get(
      pullRequestRoute({
        body: pullRequest(18, { repository: repository('11111111-2222-4333-8444-555555555555') }),
      }),
      scopeFor(),
    );
    if (result.kind !== 'unresolved') throw new Error('expected unresolved');
    expect(result.failure.class).toBe('unsupportedContract');
  });

  it('refuses a malformed supplied locator before contacting the provider', async () => {
    const recorder = createRecorder(pullRequestRoute({ body: pullRequest(17) }));
    const result = await runAzureTriageGet({
      services: recorder.services,
      request: {
        v: 1,
        instance: configuredInstance(),
        localRef: { ...localRef, collisionScope: scopeFor() },
        lastKnownLocator: { v: 1, routingToken: 'malformed' },
      },
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({
      kind: 'unresolved',
      failure: { code: 'azure-devops/pull-request-route-unavailable' },
    });
    expect(recorder.urls).toHaveLength(0);
  });
});

describe('Azure DevOps review-workspace preparation', () => {
  it('retains typed HTTP refusal at the source result', async () => {
    const failure = new PluginError({ code: 'plugin_http_origin_denied', details: { requestId: 'request-azure-http' } });
    const recorder = createRecorder(() => { throw failure; });
    const result = TriagePrepareReviewWorkspaceResultV1Schema.parse(await runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, vi.fn()), request: input(), signal: new AbortController().signal,
    }));
    expect(result).toMatchObject({ kind: 'unavailable', reason: 'account', failure: { code: failure.code, requestId: 'request-azure-http' } });
  });

  function scopeFor(base = BASE_URL): string {
    const origin = configuredOrigin(base);
    return `azure-devops:${Buffer.from(origin.baseUrl, 'utf8').toString('base64url')}:${REPOSITORY_ID}`;
  }

  function input(overrides: Partial<TriagePrepareReviewWorkspaceInputV1> = {}) {
    const instance = configuredInstance();
    return {
      v: 1 as const,
      instance,
      entryRef: {
        source: instance.instance.source,
        kindId: 'pull-request',
        collisionScope: scopeFor(),
        entryId: '17',
      },
      lastKnownLocator: { v: 1, routingToken: 'acme/Payments/checkout' },
      observed: {
        baseSha: 'a1b2c3d4e5f6789012345678901234567890abcd',
        headSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
        nativeRevision: 'b3f1c0a9d2e4789012345678901234567890abcd',
        observedAtMs: 1_760_000_000_000,
      },
      workspace: {
        serverId: 'server-1',
        machineId: 'machine-1',
        rootPath: '/selected/workspace',
      },
      ...overrides,
    } satisfies TriagePrepareReviewWorkspaceInputV1;
  }

  function workspaceServices(
    recorder: Recorder,
    execute: ReturnType<typeof vi.fn>,
  ) {
    return {
      ...recorder.services,
      actions: { execute } as unknown as ActionsService,
    };
  }

  it('reopens and prepares a discovered pull request using the exact project name', async () => {
    const name = 'Payments  Platform';
    const repositoryKey = `acme/${name}/checkout`;
    const cloneUrl = `${BASE_URL}/Payments%20%20Platform/_git/checkout`;
    const namedRepository = { ...repository(), project: project(PROJECT_ID, name), webUrl: cloneUrl, remoteUrl: cloneUrl };
    const observed = input().observed;
    const resource = pullRequest(17, {
      repository: namedRepository, sourceRepository: namedRepository,
      lastMergeSourceCommit: { commitId: observed.headSha }, lastMergeTargetCommit: { commitId: observed.baseSha },
    });
    const exactRoute = '/Payments%20%20Platform/_apis/git/repositories/checkout/pullrequests/17?';
    const coldRoute = `/_apis/git/repositories/${REPOSITORY_ID}/pullrequests/17?`;
    const recorder = createRecorder((request) => {
      const { url } = request;
      if (url.includes('_apis/projects')) return page([project(PROJECT_ID, name)]);
      if (url.includes('_apis/git/repositories?')) return page([namedRepository]);
      if (url.includes('searchCriteria.creatorId') || url.includes('searchCriteria.reviewerId') || url.includes('_apis/connectionData')) {
        return happyPath({ authored: [resource] })(request);
      }
      if (url.includes(exactRoute) || url.includes(coldRoute)) return { body: resource };
      return { status: 404, body: {} };
    });
    const instance = configuredInstance();
    const signal = new AbortController().signal;
    const scanned = TriageScanResultV1Schema.parse(await runAzureTriageScan({
      request: { v: 1, instance, page: { kind: 'initial', limit: 32 } }, services: recorder.services, signal,
    }));
    const found = scanned.kind === 'failed' ? null : scanned.observations[0];
    if (found?.kind !== 'present') throw new Error('Expected the scanned pull request');
    const checkout = normalizeScmHostingRepositoryIdentity({ kind: 'azure-devops', deployment: BASE_URL, repository: repositoryKey });
    expect.soft(found.locator.routingToken).toBe(repositoryKey);
    expect.soft(found.repository).toEqual(checkout);

    const getInput = { v: 1 as const, instance, localRef: found.localRef };
    const opened = await runAzureTriageGet({ services: recorder.services, signal, request: {
      ...getInput, lastKnownLocator: found.locator,
    } });
    expect.soft(opened).toMatchObject({ kind: 'present', repository: checkout, viewer: { accountName: 'Ada' } });
    const execute = vi.fn(async () => ({
      success: true, targetPath: '/selected/workspace/review', branchName: 'review', created: true,
      currentness: { kind: 'currentAtObservedHead' },
    }));
    const prepared = TriagePrepareReviewWorkspaceResultV1Schema.parse(await runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute), signal,
      request: input({ entryRef: { source: instance.instance.source, ...found.localRef }, lastKnownLocator: found.locator }),
    }));
    expect.soft(prepared).toMatchObject({ kind: 'prepared' });
    expect.soft(execute).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      sourceTip: expect.objectContaining({ repository: expect.objectContaining({ repository: repositoryKey }) }),
    }), expect.anything());
    expect.soft(recorder.urls.filter(url => url.includes(exactRoute))).toHaveLength(2);
    await expect(runAzureTriageGet({ services: recorder.services, signal, request: getInput }))
      .resolves.toMatchObject({ kind: 'present', repository: checkout });
    expect(recorder.urls.at(-1)).toContain(coldRoute);
  });

  it('prepares and verifies each Azure push at its recorded head after a newer push', async () => {
    const targetTip = 'a'.repeat(40);
    const queuedHead = 'b'.repeat(40);
    const liveHead = 'c'.repeat(40);
    const commonCommit = 'd'.repeat(40);
    const source = { repository: { baseUrl: BASE_URL, id: REPOSITORY_ID }, changes: 'sourceBranch' } as const;
    const resource = (head: string) => pullRequest(17, {
      sourceRepository: { ...repository(), remoteUrl: `${BASE_URL}/Payments/_git/checkout` },
      lastMergeSourceCommit: { commitId: head },
      lastMergeTargetCommit: { commitId: targetTip },
    });
    const target = (head: string, id: string) => {
      const delivery = normalizeAzureDevOpsWebhookDelivery(new TextEncoder().encode(JSON.stringify({
        id, publisherId: 'tfs', eventType: 'git.pullrequest.updated', createdDate: '2026-11-17T15:36:00Z',
        resource: resource(head),
      })), source);
      if (!delivery || delivery.payload.reviewTarget.comparisonSource.kind !== 'pullRequest') {
        throw new Error('Expected Azure source-branch delivery with a pull request target');
      }
      return delivery.payload.reviewTarget;
    };
    const queued = target(queuedHead, 'a0a0a0a0-bbbb-cccc-dddd-e1e1e1e1e1e1');
    const live = target(liveHead, 'a0a0a0a0-bbbb-cccc-dddd-e1e1e1e1e1e2');
    const iterations = [queuedHead, liveHead].map((head, index) => ({
      id: index + 1, sourceRefCommit: { commitId: head }, commonRefCommit: { commitId: commonCommit },
    }));
    const recorder = createRecorder(({ url }) => url.includes('/iterations?')
      ? page(iterations)
      : { body: resource(liveHead) });
    const path = '/selected/workspace/review';
    const execute = vi.fn(async (_id: string, request: {
      verification?: unknown; sourceTip: { sourceHeadSha: string };
    }) => request.verification
      ? { success: true, verification: { targetPath: path, sourceHeadSha: request.sourceTip.sourceHeadSha } }
      : { success: true, targetPath: path, branchName: 'review', created: true,
        currentness: { kind: 'currentAtObservedHead' } });
    const services = workspaceServices(recorder, execute);
    const signal = new AbortController().signal;
    for (const [event, expectedHead] of [[queued, queuedHead], [live, liveHead]] as const) {
      expect(event.occurrenceNativeRevision).toBe(expectedHead);
      const request = input({
        entryRef: event.entryRef, lastKnownLocator: event.lastKnownLocator,
        observed: { ...input().observed, baseSha: targetTip, headSha: expectedHead,
          nativeRevision: event.occurrenceNativeRevision!, pinnedOccurrence: true },
      });
      const result = TriagePrepareReviewWorkspaceResultV1Schema.parse(
        await runAzureTriagePrepareReviewWorkspace({ services, request, signal }),
      );
      expect(result).toMatchObject({ kind: 'prepared', comparisonSource: { kind: 'pullRequest', locator: {
        baseOid: targetTip, headOid: expectedHead,
        sourceAction: { input: { comparison: { baseOid: targetTip, headOid: expectedHead } } },
      } } });
      expect(execute).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
        sourceTip: expect.objectContaining({ sourceHeadSha: expectedHead, fetchRef: expectedHead }),
      }), expect.anything());
      await expect(runAzureTriageVerifyReviewWorkspace({
        services, signal, request: { ...request, prepared: { repositoryPath: path, pullRequest: { number: 17 } } },
      })).resolves.toMatchObject({ kind: 'verified' });
    }
    const { observed } = input();
    const old = { ...observed, baseSha: targetTip, headSha: queuedHead, nativeRevision: queuedHead };
    await expect(runAzureTriagePrepareReviewWorkspace({ services, signal, request: input({ observed: old }) }))
      .resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
    iterations.shift();
    await expect(runAzureTriagePrepareReviewWorkspace({
      services, signal, request: input({ observed: { ...old, pinnedOccurrence: true } }),
    })).resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
  });

  it.each(['prepare', 'verify'] as const)('retains structured SCM refusal through %s result', async (operation) => {
    const recorder = createRecorder(() => ({ body: pullRequest(17, {
      sourceRefName: 'refs/heads/feature',
      sourceRepository: { id: REPOSITORY_ID, remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout' },
      lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
      lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
    }) }));
    const execute = vi.fn(async () => ({
      success: false as const,
      errorCode: 'REMOTE_AUTH_REQUIRED' as const,
      error: 'private provider context',
      failureCause: { phase: 'scm.hosting_provider', errorClass: 'Error' as const, errorCode: 'credential_scope_denied', httpStatus: null },
    }));
    const services = workspaceServices(recorder, execute);
    const signal = new AbortController().signal;
    const result = operation === 'prepare'
      ? TriagePrepareReviewWorkspaceResultV1Schema.parse(await runAzureTriagePrepareReviewWorkspace({ services, request: input(), signal }))
      : TriageVerifyReviewWorkspaceResultV1Schema.parse(await runAzureTriageVerifyReviewWorkspace({
        services, request: { ...input(), prepared: { repositoryPath: '/selected/workspace/review', pullRequest: { number: 17 } } }, signal,
      }));
    expect(result).toEqual({ kind: 'unavailable', reason: 'scmResolver', failure: { class: 'unknown', code: 'credential_scope_denied' } });
  });

  it.each(['prepare', 'verify'] as const)('retains configured-account refusal through %s result', async (operation) => {
    const failure = new PluginError({
      code: 'plugin_account_refused',
      message: 'private credential context',
      retryable: false,
      details: { requestId: 'request-azure-workspace' },
    });
    const recorder = createRecorder(() => { throw new Error('authorization must fail before HTTP'); }, {
      onMaterialize: () => { throw failure; },
    });
    const execute = vi.fn();
    const services = workspaceServices(recorder, execute);
    const signal = new AbortController().signal;
    const result = operation === 'prepare'
      ? TriagePrepareReviewWorkspaceResultV1Schema.parse(await runAzureTriagePrepareReviewWorkspace({ services, request: input(), signal }))
      : TriageVerifyReviewWorkspaceResultV1Schema.parse(await runAzureTriageVerifyReviewWorkspace({
        services,
        request: { ...input(), prepared: { repositoryPath: '/selected/workspace/review', pullRequest: { number: 17 } } },
        signal,
      }));

    expect(result).toMatchObject({
      kind: 'unavailable',
      reason: 'account',
      failure: { code: 'plugin_account_refused', requestId: 'request-azure-workspace' },
    });
    expect(recorder.urls).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('reauthorizes and rereads the exact PR before materializing its fork source tip', async () => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/')) throw new Error(`unexpected request: ${request.url}`);
      return {
        body: pullRequest(17, {
          sourceRefName: 'refs/heads/feature/fork',
          lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
          lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
          // `forkSource` must win over this target-adjacent sourceRepository value.
          sourceRepository: {
            id: REPOSITORY_ID,
            remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          },
          forkSource: {
            repository: {
              id: FORK_REPOSITORY_ID,
              // Azure puts the organization's name into this address; Git gets it without.
              remoteUrl: 'https://acme@dev.azure.com/acme/Forks/_git/contributor',
            },
          },
        }),
      };
    });
    const execute = vi.fn(async () => ({
      success: true as const,
      targetPath: '/selected/workspace/.happier/worktrees/feature-fork',
      branchName: 'feature/fork',
      created: true,
      currentness: { kind: 'currentAtObservedHead' as const },
    }));
    const signal = new AbortController().signal;

    const result = await runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input(),
      signal,
    });

    expect(TriagePrepareReviewWorkspaceResultV1Schema.parse(result)).toEqual(result);
    expect(result).toEqual({
      kind: 'prepared',
      repositoryPath: '/selected/workspace/.happier/worktrees/feature-fork',
      branch: 'feature/fork',
      created: true,
      currentness: { kind: 'currentAtObservedHead' },
      pullRequest: { number: 17 },
    });
    expect(recorder.materializedAccounts).toEqual([accountRef('account-1')]);
    expect(recorder.urls.join('\n')).toContain(
      '/Payments/_apis/git/repositories/checkout/pullrequests/17?',
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      'scm.reviewWorkspace.materializePrepared',
      {
        cwd: '/selected/workspace',
        displayName: 'feature/fork',
        connectedAccount: { providerId: AZURE_DEVOPS_SCM_HOSTING_PROVIDER_ID, account: accountRef('account-1') },
        sourceTip: {
          repository: {
            kind: 'azure-devops',
            deployment: 'https://dev.azure.com/acme',
            repository: 'acme/Forks/contributor',
          },
          cloneUrl: 'https://dev.azure.com/acme/Forks/_git/contributor',
          branch: 'feature/fork',
          sourceHeadSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
          fetchRef: 'refs/heads/feature/fork',
        },
      },
      { signal },
    );
  });

  it('preserves a typed host refusal from canonical SCM preparation', async () => {
    const recorder = createRecorder(() => ({
      body: pullRequest(17, {
        sourceRepository: {
          id: REPOSITORY_ID,
          remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
        },
        lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
        lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
      }),
    }));
    const refusal = new PluginError({
      code: 'credential_scope_denied',
      details: { requestId: 'review-workspace-host-request', scope: 'scm' },
      remediation: { kind: 'openSettings', path: 'connected-accounts' },
    });
    const execute = vi.fn(async () => { throw refusal; });

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input(),
      signal: new AbortController().signal,
    })).rejects.toBe(refusal);
  });

  it('fails closed when preparation receives the read-only verification success arm', async () => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/')) throw new Error(`unexpected request: ${request.url}`);
      return {
        body: pullRequest(17, {
          sourceRepository: {
            id: REPOSITORY_ID,
            remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          },
          lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
          lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
        }),
      };
    });
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/workspace/.happier/worktrees/feature',
        sourceHeadSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
      },
    }));

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'unavailable', reason: 'scmResolver' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('refuses a moved observed head before the generic local materializer runs', async () => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/')) throw new Error(`unexpected request: ${request.url}`);
      return {
        body: pullRequest(17, {
          sourceRepository: {
            id: REPOSITORY_ID,
            remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          },
          lastMergeSourceCommit: { commitId: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
          lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
        }),
      };
    });
    const execute = vi.fn(async () => ({
      success: true as const,
      targetPath: '/selected/workspace/.happier/worktrees/feature',
      branchName: 'feature',
      created: false,
      currentness: { kind: 'currentAtObservedHead' as const },
    }));

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a moved observed base before the generic local materializer runs', async () => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/')) throw new Error(`unexpected request: ${request.url}`);
      return {
        body: pullRequest(17, {
          sourceRepository: {
            id: REPOSITORY_ID,
            remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          },
          lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
          lastMergeTargetCommit: { commitId: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
        }),
      };
    });
    const execute = vi.fn(async () => ({
      success: true as const,
      targetPath: '/selected/workspace/.happier/worktrees/feature',
      branchName: 'feature',
      created: false,
      currentness: { kind: 'currentAtObservedHead' as const },
    }));

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a mismatched observed native revision before the generic local materializer runs', async () => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/')) throw new Error(`unexpected request: ${request.url}`);
      return {
        body: pullRequest(17, {
          sourceRepository: {
            id: REPOSITORY_ID,
            remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          },
          lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
          lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
        }),
      };
    });
    const execute = vi.fn(async () => ({
      success: true as const,
      targetPath: '/selected/workspace/.happier/worktrees/feature',
      branchName: 'feature',
      created: false,
      currentness: { kind: 'currentAtObservedHead' as const },
    }));

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input({
        observed: {
          baseSha: 'a1b2c3d4e5f6789012345678901234567890abcd',
          headSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
          nativeRevision: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
          observedAtMs: 1_760_000_000_000,
        },
      }),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a stale source locator rather than accepting a response routed by identity', async () => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/')) throw new Error(`unexpected request: ${request.url}`);
      return {
        body: pullRequest(17, {
          sourceRepository: {
            id: REPOSITORY_ID,
            remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          },
          lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
          lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
        }),
      };
    });
    const execute = vi.fn();

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input({ lastKnownLocator: { v: 1, routingToken: 'acme/Payments/renamed' } }),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('maps a missing matched workspace remote to workspaceMismatch', async () => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/')) throw new Error(`unexpected request: ${request.url}`);
      return {
        body: pullRequest(17, {
          sourceRepository: {
            id: REPOSITORY_ID,
            remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          },
          lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
          lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
        }),
      };
    });
    const execute = vi.fn(async () => ({
      success: false as const,
      error: 'The selected workspace has no matching remote.',
      errorCode: 'REMOTE_NOT_FOUND' as const,
    }));

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'workspaceMismatch', failure: { class: 'unknown', code: 'REMOTE_NOT_FOUND' } });
  });

  it('requires an explicit selected workspace without provider or local work', async () => {
    const recorder = createRecorder((request) => {
      throw new Error(`workspaceRequired must not read the provider: ${request.url}`);
    });
    const execute = vi.fn();
    const { workspace: _workspace, ...withoutWorkspace } = input();

    await expect(runAzureTriagePrepareReviewWorkspace({
      services: workspaceServices(recorder, execute),
      request: withoutWorkspace,
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'workspaceRequired' });
    expect(recorder.materializedAccounts).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('Azure DevOps final review-workspace verification', () => {
  function scopeFor(): string {
    const origin = configuredOrigin();
    return `azure-devops:${Buffer.from(origin.baseUrl, 'utf8').toString('base64url')}:${REPOSITORY_ID}`;
  }

  function input(overrides: Partial<TriageVerifyReviewWorkspaceInputV1> = {}) {
    const instance = configuredInstance();
    return {
      v: 1 as const,
      instance,
      entryRef: {
        source: instance.instance.source,
        kindId: 'pull-request',
        collisionScope: scopeFor(),
        entryId: '17',
      },
      lastKnownLocator: { v: 1 as const, routingToken: 'acme/Payments/checkout' },
      observed: {
        baseSha: 'a1b2c3d4e5f6789012345678901234567890abcd',
        headSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
        nativeRevision: 'b3f1c0a9d2e4789012345678901234567890abcd',
        observedAtMs: 1_760_000_000_000,
      },
      workspace: {
        serverId: 'server-1',
        machineId: 'machine-1',
        rootPath: '/selected/workspace',
      },
      prepared: {
        repositoryPath: '/selected/workspace/.happier/worktrees/feature',
        pullRequest: { number: 17 },
      },
      ...overrides,
    } satisfies TriageVerifyReviewWorkspaceInputV1;
  }

  function providerRow(overrides: Record<string, unknown> = {}) {
    return pullRequest(17, {
      sourceRefName: 'refs/heads/feature',
      repository: {
        ...repository(),
        remoteUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
      },
      lastMergeSourceCommit: { commitId: 'b3f1c0a9d2e4789012345678901234567890abcd' },
      lastMergeTargetCommit: { commitId: 'a1b2c3d4e5f6789012345678901234567890abcd' },
      ...overrides,
    });
  }

  it.each([false, true])('verifies the local HEAD for a same-repository Azure PR (accepted checkout: %s)', async (acceptedCheckout) => {
    const recorder = createRecorder((request) => {
      if (!request.url.includes('/pullrequests/17?')) throw new Error(`unexpected request: ${request.url}`);
      return { body: providerRow() };
    });
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/workspace/.happier/worktrees/feature',
        sourceHeadSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
      },
    }));
    const signal = new AbortController().signal;

    const result = await runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(acceptedCheckout ? { prepared: {
        kind: 'acceptedCheckout',
        repositoryPath: '/selected/workspace/.happier/worktrees/feature',
      } } : {}),
      signal,
    });

    expect(TriageVerifyReviewWorkspaceResultV1Schema.parse(result)).toEqual(result);
    expect(result).toEqual({ kind: 'verified', pullRequest: { number: 17 } });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      'scm.reviewWorkspace.materializePrepared',
      {
        cwd: '/selected/workspace',
        displayName: 'feature',
        sourceTip: {
          repository: {
            kind: 'azure-devops',
            deployment: 'https://dev.azure.com/acme',
            repository: 'acme/Payments/checkout',
          },
          cloneUrl: 'https://dev.azure.com/acme/Payments/_git/checkout',
          branch: 'feature',
          sourceHeadSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
          fetchRef: 'refs/heads/feature',
        },
        verification: { targetPath: '/selected/workspace/.happier/worktrees/feature' },
      },
      { signal },
    );
  });

  it.each([null, { name: 'refs/heads/feature' }])(
    'refuses unresolved fork source data (%j) before local SCM',
    async (forkSource) => {
      const recorder = createRecorder(() => ({ body: providerRow({ forkSource }) }));
      const execute = vi.fn();

      await expect(runAzureTriageVerifyReviewWorkspace({
        services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
        request: input(),
        signal: new AbortController().signal,
      })).resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('refuses a changed provider revision before touching local SCM', async () => {
    const recorder = createRecorder(() => ({
      body: providerRow({
        lastMergeSourceCommit: { commitId: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
      }),
    }));
    const execute = vi.fn();

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { number: 18 },
    { number: 17, url: 'https://example.invalid/not-the-canonical-azure-ref' },
  ])('refuses a prepared PR reference that is not the exact Azure PR reread: %j', async (pullRequest) => {
    const recorder = createRecorder(() => ({ body: providerRow() }));
    const execute = vi.fn();

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input({ prepared: {
        repositoryPath: '/selected/workspace/.happier/worktrees/feature',
        pullRequest,
      } }),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'refused', reason: 'pullRequestMoved' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses when canonical SCM resolves a different local HEAD', async () => {
    const recorder = createRecorder(() => ({ body: providerRow() }));
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/workspace/.happier/worktrees/feature',
        sourceHeadSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      },
    }));

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
  });

  it('refuses a canonical SCM verification for a different prepared path', async () => {
    const recorder = createRecorder(() => ({ body: providerRow() }));
    const execute = vi.fn(async () => ({
      success: true as const,
      verification: {
        targetPath: '/selected/workspace/.happier/worktrees/other',
        sourceHeadSha: 'b3f1c0a9d2e4789012345678901234567890abcd',
      },
    }));

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'workspaceMismatch' });
  });

  it('maps an unavailable canonical SCM verifier without retrying or rereading', async () => {
    const recorder = createRecorder(() => ({ body: providerRow() }));
    const execute = vi.fn(async () => ({
      success: false as const,
      error: 'SCM prepared review-workspace verification is unavailable',
      errorCode: 'FEATURE_UNSUPPORTED' as const,
    }));

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'unavailable', reason: 'scmResolver', failure: { class: 'unknown', code: 'FEATURE_UNSUPPORTED' } });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(recorder.urls.filter((url) => url.includes('/pullrequests/17?'))).toHaveLength(1);
  });

  it('preserves a typed host refusal from canonical SCM verification', async () => {
    const recorder = createRecorder(() => ({ body: providerRow() }));
    const refusal = new PluginError({
      code: 'credential_scope_denied',
      details: { requestId: 'review-workspace-host-request', scope: 'scm' },
      remediation: { kind: 'openSettings', path: 'connected-accounts' },
    });
    const execute = vi.fn(async () => { throw refusal; });

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(),
      signal: new AbortController().signal,
    })).rejects.toBe(refusal);
  });

  it('maps a non-cancellation SCM transport rejection to typed unavailability', async () => {
    const recorder = createRecorder(() => ({ body: providerRow() }));
    const execute = vi.fn(async () => {
      throw new Error('daemon transport unavailable');
    });

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(),
      signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'unavailable', reason: 'scmResolver' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('preserves cancellation from the canonical SCM verifier', async () => {
    const recorder = createRecorder(() => ({ body: providerRow() }));
    const controller = new AbortController();
    const aborted = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    const execute = vi.fn(async () => {
      controller.abort(aborted);
      throw aborted;
    });

    await expect(runAzureTriageVerifyReviewWorkspace({
      services: { ...recorder.services, actions: { execute } as unknown as ActionsService },
      request: input(),
      signal: controller.signal,
    })).rejects.toBe(aborted);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});


function createAzureSourceActionTestkit(recorder: Recorder) {
  return createPluginTestkit({ manifest: AZURE_DEVOPS_PLUGIN.manifest,
    module: { activate: AZURE_DEVOPS_PLUGIN.activate, activateAccount }, services: {
      connectedAccounts: recorder.services.connectedAccounts,
      http: createPluginHttpFixture({ async request(input, options) {
        expect(input.method).toBe('GET');
        const signal = options?.signal;
        if (signal === undefined) throw new Error('Source HTTP must carry its invocation signal');
        const response = await recorder.services.transport({ url: input.url, method: 'GET',
          headers: input.headers ?? {}, signal });
        return { status: response.status, headers: response.headers, body: new TextEncoder().encode(response.bodyText) };
      } }),
    },
  });
}

it('scans through Account registration and selected credentials over HTTP without a Machine', async () => {
  const recorder = createRecorder(happyPath());
  const kit = await createAzureSourceActionTestkit(recorder);
  try {
    expect(await kit.invokeAction(AZURE_DEVOPS_TRIAGE_ACTION_IDS.scan, {
      v: 1, instance: configuredInstance(), page: { kind: 'initial', limit: 20 },
    })).toMatchObject({ observations: [{ kind: 'present', snapshot: { title: expect.any(String) } }] });
    expect(recorder.materializedAccounts).toEqual([accountRef('account-1')]);
    expect(recorder.urls.some(url => url.includes('_apis/connectionData'))).toBe(true);
    expect(recorder.urls).toHaveLength(4);
    expect(recorder.urls.filter(url => url.includes('searchCriteria.creatorId'))).toHaveLength(1);
    expect(recorder.urls.filter(url => url.includes('searchCriteria.reviewerId'))).toHaveLength(0);
  } finally { await kit.dispose(); }
});

describe('Azure pull request resource links', () => {
  it.each([BASE_URL, 'https://acme.visualstudio.com'])('resolves a same-name repository short link at %s', async (base) => {
    const webUrl = `${base}/Payments/_git/Payments`;
    const recorder = createRecorder(() => ({ body: pullRequest(22, {
      repository: { ...repository(REPOSITORY_ID, 'Payments'), webUrl },
    }) }), { accountListing: { status: 'complete', accounts: [{ account: accountRef('account-1'),
      displayName: 'Acme', state: 'connected', connectedAccountOrigins: [new URL(base).origin], connectedAccountBases: [base],
    }] } });
    const kit = await createAzureSourceActionTestkit(recorder);
    const resolve = (url: string) => kit.invokeAction(AZURE_DEVOPS_TRIAGE_ACTION_IDS.resolveResource, {
      v: 1, instance: configuredInstance({ localInstanceKey: base, configuration: encodeAzureSourceConfiguration(configuredOrigin(base)) }),
      resource: { kind: 'pullRequest', url },
    });
    try {
      const canonical = await resolve(`${webUrl}/pullrequest/22`);
      expect(canonical).toMatchObject({ kind: 'resolved', localRef: { entryId: '22' } });
      await expect(resolve(`${base}/_git/Payments/pullrequest/22`)).resolves.toEqual(canonical);
    } finally { await kit.dispose(); }
  });

  it('resolves the Azure Files tab within the exact Server collection', async () => {
    const webUrl = `${SERVER_BASE_URL}/Payments/_git/checkout`;
    const recorder = createRecorder(() => ({ body: pullRequest(22, { repository: { ...repository(), webUrl } }) }));
    const kit = await createAzureSourceActionTestkit(recorder);
    const resolve = (url: string) => kit.invokeAction(AZURE_DEVOPS_TRIAGE_ACTION_IDS.resolveResource, {
      v: 1, instance: configuredInstance({ localInstanceKey: SERVER_BASE_URL,
        configuration: encodeAzureSourceConfiguration(configuredOrigin(SERVER_BASE_URL)) }),
      resource: { kind: 'pullRequest', url },
    });
    try {
      const url = `${webUrl}/pullrequest/22`;
      const canonical = await resolve(url);
      expect(canonical).toMatchObject({ kind: 'resolved', locator: { webUrl: url } });
      await expect(resolve(`${url}?_a=files#discussion`)).resolves.toEqual(canonical);
      for (const invalid of [url.replace('DefaultCollection', 'DefaultCollectionExtra'), `${url}/extra`,
        url.replace('/Payments/', '/Pay%2Fments/'), url.replace('https://', 'https://user:secret@')]) {
        await expect(resolve(`${invalid}?_a=files`)).resolves.toMatchObject({ kind: 'unavailable',
          failure: { code: 'azure-devops/resource-url-unsupported' } });
      }
      expect(recorder.urls.map(url => new URL(url).pathname)).toEqual(Array(2).fill(
        '/tfs/DefaultCollection/Payments/_apis/git/repositories/checkout/pullrequests/22',
      ));
    } finally { await kit.dispose(); }
  });
});

describe('Azure pull request opened from an identity-only link', () => {
  const instance = configuredInstance({
    localInstanceKey: SERVER_BASE_URL,
    configuration: encodeAzureSourceConfiguration(configuredOrigin(SERVER_BASE_URL)),
  });
  // The deployed deep link carries a collection-scoped repository GUID and PR number.
  const localRef = {
    kindId: 'pull-request',
    collisionScope: `azure-devops:${Buffer.from(SERVER_BASE_URL).toString('base64url')}:${REPOSITORY_ID}`,
    entryId: '22',
  };
  const input = { v: 1 as const, instance, localRef };
  const requestId = 'cold-azure-source-get-request';
  const identityPath = `/tfs/DefaultCollection/_apis/git/repositories/${REPOSITORY_ID}/pullrequests/22`;
  const retainedPath = '/tfs/DefaultCollection/Payments/_apis/git/repositories/checkout/pullrequests/22';

  it('reads PR status and reviewer evidence and supplies the route for checks without a list read', async () => {
    const body = pullRequest(22, {
      reviewers: [{ id: VIEWER_ID, displayName: 'Ada', vote: 10, isRequired: true }],
    });
    const recorder = createRecorder((request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/connectionData')) return { body: CONNECTION_DATA };
      if (path === identityPath || path === retainedPath) return { body };
      if (path.endsWith('/pullRequests/22/statuses')) {
        return { body: { value: [{ id: 4, state: 'succeeded', context: { genre: 'ci', name: 'gate' } }] } };
      }
      if (path.endsWith('/Payments/_apis/policy/evaluations')) return { body: { value: [] } };
      throw new Error(`Unexpected Azure request path: ${path}`);
    });
    const kit = await createAzureSourceActionTestkit(recorder);
    try {
      const result = TriageGetResultV1Schema.parse(await kit.invokeAction(AZURE_DEVOPS_TRIAGE_ACTION_IDS.get, input));
      expect(result).toMatchObject({
        kind: 'present', localRef,
        snapshot: {
          state: { presentation: 'active' },
          facts: expect.arrayContaining([
            expect.objectContaining({ id: 'azure-devops/merge-status' }),
            expect.objectContaining({ id: 'azure-devops/reviewer-vote' }),
          ]),
        },
      });
      if (result.kind !== 'present') throw new Error('Expected an authoritative pull request');
      expect(recorder.urls.map((url) => new URL(url).pathname)).toEqual([
        '/tfs/DefaultCollection/_apis/connectionData', identityPath,
      ]);
      const routingToken = result.locator.routingToken;
      if (routingToken === undefined) throw new Error('Expected a source-minted detail route');
      expect(await kit.invokeAction(AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies, {
        v: 1, instance, localRef, routingToken,
      })).toMatchObject({ kind: 'policies', statuses: [{ state: 'succeeded', contextName: 'ci/gate' }] });
    } finally {
      await kit.dispose();
    }
  });

  it.each([
    ['an unknown or hidden PR', { status: 404, body: {} }, 'azure-devops/not-found-or-forbidden'],
    ['a different repository', { body: pullRequest(22, { repository: repository(FORK_REPOSITORY_ID) }) }, 'azure-devops/malformed-pull-request'],
  ] as const)('returns a typed and correlated refusal for %s', async (_name, response, code) => {
    const recorder = createRecorder((request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/connectionData')) return { body: CONNECTION_DATA };
      if (path === identityPath) return response;
      throw new Error(`Unexpected Azure request path: ${path}`);
    });
    const kit = await createAzureSourceActionTestkit(recorder);
    try {
      const result = TriageGetResultV1Schema.parse(await kit.invokeAction(
        AZURE_DEVOPS_TRIAGE_ACTION_IDS.get, input, { requestId },
      ));
      expect(result).toMatchObject({ kind: 'unresolved', localRef, failure: { code, requestId } });
    } finally {
      await kit.dispose();
    }
  });

  it('overlaps connectionData and pull request reread in runAzureTriageGet after authorizing once', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const baseRecorder = createRecorder((request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/connectionData')) return { body: CONNECTION_DATA };
      if (path === identityPath || path === retainedPath) return { body: pullRequest(22) };
      throw new Error(`Unexpected Azure request path: ${path}`);
    });
    const baseTransport = baseRecorder.services.transport;
    const services: AzureTriageReadServices = {
      ...baseRecorder.services,
      async transport(request) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return baseTransport(request);
      },
    };
    const result = await runAzureTriageGet({
      services,
      request: input,
      signal: new AbortController().signal,
    });
    expect(result.kind).toBe('present');
    expect(maxInFlight).toBe(2);
    expect(baseRecorder.materializedAccounts).toHaveLength(1);
  });

  it('overlaps authored and reviewer pull request lanes in walkAzureScan when both fit the remaining budget', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const baseRecorder = createRecorder(happyPath({
      authored: [pullRequest(17)],
      reviewer: [pullRequest(18)],
    }));
    const baseTransport = baseRecorder.services.transport;
    const services: AzureTriageReadServices = {
      ...baseRecorder.services,
      async transport(request) {
        const isLane = request.url.includes('searchCriteria.creatorId') || request.url.includes('searchCriteria.reviewerId');
        if (isLane) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 10));
          inFlight -= 1;
        }
        return baseTransport(request);
      },
    };
    const result = await runAzureTriageScan({
      services,
      request: {
        v: 1,
        instance: configuredInstance(),
        page: { kind: 'initial', limit: 64 },
      },
      signal: new AbortController().signal,
    });
    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') return;
    expect(maxInFlight).toBe(2);
    expect(result.observations.map((o) => o.localRef.entryId)).toEqual(['17', '18']);
  });
});
