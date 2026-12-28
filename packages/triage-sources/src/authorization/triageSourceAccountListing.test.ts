import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type {
  ConnectedAccountMetadataList,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { describe, expect, it, vi } from 'vitest';

import {
  readTriageSourceAccountListingV1,
  type TriageSourceAccountListerV1,
} from './triageSourceAccountListing.js';

const PURPOSE = 'example.triage.read';

const SERVICE = Object.freeze({ pluginId: 'happier.scm.forge.example', localId: 'example-account' });

const LISTING: ConnectedAccountMetadataList = Object.freeze({
  status: 'complete' as const,
  accounts: Object.freeze([
    Object.freeze({
      account: Object.freeze({ service: SERVICE, accountId: 'account-1' }),
      displayName: 'Example',
      state: 'connected' as const,
      connectedAccountOrigins: Object.freeze([]),
      connectedAccountBases: Object.freeze([]),
    }),
  ]),
}) as ConnectedAccountMetadataList;

function bindingRefusal(reasonCode?: string): PluginError {
  return new PluginError({ code: 'plugin_connected_account_binding_unavailable',
    ...(reasonCode === undefined ? {} : { details: { reasonCode } }) });
}

function abortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}

describe('readTriageSourceAccountListingV1', () => {
  it('returns the host listing for a bound purpose', async () => {
    const listAccounts = vi.fn<TriageSourceAccountListerV1['listAccounts']>(async () => LISTING);
    const signal = new AbortController().signal;

    const outcome = await readTriageSourceAccountListingV1({
      connectedAccounts: { listAccounts }, purpose: PURPOSE, limit: 8, signal,
    });

    expect(outcome).toEqual({ kind: 'listed', listing: LISTING });
    expect(listAccounts).toHaveBeenCalledWith({ purpose: PURPOSE, limit: 8 }, { signal });
  });

  it('reports the host’s explicit unselected refusal as unbound', async () => {
    const outcome = await readTriageSourceAccountListingV1({
      connectedAccounts: { async listAccounts() { throw bindingRefusal('unselected'); } },
      purpose: PURPOSE,
    });

    expect(outcome).toEqual({ kind: 'unbound' });
  });

  it.each([undefined, 'target_unavailable', 'scope_unauthorized'])('preserves a binding refusal with reason %s', async reason => {
    const error = bindingRefusal(reason);
    const outcome = await readTriageSourceAccountListingV1({
      connectedAccounts: { async listAccounts() { throw error; } },
      purpose: PURPOSE,
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'failed', error });
  });

  it('never converts a cancelled listing into an unbound claim', async () => {
    const error = bindingRefusal('unselected');
    const outcome = await readTriageSourceAccountListingV1({
      connectedAccounts: { async listAccounts() { throw error; } },
      purpose: PURPOSE, signal: abortedSignal(),
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'cancelled', error });
  });

  it('preserves a deadline separately from caller cancellation', async () => {
    const error = new DOMException('Timed out', 'TimeoutError');
    const outcome = await readTriageSourceAccountListingV1({
      connectedAccounts: { async listAccounts() { throw error; } },
      purpose: PURPOSE,
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'deadline', error });
  });

  it('uses the aborted signal reason when the host rejects with a generic transport error', async () => {
    const error = new Error('request stopped');
    const outcome = await readTriageSourceAccountListingV1({
      connectedAccounts: { async listAccounts() { throw error; } },
      purpose: PURPOSE,
      signal: AbortSignal.abort(new DOMException('Timed out', 'TimeoutError')),
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'deadline', error });
  });
});
