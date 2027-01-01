import { randomBytes, randomUUID } from 'node:crypto';
import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerScheduledJobV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1, HomeComputeReadV1Schema, TeamComputeReadV1Schema } from '@happier-dev/protocol/home/governance';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { CLOUD_COMPUTER_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { MachineProvisionerOptionsResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { expect, it, vi } from 'vitest';

import { BROKER_TEAM_COMPUTE_PERMISSIONS_PATH } from './privateBrokerTeamStartPermissionWire';

import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { runHomeComputeInventoryPass } from '@/app/sandboxes/homeComputeInventory';
import { loadHomeCompute } from '@/app/sandboxes/homeComputeProviders';
import { readHomeComputeProviderKeys } from '@/app/sandboxes/homeComputeSettings';
import { registerHomeComputeRoutes, registerTeamComputeRoutes } from '@/app/sandboxes/registerHomeComputeRoutes';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createBoatWeb } from '@/app/workers/hostedBoatWeb.testkit';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { prepareInstalledBrokerEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { BROKER_RENTAL_HOME_PATH_V1, brokerRentalOperandContext } from './privateBrokerRentalWire';

it.each(['Home', 'Team'])('saves, replaces and withdraws a signed provider through %s administration', async scope => {
    const origin = 'https://broker.example.test';
    const submitToken = randomBytes(32).toString('base64url');
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-rental-owner-',
        env: { ...homeGuestCliEnv(),
            HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY: 'broker', HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken } });
    const close: Array<() => Promise<unknown>> = [() => home.close()];
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Missing fixture Home identity');
        const brokerId = 'private-broker';
        const proofLifetimeMs = 55_000;
        const keyId = 'rental-key';
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
        const recoverySecret = randomBytes(32);
        const pqSigningPublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'e2ee', homeRole: 'owner', pqSigningPublicKey: Buffer.from(pqSigningPublicKey) } });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const authority = { homeId, accountId, isCurrent: () => true, credentials: { token, secret: encodeBase64(recoverySecret, 'base64url') } };
        const storage = await createBrokerTestDatabase();
        close.push(() => storage.close());
        const provider = { pluginId: 'happier.machine.boat', localId: 'boat' };
        const service = { pluginId: provider.pluginId, localId: 'boat-account' };
        const web = createBoatWeb(homeId, Date.now);
        const keysUsed: string[] = [];
        let refuseOptions = false;
        let inventory: { id: string; state: string; labels: Record<string, string> }[] | undefined;
        let refuseInventory = false;
        let nativeDeletes = 0;
        const nativeOperation = `bdop_${'a'.repeat(32)}`;
        let deletionCompleted = false;
        const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId, rentalReceiptSeed: randomBytes(32),
            key: { keyId, publicKey, privateKey }, proofLifetimeMs, submissionTokens: [{ homeId, token: submitToken }],
            resolveProviderAddresses: async () => ['93.184.215.14'],
            fetchProvider: async (target, init) => {
                keysUsed.push(new Headers(init?.headers).get('authorization') ?? '');
                if (inventory && new URL(String(target)).pathname === '/api/v1/sandboxes') {
                    if (refuseInventory) throw new TypeError('Fixture provider unavailable');
                    const nextPage = new URL(String(target)).searchParams.has('cursor');
                    const laterPage = (item: { id: string }) => item.id === 'bx_abcdefgh' || item.id === 'bx_abcdwxyz';
                    return Response.json({ ok: true, type: 'sandboxes', sandboxes: inventory.filter(item => laterPage(item) === nextPage),
                        pageInfo: { hasMore: !nextPage, nextCursor: nextPage ? null : 'next-page' } });
                }
                const path = new URL(String(target)).pathname;
                if (inventory && path.startsWith('/api/v1/sandboxes/')) {
                    const id = path.split('/').at(-1);
                    const sandbox = inventory.find(item => item.id === id);
                    if (!sandbox) return Response.json({ ok: false, code: 'not_found' }, { status: 404 });
                    if (init?.method !== 'DELETE') return Response.json({ ok: true, type: 'sandbox', sandbox });
                    nativeDeletes++;
                    return Response.json({ ok: true, type: 'deletion',
                        operation: { id: nativeOperation, kind: 'sandbox', targetId: id, status: 'pending' } }, { status: 202 });
                }
                if (inventory && path === `/api/v1/deletion-operations/${nativeOperation}`) {
                    return Response.json({ ok: true, type: 'deletion',
                        operation: { id: nativeOperation, kind: 'sandbox', targetId: 'bx_abcdefgh',
                            status: deletionCompleted ? 'completed' : 'pending' } });
                }
                if (path === '/api/v1/saved-snapshots') {
                    if (refuseOptions) return Response.json({ ok: false, code: 'unauthorized' }, { status: 401 });
                    return Response.json({ ok: true, type: 'snapshot.saved.list', snapshots: [] });
                }
                return web.request(target, init);
            } });
        close.push(() => broker.close());
        const api = createAuthenticatedTestApp({ authentication: 'real' });
        close.push(() => api.close());
        registerHomeComputeRoutes(api);
        registerTeamComputeRoutes(api);
        registerHomeBrokerRoutes(api);
        registerManagedMachineRoutes(api);
        let beforeHomeReceivesReplace: (() => Promise<void>) | undefined;
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            expect(url.origin).toBe(origin);
            const response = await broker.app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            const concurrentUpdate = beforeHomeReceivesReplace;
            beforeHomeReceivesReplace = undefined;
            await concurrentUpdate?.();
            return new Response(response.body, { status: response.statusCode });
        });
        close.push(async () => { relay.mockRestore(); });
        const send = (url: string, payload: object) => api.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${token}` } });
        const otherAccounts = scope === 'Team' ? await Promise.all(['admin', 'member', 'outsider'].map(async kind => {
            const secret = randomBytes(32);
            const key = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret));
            const { id } = await db.account.create({ data: { encryptionMode: 'e2ee', pqSigningPublicKey: Buffer.from(key) } });
            const token = await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user', signIn: 'new' });
            return { kind, id, token, authority: { homeId, accountId: id, isCurrent: () => true,
                credentials: { token, secret: encodeBase64(secret, 'base64url') } } };
        })) : [];
        const team = scope === 'Team' ? await db.team.create({ data: { name: 'Team with a Broker provider', paidSeats: 3,
            memberships: { create: [{ accountId, role: 'owner' }, { accountId: otherAccounts[0]!.id, role: 'admin' },
                { accountId: otherAccounts[1]!.id, role: 'member' }] } } }) : undefined;
        const providerId = randomUUID();
        const prepare = async (version: number, token: string, id = providerId, machinesAtOnce?: number, signer = authority) => {
            const entry = await prepareInstalledBrokerEntry(signer, {
                brokerId, wrappingKey, entry: { entryId: id, entryVersion: version, ref: { service, accountId: id },
                    authenticationModeId: 'token', destination: null, settings: { ...(team ? { rentalTeamId: team.id } : {}),
                        rental: { authority: team ? 'team' : 'operator', provider: { id, provider, state: 'active', allowedSizes: ['small'], ...(machinesAtOnce === undefined ? {} : { machinesAtOnce }) } } } },
                secret: { credentialValues: { token }, configurationValues: {} },
            });
            if (!entry) throw new Error('App signer did not prepare a Broker entry');
            return entry;
        };
        const press = async (...[entry, actionId, input, signer]: [
            Awaited<ReturnType<typeof prepare>>, Parameters<typeof prepareInstalledBrokerPress>[1]['actionId'],
            Parameters<typeof prepareInstalledBrokerPress>[1]['input'], typeof authority?,
        ]) => {
            const result = await prepareInstalledBrokerPress(signer ?? authority, { brokerId, proofLifetimeMs, entries: [entry], actionId, input });
            if (!result) throw new Error('App signer did not prepare a Broker job');
            return result;
        };
        const read = async (includeProviderPolicy?: true) => {
            const response = await send('/v1/home/compute/get', { includeProviderPolicy });
            expect(response.statusCode, response.body).toBe(200);
            return HomeComputeReadV1Schema.parse(response.json());
        };
        const verifyInventory = async (entry: Awaited<ReturnType<typeof prepare>>,
            sendList: () => Promise<{ statusCode: number; body: string; json(): unknown }>) => {
            const managedId = randomUUID();
            const recordedId = randomUUID();
            const foreignId = randomUUID();
            const leasedId = randomUUID();
            const startOperationId = randomUUID();
            const labels = (id: string, markedHome = homeId) => ({
                'happier-home-id': markedHome, 'happier-compute-connection-id': providerId, 'happier-managed-id': id,
            });
            inventory = [
                { id: 'bx_abcdefgh', state: 'ready', labels: labels(managedId) },
                { id: 'bx_jkmnpqrs', state: 'ready', labels: labels(recordedId) },
                { id: 'bx_tuvwxyz2', state: 'ready', labels: labels(foreignId, 'another-home') },
                { id: 'bx_abcdwxyz', state: 'ready', labels: labels(leasedId) },
            ];
            // Seed a standing rental visible only to the Broker.
            await storage.database.query(`INSERT INTO broker_operation (operation_id, resource_id, credential_revision, digest)
                SELECT $1, resource_id, revision, $2 FROM broker_credential_binding WHERE entry_digest = $2`, [startOperationId, entry.entryDigest]);
            await storage.database.query(`INSERT INTO broker_rental
                (managed_id, start_operation_id, home_id, account_id, renter_signing_public_key, entry_digest,
                 provider, funding, choices, retention, lease_id, ends_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,'{}','{}','{}',$8,$9)`, [
                leasedId, startOperationId, homeId, accountId, encodeBase64(pqSigningPublicKey, 'base64url'), entry.entryDigest,
                provider, randomUUID(), Date.now() + 60_000,
            ]);
            await db.hostedSandboxLease.create({ data: {
                managedMachineId: recordedId, accountId, provider: providerId,
                providerResourceId: 'bx_jkmnpqrs', resourceTier: 'standard', reservedCredits: 0, includedReservedCredits: 0,
                fenceToken: randomUUID(), status: 'running', expiresAt: new Date(Date.now() + 60_000),
            } });
            const runPass = () => runHomeComputeInventoryPass({
                homeId, now: Date.now(), fetch: globalThis.fetch, signal: new AbortController().signal,
            });
            const firstProviderCall = keysUsed.length;
            await runPass();
            const listed = await sendList();
            expect(listed.statusCode, listed.body).toBe(200);
            const items = [{ nativeId: 'bx_abcdefgh', managedId }];
            expect.soft(listed.json()).toMatchObject({ inventory: [{
                providerId, status: 'checked', lastCheckedAt: expect.any(Number), items,
            }] });
            expect.soft(keysUsed.splice(firstProviderCall)).toEqual(Array(2).fill('Bearer key-of-boat'));
            const deletePath = managedMachineActionEndpointPathV1(MANAGED_DELETE_ACTION_ID_V1);
            const target = (nativeId: string, managedId: string) => ({
                homeId, intent: 'delete' as const, reviewedDependencies: true as const,
                providerInventory: { ...(team ? { teamId: team.id } : {}), providerId, nativeId, managedId },
            });
            const signed = async (nativeId: string, managedId: string) => {
                const input = target(nativeId, managedId);
                return { ...input, brokerJob: await press(entry, MANAGED_DELETE_ACTION_ID_V1, input) };
            };
            const forgotten = await signed('bx_abcdefgh', managedId);
            const unsigned = await send(deletePath, target('bx_abcdefgh', managedId));
            expect.soft(unsigned.statusCode, unsigned.body).toBe(403);
            const recorded = await send(deletePath, await signed('bx_jkmnpqrs', recordedId));
            expect.soft(recorded.json()).toMatchObject({ code: 'inventory_resource_recorded' });
            const foreign = await send(deletePath, await signed('bx_tuvwxyz2', foreignId));
            expect.soft(foreign.json()).toMatchObject({ code: 'inventory_ownership_mismatch' });
            const leased = await send(deletePath, await signed('bx_abcdwxyz', leasedId));
            expect.soft(leased.json()).toMatchObject({ code: 'inventory_resource_recorded' });
            for (const payload of [forgotten, forgotten, await signed('bx_abcdefgh', managedId)]) {
                const pending = await send(deletePath, payload);
                expect.soft(pending.json()).toMatchObject({ code: 'inventory_delete_pending' });
            }
            const replay = await broker.app.inject({ method: 'POST', url: BROKER_RENTAL_HOME_PATH_V1,
                headers: { authorization: `Bearer ${submitToken}` }, payload: { command: 'inventory-delete', job: forgotten.brokerJob } });
            expect.soft(replay.json()).toMatchObject({ ok: true, deletion: { kind: 'pending', operation: forgotten.brokerJob.press.request.operationId } });
            expect.soft(nativeDeletes).toBe(1);
            expect.soft(keysUsed.splice(firstProviderCall)).toEqual(Array(4).fill('Bearer key-of-boat'));
            refuseInventory = true;
            await db.globalLock.updateMany({ where: { key: `home-compute-inventory:${homeId}` }, data: { expiresAt: new Date(0) } });
            await runPass();
            const unavailable = await sendList();
            expect.soft(unavailable.json()).toMatchObject({ inventory: [{ providerId, status: 'unavailable', items }] });
            expect.soft(keysUsed.splice(firstProviderCall)).toEqual(['Bearer key-of-boat']);
            refuseInventory = false;
            deletionCompleted = true;
            inventory.shift();
            await db.globalLock.updateMany({ where: { key: `home-compute-inventory:${homeId}` }, data: { expiresAt: new Date(0) } });
            await runPass();
            expect.soft((await sendList()).json()).toMatchObject({ inventory: [{ providerId, status: 'checked', items: [] }] });
            expect.soft(keysUsed.splice(firstProviderCall)).toEqual(Array(3).fill('Bearer key-of-boat'));
            inventory = undefined;
            await db.hostedSandboxLease.deleteMany({ where: { managedMachineId: recordedId } });
            await storage.database.query('DELETE FROM broker_rental WHERE managed_id = $1', [leasedId]);
            await storage.database.query('DELETE FROM broker_operation WHERE operation_id = $1', [startOperationId]);
        };
        if (team) {
            const posted: object[] = [];
            const post = (action: string, data: object, bearer = token) => {
                const payload = { teamId: team.id, includeProviderPolicy: true, ...data };
                posted.push(payload);
                return api.inject({ method: 'POST', url: `/v1/teams/compute/${action}`, payload, headers: { authorization: `Bearer ${bearer}` } });
            };
            const initial = await post('get', {});
            expect(initial.statusCode, initial.body).toBe(200);
            const first = await prepare(1, 'key-of-boat');
            const connect = await press(first, HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, { kind: 'rental-entry-save', enrollment: first.enrollment });
            const request = { expectedRevision: TeamComputeReadV1Schema.parse(initial.json()).revision, provider, brokerJob: connect };
            for (const actor of otherAccounts.slice(1)) {
                const actorEntry = await prepare(1, 'key-of-refused-actor', randomUUID(), undefined, actor.authority);
                const actorPress = await press(actorEntry, HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
                    { kind: 'rental-entry-save', enrollment: actorEntry.enrollment }, actor.authority);
                const refused = await post('providers/connect', { ...request, brokerJob: actorPress }, actor.token);
                expect(refused.statusCode, refused.body).toBe(403);
            }
            expect(keysUsed).toEqual([]);
            const connected = await post('providers/connect', request);
            expect(connected.statusCode, connected.body).toBe(200);
            const current = TeamComputeReadV1Schema.parse(connected.json());
            expect(current.brokerRequired).toBe(true);
            expect(current.providers).toMatchObject([{ entry: { id: providerId, broker: { entryDigest: first.entryDigest } }, hasKey: true }]);
            await verifyInventory(first, () => api.inject({ method: 'POST', url: '/v1/teams/compute/machines/list',
                payload: { teamId: team.id, includeInventory: true },
                headers: { authorization: `Bearer ${otherAccounts[0]!.token}` } }));
            const second = await prepare(2, 'key-of-next-boat', providerId, 3);
            const replace = await press(second, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
                { kind: 'rental-entry-save', enrollment: second.enrollment, previousEntryDigest: first.entryDigest });
            const admin = otherAccounts[0]!;
            const competing = await prepare(2, 'key-of-other-admin', providerId, undefined, admin.authority);
            const competingPress = await prepareInstalledBrokerPress(admin.authority, {
                brokerId, proofLifetimeMs, entries: [competing], actionId: HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
                input: { kind: 'rental-entry-save', enrollment: competing.enrollment, previousEntryDigest: first.entryDigest },
            });
            expect(competingPress).toBeTruthy();
            const replacement = { expectedRevision: current.revision, providerId };
            const otherReplace = await post('providers/key/replace', { ...replacement, brokerJob: competingPress }, admin.token);
            expect(otherReplace.statusCode, otherReplace.body).toBe(409);
            expect(otherReplace.json()).toMatchObject({ errorCode: 'broker_credential_withdrawn' });
            const replaced = await post('providers/key/replace', { ...replacement, brokerJob: replace });
            expect(replaced.statusCode, replaced.body).toBe(200);
            const updated = TeamComputeReadV1Schema.parse(replaced.json());
            expect(updated.providers).toMatchObject([{ entry: { id: providerId, machinesAtOnce: 3, broker: { entryDigest: second.entryDigest } } }]);
            const unsigned = await post('providers/set', { expectedRevision: updated.revision,
                providers: [{ id: providerId, provider, state: 'active', allowedSizes: ['small'], machinesAtOnce: 4 }] });
            expect(unsigned.statusCode, unsigned.body).toBe(400);
            const stored = await db.teamComputeProvider.findUniqueOrThrow({ where: { id: providerId } });
            expect(stored.encryptedSecrets.byteLength).toBe(0);
            const newId = randomUUID();
            const newEntry = await prepare(1, 'key-of-other-admin', newId, undefined, admin.authority);
            const newPress = await press(newEntry, HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
                { kind: 'rental-entry-save', enrollment: newEntry.enrollment }, admin.authority);
            const added = await post('providers/connect', { expectedRevision: updated.revision, provider, brokerJob: newPress }, admin.token);
            expect(added.statusCode, added.body).toBe(200);
            expect(TeamComputeReadV1Schema.parse(added.json()).providers).toEqual(expect.arrayContaining([
                expect.objectContaining({ entry: expect.objectContaining({ id: providerId,
                    broker: expect.objectContaining({ entryDigest: second.entryDigest }) }) }),
                expect.objectContaining({ entry: expect.objectContaining({ id: newId,
                    broker: expect.objectContaining({ entryDigest: newEntry.entryDigest }) }) }),
            ]));
            expect(keysUsed).toEqual(['Bearer key-of-boat', 'Bearer key-of-next-boat', 'Bearer key-of-other-admin']);
            const remove = { expectedRevision: TeamComputeReadV1Schema.parse(added.json()).revision, providerId };
            const confirmed = { ...remove, removeWithoutBrokerWithdrawal: true };
            const beforeRemove = relay.mock.calls.length;
            expect((await post('providers/remove', remove, admin.token)).statusCode).toBe(400);
            for (const actor of otherAccounts.slice(1)) {
                const refused = await post('providers/remove', confirmed, actor.token);
                expect.soft(refused.statusCode, refused.body).toBe(403);
                expect.soft(refused.json()).toEqual({ error: 'team_forbidden' });
            }
            const backgroundToken = await createAccountTokenForTests(admin.id, { kind: 'terminal', authority: 'account_automation' });
            const background = await post('providers/remove', confirmed, backgroundToken);
            expect.soft(background.statusCode, background.body).toBe(403);
            expect.soft(background.json()).toEqual({ error: 'present_user_required' });

            const managedId = randomUUID();
            await db.managedMachine.create({ data: {
                id: managedId, homeId, custodianAccountId: otherAccounts[1]!.id,
                admittedActionRequestId: randomUUID(), presetId: 'test-preset', presetRevision: 1,
                admittedInput: {}, launch: {}, allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            } });
            const lease = await db.hostedSandboxLease.create({ data: {
                accountId: otherAccounts[1]!.id, managedMachineId: managedId, provider: providerId, teamId: team.id,
                resourceTier: 'standard', reservedCredits: 0, includedReservedCredits: 0, expiresAt: new Date(), fenceToken: randomUUID(), status: 'running',
            } });
            const hasStandingMachine = await post('providers/remove', confirmed, admin.token);
            expect.soft(hasStandingMachine.statusCode, hasStandingMachine.body).toBe(409);
            expect.soft(hasStandingMachine.json()).toEqual({ error: 'home_compute_provider_has_machines' });
            await db.hostedSandboxLease.update({ where: { id: lease.id }, data: { status: 'settled', endedAt: new Date() } });

            const removed = await post('providers/remove', confirmed, admin.token);
            expect(removed.statusCode, removed.body).toBe(200);
            expect(TeamComputeReadV1Schema.parse(removed.json()).providers.map(({ entry }) => entry.id)).toEqual([newId]);
            expect(await db.teamComputeProvider.findUnique({ where: { id: providerId } })).toBeNull();
            await vi.waitFor(() => expect(relay.mock.calls.slice(beforeRemove).map(([target]) => new URL(String(target)).pathname))
                .toEqual([BROKER_TEAM_COMPUTE_PERMISSIONS_PATH]));
            const withdrawalResponse = await relay.mock.results[beforeRemove]!.value;
            expect(withdrawalResponse.status).toBe(200);
            const retainedAtBroker = await storage.database.query<{ withdrawn: boolean }>(
                'SELECT withdrawn FROM broker_credential_binding WHERE entry_digest = $1', [second.entryDigest]);
            expect(retainedAtBroker.rows).toEqual([{ withdrawn: false }]);

            const withdrawal = await prepareInstalledBrokerWithdrawal(admin.authority, { brokerId, proofLifetimeMs, wrappingKey, entry: newEntry });
            if (!withdrawal) throw new Error('App signer did not prepare a Broker withdrawal');
            const withdraw = { expectedRevision: TeamComputeReadV1Schema.parse(removed.json()).revision, providerId: newId, withdrawal };
            const beforeWithdrawal = relay.mock.calls.length;
            const deniedWithdrawal = await post('providers/remove', withdraw, otherAccounts[1]!.token);
            expect(deniedWithdrawal.statusCode, deniedWithdrawal.body).toBe(403);
            expect(deniedWithdrawal.json()).toEqual({ error: 'team_forbidden' });
            const staleWithdrawal = await post('providers/remove', { ...withdraw, expectedRevision: withdraw.expectedRevision - 1 }, admin.token);
            expect(staleWithdrawal.statusCode, staleWithdrawal.body).toBe(409);
            expect(staleWithdrawal.json()).toEqual({ error: 'home_settings_revision_conflict' });
            expect(relay.mock.calls).toHaveLength(beforeWithdrawal);

            const withdrew = await post('providers/remove', withdraw, admin.token);
            expect(withdrew.statusCode, withdrew.body).toBe(200);
            const withdrawnProvider = { entry: { id: newId, state: 'draining', broker: { withdrawn: true, entryDigest: newEntry.entryDigest } }, hasKey: false };
            expect(TeamComputeReadV1Schema.parse(withdrew.json()).providers).toMatchObject([withdrawnProvider]);
            expect(TeamComputeReadV1Schema.parse((await post('get', {}, admin.token)).json()).providers).toMatchObject([withdrawnProvider]);
            const withdrawnAtBroker = await storage.database.query<{ withdrawn: boolean }>(
                'SELECT withdrawn FROM broker_credential_binding WHERE entry_digest = $1', [newEntry.entryDigest]);
            expect(withdrawnAtBroker.rows).toEqual([{ withdrawn: true }]);
            const removedAfterWithdrawal = await post('providers/remove', {
                expectedRevision: TeamComputeReadV1Schema.parse(withdrew.json()).revision, providerId: newId, removeWithoutBrokerWithdrawal: true,
            }, admin.token);
            expect(removedAfterWithdrawal.statusCode, removedAfterWithdrawal.body).toBe(200);
            expect(TeamComputeReadV1Schema.parse(removedAfterWithdrawal.json()).providers).toEqual([]);
            expect(keysUsed).toEqual(['Bearer key-of-boat', 'Bearer key-of-next-boat', 'Bearer key-of-other-admin']);
            expect(JSON.stringify(posted)).not.toMatch(/key-of-(?:boat|next-boat|other-admin|refused-actor)/);
            return;
        }
        const initial = await read(true);
        expect(initial.brokerRequired).toBe(true);
        const first = await prepare(1, 'key-of-boat');
        const connect = await press(first, HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, { kind: 'rental-entry-save', enrollment: first.enrollment });
        expect((await send(HOME_BROKER_JOBS_PATH_V1, connect)).statusCode).toBe(403);
        const connected = await send('/v1/home/compute/providers/connect', { expectedRevision: initial.revision, includeProviderPolicy: true, provider, brokerJob: connect });
        expect(connected.statusCode, connected.body).toBe(200);
        let provisioned = HomeComputeReadV1Schema.parse(connected.json());
        expect(provisioned.providers).toMatchObject([{ entry: { id: providerId, broker: { entryDigest: first.entryDigest } }, hasKey: true }]);
        expect((await loadHomeCompute(await readHomeConfigEnv())).providers.map(({ entry }) => entry.id)).toEqual([providerId]);
        expect((await read()).providers[0]?.entry.broker).toBeUndefined();
        expect(keysUsed).toEqual(['Bearer key-of-boat']);
        await verifyInventory(first, () => send('/v1/home/compute/machines/list', { includeInventory: true }));
        const unrelatedEnrollment = await prepareInstalledBrokerEntry(authority, {
            brokerId, wrappingKey,
            entry: { entryId: randomUUID(), entryVersion: 1, ref: first.signedEntry.entry.ref,
                authenticationModeId: 'token', destination: null, settings: {}, replaces: first.entryDigest },
            secret: { credentialValues: { token: 'other-credential' }, configurationValues: {} },
        });
        expect(unrelatedEnrollment).toBeTruthy();
        const unrelated = await send(HOME_BROKER_ENTRIES_PATH_V1, unrelatedEnrollment!.enrollment);
        expect(unrelated.statusCode, unrelated.body).toBe(403);
        const check = await press(first, 'machines.provisioners.check', { kind: 'rental-entry-read' });
        const checked = await send(HOME_BROKER_JOBS_PATH_V1, check);
        expect(checked.statusCode, checked.body).toBe(200);
        expect(BrokerJobSuccessV1Schema.parse(checked.json()).result).toMatchObject({ available: true });
        const options = await press(first, 'machines.provisioners.options', { kind: 'rental-entry-read' });
        const listed = await send(HOME_BROKER_JOBS_PATH_V1, options);
        expect(listed.statusCode, listed.body).toBe(200);
        const sizes = MachineProvisionerOptionsResultV1Schema.parse(BrokerJobSuccessV1Schema.parse(listed.json()).result).dimensions.size;
        expect(sizes?.length).toBeGreaterThan(0);
        refuseOptions = true;
        const refusedOptions = await send(HOME_BROKER_JOBS_PATH_V1, await press(first, 'machines.provisioners.options', { kind: 'rental-entry-read' }));
        expect(refusedOptions.json()).toMatchObject({ errorCode: 'credential_unavailable' });
        refuseOptions = false;
        if (provisioned.access.who === 'nobody') {
            const enabled = await send('/v1/home/compute/access/set', { expectedRevision: provisioned.revision, access: { who: 'everyone' } });
            expect(enabled.statusCode, enabled.body).toBe(200);
            provisioned = HomeComputeReadV1Schema.parse(enabled.json());
        }
        const renter = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const renterToken = await createAccountTokenForTests(renter.id, { kind: 'account', authority: 'present_user' });
        const offer = (query: string) => api.inject({ method: 'GET', url: `${CLOUD_COMPUTER_OFFER_PATH_V1}${query}`,
            headers: { authorization: `Bearer ${renterToken}` } });
        const reviewedOffer = await offer('?funding=direct&encryptedStartReadiness=1&brokerRentalOffer=1');
        expect(reviewedOffer.statusCode, reviewedOffer.body).toBe(200);
        const { sealedSecret: _sealedSecret, ...signedTerms } = first.enrollment;
        expect(reviewedOffer.json().providers).toEqual([{ providerId, sizes: ['small'], entryDigest: first.entryDigest, signedTerms }]);
        expect((await offer('?funding=direct&encryptedStartReadiness=1')).json()).not.toHaveProperty('providers');
        const operationId = randomUUID();
        const rental = await prepareInstalledBrokerPress(authority, {
            brokerId, proofLifetimeMs, entries: [first], actionId: MANAGED_ACQUIRE_ACTION_ID_V1, operationId,
            input: { kind: 'rental-start', entries: [{ providerId, entryDigest: first.entryDigest }],
                renterSigningPublicKey: encodeBase64(pqSigningPublicKey, 'base64url'),
                renterEncryptionPublicKey: encodeBase64(publicKey, 'base64url'), funding: { kind: 'home', size: 'small' },
                retention: { kind: 'run', endsAt: Date.now() + 300_000 }, home: { v: 1, homeServerIdentityId: homeId,
                    canonicalServerUrl: 'https://home.example.test', revision: 1, endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
                sealedOperand: await sealBrokerEntrySecret({ keyId, publicKey, privateKey }, brokerRentalOperandContext(operationId, keyId),
                    { answerKey: randomBytes(32).toString('base64url') }),
            },
        });
        if (!rental) throw new Error('App signer did not prepare a rental press');
        const brokerRequestsBeforeSchedule = relay.mock.calls.length;
        const unadmittedSchedule = await send(HOME_BROKER_JOBS_PATH_V1, BrokerScheduledJobV1Schema.parse({
            occurrence: { v: 1, kind: 'schedule', homeId, brokerId, ownerAccountId: accountId, actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                scheduledFor: Date.now(), permission: { permissionId: randomUUID(), permissionDigest: first.entryDigest } },
            input: rental.input, rentalRouting: { entryDigest: first.entryDigest, managedId: randomUUID(), holdId: randomUUID(),
                lease: { id: randomUUID(), endsAt: Date.now() + 300_000 } },
        }));
        expect(unadmittedSchedule.statusCode).toBe(403);
        expect(relay.mock.calls).toHaveLength(brokerRequestsBeforeSchedule);
        const unadmittedPress = await send(HOME_BROKER_JOBS_PATH_V1, rental);
        expect(unadmittedPress.statusCode, unadmittedPress.body).toBe(403);
        expect(unadmittedPress.json()).toMatchObject({ errorCode: 'broker_operation_unavailable' });
        expect(relay.mock.calls).toHaveLength(brokerRequestsBeforeSchedule);
        expect(await db.hostedSandboxLease.count({ where: { provider: providerId } })).toBe(0);
        expect(web.state.created).toBe(0);
        const second = await prepare(2, 'key-of-next-boat', providerId, 3);
        const replace = await press(second, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
            { kind: 'rental-entry-save', enrollment: second.enrollment, previousEntryDigest: first.entryDigest });
        const nextAccess = { ...provisioned.access, who: provisioned.access.who === 'everyone' ? 'nobody' : 'everyone' };
        beforeHomeReceivesReplace = async () => {
            const accessChanged = await send('/v1/home/compute/access/set', { expectedRevision: provisioned.revision, access: nextAccess });
            expect(accessChanged.statusCode, accessChanged.body).toBe(200);
        };
        const replaced = await send('/v1/home/compute/providers/key/replace', { expectedRevision: provisioned.revision,
            includeProviderPolicy: true, providerId, brokerJob: replace });
        expect(replaced.statusCode, replaced.body).toBe(200);
        const current = HomeComputeReadV1Schema.parse(replaced.json());
        expect(current.access).toEqual(nextAccess);
        expect(current.providers).toMatchObject([{ entry: { id: providerId, machinesAtOnce: 3, broker: { entryDigest: second.entryDigest } }, hasKey: true }]);
        const unsignedChange = await send('/v1/home/compute/providers/set', { expectedRevision: current.revision,
            providers: [{ id: providerId, provider, state: 'active', allowedSizes: ['small'], machinesAtOnce: 4 }] });
        expect(unsignedChange.statusCode, unsignedChange.body).toBe(400);
        const opened = await send('/v1/home/compute/access/set', { expectedRevision: current.revision, access: { who: 'everyone' } });
        expect(opened.statusCode, opened.body).toBe(200);
        const refreshedOffer = await offer('?funding=direct&encryptedStartReadiness=1&brokerRentalOffer=1');
        const { sealedSecret: _secondSecret, ...newTerms } = second.enrollment;
        expect(refreshedOffer.json().providers).toEqual([{ providerId, sizes: ['small'], entryDigest: second.entryDigest, signedTerms: newTerms }]);
        const stateOnly = await send('/v1/home/compute/providers/set', { expectedRevision: HomeComputeReadV1Schema.parse(opened.json()).revision, includeProviderPolicy: true,
            providers: [{ id: providerId, provider, state: 'paused', allowedSizes: ['small'], machinesAtOnce: 3 }] });
        expect(stateOnly.statusCode, stateOnly.body).toBe(200);
        expect(stateOnly.json().providers[0]?.entry).toMatchObject({ state: 'paused', machinesAtOnce: 3, broker: { entryDigest: second.entryDigest } });
        expect(await readHomeComputeProviderKeys(await readHomeConfigEnv())).toEqual({});
        expect(keysUsed.slice(0, -1)).toEqual(expect.arrayContaining(['Bearer key-of-boat']));
        expect(keysUsed.at(-1)).toBe('Bearer key-of-next-boat');
        const versions = await storage.database.query<{ entry_digest: string; withdrawn: boolean }>(
            'SELECT entry_digest, withdrawn FROM broker_credential_binding ORDER BY revision');
        expect(versions.rows).toEqual([{ entry_digest: first.entryDigest, withdrawn: true }, { entry_digest: second.entryDigest, withdrawn: false }]);
        const withdrawal = await prepareInstalledBrokerWithdrawal(authority, { brokerId, proofLifetimeMs, wrappingKey, entry: second });
        expect(withdrawal).toBeTruthy();
        expect((await send(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal!)).statusCode).toBe(403);
        const removed = await send('/v1/home/compute/providers/remove', { expectedRevision: HomeComputeReadV1Schema.parse(stateOnly.json()).revision, includeProviderPolicy: true, providerId, withdrawal });
        expect(removed.statusCode, removed.body).toBe(200);
        const withdrawn = HomeComputeReadV1Schema.parse(removed.json());
        expect(withdrawn.providers).toMatchObject([{ entry: { id: providerId, state: 'draining', broker: { withdrawn: true } }, hasKey: false }]);
        expect(await loadHomeCompute(await readHomeConfigEnv())).toMatchObject({ order: [], providers: [] });
        const preview = await press(second, DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1, { kind: 'rental-entry-abandon', command: 'preview' });
        const previewed = await send(HOME_BROKER_JOBS_PATH_V1, preview);
        expect(previewed.statusCode, previewed.body).toBe(200);
        const announced = BrokerJobSuccessV1Schema.parse(previewed.json());
        expect(announced.result).toEqual({ managedIds: [] });
        const abandonment = await press(second, DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1,
            { kind: 'rental-entry-abandon', command: 'remove', managedIds: [] });
        expect((await send(HOME_BROKER_JOBS_PATH_V1, abandonment)).statusCode).toBe(403);
        const replacedAbandonment = await press(first, DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1,
            { kind: 'rental-entry-abandon', command: 'remove', managedIds: [] });
        expect((await send(HOME_BROKER_JOBS_PATH_V1, replacedAbandonment)).json()).toMatchObject({ errorCode: 'broker_rental_entry_changed' });
        const permanent = await send('/v1/home/compute/providers/remove', { expectedRevision: withdrawn.revision, includeProviderPolicy: true, providerId, abandonment });
        expect(permanent.statusCode, permanent.body).toBe(200);
        expect((await read(true)).providers).toEqual([]);
        expect(relay.mock.calls.some(([target]) => new URL(String(target)).pathname === BROKER_JOBS_PATH_V1)).toBe(true);

        const orphanId = randomUUID();
        const orphan = await prepare(1, 'key-of-boat', orphanId);
        const orphanJob = await press(orphan, HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
            { kind: 'rental-entry-save', enrollment: orphan.enrollment });
        const withoutSigner = await send('/v1/home/compute/providers/connect', {
            expectedRevision: (await read(true)).revision, includeProviderPolicy: true, provider, brokerJob: orphanJob,
        });
        expect(withoutSigner.statusCode, withoutSigner.body).toBe(200);
        const orphanRow = HomeComputeReadV1Schema.parse(withoutSigner.json());
        const removeRow = { expectedRevision: orphanRow.revision, includeProviderPolicy: true, providerId: orphanId, removeWithoutBrokerWithdrawal: true };
        const beforeRemove = relay.mock.calls.length;
        const backgroundToken = await createAccountTokenForTests(accountId, { kind: 'terminal', authority: 'account_automation' });
        const background = await api.inject({ method: 'POST', url: '/v1/home/compute/providers/remove', payload: removeRow,
            headers: { authorization: `Bearer ${backgroundToken}` } });
        const homeOnly = await send('/v1/home/compute/providers/remove', removeRow);
        expect.soft(background.statusCode, background.body).toBe(403);
        expect(homeOnly.statusCode, homeOnly.body).toBe(200);
        expect((await read(true)).providers).toEqual([]);
        expect(relay.mock.calls.length).toBe(beforeRemove);
        const retainedAtBroker = await storage.database.query<{ withdrawn: boolean }>(
            'SELECT withdrawn FROM broker_credential_binding WHERE entry_digest = $1', [orphan.entryDigest]);
        expect(retainedAtBroker.rows).toEqual([{ withdrawn: false }]);
    } finally {
        for (const cleanup of close.reverse()) await cleanup();
    }
}, 120_000);
