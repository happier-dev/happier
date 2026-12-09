import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { deriveSentryCollisionScope } from '../instances/sentryCollisionScope.js';
import { encodeSentryInstanceConfiguration } from '../instances/sentryInstanceConfiguration.js';
import type { SentryEventProjectionV1 } from '../privacy/sentryEventProjection.js';
import {
  SENTRY_ACTION_IDS,
  SENTRY_CONNECTED_ACCOUNT_ID,
  SENTRY_CONNECTED_ACCOUNT_PURPOSE,
  SENTRY_CONTRIBUTION_ID,
  SENTRY_ENTRY_KIND_ID,
  SENTRY_PLUGIN_ID,
  SENTRY_SCOPE_SEPARATOR,
} from '../sentryContracts.js';
import {
  createSentryEvidenceCandidate,
  resolveSentryEvidenceReference,
} from './reference.js';

const ORIGIN = 'https://de.sentry.io';
const ORGANIZATION_ID = '7701';
const ENTRY_ID = '1234';
const EVENT_ID = 'b'.repeat(32);

function makeLargeProjection(): SentryEventProjectionV1 {
  return {
    eventId: EVENT_ID,
    dateCreatedMs: Date.parse('2026-02-03T04:05:06.000Z'),
    title: 'OverflowError: deep call stack',
    message: 'deep call stack',
    location: 'app/worker.ts',
    culprit: 'runJob(app/worker)',
    platform: 'javascript',
    sections: [{
      kind: 'exception',
      type: 'OverflowError',
      value: 'deep call stack',
      frames: Array.from({ length: 240 }, (_, i) => ({
        filename: `app/modules/service-${i}/handler.ts`,
        function: `handleStep${i}`,
        lineNo: i + 10,
        colNo: 5,
        inApp: i % 2 === 0,
        contextLine: `return await executePipelineStep(${i}, payload, context);`,
        vars: {},
      })),
    }],
    tags: Array.from({ length: 40 }, (_, i) => ({ key: `tag_${i}`, value: `value_${i}` })),
    user: { id: 'u1', email: null, username: 'alice', ipAddress: null, name: null },
    redactions: [{ path: 'contexts', reason: 'pluginWithheld' }],
    sensitivePaths: ['entries[0].data.values[0].value'],
    projectionTruncated: false,
    omitted: {
      sections: 0,
      frames: 0,
      breadcrumbs: 0,
      tags: 0,
      redactions: 0,
      sensitivePaths: 0,
    },
  };
}

describe('w29e sentry composer evidence prefix-fitting cost contract', () => {
  it('computes disclosure and omission counts once instead of rescanning all chunks 10x per prefix trim iteration', async () => {
    const instance = {
      v: 1 as const,
      instance: {
        source: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONTRIBUTION_ID },
        sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
      },
      binding: {
        purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE,
        account: {
          service: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONNECTED_ACCOUNT_ID },
          accountId: 'account-1',
        },
      },
      localInstanceKey: `${ORIGIN}${SENTRY_SCOPE_SEPARATOR}${ORGANIZATION_ID}`,
      configuration: {
        v: 1 as const,
        token: encodeSentryInstanceConfiguration({
          v: 1,
          organizationId: ORGANIZATION_ID,
          projectScope: { kind: 'allAccessible' },
          environmentScope: { kind: 'all' },
        }),
      },
    };
    const localRef = {
      kindId: SENTRY_ENTRY_KIND_ID,
      collisionScope: deriveSentryCollisionScope({ deploymentOrigin: ORIGIN, organizationId: ORGANIZATION_ID }),
      entryId: ENTRY_ID,
    };
    const projection = makeLargeProjection();
    const disclosed = createSentryEvidenceCandidate({ instance, localRef, selected: projection });
    if (disclosed === null) throw new Error('expected candidate');

    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          execute: vi.fn(async (target: { localId: string }) => {
            if (target.localId === SENTRY_ACTION_IDS.readEvent) {
              return { kind: 'event' as const, projection };
            }
            return {
              kind: 'read' as const,
              instances: [{ v: 1 as const, lifecycle: 'active' as const, configured: instance }],
              status: 'complete' as const,
            };
          }),
        },
      },
    } as unknown as PluginInvocationContext;

    const filterSpy = vi.spyOn(Array.prototype, 'filter');
    try {
      const resolution = await resolveSentryEvidenceReference(disclosed.candidate.id, context);
      expect(resolution.context).toContain('Evidence disclosure: 0 provider-scrubbed field(s), 1 plugin-withheld field(s), 1 sensitive projected path(s).');
      expect(resolution.context).toContain('Agent evidence omitted:');
      expect(resolution.context).toContain('frame');
      expect(resolution.context).toContain('2 event user fields');

      // Before fix: > 3,000 Array.prototype.filter calls (10x notAdmitted + disclosure + omissions on every prefix decrement).
      // After fix: zero notAdmitted/disclosure filters during prefix fitting (only small omissions/setup filters).
      const largeChunkFilters = filterSpy.mock.instances.filter(
        (arr) => Array.isArray(arr) && arr.length >= 100,
      );
      expect(largeChunkFilters).toHaveLength(0);
    } finally {
      filterSpy.mockRestore();
    }
  });
});
