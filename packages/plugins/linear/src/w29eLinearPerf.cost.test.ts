import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { getLinearEntry, listLinearInstances } from './source.js';
import { instance, issue, localRef, page } from './fixtures.test-support.js';

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('w29e linear concurrency cost contracts', () => {
  it('queries connected accounts with bounded concurrency in listLinearInstances while preserving order', async () => {
    const accounts = Array.from({ length: 8 }, (_, index) => ({
      account: { service: { pluginId: 'happier.linear', localId: 'linear-account' }, accountId: `acct-${index}` },
      state: 'connected' as const,
      connectedAccountOrigins: ['https://api.linear.app'],
    }));
    let inFlight = 0;
    let maxInFlight = 0;
    const request = vi.fn(async (input: { url: string; headers?: Record<string, string> }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const acctId = input.headers?.authorization ?? 'unknown';
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return {
        status: 200,
        finalUrl: input.url,
        headers: {},
        body: new TextEncoder().encode(JSON.stringify({
          data: { viewer: { organization: { id: `org-${acctId}`, name: `Workspace ${acctId}` } } },
        })),
      };
    });
    const context = {
      signal: new AbortController().signal,
      services: {
        http: { request },
        connectedAccounts: {
          listAccounts: async () => ({ status: 'complete', accounts }),
          getBinding: async () => null,
          materializeListedAccount: async ({ account }: { account: { accountId: string } }) => ({
            kind: 'httpHeaders' as const,
            headers: { authorization: account.accountId },
          }),
        },
      },
    } as unknown as PluginInvocationContext;

    const result = await listLinearInstances({ v: 1 }, context);
    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') throw new Error('expected complete');
    expect(result.candidates.map((c) => c.locator.displayLabel)).toEqual(
      accounts.map((a) => `Workspace ${a.account.accountId}`),
    );
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    expect(maxInFlight).toBeLessThanOrEqual(6);
  });

  it('fetches the four independent LinearDetail sections concurrently in getLinearEntry', async () => {
    let detailInFlight = 0;
    let maxDetailInFlight = 0;
    const detailGate = defer<void>();
    let released = false;

    const request = vi.fn(async (input: { url: string; body?: Uint8Array }) => {
      const parsed = JSON.parse(new TextDecoder().decode(input.body)) as { operationName: string; query: string };
      let data: unknown;
      if (parsed.operationName === 'LinearViewer') {
        data = { viewer: { id: 'viewer-1' } };
      } else if (parsed.operationName === 'LinearIssue') {
        data = { issue: { ...issue, description: 'Full description' } };
      } else if (parsed.operationName === 'LinearDetail') {
        detailInFlight += 1;
        maxDetailInFlight = Math.max(maxDetailInFlight, detailInFlight);
        if (detailInFlight >= 4 && !released) {
          released = true;
          detailGate.resolve();
        }
        await Promise.race([detailGate.promise, new Promise((resolve) => setTimeout(resolve, 25))]);
        detailInFlight -= 1;
        if (parsed.query.includes('children(')) {
          data = { issue: { id: 'issue-1', team: { id: 'team-1' }, children: page([{ id: 'child-1', identifier: 'ENG-124', title: 'Child' }]) } };
        } else if (parsed.query.includes('inverseRelations(')) {
          data = { issue: { id: 'issue-1', team: { id: 'team-1' }, inverseRelations: page([]) } };
        } else if (parsed.query.includes('states(')) {
          data = { issue: { id: 'issue-1', team: { id: 'team-1', states: page([{ id: 's-2', name: 'Done', type: 'completed' }]) } } };
        } else {
          data = { issue: { id: 'issue-1', team: { id: 'team-1' }, labels: page([{ id: 'lbl-1', name: 'bug' }]) } };
        }
      }
      return {
        status: 200,
        finalUrl: input.url,
        headers: {},
        body: new TextEncoder().encode(JSON.stringify({ data })),
      };
    });

    const context = {
      signal: new AbortController().signal,
      services: {
        http: { request },
        connectedAccounts: {
          listAccounts: async () => ({ status: 'complete', accounts: [{ account: instance.binding.account, state: 'connected', connectedAccountOrigins: ['https://api.linear.app'] }] }),
          getBinding: async () => null,
          materializeListedAccount: async () => ({ kind: 'httpHeaders' as const, headers: { authorization: 'test-key' } }),
        },
      },
    } as unknown as PluginInvocationContext;

    const result = await getLinearEntry({ v: 1, instance, localRef }, context);
    expect(result.kind).toBe('present');
    if (result.kind !== 'present') throw new Error('expected present');
    expect(result.taskFields?.labelIds).toEqual(['lbl-1']);
    expect(result.snapshot.relations?.children?.total).toBe(1);
    expect(result.snapshot.taskCapabilities?.transitions?.map((t) => t.id)).toEqual(['s-2']);
    expect(maxDetailInFlight).toBe(4);
  });
});
