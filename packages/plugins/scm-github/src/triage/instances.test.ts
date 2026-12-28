import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ConnectedAccountRef, ConnectedAccountMaterialization } from '@happier-dev/plugin-sdk/connected-accounts';
import { TriageListInstancesResultV1Schema, TriageSourceAdministrationActionInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it } from 'vitest';

import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../observations/githubProviderContracts.js';

import {
  GITHUB_AUTHENTICATED_USER_RESPONSE,
  GITHUB_SECOND_AUTHENTICATED_USER_RESPONSE,
} from './__fixtures__/githubResponses.js';
import { decodeGithubTriageConfiguration, encodeGithubTriageConfiguration } from './configuration.js';
import { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from './contribution.js';
import { listGithubTriageInstances } from './instances.js';
import { listGithubTriageInstancesOperation } from './operations.js';
import {
  createStubGithubTransport,
  fixedClock,
  type StubConnectedAccountListing,
} from './testkit/githubTriage.test-support.js';

const FIRST_ACCOUNT: ConnectedAccountRef = Object.freeze({
  service: Object.freeze({ pluginId: GITHUB_PLUGIN_ID, localId: 'github-account' }),
  accountId: 'account-one',
});
const SECOND_ACCOUNT: ConnectedAccountRef = Object.freeze({
  service: Object.freeze({ pluginId: GITHUB_PLUGIN_ID, localId: 'github-account' }),
  accountId: 'account-two',
});

function listing(
  status: 'complete' | 'truncated',
  accounts: readonly ConnectedAccountRef[],
): StubConnectedAccountListing {
  return Object.freeze({
    status,
    accounts: Object.freeze(accounts.map((account, index) => Object.freeze({
      account,
      displayName: `GitHub ${index + 1}`,
      state: 'connected' as const,
      connectedAccountOrigins: Object.freeze(['https://api.github.com']),
      connectedAccountBases: Object.freeze(['https://api.github.com']),
    }))),
  });
}

function transport(input: Readonly<{
  listing?: StubConnectedAccountListing | (() => never);
  binding?: Readonly<{ purpose: string }> | null;
  userStatus?: number;
  userHeaders?: Readonly<Record<string, string>>;
  nativeMaterialization?: ConnectedAccountMaterialization | (() => never);
}>) {
  let identityReads = 0;
  return createStubGithubTransport({
    ...(input.listing === undefined ? {} : { listing: input.listing }),
    ...(input.binding === undefined ? {} : { binding: input.binding }),
    ...(input.nativeMaterialization === undefined ? {} : { nativeMaterialization: input.nativeMaterialization }),
    respond: (request) => {
      if (!request.url.endsWith('/user')) return undefined;
      identityReads += 1;
      return {
        status: input.userStatus ?? 200,
        headers: { 'content-type': 'application/json', ...(input.userHeaders ?? {}) },
        body: identityReads === 1
          ? GITHUB_AUTHENTICATED_USER_RESPONSE
          : GITHUB_SECOND_AUTHENTICATED_USER_RESPONSE,
      };
    },
  });
}

describe('GitHub Triage discovery', () => {
  it.each(['Mona Lisa', null, '   '])('names a connection from its existing profile response (%j), with no extra read', async (name) => {
    const stub = createStubGithubTransport({
      listing: listing('complete', [FIRST_ACCOUNT]),
      respond: request => request.url.endsWith('/user') ? {
        status: 200, headers: { 'content-type': 'application/json' },
        body: { ...GITHUB_AUTHENTICATED_USER_RESPONSE, name },
      } : undefined,
    });
    const result = await listGithubTriageInstances(stub.context);
    if (result.kind !== 'complete') throw new Error('expected complete discovery');
    expect(result.candidates[0]?.locator.displayLabel).toBe(name?.trim() || 'octocat-dev');
    // One identity per row: the account's name leads and its login is the second line (UI4 D16); a login alone is said once.
    expect(result.candidates[0]?.locator.displayPath).toBe(name?.trim() ? 'octocat-dev' : undefined);
    expect(stub.requests).toHaveLength(1);
    expect(result.candidates[0]?.binding).toEqual({ purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: FIRST_ACCOUNT });
  });

  it('offers the machine login only when unbound and authenticated, without exposing the token in the candidate', async () => {
    const nativeToken = 'native-token-must-stay-in-daemon';
    const stub = transport({
      binding: null,
      listing: () => { throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' } }); },
      nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: `Bearer ${nativeToken}` } },
    });

    const result = await listGithubTriageInstancesOperation({ v: 1 }, stub.context);

    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') throw new Error('expected complete discovery');
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.binding).toEqual({
      purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      source: 'native',
      service: FIRST_ACCOUNT.service,
    });
    expect(stub.requests[0]?.headers.Authorization).toBe(`Bearer ${nativeToken}`);
    expect(JSON.stringify(result)).not.toContain(nativeToken);
    expect(stub.materializations).toEqual([]);

    // Agents use the same source-owned scope encoding as the Settings editor,
    // without changing the discovered native binding or creating an Account.
    const draft = result.candidates[0];
    const configuration = { v: 1, scope: { kind: 'repository', repositoryKey: 'acme/widgets' } } as const;
    const token = encodeGithubTriageConfiguration(configuration);
    if (!draft || token === null) throw new Error('Missing native discovery/scope fixture');
    const create = TriageSourceAdministrationActionInputV1Schema.parse({
      v: 1, kind: 'create', source: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 },
      draft: { ...draft, configuration: { v: 1, token } },
    });
    if (create.kind !== 'create') throw new Error('Expected source creation');
    expect(create.draft.binding).toEqual(draft.binding);
    expect(decodeGithubTriageConfiguration(create.draft.configuration.token)).toEqual({ ok: true,
      configuration: { v: 1, selection: { kind: 'selected', unitIds: ['acme/widgets'] } } });
    expect(JSON.stringify(create)).not.toContain(nativeToken);
  });

  it('omits the machine login when native materialization refuses after an unselected listing', async () => {
    const stub = transport({
      binding: null,
      listing: () => { throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' } }); },
      nativeMaterialization: () => { throw Object.assign(new Error('Selected account unavailable'), { code: 'plugin_connected_account_unavailable' }); },
    });
    expect(await listGithubTriageInstances(stub.context)).toEqual({ kind: 'complete', candidates: [], failures: [] });
    expect(stub.requests).toEqual([]);
    expect(stub.bindingReads).toEqual([GITHUB_CONNECTED_ACCOUNT_PURPOSE]);
  });

  it('reports the native sign-in remedy for an unbound purpose when the machine login is unavailable', async () => {
    const stub = transport({
      binding: null,
      listing: () => { throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' } }); },
      nativeMaterialization: () => { throw Object.assign(new Error('Sign in with gh'), { code: 'plugin_connected_account_native_unavailable' }); },
    });

    const result = await listGithubTriageInstances(stub.context);

    expect(TriageListInstancesResultV1Schema.safeParse(result).success).toBe(true);
    expect(result).toEqual({
      kind: 'complete',
      candidates: [],
      failures: [{
        binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, source: 'native', service: FIRST_ACCOUNT.service },
        failure: { class: 'authentication', code: 'plugin_connected_account_native_unavailable' },
      }],
    });
    expect(stub.requests).toEqual([]);
  });

  it('preserves cancellation rather than publishing a missing-native-login failure', async () => {
    const controller = new AbortController();
    const cancelled = new DOMException('Cancelled', 'AbortError');
    const stub = createStubGithubTransport({
      signal: controller.signal,
      binding: null,
      listing: () => { throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' } }); },
      nativeMaterialization: () => {
        controller.abort(cancelled);
        throw Object.assign(new Error('Sign in with gh'), { code: 'plugin_connected_account_native_unavailable' });
      },
      respond: () => undefined,
    });

    await expect(listGithubTriageInstances(stub.context)).rejects.toBe(cancelled);
    expect(stub.requests).toEqual([]);
  });

  it('retains only exact-account candidates while an account selection is bound even if native materialization succeeds', async () => {
    const stub = transport({
      listing: listing('complete', [FIRST_ACCOUNT]),
      nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: 'Bearer probe-only-token' } },
    });
    const result = await listGithubTriageInstances(stub.context);
    if (result.kind !== 'complete') throw new Error('expected complete discovery');
    expect(result.candidates.map(({ binding }) => binding)).toEqual([
      { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: FIRST_ACCOUNT },
    ]);
    expect(stub.requests[0]?.headers.Authorization).toBe('Bearer test-only-placeholder');
    expect(JSON.stringify(result)).not.toContain('probe-only-token');
  });

  it('projects two purpose-scoped account metadata rows into two candidates with their exact binding refs', async () => {
    const stub = transport({ listing: listing('complete', [FIRST_ACCOUNT, SECOND_ACCOUNT]) });

    const result = await listGithubTriageInstances(stub.context, { now: fixedClock(1_000) });

    expect(() => TriageListInstancesResultV1Schema.parse(result)).not.toThrow();
    expect(result.kind).toBe('complete');
    if (result.kind === 'failed') throw new Error('unreachable');
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map((candidate) => candidate.binding)).toEqual([
      { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: FIRST_ACCOUNT },
      { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: SECOND_ACCOUNT },
    ]);
    expect(result.candidates.map((candidate) => candidate.locator.displayLabel))
      .toEqual(['octocat-dev', 'octocat-ops']);
    // The listing is asked for this source's own declared purpose and nothing else.
    expect(stub.listRequests).toEqual([
      { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE },
    ]);
    // Each candidate reauthorized its OWN exact account rather than a bound default.
    expect(stub.materializations.map((entry) => entry.account))
      .toEqual([FIRST_ACCOUNT, SECOND_ACCOUNT]);
    expect(stub.materializations.every((entry) => (
      entry.purpose === GITHUB_CONNECTED_ACCOUNT_PURPOSE
    ))).toBe(true);
  });

  it('keeps localInstanceKey source-native while two account refs remain distinct candidates', async () => {
    const stub = transport({ listing: listing('complete', [FIRST_ACCOUNT, SECOND_ACCOUNT]) });

    const result = await listGithubTriageInstances(stub.context, { now: fixedClock(1_000) });
    if (result.kind !== 'complete') throw new Error('expected a complete discovery result');

    const keys = result.candidates.map((candidate) => candidate.localInstanceKey);
    expect(keys).toEqual(['github.com', 'github.com']);
    for (const candidate of result.candidates) {
      if (!('account' in candidate.binding)) throw new Error('expected an account candidate');
      expect(candidate.localInstanceKey).not.toContain(candidate.binding.account.accountId);
      expect(candidate.localInstanceKey).not.toContain(GITHUB_CONNECTED_ACCOUNT_PURPOSE);
      // A candidate is a Settings choice; it mints no configured-instance identity.
      expect(JSON.stringify(candidate)).not.toContain('sourceInstanceId');
      const decoded = decodeGithubTriageConfiguration(candidate.configuration.token);
      expect(decoded.ok && decoded.configuration.selection.kind).toBe('all');
      expect(candidate.configuration.token).not.toContain(candidate.binding.account.accountId);
    }
  });

  it('maps truncation to incomplete, a listing failure to failed, and never to complete', async () => {
    const truncated = transport({ listing: listing('truncated', [FIRST_ACCOUNT]) });
    const truncatedResult = await listGithubTriageInstances(truncated.context, {
      now: fixedClock(1_000),
    });
    expect(() => TriageListInstancesResultV1Schema.parse(truncatedResult)).not.toThrow();
    expect(truncatedResult.kind).toBe('incomplete');
    if (truncatedResult.kind !== 'incomplete') throw new Error('unreachable');
    expect(truncatedResult.candidates).toHaveLength(1);

    const failing = transport({
      listing: () => {
        throw new Error('connected account listing unavailable');
      },
    });
    const failedResult = await listGithubTriageInstances(failing.context, {
      now: fixedClock(1_000),
    });
    expect(() => TriageListInstancesResultV1Schema.parse(failedResult)).not.toThrow();
    expect(failedResult).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'github_request_failed' },
    });
    // A source that learned nothing performs no provider read on a missing listing.
    expect(failing.requests).toHaveLength(0);
  });

  it('still reports a refused listing as a failure while the purpose is bound', async () => {
    const bound = transport({
      listing: () => {
        throw new Error('connected account listing unavailable');
      },
    });

    const result = await listGithubTriageInstances(bound.context, { now: fixedClock(1_000) });

    expect(result).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'github_request_failed' },
    });
    expect(bound.bindingReads).toEqual([]);
  });

  it('preserves an account-listing deadline without re-asking it as binding absence', async () => {
    const timedOut = transport({
      listing: () => {
        throw new DOMException('deadline elapsed', 'TimeoutError');
      },
    });

    const result = await listGithubTriageInstances(timedOut.context, { now: fixedClock(1_000) });

    expect(result).toEqual({
      kind: 'failed',
      failure: { class: 'transient', code: 'github_request_timed_out' },
    });
    expect(timedOut.bindingReads).toEqual([]);
  });

  it('reports one unauthorized account as an exact-binding failure without dropping the account', async () => {
    const stub = transport({ listing: listing('complete', [FIRST_ACCOUNT]), userStatus: 401 });

    const result = await listGithubTriageInstances(stub.context, { now: fixedClock(1_000) });

    expect(() => TriageListInstancesResultV1Schema.parse(result)).not.toThrow();
    expect(result).toEqual({
      kind: 'complete',
      candidates: [],
      failures: [{
        binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: FIRST_ACCOUNT },
        failure: { class: 'authentication', code: 'github_unauthorized' },
      }],
    });
  });

  it('refuses a listInstances input that carries anything beyond its version', async () => {
    const stub = transport({ listing: listing('complete', [FIRST_ACCOUNT]) });

    const result = await listGithubTriageInstancesOperation(
      { v: 1, binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: FIRST_ACCOUNT } },
      stub.context,
      { now: fixedClock(1_000) },
    );

    expect(result).toEqual({
      kind: 'failed',
      failure: { class: 'unsupportedContract', code: 'github_operation_input_invalid' },
    });
    expect(stub.listRequests).toHaveLength(0);
  });

  it('overlaps per-account identity reads across multiple connected accounts while preserving deterministic order', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((res) => { releaseFirst = res; });
    let startedCalls = 0;

    const stub = createStubGithubTransport({
      listing: listing('complete', [FIRST_ACCOUNT, SECOND_ACCOUNT]),
      respond: async (request) => {
        if (!request.url.endsWith('/user')) return undefined;
        const callIndex = ++startedCalls;
        if (callIndex === 1) {
          await firstGate;
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: GITHUB_AUTHENTICATED_USER_RESPONSE,
          };
        }
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: GITHUB_SECOND_AUTHENTICATED_USER_RESPONSE,
        };
      },
    });

    const pending = listGithubTriageInstances(stub.context, { now: fixedClock(1_000) });
    for (let i = 0; i < 12; i += 1) await Promise.resolve();

    // Second account must start before first account resolves.
    expect(startedCalls).toBe(2);

    releaseFirst();
    const result = TriageListInstancesResultV1Schema.parse(await pending);
    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') return;
    expect(result.candidates.map((c) => c.binding)).toEqual([
      { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: FIRST_ACCOUNT },
      { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: SECOND_ACCOUNT },
    ]);
  });
});
