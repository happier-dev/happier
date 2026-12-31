import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { afterEach, expect, it } from 'vitest';
import '@/sync/syncEngine';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { standardCleanup } from '@/dev/testkit';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { applyAcknowledgedAcpCatalog, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { projectBulkSessionAuthoringFact } from '@/sync/store/bulkSessionAuthoringFacts';
import { readBulkSessionAuthoringSnapshots } from './bulkSessionAuthoringHydration';

let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => { standardCleanup(); resetAcpCatalogSnapshotsForTests(); await homes?.dispose(); homes = undefined; });

it('loads the same session id from both exact Home authorities without overwriting either', async () => {
    const records = Object.fromEntries(['a', 'b'].map(home => [home, createPlainSessionCurrentProjectionRecordFixture({ id: 'same', active: true,
        metadata: { path: '/repo', host: 'host', flavor: 'codex', machineId: `machine-${home}` } })]));
    const boundary = createSessionReadBatchHttpBoundary(request => request.path === '/v2/sessions/same'
        ? Response.json({ session: records[request.home] }) : undefined);
    homes = await serveAccountHomes({ homes: [
        { key: 'a', serverUrl: 'https://bulk-authoring-a.test', accountId: 'account-a' },
        { key: 'b', serverUrl: 'https://bulk-authoring-b.test', accountId: 'account-b' },
    ], route: request => boundary.handle(request) });
    const targets = ['a', 'b'].map(key => ({ serverId: homes!.homes[key]!.id, sessionId: 'same' }));
    const loaded = await readBulkSessionAuthoringSnapshots(targets);
    expect(loaded.size).toBe(2);
    expect([...loaded.values()].map(value => value.errorCode)).toEqual([null, null]);
    expect(targets.map(target => projectBulkSessionAuthoringFact(target, loaded.get(sessionAddressKey(target))?.session ?? null)))
        .toMatchObject([{ status: 'ready', machineId: 'machine-a' }, { status: 'ready', machineId: 'machine-b' }]);
});

it.each([[true, { status: 'ready' }], [false, { status: 'skipped', reason: 'cannot_resume' }]] as const)(
    'reads whether an ended Session of an Agent the person added can go on (%s) from its Home', async (supportsLoadSession, expected) => {
    const record = createPlainSessionCurrentProjectionRecordFixture({ id: 'ended', active: false, metadata: { path: '/repo', host: 'host', machineId: 'machine',
        flavor: 'custom-acp', runtimeDescriptorV1: { v: 1, agentId: 'custom-acp', agent: { definitionId: 'shop' } },
        acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: 'shop', title: 'Shop agent' } } });
    const boundary = createSessionReadBatchHttpBoundary(request => request.path === '/v2/sessions/ended' ? Response.json({ session: record }) : undefined);
    homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://bulk-authoring-acp.test', accountId: 'account-a', currentAccount: true }],
        route: request => boundary.handle(request) });
    const target = { serverId: homes.homes.a!.id, sessionId: 'ended' };
    applyAcknowledgedAcpCatalog({ serverId: target.serverId, accountId: 'account-a' }, AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        id: 'shop', name: 'shop', title: 'Shop agent', launch: { kind: 'command', command: 'shop', args: [] }, env: {},
        capabilities: { supportsLoadSession }, createdAt: 1, updatedAt: 1 }] }), 1, true);
    const loaded = (await readBulkSessionAuthoringSnapshots([target])).get(sessionAddressKey(target));
    expect(projectBulkSessionAuthoringFact(target, loaded?.session ?? null, loaded?.resumeOptions, loaded?.errorCode)).toMatchObject(expected);
});

it('preserves nonempty config values for Mixed controls and planner clearing', () => {
    const address = { serverId: 'home', sessionId: 'config' };
    const fact = projectBulkSessionAuthoringFact(address, createSessionFixture({ id: address.sessionId, serverId: address.serverId, active: true,
        metadata: { path: '/repo', host: 'host', agent: 'codex', machineId: 'machine',
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 4, overrides: { effort: { updatedAt: 4, value: 'high' } } } } }));
    expect(fact.values.sessionConfigOptionOverrides?.overrides.effort?.value).toBe('high');
    expect(fact.planningTarget?.sessionConfigOptionOverrides?.overrides.effort?.value).toBe('high');
    expect(fact.values.sessionConfigOptionOverrides?.overrides.effort?.updatedAt).toBe(0);
});
