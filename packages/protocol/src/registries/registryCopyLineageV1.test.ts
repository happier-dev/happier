import { describe, expect, it } from 'vitest';

import {
  evaluateStoreCopyUpdateV1,
  hashRegistryCopyContentV1,
  StorePublishedAsV1Schema,
  type RegistryCopyLineageV1,
} from './registryCopyLineageV1.js';

describe('registryCopyLineageV1', () => {
  const baseContent = { version: 1, title: 'Weekly review', steps: ['lint', 'test'] };
  const baseHash = hashRegistryCopyContentV1(baseContent);
  const lineage: RegistryCopyLineageV1 = {
    source: { sourceId: 'community', itemId: 'weekly-review', version: '1.0.0' },
    baseContentHash: baseHash,
  };

  it('validates source publication identity separately from copy lineage', () => {
    const parsed = StorePublishedAsV1Schema.parse({
      indexUrl: 'https://community.happier.dev',
      listingId: 'weekly-review',
    });
    expect(parsed).toEqual({
      indexUrl: 'https://community.happier.dev',
      listingId: 'weekly-review',
    });
    expect(StorePublishedAsV1Schema.safeParse({ indexUrl: '', listingId: 'weekly-review' }).success).toBe(false);
  });

  it('classifies up-to-date, unedited replace, locally-edited compare/copy, and typed source failures', () => {
    const editedHash = hashRegistryCopyContentV1({ ...baseContent, title: 'My customized review' });

    expect(evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash: baseHash,
      upstream: { kind: 'available', latestVersion: '1.0.0' },
    })).toEqual({
      state: 'up_to_date',
      currentVersion: '1.0.0',
      locallyModified: false,
    });

    expect(evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash: baseHash,
      upstream: { kind: 'available', latestVersion: '2.0.0' },
    })).toEqual({
      state: 'update_available',
      currentVersion: '1.0.0',
      latestVersion: '2.0.0',
      locallyModified: false,
      recommendedAction: 'replace',
    });

    expect(evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash: editedHash,
      upstream: { kind: 'available', latestVersion: '2.0.0' },
    })).toEqual({
      state: 'needs_choice',
      currentVersion: '1.0.0',
      latestVersion: '2.0.0',
      locallyModified: true,
      recommendedAction: 'compare_or_copy',
    });

    expect(evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash: editedHash,
      upstream: { kind: 'restricted', reason: 'Attribution review' },
    })).toEqual({
      state: 'restricted',
      currentVersion: '1.0.0',
      reason: 'Attribution review',
      locallyModified: true,
    });

    expect(evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash: baseHash,
      upstream: { kind: 'removed' },
    })).toEqual({
      state: 'removed',
      currentVersion: '1.0.0',
      locallyModified: false,
    });

    expect(evaluateStoreCopyUpdateV1({
      lineage,
      currentContentHash: baseHash,
      upstream: { kind: 'unreachable', reason: 'offline' },
    })).toEqual({
      state: 'unreachable',
      currentVersion: '1.0.0',
      reason: 'offline',
      locallyModified: false,
    });
  });
});
