import { describe, expect, it } from 'vitest';

import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

import { inferRemoteTargetFromSnapshot, resolvePublishRemoteFromSnapshot, resolveForceWithLeaseTarget } from './remoteTarget';

function makeSnapshot(partial?: Partial<ScmWorkingSnapshot['branch']>): ScmWorkingSnapshot {
    return {
        projectKey: 'p',
        fetchedAt: 1,
        repo: {
            isRepo: true,
            rootPath: '/repo',
            backendId: 'git',
            mode: '.git',
        },
        branch: {
            head: 'main',
            upstream: 'origin/main',
            ahead: 0,
            behind: 0,
            detached: false,
            ...(partial ?? {}),
        },
        stashCount: 0,
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
        capabilities: {
            readStatus: true,
            readDiffFile: true,
            readDiffCommit: true,
            readLog: true,
            writeInclude: true,
            writeExclude: true,
            writeCommit: true,
            writeCommitPathSelection: true,
            writeCommitLineSelection: true,
            writeBackout: true,
            writeRemoteFetch: true,
            writeRemotePull: true,
            writeRemotePush: true,
            worktreeCreate: true,
        },
    };
}

describe('inferRemoteTargetFromSnapshot', () => {
    it('uses parsed upstream when available', () => {
        expect(inferRemoteTargetFromSnapshot(makeSnapshot({ upstream: 'upstream/feature/x' }))).toEqual({
            remote: 'upstream',
            branch: 'feature/x',
        });
    });

    it('uses the remote and branch that Git has configured when a remote name contains a slash', () => {
        const branch = { upstream: 'team/upstream/feature/x', upstreamOid: 'a'.repeat(40) };
        for (const upstreamTarget of [{ remote: 'team/upstream', branch: 'feature/x' }, { remote: 'team', branch: 'upstream/feature/x' }]) {
            const snapshot = makeSnapshot({ ...branch, upstreamTarget });
            expect(inferRemoteTargetFromSnapshot(snapshot)).toEqual(upstreamTarget);
            expect(resolveForceWithLeaseTarget(snapshot)).toMatchObject({ ...upstreamTarget, expectedRemoteOid: branch.upstreamOid });
        }
    });

    it('falls back to origin + head when upstream is missing', () => {
        expect(inferRemoteTargetFromSnapshot(makeSnapshot({ upstream: null, head: 'release/1.2' }))).toEqual({
            remote: 'origin',
            branch: 'release/1.2',
        });
    });

    it('returns null branch on detached head without upstream', () => {
        expect(
            inferRemoteTargetFromSnapshot(makeSnapshot({ upstream: null, head: null, detached: true }))
        ).toEqual({
            remote: 'origin',
            branch: null,
        });
    });

    it('does not fall back to active head for sapling backend snapshots without upstream', () => {
        expect(
            inferRemoteTargetFromSnapshot({
                ...makeSnapshot(),
                repo: {
                    isRepo: true,
                    rootPath: '/repo',
                    backendId: 'sapling',
                    mode: '.sl',
                },
                branch: {
                    head: '2f3f508ef55d',
                    upstream: null,
                    ahead: 0,
                    behind: 0,
                    detached: false,
                },
            })
        ).toEqual({
            remote: 'origin',
            branch: null,
        });
    });
});

describe('resolvePublishRemoteFromSnapshot', () => {
    it('prefers the backend-inferred remote when it is configured on the repository', () => {
        expect(resolvePublishRemoteFromSnapshot({
            ...makeSnapshot({ upstream: 'upstream/feature/x' }),
            repo: {
                ...makeSnapshot().repo,
                remotes: [
                    { name: 'origin', fetchUrl: 'git@example.com:origin.git' },
                    { name: 'upstream', fetchUrl: 'git@example.com:upstream.git' },
                ],
            },
        })).toBe('upstream');
    });
});

describe('resolveForceWithLeaseTarget', () => {
    it('binds the observed OID to the configured tracking target, including a differently named branch', () => {
        const observed = { ...makeSnapshot({ upstream: 'upstream/feature/x', head: 'local' }).branch, upstreamOid: 'a'.repeat(40) };
        expect(resolveForceWithLeaseTarget({ ...makeSnapshot(), branch: observed })).toEqual({
            remote: 'upstream', branch: 'feature/x', pushMode: 'force_with_lease', expectedRemoteOid: 'a'.repeat(40),
        });
    });

    it('never invents a lease for absent, malformed, detached or unobserved upstreams', () => {
        for (const branch of [
            { ...makeSnapshot().branch, upstreamOid: undefined },
            { ...makeSnapshot().branch, upstream: null, upstreamOid: 'a'.repeat(40) },
            { ...makeSnapshot().branch, upstream: 'origin', upstreamOid: 'a'.repeat(40) },
            { ...makeSnapshot().branch, upstreamOid: 'bad' },
            { ...makeSnapshot().branch, detached: true, upstreamOid: 'a'.repeat(40) },
        ]) expect(resolveForceWithLeaseTarget({ ...makeSnapshot(), branch })).toBeNull();
    });
});
