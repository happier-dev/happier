import assert from 'node:assert/strict';
import test from 'node:test';

import { retireSupabaseFixturePlacements } from './databaseWorkbench.supabaseFixture.mjs';

function placementRetirementFixture({ deleteSource, deleteEnvironment, unlinkTarget }) {
    const placement = { environmentId: 'staging', projectSourceId: 'supabase-source', linkId: 'database-link' };
    const outstanding = [];
    let linked = true;
    let environmentDeletes = 0;
    const resources = {
        serverId: 'fixture-home',
        accountId: 'fixture-owner',
        placements: [placement],
        projectSourceId: placement.projectSourceId,
        environment: async () => ({ environment: { revision: linked ? 1 : 2 },
            targetLinks: linked ? [{ id: placement.linkId, revision: 1 }] : [] }),
        recordSignedRetirementFailure: resource => outstanding.push(resource),
        action: async (id, input) => {
            if (id === 'deployments.targets.unlink') {
                assert.equal(input.targetLinkId, placement.linkId);
                assert.equal(input.detachKeepRunning, true);
                if (unlinkTarget) return unlinkTarget;
                linked = false;
                return { ok: true, environmentId: placement.environmentId, targetLinkId: placement.linkId, detached: true };
            }
            if (id === 'deployments.environments.delete') {
                assert.equal(input.environmentId, placement.environmentId);
                assert.equal(input.detachKeepRunning, true);
                environmentDeletes += 1;
                return deleteEnvironment;
            }
            if (id === 'projects.sources.read') return { source: {
                id: placement.projectSourceId, owner: { accountId: 'fixture-owner' }, revision: 3,
            } };
            assert.equal(id, 'projects.sources.delete');
            assert.equal(input.sourceId, placement.projectSourceId);
            return deleteSource;
        },
    };
    return { resources, outstanding, environmentDeletes: () => environmentDeletes };
}

test('retains the exact Project Source after the Supabase Environment detaches', async () => {
    const { resources, outstanding } = placementRetirementFixture({
        deleteEnvironment: { ok: true, environmentId: 'staging', detached: true },
        deleteSource: { ok: false, error: 'source_conflict' },
    });
    assert.equal(await retireSupabaseFixturePlacements(resources), false);
    assert.deepEqual(outstanding, ['Project Source supabase-source']);
});

test('retains the exact Supabase Environment when the detach is unsettled', async () => {
    const { resources, outstanding } = placementRetirementFixture({
        deleteEnvironment: { ok: false, error: 'deployment_conflict' },
        deleteSource: { ok: true, sourceId: 'supabase-source' },
    });
    assert.equal(await retireSupabaseFixturePlacements(resources), false);
    assert.deepEqual(outstanding, ['Environment staging']);
});

test('allows Account retirement when both signed removals settle', async () => {
    const { resources, outstanding } = placementRetirementFixture({
        deleteEnvironment: { ok: true, environmentId: 'staging', detached: true },
        deleteSource: { ok: true, sourceId: 'supabase-source' },
    });
    assert.equal(await retireSupabaseFixturePlacements(resources), true);
    assert.deepEqual(outstanding, []);
});

test('retains the Environment when the unlink does not settle for its Link', async () => {
    const { resources, outstanding, environmentDeletes } = placementRetirementFixture({
        unlinkTarget: { ok: true, environmentId: 'staging', targetLinkId: 'other-link', detached: true },
        deleteEnvironment: { ok: true, environmentId: 'staging', detached: true },
        deleteSource: { ok: true, sourceId: 'supabase-source' },
    });
    assert.equal(await retireSupabaseFixturePlacements(resources), false);
    assert.deepEqual(outstanding, ['Environment staging']);
    assert.equal(environmentDeletes(), 0);
});
