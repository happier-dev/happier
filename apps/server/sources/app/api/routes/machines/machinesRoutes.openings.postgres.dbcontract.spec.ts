import { machineRegistrationKeys } from "../../../../testkit/machineRegistrationKeys.testkit";
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, sealResourceRecipientEnvelopeFixture } from '@/testkit/accountEncryption';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { inReadSnapshot } from '@/storage/inTx';
import { resolveEffectiveMachineAccessForMachinesInTx } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { machinesRoutes } from './machinesRoutes';
import { createDbMaintenanceClient, onDbClientQuery, type PrismaClientType } from '@/storage/prisma';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Machine opening acquisition SQL (PostgreSQL)', () => {
    const statements: Prisma.QueryEvent[] = [];
    const selectedContent: { rows: number; bytes: number }[] = [];
    let client: PrismaClientType;
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run only through the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
        client = await createDbMaintenanceClient('postgres', undefined, { log: [{ emit: 'event', level: 'query' }] });
        onDbClientQuery(client, event => statements.push(event));
        await client.$connect();
    });
    afterAll(async () => { await client?.$disconnect(); await shutdownDbClient(); });

    const headers = (accountId: string) => ({ 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' });
    const contentBytes = (row: Readonly<{ metadata: string; daemonState: string | null; dataEncryptionKey: Uint8Array | null }>) =>
        Buffer.byteLength(row.metadata) + Buffer.byteLength(row.daemonState ?? '') + (row.dataEncryptionKey?.byteLength ?? 0);

    function tracedTransport() {
        // This transparent persistent-DB boundary measures actual returned content,
        // not response bytes or a SQL-text estimate. Policy and serialization stay real.
        return client.$extends({ query: { machine: { async $allOperations({ args, query }) {
            const result = await query(args);
            if (Array.isArray(result)) {
                let rows = 0;
                let bytes = 0;
                for (const row of result) {
                    if (typeof row === 'object' && row !== null && 'metadata' in row && typeof row.metadata === 'string') {
                        rows++;
                        bytes += Buffer.byteLength(row.metadata);
                        if ('daemonState' in row && typeof row.daemonState === 'string') bytes += Buffer.byteLength(row.daemonState);
                        if ('dataEncryptionKey' in row && row.dataEncryptionKey instanceof Uint8Array) bytes += row.dataEncryptionKey.byteLength;
                    }
                }
                if (rows) selectedContent.push({ rows, bytes });
            }
            return result;
        } } } });
    }

    async function fixture(mode: 'plain' | 'e2ee', count: number, contentRepeats = 1024) {
        const ownerKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding(ownerKeys.publicKey) : {}), encryptionMode: mode, name: 'Custodian' } });
        const recipient = await createEnrolledE2eeFixtureAccount();
        const dataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes }));
        const sealed = await sealResourceRecipientEnvelopeFixture(recipient.id, 'machine', dataKey);
        const recipientEnvelope = decodeBase64(sealed.encryptedDataKey);
        const content = mode === 'plain' ? {
            metadata: encodePlainMachineStoredContent({ host: 'workstation', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } : {
            metadata: encodeBase64(new Uint8Array(tweetnacl.secretbox(new TextEncoder().encode('machine metadata'.repeat(contentRepeats)), tweetnacl.randomBytes(24), dataKey))),
            daemonState: encodeBase64(new Uint8Array(tweetnacl.secretbox(new TextEncoder().encode('daemon state'.repeat(contentRepeats)), tweetnacl.randomBytes(24), dataKey))),
            dataEncryptionKey: ownerEnvelope,
        };
        const ids = Array.from({ length: count }, () => randomUUID());
        await db.machine.createMany({ data: ids.map((id, index) => ({ id, accountId: owner.id, ...content,
            installationId: `installation-${id}`, seq: index + 1, metadataVersion: 3, daemonStateVersion: 5,
            active: index % 2 === 0, lastActiveAt: new Date(1000 + index),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 2,
        })) });
        await db.machineGrant.createMany({ data: ids.map(machineId => ({ principalKind: 'account', machineId, accountId: recipient.id, accessLevel: 'view', createdByAccountId: owner.id })) });
        if (mode === 'e2ee') await db.machineKeyEnvelope.createMany({ data: ids.map(machineId => ({ machineId,
            recipientAccountId: recipient.id, encryptedDataKey: recipientEnvelope,
            machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(ownerEnvelope),
            recipientContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint,
        })) });
        return { owner, recipient, ids, content, ownerEnvelope, recipientEnvelope, dataKey };
    }

    it('invalidates the census when the recipient wrapping changes at the same Machine versions', async () => {
        const data = await fixture('e2ee', 1, 1);
        const [machineId] = data.ids;
        const originalTransaction = db.$transaction;
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                const read = (etag?: string) => app.inject({ method: 'GET', url: '/v1/machines', headers: {
                    ...headers(data.recipient.id), accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1,
                    ...(etag ? { 'if-none-match': etag } : {}),
                } });
                const initial = await read();
                expect(initial.statusCode, initial.body).toBe(200);
                expect(initial.json()).toMatchObject([{ id: machineId, dataEncryptionKey: encodeBase64(data.recipientEnvelope),
                    access: { accessState: 'ready' } }]);
                const etag = initial.headers.etag;
                expect(typeof etag).toBe('string');
                // A heartbeat changes the response clock without changing presence.
                await db.machine.update({ where: { id: machineId }, data: {
                    lastActiveAt: new Date(9999), updatedAt: new Date(initial.json()[0].updatedAt),
                } });
                statements.length = 0;
                let serializedRows = 0;
                const stringify = JSON.stringify;
                const spy = vi.spyOn(JSON, 'stringify').mockImplementation((...args: Parameters<typeof stringify>) => {
                    const value: unknown = args[0];
                    if (value && typeof value === 'object' && 'id' in value && value.id === machineId && 'metadata' in value) serializedRows++;
                    return stringify(...args);
                });
                try {
                    expect((await read(String(etag))).statusCode).toBe(304);
                } finally {
                    spy.mockRestore();
                }
                const blobSelects = statements.filter(({ query }) => /^SELECT\b/i.test(query.trimStart())
                    && /FROM "(?:public"\.")?Machine"/.test(query) && query.includes('"metadata"') && query.includes('"daemonState"')).length;
                console.info('MACHINE_CENSUS_304_BASELINE', { blobSelects, serializedRows });

                // Re-delivery can reseal the same Machine key to the same recipient
                // without changing the owner's wrapper, versions, or access state.
                const rotated = decodeBase64((await sealResourceRecipientEnvelopeFixture(data.recipient.id, 'machine', data.dataKey)).encryptedDataKey);
                await db.machineKeyEnvelope.update({
                    where: { machineId_recipientAccountId: { machineId, recipientAccountId: data.recipient.id } },
                    data: { encryptedDataKey: rotated },
                });
                const changed = await read(String(etag));
                expect(changed.statusCode, changed.body).toBe(200);
                expect(changed.headers.etag).not.toBe(etag);
                expect(changed.json()).toMatchObject([{ id: machineId, metadataVersion: 3, daemonStateVersion: 5,
                    dataEncryptionKey: encodeBase64(rotated), access: { accessState: 'ready' } }]);
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it('bounds present-user read-batch SQL across 100 Machines and a growing Team audience', async () => {
        const data = await fixture('e2ee', 100, 1);
        const team = await db.team.create({ data: { name: 'Read-batch cost Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: data.recipient.id, role: 'member' } });
        await db.machineGrant.createMany({ data: data.ids.map(machineId => ({ principalKind: 'team',
            machineId, teamId: team.id, accessLevel: 'view', createdByAccountId: data.owner.id,
        })) });
        const originalTransaction = db.$transaction;
        const traced = tracedTransport();
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(traced.$transaction, traced, args);
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                const measure = async (ids: string[], teamMembers: number, pending: boolean) => {
                    statements.length = 0;
                    const started = performance.now();
                    const response = await app.inject({ method: 'POST', url: '/v1/machines/read-batch',
                        headers: headers(data.owner.id), payload: { machineIds: ids } });
                    const elapsedMs = performance.now() - started;
                    expect(response.statusCode, response.body).toBe(200);
                    const results = MachineReadBatchResponseV1Schema.parse(response.json()).results;
                    expect(results.map(result => result.machineId)).toEqual(ids);
                    for (const result of results) {
                        expect(result.status).toBe('found');
                        if (result.status !== 'found') throw new Error('Expected owned Machine');
                        expect(result.machine).toMatchObject({ recipientWorkPending: pending,
                            access: { role: 'manage', accessState: 'ready' } });
                    }
                    // Query events observe the real persistent DB boundary, including
                    // CTEs and transaction statements; timings are report-only.
                    const recipient = statements.filter(event => /WITH(?: RECURSIVE)? selected AS/u.test(event.query)
                        && event.query.includes('MachineKeyEnvelope'));
                    const recipientSqlMs = recipient.reduce((sum, event) => sum + event.duration, 0);
                    const cost = { machines: ids.length, teamMembers, statements: statements.length,
                        recipientStatements: recipient.length, recipientSqlMs,
                        otherSqlMs: statements.reduce((sum, event) => sum + event.duration, 0) - recipientSqlMs,
                        elapsedMs };
                    console.info('MACHINE_READ_BATCH_TEAM_SQL', JSON.stringify(cost));
                    expect(cost.recipientStatements).toBe(1);
                    return cost;
                };
                const one = await measure(data.ids.slice(0, 1), 1, false);
                const fleet = await measure(data.ids, 1, false);
                const members = Array.from({ length: 99 }, () => ({ id: randomUUID(),
                    ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey), encryptionMode: 'e2ee' }));
                await db.account.createMany({ data: members });
                await db.teamMembership.createMany({ data: members.map(member => ({
                    teamId: team.id, accountId: member.id, role: 'member',
                })) });
                const audience = await measure(data.ids, 100, true);
                expect(fleet.statements).toBeLessThanOrEqual(one.statements);
                expect(audience.statements).toBeLessThanOrEqual(one.statements);
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it('lists a fleet without rereading its projected Machines for order or controller presence', async () => {
        const data = await fixture('plain', 20, 1);
        const [controller, guest, runner, revoked] = data.ids;
        await db.machine.update({ where: { id: runner }, data: { kind: 'ephemeral_session_runner' } });
        await db.machine.update({ where: { id: revoked }, data: { revokedAt: new Date() } });
        await db.managedMachine.create({ data: {
            homeId: await getOrCreateServerIdentityId(), custodianAccountId: data.owner.id,
            controllerMachineId: controller, controllerInstallationId: `installation-${controller}`,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Retained', choices: {} },
            enrolledMachineId: guest, desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
        } });
        const originalTransaction = db.$transaction;
        const traced = tracedTransport();
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(traced.$transaction, traced, args);
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                statements.length = 0;
                const response = await app.inject({ method: 'GET', url: '/v1/machines', headers: headers(data.owner.id) });
                expect(response.statusCode, response.body).toBe(200);
                const rows = response.json<Array<{ id: string }>>();
                expect(rows.map(row => row.id)).toEqual(data.ids.filter(id => id !== runner && id !== revoked).reverse());
                const machineReads = statements.filter(event => /^SELECT\b/u.test(event.query)
                    && /\bFROM\s+(?:"public"\.)?"Machine"/u.test(event.query));
                console.info('MACHINE_CENSUS_SQL', JSON.stringify({ machines: rows.length, machineReads: machineReads.length,
                    statements: statements.length }));
                expect(machineReads).toHaveLength(2);
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it.each([
        ['without an installation', false, { first: 1, unchanged: 1 }],
        // A new installation is first compared with this Account's Home-run computers.
        ['with its installation', true, { first: 2, unchanged: 1 }],
    ] as const)('returns new and unchanged Machine registrations %s from their admitting transaction', async (_name, installed, expected) => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const machineId = randomUUID();
        const installationKey = installationKeyPairFixture();
        const installationId = randomUUID();
        const installation = installed ? {
            installationId, ...machineRegistrationKeys(installationKey),
            installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(installationKey), accountId: account.id, machineId, installationId },
                privateKey: installationKey.secretKey }),
        } : {};
        const originalTransaction = db.$transaction;
        const traced = tracedTransport();
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(traced.$transaction, traced, args);
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                for (const attempt of ['first', 'unchanged'] as const) {
                    statements.length = 0;
                    const response = await app.inject({ method: 'POST', url: '/v1/machines', headers: headers(account.id),
                        payload: { id: machineId, metadata: 'retained-machine-metadata', dataEncryptionKey: null, ...installation } });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json().machine).toMatchObject({ id: machineId, metadata: 'retained-machine-metadata', metadataVersion: 1 });
                    const transactions = statements.filter(event => /^(COMMIT|ROLLBACK)\b/u.test(event.query)).length;
                    console.info('MACHINE_REGISTRATION_SQL', JSON.stringify({ attempt, transactions, statements: statements.length }));
                    expect.soft(transactions).toBe(expected[attempt]);
                }
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it('carries requested presence history in Machine sync without extra SQL', async () => {
        const data = await fixture('plain', 32, 1);
        const [machineId] = data.ids;
        const otherAccountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const foreign = await db.machine.create({ data: { id: randomUUID(), accountId: otherAccountId, metadata: '' } });
        const presenceTransitions = { v: 1, revision: 2, offline: { revision: 1, occurredAt: 10 }, online: { revision: 2, occurredAt: 20 } };
        await db.machine.update({ where: { id: machineId }, data: { presenceTransitions: JSON.stringify(presenceTransitions) } });
        const originalTransaction = db.$transaction;
        const traced = tracedTransport();
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(traced.$transaction, traced, args);
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                for (const [surface, request] of [
                    ['census', { method: 'GET' as const, url: '/v1/machines?includeRevoked=true' }],
                    ['changed', { method: 'POST' as const, url: '/v1/machines/read-batch',
                        payload: { machineIds: [machineId, foreign.id] } }],
                ] as const) {
                    const measure = async (optIn: boolean) => {
                        statements.length = 0;
                        const response = await app.inject({ ...request, headers: { ...headers(data.owner.id), ...(optIn
                            ? { accept: 'application/json;happier-machine-projection=presence-events-v1' } : {}) } });
                        expect(response.statusCode, response.body).toBe(200);
                        const body = response.json();
                        const rows = surface === 'census' ? body : MachineReadBatchResponseV1Schema.parse(body)
                            .results.flatMap(result => result.status === 'found' ? [result.machine] : []);
                        const cost = { statements: statements.length, presenceReads: statements.filter(event =>
                            /^SELECT\s+["`]?presenceTransitions/u.test(event.query)).length,
                            candidateReads: statements.filter(event => event.query.includes('"AutomationTrigger"')).length };
                        expect(rows).toHaveLength(surface === 'census' ? data.ids.length : 1);
                        expect(rows.some((row: { id: string }) => row.id === foreign.id)).toBe(false);
                        return { cost, row: rows.find((row: { id: string }) => row.id === machineId) };
                    };
                    const legacy = await measure(false);
                    const negotiated = await measure(true);
                    console.info('MACHINE_PRESENCE_SYNC_SQL', JSON.stringify({ surface, legacy: legacy.cost, negotiated: negotiated.cost }));
                    expect(legacy.row).not.toHaveProperty('presenceTransitions');
                    expect(negotiated.cost).toEqual(legacy.cost);
                    expect(negotiated.cost).toMatchObject({ presenceReads: 0, candidateReads: 0 });
                    expect(negotiated.row).toHaveProperty('presenceTransitions', presenceTransitions);
                }
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it('reads the exact daemon recovery Machine once for admission and history', async () => {
        const data = await fixture('plain', 1, 1);
        const [machineId] = data.ids;
        const transitions = { v: 1, revision: 1, offline: { revision: 1, occurredAt: 10 }, online: null };
        await db.machine.update({ where: { id: machineId }, data: { presenceTransitions: JSON.stringify(transitions) } });
        const originalTransaction = db.$transaction;
        const traced = tracedTransport();
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(traced.$transaction, traced, args);
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                statements.length = 0;
                const response = await app.inject({ method: 'GET', url: `/v1/machines/${machineId}/presence`, headers: headers(data.owner.id) });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual({ kind: 'present', machineId, transitions, occurrences: [] });
                const cost = { statements: statements.length, presenceReads: statements.filter(event =>
                    /^SELECT\s+["`]?presenceTransitions/u.test(event.query)).length };
                console.info('MACHINE_PRESENCE_RECOVERY_SQL', JSON.stringify(cost));
                expect(cost.presenceReads).toBe(0);
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it.each([
        { mode: 'plain', owned: true }, { mode: 'plain', owned: false },
        { mode: 'e2ee', owned: true }, { mode: 'e2ee', owned: false },
    ] as const)('acquires $mode owned=$owned content once for exact GET and a 128-Machine batch', async ({ mode, owned }) => {
        const data = await fixture(mode, 128);
        const actor = owned ? data.owner : data.recipient;
        const originalTransaction = db.$transaction;
        const traced = tracedTransport();
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(traced.$transaction, traced, args);
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                const measure = async (ids: string[], exact: boolean) => {
                    statements.length = 0;
                    selectedContent.length = 0;
                    const response = await app.inject({ method: exact ? 'GET' : 'POST',
                        url: exact ? `/v1/machines/${ids[0]}` : '/v1/machines/read-batch', headers: headers(actor.id),
                        ...(exact ? {} : { payload: { machineIds: ids } }),
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    const machines = exact ? [response.json().machine] : MachineReadBatchResponseV1Schema.parse(response.json()).results.map(result => {
                        expect(result.status).toBe('found');
                        if (result.status !== 'found') throw new Error('Expected accessible Machine');
                        return result.machine;
                    });
                    expect(machines.map(machine => machine.id)).toEqual(ids);
                    for (const machine of machines) {
                        expect(machine).toMatchObject({ metadata: data.content.metadata, daemonState: data.content.daemonState,
                            metadataVersion: 3, daemonStateVersion: 5, installationId: `installation-${machine.id}`,
                            operationProtocolCapabilitiesRevision: 2, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
                            access: { custodian: { accountId: data.owner.id, displayName: 'Custodian' }, role: owned ? 'manage' : 'use', resourceMode: mode, accessState: 'ready' },
                            dataEncryptionKey: mode === 'plain' ? owned ? MACHINE_PLAIN_DATA_KEY_MARKER : null : encodeBase64(owned ? data.ownerEnvelope : data.recipientEnvelope),
                        });
                        expect(machine.keyBasis).toEqual({ dataEncryptionKey: encodeBase64(data.content.dataEncryptionKey), metadataVersion: 3, daemonStateVersion: 5 });
                    }
                    const selects = statements.filter(event => /^SELECT\b/i.test(event.query));
                    const machineContentSelects = selects.filter(event => /FROM "(?:public"\.")?Machine"(?:\s|$)/.test(event.query)
                        && event.query.includes('"metadata"'));
                    return { machines, statements: statements.length, selects: selects.length, machineContentSelects: machineContentSelects.length,
                        machineContentBindings: machineContentSelects.map(event => (JSON.parse(event.params) as unknown[]).length),
                        maxBindings: Math.max(...statements.map(event => (JSON.parse(event.params) as unknown[]).length)),
                        selectedRows: selectedContent.reduce((sum, read) => sum + read.rows, 0), selectedBytes: selectedContent.reduce((sum, read) => sum + read.bytes, 0) };
                };
                const one = await measure([data.ids[0]!], true);
                const many = await measure(data.ids, false);
                expect(many.machines[0]).toEqual(one.machines[0]);
                console.info('MACHINE_OPENING_SQL', JSON.stringify({ mode, owned, machines: data.ids.length,
                    one: { ...one, machines: undefined }, many: { ...many, machines: undefined }, expectedBytesPerMachine: contentBytes(data.content) }));
                expect.soft(one.machineContentSelects).toBe(1);
                expect.soft(many.machineContentSelects).toBe(1);
                expect.soft(many.selects).toBe(one.selects);
                expect.soft(one.selectedRows).toBe(1);
                expect.soft(many.selectedRows).toBe(data.ids.length);
                expect.soft(one.selectedBytes).toBe(contentBytes(data.content));
                expect.soft(many.selectedBytes).toBe(data.ids.length * contentBytes(data.content));
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it('keeps an inventory-sized role map and opening read within the portable SQL bind boundary', async () => {
        const data = await fixture('e2ee', 1100, 1);
        const homeId = await getOrCreateServerIdentityId();
        await db.managedMachine.createMany({ data: data.ids.map(enrolledMachineId => ({
            homeId, custodianAccountId: data.owner.id, controllerMachineId: data.ids[0]!, controllerInstallationId: `installation-${data.ids[0]}`,
            enrolledMachineId, admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        })) });
        const originalTransaction = db.$transaction;
        const traced = tracedTransport();
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(traced.$transaction, traced, args);
        } });
        try {
            statements.length = 0;
            const missing = randomUUID();
            const ids = [...data.ids, data.ids[0]!, missing];
            const roles = await inReadSnapshot(tx => resolveEffectiveMachineAccessForMachinesInTx(tx, {
                machineIds: ids, accountIds: [data.owner.id, data.recipient.id],
            }));
            expect([...roles.keys()]).toEqual([...data.ids, missing]);
            for (const machineId of data.ids) expect([...roles.get(machineId)!.values()]).toEqual(['manage', 'use']);
            expect([...roles.get(missing)!.values()]).toEqual([null, null]);
            const roleReads = statements.filter(event => /^SELECT\b/i.test(event.query));
            const roleBindings = roleReads.map(event => (JSON.parse(event.params) as unknown[]).length);
            console.info('MACHINE_ROLE_BIND_SQL', JSON.stringify({ machines: roles.size, selects: roleReads.length, bindings: roleBindings }));
            expect.soft(roleReads).toHaveLength(2);
            expect.soft(Math.max(...roleBindings)).toBeLessThanOrEqual(999);
            statements.length = 0;
            const singletonRoles = await inReadSnapshot(tx => resolveEffectiveMachineAccessForMachinesInTx(tx, {
                machineIds: ids, accountIds: [data.recipient.id],
            }));
            expect([...singletonRoles.keys()]).toEqual([...roles.keys()]);
            for (const machineId of singletonRoles.keys()) {
                expect(singletonRoles.get(machineId)?.get(data.recipient.id)).toBe(roles.get(machineId)?.get(data.recipient.id));
            }
            const singletonRoleReads = statements.filter(event => /^SELECT\b/i.test(event.query));
            const singletonRoleBindings = singletonRoleReads.map(event => (JSON.parse(event.params) as unknown[]).length);
            console.info('MACHINE_SINGLETON_ROLE_BIND_SQL', JSON.stringify({ machines: singletonRoles.size,
                selects: singletonRoleReads.length, bindings: singletonRoleBindings }));
            expect.soft(singletonRoleReads).toHaveLength(2);
            expect.soft(Math.max(...singletonRoleBindings)).toBeLessThanOrEqual(999);
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                statements.length = 0;
                selectedContent.length = 0;
                const response = await app.inject({ method: 'POST', url: '/v1/machines/read-batch', headers: headers(data.recipient.id), payload: { machineIds: ids } });
                expect(response.statusCode, response.body).toBe(200);
                const results = MachineReadBatchResponseV1Schema.parse(response.json()).results;
                expect(results).toHaveLength(data.ids.length + 1);
                expect(results.slice(0, -1).every(result => result.status === 'found' && result.machine.access?.accessState === 'ready')).toBe(true);
                expect(results.at(-1)).toEqual({ machineId: missing, status: 'not_found' });
                const bindings = statements.map(event => (JSON.parse(event.params) as unknown[]).length);
                console.info('MACHINE_OPENING_BIND_SQL', JSON.stringify({ machines: data.ids.length,
                    selects: statements.filter(event => /^SELECT\b/i.test(event.query)).length, maxBindings: Math.max(...bindings),
                    selectedRows: selectedContent.reduce((sum, read) => sum + read.rows, 0) }));
                expect.soft(Math.max(...bindings)).toBeLessThanOrEqual(999);
                expect.soft(selectedContent.reduce((sum, read) => sum + read.rows, 0)).toBe(data.ids.length);
            });
        } finally { db.$transaction = originalTransaction; }
    });

    it('keeps exact and batch denial, key readiness, mode and fresh-grant decisions aligned', async () => {
        const data = await fixture('e2ee', 7);
        const [ready, missingKey, staleKey, revoked, replaced, runner, wrongMode] = data.ids;
        await db.machineKeyEnvelope.deleteMany({ where: { machineId: missingKey } });
        await db.machineKeyEnvelope.updateMany({ where: { machineId: staleKey }, data: { machineOwnerEnvelopeFingerprint: 'stale' } });
        await db.machine.update({ where: { id: revoked! }, data: { revokedAt: new Date() } });
        await db.machine.update({ where: { id: replaced! }, data: { replacedByMachineId: ready } });
        await db.machine.update({ where: { id: runner! }, data: { kind: 'ephemeral_session_runner' } });
        await db.machine.update({ where: { id: wrongMode! }, data: { metadata: encodePlainMachineStoredContent({ host: 'wrong-mode' }) } });
        const missing = randomUUID();
        const unrelated = await db.machine.create({ data: { id: randomUUID(), accountId: data.owner.id, ...data.content } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const ids = [ready!, missingKey!, staleKey!, revoked!, replaced!, runner!, wrongMode!, unrelated.id, missing];
            const batch = await app.inject({ method: 'POST', url: '/v1/machines/read-batch', headers: headers(data.recipient.id), payload: { machineIds: [...ids, ready!] } });
            expect(batch.statusCode, batch.body).toBe(200);
            const results = MachineReadBatchResponseV1Schema.parse(batch.json()).results;
            expect(results.map(result => result.machineId)).toEqual(ids);
            for (const result of results) {
                const exact = await app.inject({ method: 'GET', url: `/v1/machines/${result.machineId}`, headers: headers(data.recipient.id) });
                if (result.status === 'found') {
                    expect(exact.statusCode, exact.body).toBe(200);
                    expect(result.machine).toEqual(exact.json().machine);
                    if (result.machineId !== ready) expect(result.machine).toMatchObject({ metadata: null, daemonState: null, dataEncryptionKey: null,
                        access: { accessState: result.machineId === wrongMode ? 'refused' : 'key_pending' } });
                } else expect(exact.statusCode).toBe(404);
            }
            expect(results.filter(result => result.status === 'found').map(result => result.machineId)).toEqual([ready, missingKey, staleKey, wrongMode]);
            await db.machineGrant.deleteMany({ where: { principalKind: 'account', machineId: ready, accountId: data.recipient.id } });
            const withdrawn = await app.inject({ method: 'POST', url: '/v1/machines/read-batch', headers: headers(data.recipient.id), payload: { machineIds: [ready!] } });
            expect(withdrawn.json()).toEqual({ results: [{ machineId: ready, status: 'not_found' }] });
            const plain = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.machineGrant.create({ data: { principalKind: 'account', machineId: staleKey!, accountId: plain.id, accessLevel: 'view', createdByAccountId: data.owner.id } });
            const incompatible = await app.inject({ method: 'POST', url: '/v1/machines/read-batch', headers: headers(plain.id), payload: { machineIds: [staleKey!] } });
            expect(incompatible.json()).toMatchObject({ results: [{ status: 'found', machine: {
                metadata: null, daemonState: null, dataEncryptionKey: null, access: { accessState: 'refused' },
            } }] });
            await db.account.update({ where: { id: data.recipient.id }, data: { status: 'suspended' } });
            const suspended = await app.inject({ method: 'POST', url: '/v1/machines/read-batch', headers: headers(data.recipient.id), payload: { machineIds: [missingKey!] } });
            expect(suspended.json()).toEqual({ results: [{ machineId: missingKey, status: 'not_found' }] });
        });
    });
});
