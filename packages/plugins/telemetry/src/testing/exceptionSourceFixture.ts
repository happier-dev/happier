import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';

import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, type ExceptionIssueRecord } from '../exceptions/issueRecord.js';
import { TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from '../exceptions/source.js';

export const instance = {
  v: 1 as const,
  instance: {
    source: TELEMETRY_EXCEPTION_SOURCE_V1,
    sourceInstanceId: '0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b2c',
  },
  binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding,
  localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
  configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration,
};
export const record = (
  id: string,
  status: ExceptionIssueRecord['status'],
  updatedAtMs: number,
): ExceptionIssueRecord => ({
  id,
  environmentId: 'production',
  fingerprint: `fp-${id}`,
  title: 'TypeError: cart 12 is undefined',
  serviceName: 'api',
  topFrame: 'total (/srv/app/cart.js)',
  status,
  ...(status === 'open' && id === 'b' ? { regressed: true as const } : {}),
  count: 3,
  firstSeenAtMs: 1,
  lastSeenAtMs: updatedAtMs,
  asOfMs: updatedAtMs,
  lastServiceVersion: 'build-2',
  ...(status === 'resolved'
    ? { resolution: { atMs: updatedAtMs, priorVersions: ['build-1'] } }
    : {}),
  createdAtMs: 1,
  updatedAtMs,
});

export function context(sharing?: unknown, beforeOwnRead?: () => Promise<void>) {
  const account = createInMemoryAccountCollection({
    definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
    pluginId: 'happier.telemetry',
  });
  for (const [id, status, at] of [
    ['a', 'resolved', 10],
    ['c', 'ignored', 20],
    ['b', 'open', 30],
  ] as const)
    account.control.seed(record(id, status, at));
  const collection = {
    ...account.collection,
    ...(sharing === undefined ? {} : { sharing }),
    async query(...args: Parameters<typeof account.collection.query>) {
      await beforeOwnRead?.();
      return account.collection.query(...args);
    },
  };
  // Account storage is the persistent-store boundary; everything above it is the real source code.
  return {
    signal: new AbortController().signal,
    services: { storage: { account: { collection: () => collection } } },
  } as unknown as PluginInvocationContext;
}
