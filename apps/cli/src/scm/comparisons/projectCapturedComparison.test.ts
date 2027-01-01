import { describe, expect, it } from 'vitest';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';
import { projectCapturedComparison } from './projectCapturedComparison';
import { EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES_V2 } from '@happier-dev/protocol/actions/externalActionApi';
import { SOCKET_HEARTBEAT_PACKET_MAX_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { encryptLegacy, encodeBase64 } from '@/api/encryption';
import { ScmComparisonCaptureInputSchema } from '@happier-dev/protocol/scm/diffSummary';

function capture(count: number, patch = '@@ -1 +1,2 @@\n-before\n+after\n+é😀\n') {
  const comparison: ScmComparison = { id: 'a'.repeat(64), source: { kind: 'workingTree' },
    repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [],
      files: Array.from({ length: count }, (_, index) => ({ path: `src/file-${index}.ts`, changeKind: 'modified',
        binary: false, generated: false, lockfile: false, occurrences: [], evidence: { state: 'available', unifiedDiff: patch } })) } };
  return { comparison, metadata: { source: comparison.source, sourceKey: comparison.id } };
}

describe('captured comparison wire projection', () => {
  it('projects only caller-demanded rows from a 9,119-file captured index', () => {
    const retained = capture(9_119);
    const input = ScmComparisonCaptureInputSchema.parse({ cwd: '/repo', source: { kind: 'workingTree' },
      projection: { kind: 'index', limit: 13 } });
    const first = projectCapturedComparison(retained, input.projection);
    expect(first.success).toBe(true);
    if (!first.success) throw new Error(first.error);
    expect(first.page).toEqual({ totalFiles: 9_119, nextCursor: 13 });
    expect(first.comparison.inventory.files).toHaveLength(13);
    expect(first.comparison.inventory.files[0]).toMatchObject({ linesAdded: 2, linesRemoved: 1,
      evidence: { state: 'deferred' } });
    expect(JSON.stringify(first)).not.toContain('unifiedDiff');
    const small = projectCapturedComparison(capture(13), input.projection);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(Buffer.byteLength(JSON.stringify(small)) * 2);
    const next = projectCapturedComparison(retained, { ...input.projection!, cursor: first.page!.nextCursor! });
    expect(next.success && next.page).toEqual({ totalFiles: 9_119, nextCursor: 26 });
    expect(next.success && next.comparison.inventory.files.map(file => file.path))
      .toEqual(retained.comparison.inventory.files.slice(13, 26).map(file => file.path));
    const final = projectCapturedComparison(retained, { ...input.projection!, cursor: 9_113 });
    expect(final.success && final.page).toEqual({ totalFiles: 9_119, nextCursor: null });
    expect(final.success && final.comparison.inventory.files.map(file => file.path))
      .toEqual(retained.comparison.inventory.files.slice(9_113).map(file => file.path));
  });

  it('reports a 20 MB single-file diff unavailable instead of sending a packet the relay heartbeat drops', () => {
    expect(projectCapturedComparison(capture(1, 'x'.repeat(20_000_000)))).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
    const retained = projectCapturedComparison(capture(1, 'x'.repeat(8_000_000)));
    expect(retained.success).toBe(true);
  });

  it('fits a boundary-sized retained response through authenticated RPC encryption and socket ACK framing', () => {
    const retained = capture(1, '');
    const empty = { success: true, comparison: retained.comparison, metadata: retained.metadata };
    const framingBytes = Buffer.byteLength(JSON.stringify(empty), 'utf8');
    retained.comparison.inventory.files[0]!.evidence.unifiedDiff = 'x'.repeat(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES - framingBytes);
    const result = projectCapturedComparison(retained);
    expect(result.success).toBe(true);
    const encoded = encodeBase64(encryptLegacy({ v: 2, k: 'res', c: '0'.repeat(32), r: result }, new Uint8Array(32)));
    const ack = `43${Number.MAX_SAFE_INTEGER + 1}${JSON.stringify([{ v: 1, result: encoded }])}`;
    expect(Buffer.byteLength(ack, 'utf8')).toBeLessThanOrEqual(EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES_V2);
    expect(Buffer.byteLength(ack, 'utf8')).toBeLessThanOrEqual(SOCKET_HEARTBEAT_PACKET_MAX_BYTES);
    retained.comparison.inventory.files[0]!.evidence.unifiedDiff += 'x';
    expect(projectCapturedComparison(retained)).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
  });

  it('returns all 14,592 file metadata entries without sending retained patches', () => {
    const retained = capture(14_592, '@@ -1 +1 @@\n-before\n+' + 'é😀'.repeat(2400) + '\n');
    expect(retained.comparison.inventory.files.reduce((bytes, file) => bytes
      + Buffer.byteLength(file.evidence.unifiedDiff ?? '', 'utf8'), 0)).toBeGreaterThan(184 * 1024 * 1024);
    const result = projectCapturedComparison(retained, { kind: 'index' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.page).toEqual({ totalFiles: 14_592, nextCursor: null });
    expect(result.comparison.inventory.files).toHaveLength(14_592);
    expect(result.comparison.inventory.files[0]).toMatchObject({ evidence: { state: 'deferred' }, linesAdded: 1, linesRemoved: 1 });
    expect(JSON.stringify(result)).not.toContain('unifiedDiff');
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES);
    expect(retained.comparison.inventory.files[0]?.evidence.state).toBe('available');
  });

  it('pages metadata at the socket byte boundary and preserves source coverage', () => {
    const retained = capture(5);
    retained.comparison.inventory.files.forEach(file => {
      file.path = 'é'.repeat(Math.ceil(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES / 8)) + file.path;
    });
    const first = projectCapturedComparison(retained, { kind: 'index', limit: 5 });
    expect(first.success).toBe(true);
    if (!first.success || !first.page?.nextCursor) throw new Error('Expected a bounded first page');
    expect(first.comparison.inventory.state).toBe('complete');
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES);
    const next = projectCapturedComparison(retained, { kind: 'index', cursor: first.page.nextCursor, limit: 5 });
    expect(next.success && next.comparison.inventory.files.length + first.comparison.inventory.files.length).toBe(5);
  });

  it('selects an absolute opened path and never mutates the retained evidence', () => {
    const retained = capture(14_592);
    const result = projectCapturedComparison(retained, { kind: 'index', path: '/repo/src/file-14591.ts', limit: 1 });
    expect(result.success && result.comparison.inventory.files.map(file => file.path)).toEqual(['src/file-14591.ts']);
    expect(result.success && result.page).toEqual({ totalFiles: 1, nextCursor: null });
    expect(retained.comparison.inventory.files[14591]?.evidence).toEqual({ state: 'available', unifiedDiff: '@@ -1 +1,2 @@\n-before\n+after\n+é😀\n' });
  });

  it('returns an empty index when a requested file has no change in the captured source', () => {
    const result = projectCapturedComparison(capture(3), { kind: 'index', path: '/repo/unchanged.ts' });
    expect(result).toMatchObject({ success: true, comparison: { inventory: { state: 'complete', files: [] } },
      page: { totalFiles: 0, nextCursor: null } });
  });

  it('defers partial retained patches while preserving their reason and patchless unavailable states', () => {
    const retained = capture(2);
    const patch = ['@@ -1,3 +1,18 @@', ...Array(3).fill('-previous'), ...Array(18).fill('+captured'), ''].join('\n');
    retained.comparison.inventory.files[0]!.evidence = { state: 'unavailable', reason: 'source_patch_truncated', unifiedDiff: patch };
    Object.assign(retained.comparison.inventory.files[1]!, { linesAdded: 9, linesRemoved: 4,
      evidence: { state: 'unavailable', reason: 'source_patch_missing' } });
    const result = projectCapturedComparison(retained, { kind: 'index' });
    expect(result.success && result.comparison.inventory.files).toMatchObject([
      { linesAdded: 18, linesRemoved: 3, evidence: { state: 'deferred', reason: 'source_patch_truncated' } },
      { linesAdded: 9, linesRemoved: 4, evidence: { state: 'unavailable', reason: 'source_patch_missing' } },
    ]);
  });

  it('refuses oversized legacy evidence and an individual oversized metadata entry', () => {
    const retained = capture(1, 'x'.repeat(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES));
    expect(projectCapturedComparison(retained)).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
    retained.comparison.inventory.files[0]!.path = 'x'.repeat(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES);
    expect(projectCapturedComparison(retained, { kind: 'index' })).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
  });
});
