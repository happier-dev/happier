import { describe, expect, it } from 'vitest';
import { createConnectedAccountPurposeTargetAccountListing } from './purposeAccountListing.js';
import { readConnectedAccountPurposeInventory } from './purposeInventory.js';

describe('W75 connectedAccounts purpose listing & inventory parallelism contracts', () => {
  it('projectTargetAccounts resolves endpoints across page entries concurrently while preserving order', async () => {
    const service = { pluginId: 'acme.plugin', localId: 'svc' };
    const entries = Array.from({ length: 6 }, (_, i) => ({
      account: { service, accountId: `acct-${i}` },
      displayName: `Account ${i}`,
      state: 'connected' as const,
      source: 'owned' as const,
    }));

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    const listing = createConnectedAccountPurposeTargetAccountListing({
      readTargetAccountInventory: async () => ({ entries }),
      resolveConnectedAccountEndpoints: async ({ account }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
          if (resolvers.length === entries.length) {
            for (const r of resolvers) r();
          }
          setTimeout(resolve, 25);
        });
        inFlight -= 1;
        return [{ origin: `https://${account.accountId}.example.com`, base: `https://${account.accountId}.example.com/v1` }];
      },
    });

    const controller = new AbortController();
    const res = await listing.projectTargetAccounts({
      target: { kind: 'account', account: entries[0]!.account },
      signal: controller.signal,
    });

    expect(maxInFlight).toBe(entries.length);
    expect(res.accounts.map((a) => a.account.accountId)).toEqual(entries.map((e) => e.account.accountId));
  });

  it('readConnectedAccountPurposeInventory resolves services and lists accounts concurrently while preserving order', async () => {
    const serviceRefs = Array.from({ length: 5 }, (_, i) => ({ pluginId: 'acme.plugin', localId: `svc-${i}` }));
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    const controller = new AbortController();
    const res = await readConnectedAccountPurposeInventory(
      {
        available: true,
        resolveService: async (ref) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise<void>((resolve) => {
            resolvers.push(resolve);
            if (resolvers.length === serviceRefs.length) {
              for (const r of resolvers) r();
            }
            setTimeout(resolve, 25);
          });
          inFlight -= 1;
          return {
            service: ref,
            authentication: {
              kind: 'manualToken',
              methods: [{ id: 'token', kind: 'manualToken', fields: [] }],
            },
          } as any;
        },
        listAccounts: async (ref) => ([{
          ref: { service: ref, accountId: `acct-${ref.localId}` },
          displayName: `Acct ${ref.localId}`,
          status: 'connected',
          methodId: 'token',
          authKind: 'manualToken',
          updatedAt: Date.now(),
        }] as any),
      },
      { serviceRefs, signal: controller.signal },
    );

    expect(maxInFlight).toBe(serviceRefs.length);
    expect(res.entries.map((e) => e.account.service.localId)).toEqual(serviceRefs.map((s) => s.localId));
  });
});
