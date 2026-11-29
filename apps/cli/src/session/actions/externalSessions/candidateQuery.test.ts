import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';

import {
    executeExternalSessionCandidateQuery as executeExternalSessionCandidateQueryOwner,
    resolveExternalSessionCandidateIdentityKey,
} from './candidateQuery';

const TEST_SOURCE_CUSTODY = Object.freeze({
    kind: 'development' as const,
    registeredRootId: 'candidate-query-test-root',
});

function executeExternalSessionCandidateQuery(
    params: Omit<Parameters<typeof executeExternalSessionCandidateQueryOwner>[0], 'agentSourceCustody'>
        & Partial<Pick<Parameters<typeof executeExternalSessionCandidateQueryOwner>[0], 'agentSourceCustody'>>,
) {
    return executeExternalSessionCandidateQueryOwner({
        ...params,
        agentSourceCustody: params.agentSourceCustody ?? TEST_SOURCE_CUSTODY,
    });
}

const roots: string[] = [];

/** Files the host keeps for this Agent/source (checkpoint store, retired index files). */
async function countCandidateIndexFiles(activeServerDir: string): Promise<number> {
    let found = 0;
    const walk = async (directory: string): Promise<void> => {
        const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            if (entry.isDirectory()) await walk(join(directory, entry.name));
            else if (entry.name.endsWith('.json') || entry.name.endsWith('.jsonl')) found += 1;
        }
    };
    await walk(join(activeServerDir, 'external-sessions', 'candidate-indexes', 'v1'));
    return found;
}

describe('External Sessions candidate query owner', () => {
    it('omits managed Session workspaces while retaining ordinary directories and the native continuation', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-managed-candidates-'));
        roots.push(root);
        const managed = createManagedSessionDirectories({ activeServerDir: root }).prepareForCreation({ sessionCreationTag: 'managed' });
        const page = await executeExternalSessionCandidateQuery({
            activeServerDir: root, agentIdentity: { pluginId: 'fixture', localId: 'agent' },
            source: { kind: 'fixture' }, limit: 10,
            listCandidates: async () => ({ candidates: [
                { remoteSessionId: 'managed', updatedAtMs: 3, cwd: managed.directory },
                { remoteSessionId: 'managed-child', updatedAtMs: 2, cwd: join(managed.directory, 'child') },
                { remoteSessionId: 'other-stack', updatedAtMs: 2, cwd: join(root, 'other-stack', 'session-directories', managed.allocationId) },
                { remoteSessionId: 'windows', updatedAtMs: 2, cwd: `C:\\Users\\qa\\stack-state\\Session-Directories\\${managed.allocationId}\\child` },
                { remoteSessionId: 'ordinary', updatedAtMs: 1, cwd: join(root, 'session-directories-project') },
                { remoteSessionId: 'ordinary-name', updatedAtMs: 1, cwd: join(root, 'session-directories', 'my-project') },
                { remoteSessionId: 'allocation-sibling', updatedAtMs: 1, cwd: `${managed.directory}-project` },
                { remoteSessionId: 'unknown', updatedAtMs: 0 },
            ], nextCursor: 'native-continuation' }),
        });
        expect(page.candidates.map(candidate => candidate.remoteSessionId)).toEqual(['ordinary', 'ordinary-name', 'allocation-sibling', 'unknown']);
        expect(page.nextCursor).toBe('native-continuation');
    });
    it('publishes content hits without writing a metadata candidate index, including an empty query', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-content-query-'));
        roots.push(root);
        const match = { snippet: 'decoded body', sourceItemId: 'item-1', messageIndex: 2 };
        const page = await executeExternalSessionCandidateQuery({
            activeServerDir: root,
            agentIdentity: { pluginId: 'fixture', localId: 'fixture-agent' },
            source: { kind: 'fixture' },
            searchTarget: 'content',
            limit: 10,
            listCandidates: async (request) => {
                expect(request.searchTarget).toBe('content');
                return { candidates: [{ remoteSessionId: 'remote', updatedAtMs: 1, match }], nextCursor: null, contentCoverage: 'partial' };
            },
        });
        expect(page).toMatchObject({ candidates: [{ match }], contentCoverage: 'partial' });
        expect(await countCandidateIndexFiles(root)).toBe(0);
    });
    afterEach(async () => {
        vi.unstubAllEnvs();
        await Promise.all(roots.splice(0).map(async (root) => {
            await rm(root, { recursive: true, force: true });
        }));
    });

    it('derives distinct opaque identities for duplicate native ids in different linkData scopes', () => {
        const projectA = resolveExternalSessionCandidateIdentityKey({
            remoteSessionId: 'shared-session',
            linkData: { projectId: 'project-a' },
        });
        const projectB = resolveExternalSessionCandidateIdentityKey({
            remoteSessionId: 'shared-session',
            linkData: { projectId: 'project-b' },
        });

        expect(projectA).toMatch(/^[a-f0-9]{64}$/);
        expect(projectB).toMatch(/^[a-f0-9]{64}$/);
        expect(projectA).not.toBe(projectB);
        expect(projectA).toBe(resolveExternalSessionCandidateIdentityKey({
            remoteSessionId: 'shared-session',
            linkData: { projectId: 'project-a' },
        }));
    });

});
