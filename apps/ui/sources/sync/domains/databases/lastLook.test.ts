import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseStatsObservationV1, DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { getPersistenceStorage, clearPersistenceStorage, getPersistenceStorageWebKey } from '@/sync/domains/state/persistenceStorage';
import { createDatabaseStatsLastLook } from './lastLook';

const target: DatabaseTargetV1 = {
    kind: 'deployment_service', environment: { serverId: 'home', projectSourceId: 'project-source', environmentId: 'env' },
    deploymentId: 'deployment', targetLinkId: 'target-link', serviceId: 'postgres', database: 'app',
};
const scope = { serverId: 'home', accountId: 'viewer' };
const observation = (calls: string, observedAtMs: number): Extract<DatabaseStatsObservationV1, { status: 'available'; group: 'statements' }> => ({
    v: 1, engineId: 'postgresql', status: 'available', group: 'statements', observedAtMs,
    scope: { database: 'app' }, intervalBasis: { bindingKey: 'bound-service', databaseIdentity: '16384', selectionKey: 'top-statements', statsResetAt: 'first-reset' },
    coverage: { status: 'complete' }, completeness: { complete: false, reason: 'page' },
    data: [{ key: 'shown', database: 'app', shape: 'SELECT private_shape FROM accounts', calls, totalTimeMs: Number(calls) * 2, rows: calls, nativeTimeUnit: 'milliseconds' },
        { key: 'not-shown', database: 'app', shape: 'SELECT hidden_shape', calls: '100', totalTimeMs: 200, rows: '100', nativeTimeUnit: 'milliseconds' }],
});

afterEach(() => { vi.restoreAllMocks(); clearPersistenceStorage(); });

describe('device-local database last look', () => {
    it('compares a reopened view with the newer sibling-tab visit for its Account', async () => {
        const tab = Object.assign(new EventTarget(), { localStorage: {} });
        vi.stubGlobal('window', tab);
        vi.stubGlobal('document', {});
        const otherScope = { ...scope, accountId: 'other' };
        const device = getPersistenceStorage();
        createDatabaseStatsLastLook(scope, target).observe(observation('10', 1000), ['shown']);
        const key = device.getAllKeys().find(key => key.startsWith('ui-state:database-statements-last-look-v1:'));
        expect(key).toBeDefined();
        createDatabaseStatsLastLook(otherScope, target).observe(observation('20', 2000), ['shown']);

        // Give the sibling its own module-local cache over the same backing storage.
        vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: tab.localStorage }));
        vi.resetModules();
        const sibling = await import('./lastLook');
        expect(sibling.createDatabaseStatsLastLook(scope, target).observe(observation('30', 3000), ['shown']).persistenceError)
            .toBeNull();

        vi.stubGlobal('window', tab);
        tab.dispatchEvent(Object.assign(new Event('storage'), {
            key: getPersistenceStorageWebKey(key!), storageArea: tab.localStorage,
        }));
        expect({
            reopened: createDatabaseStatsLastLook(scope, target).observe(observation('50', 5000), ['shown']).comparison,
            otherAccount: createDatabaseStatsLastLook(otherScope, target).observe(observation('60', 6000), ['shown']).comparison,
        }).toMatchObject({
            reopened: { status: 'available', fromMs: 3000, rows: [{ key: 'shown', calls: '20' }] },
            otherAccount: { status: 'available', fromMs: 2000, rows: [{ key: 'shown', calls: '40' }] },
        });
    });

    it('holds the preceding-open baseline, writes only shown tuples once and uses the next open rather than refresh as last look', () => {
        const writes = vi.spyOn(getPersistenceStorage(), 'set');
        const first = createDatabaseStatsLastLook(scope, target);
        expect(writes).not.toHaveBeenCalled();
        expect(first.observe(observation('10', 1000), ['shown']).comparison).toEqual({ status: 'unavailable', reason: 'previous_sample_required' });
        expect(writes).toHaveBeenCalledTimes(1);
        first.observe(observation('20', 2000), ['shown']);
        expect(writes).toHaveBeenCalledTimes(1);
        const second = createDatabaseStatsLastLook(scope, target);
        const comparison = second.observe(observation('30', 3000), ['shown']).comparison;
        expect(comparison).toMatchObject({ status: 'available', fromMs: 1000, rows: [{ key: 'shown', calls: '20', totalTimeMs: 40, rows: '20' }] });
        expect(writes).toHaveBeenCalledTimes(2);
        expect(second.observe(observation('40', 4000), ['shown']).comparison).toMatchObject({ status: 'available', fromMs: 1000, rows: [{ calls: '30' }] });
        expect(writes).toHaveBeenCalledTimes(2);
        const stored = writes.mock.calls.at(-1)?.[1];
        expect(typeof stored).toBe('string');
        expect(JSON.parse(String(stored))).toMatchObject({ observedAtMs: 3000, rows: [{ key: 'shown', calls: '30' }] });
        expect(String(stored)).not.toContain('private_shape');
        expect(String(stored)).not.toContain('not-shown');
        expect(String(stored)).not.toContain('hidden_shape');
    });

    it('preserves a usable baseline through partial observations and delegates resets and complete scope isolation to their owners', () => {
        createDatabaseStatsLastLook(scope, target).observe(observation('10', 1000), ['shown']);
        const partial = observation('20', 2000);
        partial.coverage = { status: 'partial', reasons: ['visibility_restricted'] };
        expect(createDatabaseStatsLastLook(scope, target).observe(partial, ['shown']).comparison).toEqual({ status: 'unavailable', reason: 'visibility_restricted' });
        expect(createDatabaseStatsLastLook(scope, target).observe(observation('30', 3000), ['shown']).comparison).toMatchObject({ status: 'available', fromMs: 1000 });
        const reset = observation('2', 4000);
        reset.intervalBasis.statsResetAt = 'new-reset';
        expect(createDatabaseStatsLastLook(scope, target).observe(reset, ['shown']).comparison).toEqual({ status: 'unavailable', reason: 'counter_reset' });
        expect(createDatabaseStatsLastLook({ ...scope, accountId: 'other' }, target).observe(observation('50', 5000), ['shown']).comparison).toEqual({ status: 'unavailable', reason: 'previous_sample_required' });
        expect(createDatabaseStatsLastLook({ ...scope, serverId: 'other' }, target).observe(observation('50', 5000), ['shown']).comparison).toEqual({ status: 'unavailable', reason: 'previous_sample_required' });
        expect(createDatabaseStatsLastLook(scope, { ...target, database: 'another' }).observe(observation('50', 5000), ['shown']).comparison).toEqual({ status: 'unavailable', reason: 'previous_sample_required' });
    });

    it('remembers the last look of an engine without per-statement reset times', () => {
        const look = (calls: string, at: number) => {
            const seen = observation(calls, at);
            seen.coverage = { status: 'partial', reasons: ['reset_marker_unavailable'] };
            return createDatabaseStatsLastLook(scope, target).observe(seen, ['shown']).comparison;
        };
        expect(look('10', 1000)).toEqual({ status: 'unavailable', reason: 'previous_sample_required' });
        expect(look('30', 2000)).toMatchObject({ status: 'available', fromMs: 1000, rows: [{ calls: '20' }] });
    });

    it.each([true, false])('reopens after the device rejects a Last Look write (prior baseline: %s)', prior => {
        if (prior) createDatabaseStatsLastLook(scope, target).observe(observation('10', 1000), ['shown']);
        vi.spyOn(getPersistenceStorage(), 'set').mockImplementationOnce(() => { throw new Error('device storage unavailable'); });
        const result = createDatabaseStatsLastLook(scope, target).observe(observation('20', 2000), ['shown']);
        const firstLook = { status: 'unavailable', reason: 'previous_sample_required' };
        expect(result.comparison).toMatchObject(prior
            ? { status: 'available', fromMs: 1000, rows: [{ calls: '10' }] }
            : firstLook);
        expect(result.persistenceError).toMatchObject({ name: 'UiStatePersistenceError' });

        const reopened = createDatabaseStatsLastLook(scope, target).observe(observation('30', 3000), ['shown']);
        expect(reopened.persistenceError).toBeNull();
        expect(reopened.comparison).toMatchObject(prior
            ? { status: 'available', fromMs: 1000, rows: [{ calls: '20' }] }
            : firstLook);
        expect(createDatabaseStatsLastLook(scope, target).observe(observation('50', 5000), ['shown']).comparison)
            .toMatchObject({ status: 'available', fromMs: 3000, rows: [{ calls: '20' }] });
    });

    it('retains Windows worktree identities through the web device-storage boundary', () => {
        const windows: DatabaseTargetV1 = {
            kind: 'worktree', accountId: 'viewer', installationId: 'install', projectKey: 'project',
            workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: 'C:\\work' },
            source: { kind: 'env_file', path: 'C:\\work\\.env', variable: 'DATABASE_URL' },
        };
        expect(createDatabaseStatsLastLook(scope, windows).observe(observation('10', 1000), ['shown']).persistenceError).toBeNull();
        expect(createDatabaseStatsLastLook(scope, windows).observe(observation('20', 2000), ['shown']).comparison)
            .toMatchObject({ status: 'available', fromMs: 1000, rows: [{ calls: '10' }] });
    });
});
