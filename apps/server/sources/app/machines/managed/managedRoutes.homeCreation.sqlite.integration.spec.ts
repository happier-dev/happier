import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_HOME_CREATION_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import type { ManagedAcquireRunStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { readMachinePresetRecipientCensus } from './machinePresetService';
import { storeOpaquePresetLaunch } from './managedRows';
import { registerManagedMachineRoutes } from './managedRoutes';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('Home-created computer reads the retained Plain start', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'managed-home-creation-', initAuth: true, initEncrypt: true, initFiles: false,
            env: { HAPPIER_SQL_TELEMETRY: '1' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const homeId = await getOrCreateServerIdentityId();
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, active: true, lastActiveAt: new Date(), installationId: randomUUID(), metadata: '{}',
        } });
        const agentStart: ManagedAcquireRunStartV1 = {
            workflowRun: {
                runId: randomUUID(), metadata: { title: 'Nightly tidy' },
                source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
                    kind: 'step', id: 'work', document: { text: 'Tidy the README', references: [], attachments: [] },
                    input: [], result: { kind: 'text' },
                }] } },
            },
            projectFilesSource: { target: { serverId: homeId, machineId: 'offline-source' }, directory: 'C:\\Users\\owner\\project' },
        };
        const preset = { v: 1 as const, name: 'Cloud', launch: {
            provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, name: 'Cloud', choices: {},
        } };
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: preset } });
        const managed = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: account.id, admittedActionRequestId: randomUUID(), enrolledMachineId: machine.id,
            admittedInput: { homeCreation: { pending: true, agentStart } }, presetId: randomUUID(), launch,
            retention: {}, creationState: 'active', desired: 'start', allocation: 'bound', wakeOnAcceptedMessage: false,
        } });
        return { agentStart, launch, preset, managed, ask: {
            method: 'POST' as const, url: MANAGED_HOME_CREATION_PATH_V1, payload: { homeId, machineId: machine.id },
            headers: { 'x-test-user-id': account.id, 'x-test-auth-token-kind': 'terminal', 'x-test-auth-machine-id': machine.id },
        } };
    }

    it('returns the bound App preset request to its enrolled daemon through the existing creation read', async () => {
        const { ask, launch, managed, preset } = await fixture();
        await db.managedMachine.update({ where: { id: managed.id }, data: {
            admittedInput: {
                enrollmentAccountId: managed.custodianAccountId,
                computeInput: { selection: { kind: 'preset', homeId: managed.homeId, id: managed.presetId, revision: 1 } },
                requestEnvelopeDigest: 'app-preset-request',
                continuation: null,
            },
            presetRevision: 1,
            retention: { kind: 'until-delete' },
            launch: { ...launch, content: { t: 'plain', v: {
                ...preset, setup: { scripts: [{ body: 'echo preset-ready', affects: 'none' }] },
            } } },
        } });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const response = await captureSqlTelemetry(() => app.inject(ask));
            expect(response.result.statusCode).toBe(200);
            expect(response.result.json()).toEqual({
                creation: { managedId: managed.id, requestId: managed.admittedActionRequestId },
            });
            expect(response.summary).toMatchObject({ ormCount: 1, txCount: 0 });
        });
    });

    it('serves the same authored Windows operand with and without a retained preset choice', async () => {
        const { agentStart, ask, launch, managed, preset } = await fixture();
        const creation = { managedId: managed.id, requestId: managed.admittedActionRequestId, agentStart };
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const older = await app.inject(ask);
            expect(older.statusCode).toBe(200);
            expect(older.json()).toEqual({ creation });

            const projectFiles = { kind: 'none' };
            await db.managedMachine.update({ where: { id: managed.id }, data: {
                launch: { ...launch, content: { t: 'plain', v: { ...preset, projectFiles } } },
            } });
            const current = await app.inject({ ...ask, headers: { ...ask.headers, ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            ) } });
            expect(current.statusCode).toBe(200);
            expect(current.json()).toEqual({ creation: { ...creation, projectFiles } });
        });
    });

    it('reads pending and empty creation in one statement each and safely settles the current request', async () => {
        const { ask, managed, agentStart } = await fixture();
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const report = (requestId: string) => app.inject({
                ...ask, payload: { ...ask.payload, settled: { requestId } },
            });
            const stale = await report(randomUUID());
            expect(stale.statusCode).toBe(409);
            expect(stale.json()).toEqual({ code: 'request_conflict' });

            const pending = await captureSqlTelemetry(() => app.inject(ask));
            expect(pending.result.statusCode).toBe(200);
            expect(pending.result.json()).toEqual({
                creation: { managedId: managed.id, requestId: managed.admittedActionRequestId, agentStart },
            });

            const settled = await captureSqlTelemetry(() => report(managed.admittedActionRequestId));
            expect(settled.result.statusCode).toBe(200);
            expect(settled.result.json()).toEqual({ creation: null });
            expect(settled.summary!.txCount).toBe(1);

            await db.managedMachine.update({ where: { id: managed.id }, data: { archivedAt: new Date() } });
            const empty = await captureSqlTelemetry(() => app.inject(ask));
            expect(empty.result.statusCode).toBe(200);
            expect(empty.result.json()).toEqual({ creation: null });
            expect(pending.summary).toMatchObject({ ormCount: 1, txCount: 0 });
            expect(empty.summary).toMatchObject({ ormCount: 1, txCount: 0 });
        });
    });

    it('reads an encrypted computer after its creator stopped it before enrollment', async () => {
        const account = await createEnrolledE2eeFixtureAccount();
        const homeId = await getOrCreateServerIdentityId();
        const presetId = randomUUID();
        const observation = { availability: 'absent', power: 'unknown', observedAt: Date.now() };
        const census = await readMachinePresetRecipientCensus({ accountId: account.id,
            input: { homeId, owner: { kind: 'account', accountId: account.id } } });
        if (census?.kind !== 'ready') throw new Error('Expected the creator’s recipient census');
        const sealed = await sealManagedMachinePresetContentV1({ presetId, homeId, mode: 'e2ee', actor: null, randomBytes,
            content: { v: 1, name: 'Cloud café', funding: { kind: 'home', size: 'small' } },
            recipientCensus: census.recipients });
        const managed = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: account.id, admittedActionRequestId: randomUUID(),
            admittedInput: { enrollmentAccountId: account.id, homeCreation: { errorCode: 'creation_canceled' } },
            presetId, presetRevision: 2,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] }),
            allocation: 'confirmed-absent', creationState: 'canceled', desired: 'delete', desiredWhen: 'now', observation,
            retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: false,
        } });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.get'),
                payload: { homeId, managedId: managed.id }, headers: { 'x-test-user-id': account.id } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                machine: { id: managed.id, creationState: 'canceled', desired: 'delete', allocation: 'confirmed-absent',
                    observation, homeCreation: { errorCode: 'creation_canceled' } },
                presetContent: { content: sealed.content, recipientEnvelope: sealed.recipients[0]!.envelope },
            });
        });
    });

    it('rejects malformed retained Plain preset content before returning the start', async () => {
        const { ask, launch, managed, preset } = await fixture();
        await db.managedMachine.update({ where: { id: managed.id }, data: {
            launch: { ...launch, content: { t: 'plain', v: { ...preset, projectFiles: { kind: 'invalid' } } } },
        } });
        await withAuthenticatedTestApp(registerManagedMachineRoutes, async app => {
            const response = await app.inject(ask);
            expect(response.statusCode).toBe(500);
            expect(response.json()).not.toHaveProperty('creation');
        });
    });
});
