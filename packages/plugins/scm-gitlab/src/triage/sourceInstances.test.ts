import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
  TriageListInstancesResultV1Schema,
  type TriageListInstancesResultV1,
} from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { decodeGitlabConfiguration, encodeGitlabConfiguration } from './configuration.js';
import { GITLAB_CONNECTED_ACCOUNT_PURPOSE } from './contribution.js';
import type { GitlabConnectedAccounts } from './http/gitlabClient.js';
import { listGitlabTriageInstances } from './sourceInstances.js';

const SERVICE = Object.freeze({
  pluginId: 'happier.scm.forge.gitlab',
  localId: 'gitlab-account',
});

function account(accountId: string, origins: readonly string[], overrides: Readonly<{
  state?: 'connected' | 'expired' | 'reconnectRequired' | 'unavailable';
  displayName?: string;
}> = {}) {
  return {
    account: { service: SERVICE, accountId },
    displayName: overrides.displayName ?? `@user-${accountId}`,
    state: overrides.state ?? ('connected' as const),
    connectedAccountOrigins: origins,
    connectedAccountBases: origins,
  };
}

function connectedAccounts(listing: Readonly<{
  status: 'complete' | 'truncated';
  accounts: readonly ReturnType<typeof account>[];
}>) {
  const listAccounts = vi.fn(async () => listing);
  const materializeListedAccount = vi.fn(async () => {
    throw new Error('listInstances must not materialize a credential');
  });
  return {
    connectedAccounts: { listAccounts, materializeListedAccount } as unknown as
      GitlabConnectedAccounts,
    listAccounts,
    materializeListedAccount,
  };
}

async function list(listing: Parameters<typeof connectedAccounts>[0]) {
  const seam = connectedAccounts(listing);
  const result = await listGitlabTriageInstances({
    connectedAccounts: seam.connectedAccounts,
    signal: new AbortController().signal,
  });
  // Every emitted result is proven against the published union, so a shape this
  // source cannot actually publish fails here rather than at the aggregate.
  return {
    result: TriageListInstancesResultV1Schema.parse(result) as TriageListInstancesResultV1,
    seam,
  };
}

describe('GitLab listInstances', () => {
  it('reads a selected project set and rejects a malformed or empty selection instead of scanning the deployment', () => {
    const selection = { kind: 'selected', unitIds: ['11', '22'] };
    expect(decodeGitlabConfiguration({ v: 1, token: JSON.stringify({ v: 1, selection }) }))
      .toEqual({ v: 1, selection });
    for (const unitIds of [[], ['../foreign'], ['11', '11']]) {
      expect(decodeGitlabConfiguration({ v: 1, token: JSON.stringify({ v: 1, selection: { kind: 'selected', unitIds } }) })).toBeNull();
    }
  });
  it('reads a retained configuration with unknown fields and keeps encoded output canonical', () => {
    const read = decodeGitlabConfiguration({ v: 1, token: JSON.stringify({ v: 1, retired: true }) });
    expect(read).toEqual({ v: 1, selection: { kind: 'all' } });
    if (read === null) throw new Error('stored configuration was unreadable');
    expect(encodeGitlabConfiguration(read)).toEqual({ v: 1, token: '{"v":1,"selection":{"kind":"all"}}' });
    expect(decodeGitlabConfiguration({ v: 1, token: JSON.stringify({ v: 2, retired: true }) })).toBeNull();
  });

  it('projects two purpose-scoped account rows into two candidates with their exact binding refs', async () => {
    const { result, seam } = await list({
      status: 'complete',
      accounts: [
        account('account-1', ['https://gitlab.com']),
        account('account-2', ['https://gitlab.com']),
      ],
    });

    expect(seam.listAccounts).toHaveBeenCalledWith(
      { purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE },
      { signal: expect.anything() },
    );
    if (result.kind !== 'complete') throw new Error(`expected complete, got ${result.kind}`);
    expect(result.candidates.map((candidate) => candidate.binding)).toEqual([
      { purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE, account: { service: SERVICE, accountId: 'account-1' } },
      { purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE, account: { service: SERVICE, accountId: 'account-2' } },
    ]);
  });

  it('keeps localInstanceKey source-native while two account refs remain distinct candidates', async () => {
    const { result } = await list({
      status: 'complete',
      accounts: [
        account('account-1', ['https://gitlab.com']),
        account('account-2', ['https://gitlab.com']),
      ],
    });

    if (result.kind !== 'complete') throw new Error(`expected complete, got ${result.kind}`);
    expect(result.candidates).toHaveLength(2);
    // One deployment, two accounts: the exact binding is a separate member of
    // the target's matching tuple, so the local key must not re-encode it.
    expect(result.candidates.map((candidate) => candidate.localInstanceKey))
      .toEqual(['https://gitlab.com', 'https://gitlab.com']);
    expect(result.candidates.every((candidate) => candidate.keyStability === 'locatorDerived'))
      .toBe(true);
    for (const candidate of result.candidates) {
      expect(candidate.localInstanceKey).not.toContain('account-');
      expect(candidate.localInstanceKey).not.toContain(GITLAB_CONNECTED_ACCOUNT_PURPOSE);
      // The source-private configuration is this source's own strict envelope
      // and never duplicates the configured origin.
      expect(decodeGitlabConfiguration(candidate.configuration)).toEqual({ v: 1, selection: { kind: 'all' } });
      expect(candidate.configuration.token).not.toContain('gitlab.com');
      expect(candidate.configuration.token).not.toContain('account-');
    }
  });

  it('carries every discovered account candidate instead of imposing a local thirty-two-instance ceiling', async () => {
    const { result } = await list({
      status: 'complete',
      accounts: Array.from({ length: 33 }, (_unused, index) => (
        account(`account-${index + 1}`, ['https://gitlab.com'])
      )),
    });

    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') throw new Error(`expected complete, got ${result.kind}`);
    expect(result.candidates).toHaveLength(33);
  });

  it('maps truncation to incomplete and a listing failure to failed, never complete', async () => {
    const truncated = await list({
      status: 'truncated',
      accounts: [account('account-1', ['https://gitlab.com'])],
    });
    if (truncated.result.kind !== 'incomplete') {
      throw new Error(`expected incomplete, got ${truncated.result.kind}`);
    }
    expect(truncated.result.candidates).toHaveLength(1);
    expect(truncated.result.failure?.code).toBe('account-listing-truncated');

    const listAccounts = vi.fn(async () => {
      throw new Error('connected accounts unavailable');
    });
    const failed = await listGitlabTriageInstances({
      connectedAccounts: { listAccounts, materializeListedAccount: vi.fn() } as unknown as
        GitlabConnectedAccounts,
      signal: new AbortController().signal,
    });
    expect(failed).toEqual({
      kind: 'failed',
      failure: {
        class: 'unknown',
        code: 'account-listing-failed',
        detail: expect.any(String),
      },
    });
  });

  it('projects the exact self-managed HTTPS base without probing or materializing during discovery', async () => {
    const { result, seam } = await list({
      status: 'complete',
      accounts: [
        account('account-1', ['https://gitlab.example.test']),
        account('account-2', ['https://gitlab.com']),
      ],
    });

    if (result.kind !== 'complete') throw new Error(`expected complete, got ${result.kind}`);
    expect(result.candidates.map((candidate) => ({
      accountId: candidate.binding.account.accountId,
      base: candidate.localInstanceKey,
    }))).toEqual([
      { accountId: 'account-1', base: 'https://gitlab.example.test' },
      { accountId: 'account-2', base: 'https://gitlab.com' },
    ]);
    expect(result.failures).toEqual([]);
    // Discovery remains metadata-only: no version probe, edition inference or
    // item read is introduced to characterize a self-managed deployment.
    expect(seam.materializeListedAccount).not.toHaveBeenCalled();
  });

  it('preserves a configured base path instead of collapsing it to the origin', async () => {
    const seam = connectedAccounts({
      status: 'complete',
      accounts: [{
        ...account('account-1', ['https://gitlab.example.test']),
        connectedAccountBases: ['https://gitlab.example.test/Corp/GitLab'],
      }],
    });
    const result = await listGitlabTriageInstances({
      connectedAccounts: seam.connectedAccounts,
      signal: new AbortController().signal,
    });
    if (result.kind !== 'complete') throw new Error(`expected complete, got ${result.kind}`);
    expect(result.candidates[0]?.localInstanceKey)
      .toBe('https://gitlab.example.test/Corp/GitLab');
    expect(result.candidates[0]?.locator.webUrl)
      .toBe('https://gitlab.example.test/Corp/GitLab');
  });

  it('attributes an unusable account and an origin-less account without inventing a deployment', async () => {
    const { result } = await list({
      status: 'complete',
      accounts: [
        account('account-1', ['https://gitlab.com'], { state: 'reconnectRequired' }),
        account('account-2', []),
      ],
    });

    if (result.kind !== 'complete') throw new Error(`expected complete, got ${result.kind}`);
    expect(result.candidates).toEqual([]);
    expect(result.failures.map(({ failure }) => failure.code))
      .toEqual(['account-not-connected', 'configured-origin-unavailable']);
    // Defaulting an origin-less account to gitlab.com is how a credential
    // reaches a deployment its owner never named.
    expect(result.failures[1]).not.toHaveProperty('localInstanceKey');
  });
});

/**
 * The host declines to list a purpose it holds no selection for. Reporting that
 * decline as `account-listing-failed` tells a reader who has connected nothing
 * that GitLab could not be read, when GitLab was never asked.
 */
describe('GitLab listInstances with no connected account', () => {
  function refusedListing(reasonCode: 'unselected' | 'target_unavailable') {
    const listAccounts = vi.fn(async () => {
      throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode } });
    });
    const getBinding = vi.fn(async () => null);
    return {
      seam: { listAccounts, getBinding } as unknown as GitlabConnectedAccounts,
      listAccounts,
      getBinding,
    };
  }

  it('reports an unbound purpose as a complete empty candidate set', async () => {
    const stub = refusedListing('unselected');

    const result = await listGitlabTriageInstances({
      connectedAccounts: stub.seam,
      signal: new AbortController().signal,
    });

    expect(() => TriageListInstancesResultV1Schema.parse(result)).not.toThrow();
    expect(result).toEqual({ kind: 'complete', candidates: [], failures: [] });
    expect(stub.getBinding).not.toHaveBeenCalled();
  });

  it('still fails a refused listing while the purpose is bound', async () => {
    const stub = refusedListing('target_unavailable');

    const result = await listGitlabTriageInstances({
      connectedAccounts: stub.seam,
      signal: new AbortController().signal,
    });

    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') throw new Error('unreachable');
    expect(result.failure.code).toBe('account-listing-failed');
  });

  it('preserves a Connected Accounts deadline instead of reporting a generic listing failure', async () => {
    const timeout = new DOMException('deadline elapsed', 'TimeoutError');
    const listAccounts = vi.fn(async () => { throw timeout; });
    const getBinding = vi.fn(async () => {
      throw new Error('a deadline must not be re-asked as binding absence');
    });

    const result = await listGitlabTriageInstances({
      connectedAccounts: { listAccounts, getBinding } as unknown as GitlabConnectedAccounts,
      signal: new AbortController().signal,
    });

    expect(result).toEqual({
      kind: 'failed',
      failure: {
        class: 'transient',
        code: 'deadline-exceeded',
        detail: 'The authorized GitLab accounts could not be listed.',
      },
    });
    expect(getBinding).not.toHaveBeenCalled();
  });
});
