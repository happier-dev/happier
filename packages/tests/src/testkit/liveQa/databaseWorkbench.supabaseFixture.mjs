import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function openSupabaseFixtureProject({ projectRef, projectName, token }) {
    assert.match(projectRef, /^[a-z0-9]{20}$/u);
    assert.ok(typeof projectName === 'string' && projectName.startsWith('dbw-'));
    const base = 'https://api.supabase.com/v1/projects/' + projectRef;
    async function request(path, query) {
        const response = await fetch(base + path, { redirect: 'error',
            headers: { authorization: 'Bearer ' + token, ...(query ? { 'content-type': 'application/json' } : {}) },
            ...(query ? { method: 'POST', body: JSON.stringify({ query }) } : {}),
        });
        assert.equal(response.status, query ? 201 : 200);
        return response.json();
    }
    const project = await request('');
    assert.equal(project.ref ?? project.id, projectRef);
    assert.equal(project.name, projectName);
    assert.equal(project.status, 'ACTIVE_HEALTHY');
    return {
        read: query => request('/database/query/read-only', query),
        change: query => request('/database/query', query),
    };
}

export async function retireSupabaseFixturePlacements({ action, environment, recordSignedRetirementFailure,
    serverId, accountId, placements, projectSourceId }) {
    async function retire(resource, remove) {
        try {
            await remove();
            return true;
        } catch {
            recordSignedRetirementFailure(resource);
            return false;
        }
    }

    const environments = await Promise.all(placements.filter(placement => placement.environmentId).map(placement =>
        retire(`Environment ${placement.environmentId}`, async () => {
            let current = await environment(placement);
            const address = { serverId, environmentId: placement.environmentId };
            const link = current.targetLinks.map(row => row.targetLink ?? row)
                .find(row => row.id === placement.linkId && !row.deletedAtMs);
            if (link) {
                const unlinked = await action('deployments.targets.unlink', { ...address, expectedRevision: current.environment.revision,
                    targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: randomUUID(), detachKeepRunning: true },
                { change: true });
                assert.equal(unlinked.ok, true);
                assert.equal(unlinked.environmentId, placement.environmentId);
                assert.equal(unlinked.targetLinkId, link.id);
                assert.equal(unlinked.detached, true);
                current = await environment(placement);
            }
            const removed = await action('deployments.environments.delete', { ...address, expectedRevision: current.environment.revision,
                requestKey: randomUUID(), detachKeepRunning: true }, { change: true, onMachine: false });
            assert.equal(removed.ok, true);
            assert.equal(removed.environmentId, placement.environmentId);
            assert.equal(removed.detached, true);
        })));
    const sourceRetired = projectSourceId ? await retire(`Project Source ${projectSourceId}`, async () => {
        const scope = { serverId, sourceId: projectSourceId };
        const { source } = await action('projects.sources.read', scope, { onMachine: false });
        assert.equal(source.id, projectSourceId);
        assert.equal(source.owner.accountId, accountId);
        const removed = await action('projects.sources.delete', { ...scope, expectedRevision: source.revision },
            { change: true, onMachine: false });
        assert.equal(removed.ok, true);
        assert.equal(removed.sourceId, projectSourceId);
    }) : true;
    return sourceRetired && environments.every(Boolean);
}
