import { describe, expect, it, vi } from 'vitest';
import { listArtifactHeadersV1 } from './artifactListSelectionV1.js';
import {
  ArtifactOrganizationHeaderV1Schema,
  StoredArtifactOrganizationHeaderV1Schema,
  resolveArtifactOrganizationHeaderV1,
} from './artifactOrganizationV1.js';

describe('W18-C Protocol Artifacts Pass 2 cost contracts', () => {
  it('resolves valid artifact organization headers in O(1) without per-item Zod parse or O(N*D) deleted-folder scans', () => {
    const deletedCount = 250;
    const artifactCount = 400;
    let deletedIndexReads = 0;
    const deletedLegacyFolderIds: string[] = Array.from({ length: deletedCount }, (_, i) => `deleted-folder-${i}`);
    const trackedDeleted = new Proxy(deletedLegacyFolderIds, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          deletedIndexReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const artifactHeadersById: Record<string, { folderId?: string | null; tags?: string[] }> = {};
    for (let i = 0; i < artifactCount; i += 2) {
      artifactHeadersById[`art-${i}`] = { folderId: `folder-${i % 10}`, tags: ['design', 'spec'] };
    }
    const organization = { artifactHeadersById, deletedLegacyFolderIds: trackedDeleted };

    const strictParseSpy = vi.spyOn(ArtifactOrganizationHeaderV1Schema, 'parse');
    const storedParseSpy = vi.spyOn(StoredArtifactOrganizationHeaderV1Schema, 'parse');

    try {
      for (let i = 0; i < artifactCount; i += 1) {
        const header = i % 2 === 1
          ? { title: `Doc ${i}`, folderId: `deleted-folder-${deletedCount - 1}`, tags: ['legacy'] }
          : { title: `Doc ${i}` };
        const resolved = resolveArtifactOrganizationHeaderV1({
          artifactId: `art-${i}`,
          organization,
          header,
          owned: true,
        });
        if (i % 2 === 0) {
          expect(resolved).toEqual({ folderId: `folder-${i % 10}`, tags: ['design', 'spec'] });
        } else {
          expect(resolved).toEqual({ folderId: null, tags: ['legacy'] });
        }
      }

      // Valid inputs must take the direct fast path without invoking Zod .parse per artifact.
      expect(strictParseSpy).toHaveBeenCalledTimes(0);
      expect(storedParseSpy).toHaveBeenCalledTimes(0);
      // deletedLegacyFolderIds must be indexed once (<= deletedCount + 50 reads), not scanned 200 * 250 = 50,000 times.
      expect(deletedIndexReads).toBeLessThanOrEqual(deletedCount + 50);
    } finally {
      strictParseSpy.mockRestore();
      storedParseSpy.mockRestore();
    }

    // Invalid personal or legacy inputs must still fail closed with ZodError.
    expect(() =>
      resolveArtifactOrganizationHeaderV1({
        artifactId: 'bad-personal',
        organization: { artifactHeadersById: { 'bad-personal': { folderId: '' } } },
        header: {},
        owned: true,
      }),
    ).toThrow();
    expect(() =>
      resolveArtifactOrganizationHeaderV1({
        artifactId: 'bad-legacy',
        header: { folderId: '' },
        owned: true,
      }),
    ).toThrow();
  });

  it('runs headerAdmission concurrently and skips the redundant trailing re-admission pass on header-only lists', async () => {
    const count = 24;
    const rows = Array.from({ length: count }, (_, index) => ({
      artifactId: `art-${String(index).padStart(3, '0')}`,
      header: { kind: 'approval_request.v1', approvalStatus: 'open', title: `Item ${index}` },
      createdAt: 1000 + index,
      updatedAt: 2000 - index,
    }));

    let inFlight = 0;
    let maxInFlight = 0;
    let admissionCalls = 0;
    const releaseResolvers: Array<() => void> = [];

    const pending = listArtifactHeadersV1({
      options: {
        kinds: ['approval_request.v1'],
        includeBody: false,
        headerAdmission: async () => {
          admissionCalls += 1;
          inFlight += 1;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          await new Promise<void>((resolve) => {
            releaseResolvers.push(resolve);
            if (releaseResolvers.length >= count) {
              for (const fn of releaseResolvers.splice(0)) fn();
            } else {
              queueMicrotask(() => {
                for (const fn of releaseResolvers.splice(0)) fn();
              });
            }
          });
          inFlight -= 1;
          return true;
        },
      },
      encodeCursor: (item) => item.artifactId,
      readPage: async () => ({
        items: rows,
        kindCoverage: { status: 'complete', unclassifiedCount: 0 },
      }),
    });

    const result = await pending;
    expect(result.items.map((item) => item.artifactId)).toEqual(rows.map((row) => row.artifactId));
    // Must run concurrently (all 24 in flight together, not strictly 1-by-1 serial).
    expect(maxInFlight).toBeGreaterThanOrEqual(count);
    // Header-only lists must run headerAdmission once per matching row (24), never twice (48).
    expect(admissionCalls).toBe(count);
  });
});
