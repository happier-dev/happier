import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ExternalSessionProviderFailureError } from '@/session/external/providerOps';

import {
    executeExternalSessionCandidateQuery,
    reconcileExternalSessionCandidateIndexes,
} from './candidateQuery';

const roots: string[] = [];
afterEach(async () => {
    await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
});

type Row = { remoteSessionId: string; updatedAtMs: number; linkData: { projectId: string } };

/**
 * The Agent boundary: an activity-ordered source that reads a row's head only
 * when the host has no checkpoint for it, the way the bundled sources do.
 */
function createActivitySource(rows: readonly Row[]) {
    const headReads: string[] = [];
    const listCandidates = vi.fn(async (request: Readonly<{
        cursor?: string;
        limit: number;
        readCandidateIndexState?(candidate: Readonly<{ remoteSessionId: string; linkData?: Record<string, unknown> }>): unknown;
    }>) => {
        const offset = request.cursor ? Number.parseInt(request.cursor.slice('after:'.length), 10) : 0;
        const page = rows.slice(offset, offset + request.limit).map((row) => {
            const checkpoint = request.readCandidateIndexState?.(row) as { title?: string } | undefined;
            if (!checkpoint) headReads.push(row.remoteSessionId);
            const title = checkpoint?.title ?? `title of ${row.remoteSessionId}`;
            return { ...row, title, candidateIndexState: { v: 1, title } };
        });
        const next = offset + page.length;
        return { candidates: page, nextCursor: next < rows.length ? `after:${next}` : null };
    });
    return { listCandidates, headReads };
}

function query(root: string, listCandidates: ReturnType<typeof createActivitySource>['listCandidates'], cursor?: string) {
    return executeExternalSessionCandidateQuery({
        activeServerDir: root,
        agentIdentity: { pluginId: 'fixture', localId: 'fixture-agent' },
        agentSourceCustody: { kind: 'development', registeredRootId: 'activity-page-test-root' },
        source: { kind: 'fixture' },
        limit: 3,
        ...(cursor ? { cursor } : {}),
        listCandidates,
    });
}

describe('External Sessions Browse: activity-ordered pages without a candidate index', () => {
    it('serves the Agent page in one call and reuses each shown row checkpoint on the next request', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-activity-page-'));
        roots.push(root);
        const rows = Array.from({ length: 7 }, (_, index) => ({
            remoteSessionId: `session-${index}`,
            updatedAtMs: 1_700_000_000_000 - index * 1000,
            linkData: { projectId: 'project' },
        }));
        const { listCandidates, headReads } = createActivitySource(rows);

        const first = await query(root, listCandidates);
        expect(listCandidates).toHaveBeenCalledTimes(1);
        expect(first).not.toHaveProperty('preparation');
        expect(first.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['session-0', 'session-1', 'session-2']);
        expect(first.candidates.every((candidate) => !('candidateIndexState' in candidate))).toBe(true);
        const second = await query(root, listCandidates, first.nextCursor ?? undefined);
        expect(second.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['session-3', 'session-4', 'session-5']);
        expect(headReads).toEqual(['session-0', 'session-1', 'session-2', 'session-3', 'session-4', 'session-5']);

        // Reopening Browse reads no head that was already shown, on page 1 or a continuation.
        headReads.length = 0;
        const reopened = await query(root, listCandidates);
        const reopenedNext = await query(root, listCandidates, reopened.nextCursor ?? undefined);
        expect(reopened.candidates.map((candidate) => candidate.title)).toEqual(first.candidates.map((candidate) => candidate.title));
        expect(reopenedNext.candidates).toHaveLength(3);
        expect(headReads).toEqual([]);

        // No whole-corpus index is written: only the per-row checkpoint store.
        const sourceDirectories = await readdir(join(root, 'external-sessions', 'candidate-indexes', 'v1'), { recursive: true });
        expect(sourceDirectories.filter((name) => name.endsWith('index.json') || name.endsWith('.jsonl'))).toEqual([]);
    });

    it('turns a cursor minted by the retired candidate index into a typed listing reset', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-activity-reset-'));
        roots.push(root);
        const { listCandidates } = createActivitySource([]);
        await expect(query(root, listCandidates, 'happier_external_candidate_index_v1:e30'))
            .rejects.toMatchObject({ name: 'ExternalSessionCandidateIndexCursorResetError' });
        expect(listCandidates).not.toHaveBeenCalled();
    });

    it('serves the native page and continuation when its optional checkpoints cannot be written', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-activity-checkpoint-unavailable-'));
        roots.push(root);
        const indexParent = join(root, 'external-sessions');
        await mkdir(indexParent);
        await writeFile(join(indexParent, 'candidate-indexes'), 'unavailable checkpoint directory');
        const { listCandidates } = createActivitySource(Array.from({ length: 4 }, (_, index) => ({
            remoteSessionId: `session-${index}`,
            updatedAtMs: 4 - index,
            linkData: { projectId: 'project' },
        })));

        const first = await query(root, listCandidates);
        expect(first.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['session-0', 'session-1', 'session-2']);
        expect(first.nextCursor).toBe('after:3');
        const next = await query(root, listCandidates, first.nextCursor ?? undefined);
        expect(next.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['session-3']);
        expect(next.nextCursor).toBeNull();
    });

    it('hydrates the selected unsearched page only and keeps checkpoints private', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-activity-hydrate-'));
        roots.push(root);
        const hydrateCandidates = vi.fn(async (candidates: readonly { remoteSessionId: string }[]) =>
            candidates.map((candidate) => ({ ...candidate, updatedAtMs: 1, title: `native ${candidate.remoteSessionId}` })));
        const base = {
            activeServerDir: root,
            agentIdentity: { pluginId: 'fixture', localId: 'fixture-agent' },
            agentSourceCustody: { kind: 'development' as const, registeredRootId: 'activity-page-test-root' },
            source: { kind: 'fixture' },
            limit: 5,
            hydrateCandidates,
            listCandidates: async () => ({
                candidates: [{ remoteSessionId: 'a', updatedAtMs: 2, title: 'rollout a', candidateIndexState: { v: 1, own: { ['__proto__']: 'kept' } } }],
                nextCursor: null,
            }),
        };
        const browse = await executeExternalSessionCandidateQuery(base);
        expect(browse.candidates).toEqual([expect.objectContaining({ remoteSessionId: 'a', title: 'native a' })]);
        expect(browse.candidates[0]).not.toHaveProperty('candidateIndexState');
        const searched = await executeExternalSessionCandidateQuery({ ...base, searchTerm: 'rollout' });
        expect(searched.candidates[0]).toMatchObject({ title: 'rollout a' });
        expect(hydrateCandidates).toHaveBeenCalledTimes(1);

        // The stored checkpoint (with an own __proto__ key) comes back to the Agent intact.
        let seen: unknown;
        await executeExternalSessionCandidateQuery({
            ...base,
            listCandidates: async (request) => {
                seen = request.readCandidateIndexState?.({ remoteSessionId: 'a' });
                return { candidates: [], nextCursor: null };
            },
        });
        expect(JSON.stringify(seen)).toBe(JSON.stringify({ v: 1, own: { ['__proto__']: 'kept' } }));
    });

    it('resets a continuation the Agent no longer recognises', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-activity-source-invalid-'));
        roots.push(root);
        await expect(executeExternalSessionCandidateQuery({
            activeServerDir: root,
            agentIdentity: { pluginId: 'fixture', localId: 'fixture-agent' },
            agentSourceCustody: { kind: 'development', registeredRootId: 'activity-page-test-root' },
            source: { kind: 'fixture' },
            limit: 5,
            cursor: 'stale-agent-cursor',
            listCandidates: async () => {
                throw new ExternalSessionProviderFailureError({
                    code: 'source_invalid', operation: 'listCandidates', message: 'cursor no longer decodes',
                });
            },
        })).rejects.toMatchObject({ name: 'ExternalSessionCandidateIndexCursorResetError' });
    });

    it('removes a retired candidate index on the first checkpoint write and retires sources no longer admitted', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-activity-retire-'));
        roots.push(root);
        const indexRoot = join(root, 'external-sessions', 'candidate-indexes', 'v1');
        const { listCandidates } = createActivitySource([{ remoteSessionId: 'a', updatedAtMs: 1, linkData: { projectId: 'p' } }]);
        await query(root, listCandidates);
        const [agentKey] = await readdir(indexRoot);
        const [sourceKey] = await readdir(join(indexRoot, agentKey!));
        const directory = join(indexRoot, agentKey!, sourceKey!);
        // A crawl index written by the previous design is removed by the next changed checkpoint.
        await rm(join(directory, 'row-state.json'));
        await writeFile(join(directory, 'index.json'), '{}');
        await writeFile(join(directory, 'index.rows.jsonl'), '{}\n');
        await mkdir(join(directory, 'threads'));
        await query(root, listCandidates);
        expect((await readdir(directory)).sort()).toEqual(['row-state.json']);

        await reconcileExternalSessionCandidateIndexes({ activeServerDir: root, admitted: [] });
        expect(await readdir(join(indexRoot, agentKey!))).toEqual([]);
    });
});
