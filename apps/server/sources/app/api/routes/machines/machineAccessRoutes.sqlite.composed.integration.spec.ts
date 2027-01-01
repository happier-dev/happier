import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { MACHINE_PLAIN_DATA_KEY_MARKER, MachineAccessGrantsListResponseV1Schema, MachineAccessMutationResultV1Schema, MachineAccessRecipientCensusResponseV1Schema, encodePlainMachineStoredContent, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import tweetnacl from 'tweetnacl';
import { symbols, type DestinationStream } from 'pino';
import { logger } from '@/utils/logging/log';
import { inTx } from '@/storage/inTx';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { blockPendingDelivery, enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery, updatePendingRequestedAction, markPendingActivationFailed } from '@/app/session/pending/pendingMessageService';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import * as privacyKit from 'privacy-kit';
import { db } from '@/storage/db';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, AccountRecoveryHistoryReadResponseV1Schema } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { openAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createEncryptionFixtureAccount, sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { encryptWithDataKey } from '../../../../../../cli/src/api/encryption';
import { prepareMachineAccessKeyEnvelopes } from '../../../../../../cli/src/api/machineAccessGrantEnvelopeHost';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions';
import { auth } from '@/app/auth/auth';
import { setManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { machinesRoutes } from './machinesRoutes';
import { invalidateManagedMachineInTx, storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

vi.mock('axios', async importOriginal => {
    const actual = await importOriginal<typeof import('axios')>();
    // HTTP dispatch enters actual Fastify routes/SQLite; no preparation or access logic is mocked.
    return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn(), patch: vi.fn() } };
});

describe('Machine accessible discovery and access HTTP (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-access-http-',
            initAuth: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0', HAPPIER_WEB_LATENCY_TRACE: '1' },
        });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    const headers = (accountId: string) => ({
        'x-test-user-id': accountId,
        'x-happier-account-stored-content-protocol': '4',
    });
    async function fixture() {
        const owner = await db.account.create({ data: { publicKey: `owner-${randomUUID()}`, encryptionMode: 'plain', name: 'Alice', firstName: 'Alice' } });
        const recipient = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const other = await db.account.create({ data: { publicKey: `other-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: {
            id: `machine-${randomUUID()}`, accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'workstation', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: `installation-${randomUUID()}`,
        } });
        await makeShareEligibleForTest(owner.id, [recipient.id, other.id]);
        return { owner, recipient, other, machine };
    }

    it('publishes enrollment identity changes to the existing Machine refresh feed in both directions', async () => {
        const { owner, machine } = await fixture();
        const managed = await db.managedMachine.create({ data: {
            homeId: await getOrCreateServerIdentityId(), custodianAccountId: owner.id,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            let cursor = 0;
            for (const enrolledMachineId of [machine.id, null]) {
                await inTx(async tx => {
                    const previous = await tx.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                    await tx.managedMachine.update({ where: { id: managed.id }, data: { enrolledMachineId } });
                    await invalidateManagedMachineInTx(tx, previous);
                });
                const changed = await db.accountChange.findFirst({ where: {
                    accountId: owner.id, kind: 'machine', entityId: machine.id,
                } });
                expect(changed?.cursor).toBeGreaterThan(cursor);
                cursor = changed!.cursor;
                const response = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`, headers: {
                    ...headers(owner.id), accept: 'application/json;happier-machine-projection=host-facts',
                } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ machine: { managedMachineRef: enrolledMachineId === null
                    ? null : { homeId: managed.homeId, managedId: managed.id } } });
            }
        });
    });

    it('projects Home caretaking only for the owning Account and an explicit detail read', async () => {
        const { owner, recipient, machine } = await fixture();
        const lastLookedAt = Date.now();
        await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(lastLookedAt) } });
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: recipient.id }, level: 'view',
        }));
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = async (accountId: string, optIn = true) => {
                const response = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`, headers: {
                    ...headers(accountId), ...(optIn ? { accept: 'application/json;happier-machine-projection=caretaking-observation-v1' } : {}),
                } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            expect(await read(owner.id)).not.toHaveProperty('caretakingObservation');
            expect(await inTx(tx => setManagedServerEnrollmentInTx(tx, owner.id, { machineIds: [machine.id], enabled: true }))).toBeNull();
            expect(await read(owner.id)).toHaveProperty('caretakingObservation', {
                watching: true, downSince: null, toldAt: null, lastLookedAt,
            });
            expect(await read(recipient.id)).not.toHaveProperty('caretakingObservation');
            expect(await read(owner.id, false)).not.toHaveProperty('caretakingObservation');
            expect(await inTx(tx => setManagedServerEnrollmentInTx(tx, owner.id, { machineIds: [machine.id], enabled: false }))).toBeNull();
            expect(await read(owner.id)).not.toHaveProperty('caretakingObservation');
        });
    });

    it('returns only requested eligible requester labels without assembling the Machine grants roster', async () => {
        const { owner, recipient, other, machine } = await fixture();
        await db.account.update({ where: { id: recipient.id }, data: { name: 'Current recipient' } });
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: recipient.id }, level: 'view',
        }));
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const path = `/v1/machines/${machine.id}/access`;
            const read = async (accountId: string, url: string) => {
                const response = await app.inject({ method: 'GET', url, headers: headers(accountId) });
                expect(response.statusCode).toBe(200);
                return MachineAccessGrantsListResponseV1Schema.parse(response.json());
            };
            const full = await read(owner.id, path);
            expect(full.grants).toHaveLength(1);
            expect(full.currentRequesterDisplayIdentities).toEqual(expect.arrayContaining([
                { accountId: owner.id, displayName: 'Alice' }, { accountId: recipient.id, displayName: 'Current recipient' },
            ]));
            const query = new URLSearchParams([['requesterAccountIds', recipient.id], ['requesterAccountIds', other.id]]);
            const scoped = await read(owner.id, `${path}?${query}`);
            expect(scoped).toMatchObject({ machineId: full.machineId, custodian: full.custodian, canManage: full.canManage, access: full.access });
            expect(scoped.grants).toEqual([]);
            expect(scoped.currentRequesterDisplayIdentities).toEqual([{ accountId: recipient.id, displayName: 'Current recipient' }]);
            const empty = await read(owner.id, `${path}?requesterAccountIds=`);
            expect(empty.grants).toEqual([]);
            expect(empty.currentRequesterDisplayIdentities).toEqual([]);
            const viewer = await read(recipient.id, `${path}?${query}`);
            expect(viewer.canManage).toBe(false);
            expect(viewer.currentRequesterDisplayIdentities).toBeUndefined();
        });
    });

    async function sharedManagedRuntimeFixture() {
        const { owner, recipient, machine } = await fixture();
        const managed = await db.managedMachine.create({ data: {
            homeId: await getOrCreateServerIdentityId(), custodianAccountId: owner.id, enrolledMachineId: machine.id,
            admittedActionRequestId: randomUUID(), admittedInput: { creationScopeRetention: {
                effect: 'stop', source: { kind: 'session', sessionId: 'private-source-session' },
            } }, allocation: 'bound', creationState: 'active',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
        } });
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: recipient.id }, level: 'view' }));
        return { owner, recipient, machine, managed };
    }

    it('projects owner-enabled accepted-input wake to guest Use recipients and refreshes policy changes', async () => {
        const { owner, recipient, machine, managed } = await sharedManagedRuntimeFixture();
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = () => app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`, headers: headers(recipient.id) });
            const asleep = await read();
            expect(asleep.statusCode, asleep.body).toBe(200);
            expect(asleep.json().machine.managedInputRuntime).toEqual(expect.objectContaining({
                nativeReady: false, wakeState: 'asleep', state: 'asleep', asleepWake: 'waitsForController',
            }));
            expect(asleep.json().machine.managedInputRuntime).not.toHaveProperty('creationScopeRetention');
            expect(asleep.json().machine.managedInputRuntime).not.toHaveProperty('source');
            expect(asleep.json().machine.access).toMatchObject({ role: 'use' });
            expect(asleep.json().machine).not.toHaveProperty('launch');
            expect(asleep.json().machine).not.toHaveProperty('creationScopeRetention');
            expect(asleep.body).not.toContain('private-source-session');
            const before = await db.accountChange.findUnique({ where: { accountId_kind_entityId: {
                accountId: recipient.id, kind: 'machine', entityId: machine.id,
            } } });
            await inTx(async tx => {
                const previous = await tx.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                await tx.managedMachine.update({ where: { id: managed.id }, data: { wakeOnAcceptedMessage: false } });
                await invalidateManagedMachineInTx(tx, previous);
            });
            const disabled = await read();
            expect(disabled.json().machine.managedInputRuntime).toEqual(expect.objectContaining({
                nativeReady: false, wakeState: null, state: 'asleep', asleepWake: 'off',
            }));
            expect((await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: recipient.id, kind: 'machine', entityId: machine.id,
            } } })).cursor).toBeGreaterThan(before?.cursor ?? 0);
            for (const [storage, nativeReady] of [['retained', true], ['lost', false]] as const) {
                await inTx(async tx => {
                    const previous = await tx.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                    await tx.managedMachine.update({ where: { id: managed.id }, data: {
                        observation: { observedAt: 2, availability: 'present', power: 'running', storage },
                    } });
                    await invalidateManagedMachineInTx(tx, previous);
                });
                const runtime = (await read()).json().machine.managedInputRuntime;
                expect(runtime).toEqual(expect.objectContaining({ nativeReady, wakeState: null }));
                expect(runtime).not.toHaveProperty('asleepWake');
            }
        });
    });

    it('projects native lifecycle independently of accepted-input wake eligibility to guest Use recipients', async () => {
        const { recipient, machine, managed } = await sharedManagedRuntimeFixture();
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = () => app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`, headers: headers(recipient.id) });
            const asleep = await read();
            expect(asleep.statusCode, asleep.body).toBe(200);
            expect(asleep.json().machine.managedInputRuntime.state).toBe('asleep');
            await inTx(async tx => {
                const previous = await tx.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                await tx.managedMachine.update({ where: { id: managed.id }, data: { wakeOnAcceptedMessage: false } });
                await invalidateManagedMachineInTx(tx, previous);
            });
            // Disabling accepted-input wake preserves the stopped native lifecycle.
            expect((await read()).json().machine.managedInputRuntime).toEqual(expect.objectContaining({ wakeState: null, state: 'asleep' }));
            for (const storage of ['retained', 'lost'] as const) {
                await inTx(async tx => {
                    const previous = await tx.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
                    await tx.managedMachine.update({ where: { id: managed.id }, data: {
                        observation: { observedAt: 2, availability: 'present', power: 'running', storage },
                    } });
                    await invalidateManagedMachineInTx(tx, previous);
                });
                expect((await read()).json().machine.managedInputRuntime.state).toBeNull();
            }
        });
    });

    it.each(['home-run', 'absent', 'online', 'offline', 'revoked', 'replaced', 'different-installation'] as const)('projects the finite owner new-Session wake decision to guest Use recipients (controller: %s)', async state => {
        const { owner, recipient, machine } = await fixture();
        const controller = state !== 'absent' && state !== 'home-run' ? await db.machine.create({ data: {
            id: `controller-${randomUUID()}`, accountId: owner.id, installationId: `installation-${randomUUID()}`,
            metadata: machine.metadata, daemonState: machine.daemonState, dataEncryptionKey: machine.dataEncryptionKey,
            active: state !== 'offline',
            ...(state === 'revoked' ? { revokedAt: new Date() } : {}),
            ...(state === 'replaced' ? { replacedByMachineId: randomUUID(), replacedAt: new Date() } : {}),
        } }) : null;
        const launch = { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
        await db.managedMachine.create({ data: {
            homeId: await getOrCreateServerIdentityId(), custodianAccountId: owner.id, enrolledMachineId: machine.id,
            ...(controller ? { controllerMachineId: controller.id, controllerInstallationId: state === 'different-installation' ? randomUUID() : controller.installationId } : {}),
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            ...(state === 'home-run' ? { presetId: randomUUID(), presetRevision: 1, bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' },
                launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Guest', launch } }, recipients: [] }) } : { launch }),
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
        } });
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account', accountId: recipient.id }, level: 'view' }));
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`, headers: headers(recipient.id) });
            expect(response.statusCode, response.body).toBe(200);
            const { managedInputRuntime } = response.json().machine;
            expect(managedInputRuntime.newSessionWake).toEqual(state === 'online' || state === 'home-run'
                ? { kind: 'available' } : { kind: 'unavailable', reason: state === 'absent' ? 'no_controller' : 'controller_unavailable' });
            expect(managedInputRuntime.asleepWake).toBe(state === 'online' || state === 'home-run' ? 'onSend' : 'waitsForController');
            expect(managedInputRuntime).not.toHaveProperty('controller');
        });
    });

    it.each(['plain', 'e2ee'] as const)('omits private bodies from %s fleet and exact host-facts reads while ordinary reads retain them', async mode => {
        const { owner, machine } = await fixture();
        const managed = await db.managedMachine.create({ data: {
            homeId: await getOrCreateServerIdentityId(), custodianAccountId: owner.id, enrolledMachineId: machine.id,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        } });
        const managedMachineRef = { homeId: managed.homeId, managedId: managed.id };
        let content = { metadata: machine.metadata, daemonState: machine.daemonState,
            dataEncryptionKey: machine.dataEncryptionKey };
        if (mode === 'e2ee') {
            const keys = tweetnacl.box.keyPair();
            const key = tweetnacl.randomBytes(32);
            await db.account.update({ where: { id: owner.id }, data: {
                encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey),
            } });
            content = { metadata: privacyKit.encodeBase64(encryptWithDataKey({ host: 'private-worker' }, key)),
                daemonState: privacyKit.encodeBase64(encryptWithDataKey({ status: 'running' }, key)),
                dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key,
                    recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes })) };
            await db.machine.update({ where: { id: machine.id }, data: content });
        }
        await db.machine.createMany({ data: Array.from({ length: 128 }, () => ({ id: randomUUID(),
            accountId: owner.id, ...content, installationId: randomUUID(), active: true })) });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = (path: string, compact: boolean) => app.inject({ method: 'GET', url: path,
                headers: { ...headers(owner.id), ...(compact
                    ? { accept: 'application/json;happier-machine-projection=host-facts' } : {}) } });
            const full = await read('/v1/machines', false);
            expect(full.statusCode, full.body).toBe(200);
            const fullRows: readonly { id: string; kind: string; active: boolean; activeAt: number;
                managedMachineRef: { homeId: string; managedId: string } | null;
                revokedAt: number | null; replacedByMachineId: string | null; access: unknown }[] = full.json();
            expect(fullRows.find(row => row.id === machine.id)?.managedMachineRef).toEqual(managedMachineRef);
            expect(fullRows.filter(row => row.id !== machine.id).every(row => row.managedMachineRef === null)).toBe(true);
            const expected = fullRows.map(row => ({
                    id: row.id, kind: row.kind, active: row.active, activeAt: row.activeAt,
                    presenceProtocolVersion: 1,
                    revokedAt: row.revokedAt, replacedByMachineId: row.replacedByMachineId, access: row.access,
                    managedMachineRef: row.id === machine.id ? managedMachineRef : null,
                    managedInputRuntime: row.id === machine.id ? expect.objectContaining({ nativeReady: false, wakeState: null }) : null,
                }));
            expect(expected).toHaveLength(129);
            const compact = await read('/v1/machines', true);
            expect(compact.statusCode, compact.body).toBe(200);
            expect(compact.json()).toEqual(expected);
            const apiToken = await app.inject({ method: 'GET', url: '/v1/machines', headers: { ...headers(owner.id),
                'x-test-auth-token-kind': 'api_token', accept: 'application/json;happier-machine-projection=host-facts' } });
            expect(apiToken.statusCode, apiToken.body).toBe(200);
            expect(apiToken.json()).toEqual(expected);
            const ordinaryApiToken = await app.inject({ method: 'GET', url: '/v1/machines', headers: {
                ...headers(owner.id), 'x-test-auth-token-kind': 'api_token' } });
            expect(ordinaryApiToken.statusCode, ordinaryApiToken.body).toBe(200);
            expect(ordinaryApiToken.json()[0]).toHaveProperty('dataEncryptionKey');
            expect(ordinaryApiToken.json()[0]).not.toHaveProperty('metadata');
            expect(ordinaryApiToken.json()[0]).not.toHaveProperty('activeAt');
            const bootstrapRows: readonly { id: string; managedMachineRef: unknown }[] = ordinaryApiToken.json();
            expect(bootstrapRows.find(row => row.id === machine.id)?.managedMachineRef).toEqual(managedMachineRef);
            expect(bootstrapRows.find(row => row.id !== machine.id)?.managedMachineRef).toBeNull();
            const exact = await read(`/v1/machines/${machine.id}`, true);
            expect(exact.statusCode, exact.body).toBe(200);
            expect(exact.json()).toEqual({ machine: expected.find(row => row.id === machine.id) });
            const ordinary = await read(`/v1/machines/${machine.id}`, false);
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect(ordinary.json()).toMatchObject({ machine: { metadata: content.metadata, daemonState: content.daemonState } });
            const missing = await read(`/v1/machines/${randomUUID()}`, true);
            expect(missing.statusCode).toBe(404);
        });
    });

    it('keeps fresh shared-content refusal and access withdrawal in the host-facts projection', async () => {
        const { owner, recipient, machine } = await fixture();
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: recipient.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = (compact: boolean) => app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`,
                headers: { ...headers(recipient.id), ...(compact
                    ? { accept: 'application/json;happier-machine-projection=host-facts' } : {}) } });
            const ready = await read(true);
            expect(ready.statusCode, ready.body).toBe(200);
            expect(ready.json()).toMatchObject({ machine: { access: { accessState: 'ready' } } });
            expect(ready.json().machine).not.toHaveProperty('metadata');
            await db.machine.update({ where: { id: machine.id }, data: {
                metadata: encodePlainMachineStoredContent({ host: 'worker', privateSecret: 'not-recipient-safe' }),
            } });
            for (const compact of [false, true]) {
                const refused = await read(compact);
                expect(refused.statusCode, refused.body).toBe(200);
                expect(refused.json()).toMatchObject({ machine: { access: { accessState: 'refused', reason: 'content_unpublished' } } });
            }
            await db.machineGrant.deleteMany({ where: { principalKind: 'account', machineId: machine.id, accountId: recipient.id } });
            expect((await read(true)).statusCode).toBe(404);
            await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: recipient.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
            await db.machine.update({ where: { id: machine.id }, data: { metadata: machine.metadata } });
            expect((await read(true)).json()).toMatchObject({ machine: { access: { accessState: 'ready' } } });
        });
    });

    it('acquires recipient-work facts for UI census reads but not API-token bootstrap', async () => {
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            installationId: randomUUID(), metadata: 'encrypted-metadata', daemonState: 'encrypted-state',
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes }) } });
        const phases: string[] = [];
        const previousLogLevel = logger.level;
        logger.level = 'trace';
        const diagnostic = vi.spyOn(logger, 'trace').mockImplementation(record => {
            if (typeof record === 'object' && record !== null && 'phase' in record && typeof record.phase === 'string') {
                phases.push(record.phase);
            }
        });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                phases.length = 0;
                const ui = await app.inject({ method: 'GET', url: '/v1/machines', headers: headers(owner.id) });
                expect(ui.statusCode, ui.body).toBe(200);
                expect(ui.json()).toEqual([expect.objectContaining({ id: machine.id, recipientWorkPending: false })]);
                expect(phases.filter(phase => phase === 'db.raw.$queryRawUnsafe')).toHaveLength(1);
                phases.length = 0;
                const bootstrap = await app.inject({ method: 'GET', url: '/v1/machines',
                    headers: { ...headers(owner.id), 'x-test-auth-token-kind': 'api_token' } });
                expect(bootstrap.statusCode, bootstrap.body).toBe(200);
                expect(bootstrap.json()).toEqual([expect.objectContaining({ id: machine.id })]);
                expect(bootstrap.json()[0]).not.toHaveProperty('recipientWorkPending');
                expect(phases.filter(phase => phase === 'db.raw.$queryRawUnsafe')).toHaveLength(0);
            });
        } finally { diagnostic.mockRestore(); logger.level = previousLogLevel; }
    });

    it('projects recipient work to a paired terminal on owned Machine snapshots', async () => {
        const owner = await createEncryptionFixtureAccount('e2ee');
        const recipient = await createEncryptionFixtureAccount('e2ee');
        const dataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = privacyKit.decodeBase64((await sealEnrolledRecipientKey(owner.id, dataKey, 'machine')).encryptedDataKey);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            installationId: randomUUID(),
            metadata: privacyKit.encodeBase64(encryptWithDataKey({ host: 'workstation' }, dataKey)),
            dataEncryptionKey: ownerEnvelope } });
        const terminal = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: 'new', signInMethod: 'terminal_pairing', kind: 'terminal', authority: 'account_automation',
        });
        const ownerTerminal = await terminal(owner.id);
        const otherTerminal = await terminal(recipient.id);
        const apiTokenId = randomUUID();
        const apiToken = await auth.createApiToken({ accountId: owner.id, tokenId: apiTokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(owner.id, apiTokenId, 'Machine snapshot exclusion') });
        const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const snapshot = (token: string) => app.inject({ method: 'POST', url: '/v1/machines/read-batch',
                headers: bearer(token), payload: { machineIds: [machine.id] } });
            const foreign = await snapshot(otherTerminal);
            expect(foreign.statusCode, foreign.body).toBe(200);
            expect(MachineReadBatchResponseV1Schema.parse(foreign.json()).results).toEqual([{ machineId: machine.id, status: 'not_found' }]);
            expect((await snapshot(apiToken.token)).statusCode).toBe(403);
            const bootstrap = await app.inject({ method: 'GET', url: '/v1/machines', headers: bearer(apiToken.token) });
            expect(bootstrap.statusCode, bootstrap.body).toBe(200);
            expect(bootstrap.json()).toEqual([expect.objectContaining({ id: machine.id })]);
            expect(bootstrap.json()[0]).not.toHaveProperty('recipientWorkPending');
            const settled = await snapshot(ownerTerminal);
            expect(settled.statusCode, settled.body).toBe(200);
            expect(MachineReadBatchResponseV1Schema.parse(settled.json()).results).toMatchObject([
                { machineId: machine.id, status: 'found', machine: { recipientWorkPending: false, recipientWorkCursor: 0 } },
            ]);
            await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                principal: { kind: 'account', accountId: recipient.id }, level: 'admin' }));
            const pending = await snapshot(ownerTerminal);
            expect(pending.statusCode, pending.body).toBe(200);
            expect(MachineReadBatchResponseV1Schema.parse(pending.json()).results).toMatchObject([
                { machineId: machine.id, status: 'found', machine: { recipientWorkPending: true, recipientWorkCursor: expect.any(Number) } },
            ]);
            const hostFacts = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`,
                headers: { ...bearer(ownerTerminal), accept: 'application/json;happier-machine-projection=host-facts' } });
            expect(hostFacts.statusCode, hostFacts.body).toBe(200);
            expect(hostFacts.json().machine).not.toHaveProperty('recipientWorkPending');
            const recipientKey = await sealEnrolledRecipientKey(recipient.id, dataKey, 'machine');
            await db.machineKeyEnvelope.create({ data: { machineId: machine.id, recipientAccountId: recipient.id,
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(ownerEnvelope),
                recipientContentPublicKeyFingerprint: recipientKey.recipientContentPublicKeyFingerprint,
                encryptedDataKey: privacyKit.decodeBase64(recipientKey.encryptedDataKey) } });
            const shared = await snapshot(otherTerminal);
            expect(shared.statusCode, shared.body).toBe(200);
            const [opening] = MachineReadBatchResponseV1Schema.parse(shared.json()).results;
            expect(opening).toMatchObject({ status: 'found', machine: { access: { role: 'manage', accessState: 'ready' } } });
            expect(opening).not.toHaveProperty('machine.recipientWorkPending');
            expect(opening).not.toHaveProperty('machine.recipientWorkCursor');
        }, { authentication: 'real' });
    });

    it('reads an owned fleet without a database round trip for every Machine', async () => {
        const { owner, machine } = await fixture();
        // Observe real Prisma operations through the existing diagnostic sink;
        // the HTTP handler, access policy and SQLite reads all remain real.
        const phases: string[] = [];
        const previousLogLevel = logger.level;
        logger.level = 'trace';
        const diagnostic = vi.spyOn(logger, 'trace').mockImplementation(record => {
            if (typeof record === 'object' && record !== null && 'phase' in record
                && typeof record.phase === 'string' && /^db\.[A-Z]/u.test(record.phase)) phases.push(record.phase);
        });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                const list = async () => {
                    phases.length = 0;
                    const response = await app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true', headers: headers(owner.id) });
                    expect(response.statusCode, response.body).toBe(200);
                    return { rows: response.json(), operations: [...phases] };
                };
                const single = await list();
                expect(single.operations.length).toBeGreaterThan(0);
                const extraIds = Array.from({ length: 7 }, () => `machine-${randomUUID()}`);
                await db.machine.createMany({ data: extraIds.map(id => ({ ...machine, id })) });
                const fleet = await list();
                expect(fleet.rows.map((row: { id: string }) => row.id).sort()).toEqual([machine.id, ...extraIds].sort());
                expect(fleet.rows).toEqual(expect.arrayContaining([expect.objectContaining({
                    id: machine.id, metadata: machine.metadata,
                    access: { custodian: { accountId: owner.id, displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                })]));
                expect(fleet.operations.length, JSON.stringify({ single: single.operations, fleet: fleet.operations })).toBeLessThanOrEqual(single.operations.length);
            });
        } finally { diagnostic.mockRestore(); logger.level = previousLogLevel; }
    });

    it('omits revoked owned Machines from listing but preserves offline discovery and exact owner reads', async () => {
        const { owner, recipient, machine } = await fixture();
        const offline = await db.machine.create({ data: { ...machine, id: `machine-${randomUUID()}` } });
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date(), active: false } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: recipient.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const list = await app.inject({ method: 'GET', url: '/v1/machines', headers: headers(owner.id) });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json().map((row: { id: string }) => row.id)).toEqual([offline.id]);
            const retained = await app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true', headers: headers(owner.id) });
            expect(retained.statusCode, retained.body).toBe(200);
            expect(retained.json().map((row: { id: string }) => row.id).sort()).toEqual([machine.id, offline.id].sort());
            const excluded = await app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=false', headers: headers(owner.id) });
            expect(excluded.json().map((row: { id: string }) => row.id)).toEqual([offline.id]);
            const foreign = await app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true', headers: headers(recipient.id) });
            expect(foreign.statusCode, foreign.body).toBe(200);
            expect(foreign.json()).toEqual([]);
            const historical = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`, headers: headers(owner.id) });
            expect(historical.statusCode, historical.body).toBe(200);
            expect(historical.json()).toMatchObject({ machine: { id: machine.id, active: false, revokedAt: expect.any(Number) } });
        });
    });

    it('exposes the current owner audience through the real access route', async () => {
        const { owner, machine } = await fixture();
        let routeError: Error | undefined;
        await withAuthenticatedTestApp((app) => {
            app.addHook('onError', async (_request: FastifyRequest, _reply: FastifyReply, error: FastifyError) => { routeError = error; });
            machinesRoutes(app);
        }, async (app) => {
            const response = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}/access`, headers: headers(owner.id) });
            expect(response.statusCode, routeError?.stack ?? response.body).toBe(200);
            expect(MachineAccessGrantsListResponseV1Schema.parse(response.json())).toMatchObject({
                machineId: machine.id, canManage: true, grants: [], access: { role: 'manage', resourceMode: 'plain' },
            });
        });
    });

    it('refuses new Restricted grants while the choice is off and preserves retained restrictions and escape to Full', async () => {
        const { owner, recipient, other, machine } = await fixture();
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const bearers = new Map(await Promise.all([owner, recipient, other, foreign].map(async ({ id }) =>
            [id, await auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })] as const)));
        const principal = { kind: 'account' as const, accountId: recipient.id };
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const url = `/v1/machines/${machine.id}/access`;
            const set = async (id: string, change: Record<string, unknown>) => {
                const response = await app.inject({ method: 'PUT', url,
                    headers: { ...headers(id), authorization: `Bearer ${bearers.get(id)}` },
                    payload: { principal, ...change } });
                expect(response.statusCode, response.body).toBe(200);
                return MachineAccessMutationResultV1Schema.parse(response.json());
            };
            const read = async (id: string) => {
                const response = await app.inject({ method: 'GET', url: url + '?includeAccessClass=1&includeGrantAccessClass=1',
                    headers: { ...headers(id), authorization: `Bearer ${bearers.get(id)}` } });
                expect(response.statusCode, response.body).toBe(200);
                return MachineAccessGrantsListResponseV1Schema.parse(response.json());
            };
            // Nobody restricts access they don't have.
            expect(await set(recipient.id, { restrictSelf: true })).toEqual({ kind: 'refused', code: 'access_denied' });
            expect(await set(owner.id, { level: 'view', accessClass: 'restricted' })).toMatchObject({ kind: 'saved' });
            expect(await set(recipient.id, { restrictSelf: true })).toMatchObject({ kind: 'saved' });
            const retained = await db.machineGrant.findFirstOrThrow({ where: { machineId: machine.id, accountId: recipient.id } });
            expect((await read(recipient.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'restricted', sessionStart: 'scoped' });
            expect(await set(foreign.id, { restrictSelf: false })).toEqual({ kind: 'refused', code: 'access_denied' });
            expect(await set(foreign.id, { level: 'admin', accessClass: 'full' }))
                .toEqual({ kind: 'refused', code: 'access_denied' });
            expect(await set(foreign.id, { level: 'admin', accessClass: 'restricted' }))
                .toEqual({ kind: 'refused', code: 'access_denied' });
            expect(await db.machineGrant.findUniqueOrThrow({ where: { id: retained.id } })).toMatchObject({
                accessLevel: 'view', accessClass: 'restricted', accountSelfRestricted: true,
            });
            expect(await set(recipient.id, { restrictSelf: false })).toMatchObject({ kind: 'saved' });
            // Clearing the personal choice cannot weaken a Restricted grant.
            expect((await read(recipient.id)).access.effectiveAccessClass).toBe('restricted');
            expect(await set(owner.id, { level: 'view', accessClass: 'full' })).toMatchObject({ kind: 'saved' });
            expect((await read(recipient.id)).access.effectiveAccessClass).toBe('full');
            expect(await set(recipient.id, { restrictSelf: true })).toMatchObject({ kind: 'saved' });
            expect((await read(recipient.id)).access.effectiveAccessClass).toBe('restricted');
            expect(await db.machineGrant.findUniqueOrThrow({ where: { id: retained.id } })).toMatchObject({
                accessClass: 'full', accountSelfRestricted: true,
            });

            const selfRetained = await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id,
                accountId: other.id, accessLevel: 'view', accessClass: 'full',
                accountSelfRestricted: true, createdByAccountId: owner.id } });
            expect((await read(other.id)).access.effectiveAccessClass).toBe('restricted');
            expect(await set(other.id, { principal: { kind: 'account', accountId: other.id }, restrictSelf: false }))
                .toMatchObject({ kind: 'saved' });
            expect((await read(other.id)).access.effectiveAccessClass).toBe('full');
            expect(await db.machineGrant.findUniqueOrThrow({ where: { id: selfRetained.id } }))
                .toMatchObject({ accountSelfRestricted: false });
        }, { authentication: 'real' });
    });

    it('resolves retained Team Machine restrictions per member without changing their role', async () => {
        const { owner, recipient, other, machine } = await fixture();
        const team = await db.team.create({ data: { name: 'Team Machine credential access' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: recipient.id, role: 'member' },
            { teamId: team.id, accountId: other.id, role: 'member' },
        ] });
        const principal = { kind: 'team', teamId: team.id };
        const bearers = new Map(await Promise.all([owner, recipient, other, outsider].map(async ({ id }) =>
            [id, await auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })] as const,
        )));
        const actionHeaders = (id: string) => ({ ...headers(id), authorization: `Bearer ${bearers.get(id)}` });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const url = `/v1/machines/${machine.id}/access`;
            const set = (id: string, change: Record<string, unknown>) => app.inject({
                method: 'PUT', url, headers: actionHeaders(id), payload: { principal, ...change },
            });
            const read = async (id: string) => {
                const response = await app.inject({ method: 'GET', url: url + '?includeAccessClass=1', headers: actionHeaders(id) });
                expect(response.statusCode, response.body).toBe(200);
                return MachineAccessGrantsListResponseV1Schema.parse(response.json());
            };
            const created = await set(owner.id, { level: 'view', accessClass: 'full' });
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json()).toMatchObject({ kind: 'saved', grant: { accessClass: 'full', level: 'view' } });
            expect((await read(recipient.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'full' });
            const teamGrant = await db.machineGrant.findUniqueOrThrow({ where: { machineId_teamId: { machineId: machine.id, teamId: team.id } } });
            const member = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId: team.id, accountId: recipient.id } } });
            const restriction = { machineGrantId: teamGrant.id, teamMembershipId: member.id };
            expect((await set(outsider.id, { restrictSelf: true })).json()).toEqual({ kind: 'refused', code: 'access_denied' });
            expect((await set(recipient.id, { level: 'admin', accessClass: 'full' })).json()).toEqual({ kind: 'refused', code: 'access_denied' });
            const readMemberChange = () => db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: recipient.id, kind: 'machineRecipientAccess', entityId: machine.id,
            } } });
            expect((await set(recipient.id, { restrictSelf: true })).json()).toMatchObject({ kind: 'saved' });
            const narrowed = await readMemberChange();
            // Choosing it again changes nothing.
            expect((await set(recipient.id, { restrictSelf: true })).json()).toMatchObject({ kind: 'saved' });
            expect((await readMemberChange()).cursor).toBe(narrowed.cursor);
            expect((await read(recipient.id)).machineAccessClass).toBe('full');
            const effectiveRow = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`,
                headers: { ...actionHeaders(recipient.id), 'x-happier-machine-access-class': '1' } });
            expect(effectiveRow.statusCode, effectiveRow.body).toBe(200);
            expect(effectiveRow.json().machine.accessClass).toBe('restricted');
            expect((await read(recipient.id)).ownAccessSources).toContainEqual(expect.objectContaining({ principal, accessClass: 'full', selfRestricted: true }));
            expect((await read(recipient.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'restricted' });
            expect((await read(other.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'full' });
            expect((await set(outsider.id, { restrictSelf: false })).json()).toEqual({ kind: 'refused', code: 'access_denied' });
            const cleared = await set(recipient.id, { restrictSelf: false });
            expect(cleared.statusCode, cleared.body).toBe(200);
            expect(cleared.json()).toMatchObject({ kind: 'saved' });
            expect((await read(recipient.id)).ownAccessSources).toContainEqual(expect.objectContaining({ principal, selfRestricted: false }));
            expect((await read(recipient.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'full' });
            const restoredRow = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}`,
                headers: { ...actionHeaders(recipient.id), 'x-happier-machine-access-class': '1' } });
            expect(restoredRow.json().machine.accessClass).toBe('full');
            const clearedCursor = (await readMemberChange()).cursor;
            expect(clearedCursor).toBeGreaterThan(narrowed.cursor);
            expect((await set(recipient.id, { restrictSelf: false })).json()).toMatchObject({ kind: 'saved' });
            expect((await readMemberChange()).cursor).toBe(clearedCursor);
            await db.machineGrantMemberRestriction.create({ data: restriction });
            expect((await read(owner.id)).grants).toContainEqual(expect.objectContaining({ accessClass: 'full', principal }));
            await db.machineGrant.update({ where: { id: teamGrant.id }, data: { accessClass: 'restricted' } });
            expect((await read(owner.id)).access).toMatchObject({ role: 'manage', effectiveAccessClass: 'full' });
            expect((await set(owner.id, { level: 'admin' })).json()).toMatchObject({ kind: 'saved' });
            expect((await read(other.id)).access).toMatchObject({ role: 'manage', effectiveAccessClass: 'restricted' });
            expect((await set(recipient.id, { restrictSelf: false })).json()).toMatchObject({ kind: 'saved' });
            expect((await read(recipient.id)).access).toMatchObject({ role: 'manage', effectiveAccessClass: 'restricted' });
            await db.machineGrantMemberRestriction.create({ data: restriction });
            expect((await set(owner.id, { level: 'view', accessClass: 'full' })).json()).toMatchObject({ kind: 'saved' });
            expect((await read(recipient.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'restricted' });
            expect((await read(other.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'full' });
            const overlap = await db.team.create({ data: { name: 'Overlapping Team Machine grant' } });
            await db.teamMembership.createMany({ data: [
                { teamId: overlap.id, accountId: owner.id, role: 'owner' },
                { teamId: overlap.id, accountId: other.id, role: 'member' },
            ] });
            await db.machineGrant.create({ data: {
                principalKind: 'team', machineId: machine.id, teamId: overlap.id, accessLevel: 'view', createdByAccountId: owner.id,
            } });
            expect((await read(other.id)).access).toMatchObject({ effectiveAccessClass: 'full' });
            await db.machineGrant.update({ where: { machineId_teamId: { machineId: machine.id, teamId: overlap.id } }, data: { accessClass: 'restricted' } });
            expect((await read(other.id)).access).toMatchObject({ effectiveAccessClass: 'restricted' });
            expect((await set(other.id, { restrictSelf: false })).json()).toMatchObject({ kind: 'saved' });
            expect((await read(other.id)).access).toMatchObject({ effectiveAccessClass: 'restricted' });
            await db.teamMembership.update({
                where: { teamId_accountId: { teamId: overlap.id, accountId: other.id } }, data: { status: 'suspended' },
            });
            expect((await read(other.id)).access).toMatchObject({ effectiveAccessClass: 'full' });
            await db.machine.update({ where: { id: machine.id }, data: { accessClass: 'restricted' } });
            expect(await read(recipient.id)).toMatchObject({ machineAccessClass: 'restricted' });
            expect((await set(recipient.id, { restrictSelf: false })).json()).toMatchObject({ kind: 'saved' });
            expect((await read(recipient.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'restricted' });
            expect((await read(other.id)).access).toMatchObject({ role: 'use', effectiveAccessClass: 'restricted' });
            const legacy = await app.inject({ method: 'GET', url, headers: actionHeaders(owner.id) });
            expect(legacy.json().access).not.toHaveProperty('effectiveAccessClass');
            expect(legacy.json().grants[0]).not.toHaveProperty('accessClass');
        }, { authentication: 'real' });
    });

    it('tells a sender through the grants read when its start carries no sign-in', async () => {
        const { owner, recipient, other, machine } = await fixture();
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const url = `/v1/machines/${machine.id}/access`;
            const bearers = new Map(await Promise.all([owner, recipient, other].map(async ({ id }) =>
                [id, await auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })] as const)));
            const actionHeaders = (id: string) => ({ ...headers(id), authorization: `Bearer ${bearers.get(id)}` });
            const share = async (accountId: string, accessClass: 'full' | 'restricted') => {
                const saved = await app.inject({ method: 'PUT', url, headers: actionHeaders(owner.id),
                    payload: { principal: { kind: 'account', accountId }, level: 'view', accessClass } });
                expect(saved.json(), saved.body).toMatchObject({ kind: 'saved' });
            };
            const sessionStart = async (id: string, query = '?includeAccessClass=1') => {
                const response = await app.inject({ method: 'GET', url: url + query, headers: actionHeaders(id) });
                expect(response.statusCode, response.body).toBe(200);
                return MachineAccessGrantsListResponseV1Schema.parse(response.json()).access.sessionStart;
            };
            await share(recipient.id, 'full');
            await share(other.id, 'full');
            // Predecessor encryption keeps the sign-in on a Full share; a post-quantum Account never sends it.
            expect(await sessionStart(recipient.id)).toBeUndefined();
            await db.account.update({ where: { id: recipient.id }, data: { accountScopedWriteV2At: new Date() } });
            expect(await sessionStart(recipient.id)).toBe('scoped');
            expect(await sessionStart(recipient.id, '')).toBeUndefined();
            expect(await sessionStart(other.id)).toBeUndefined();
            await db.machineGrant.update({ where: { machineId_accountId: { machineId: machine.id, accountId: other.id } }, data: { accessClass: 'restricted' } });
            expect(await sessionStart(other.id)).toBe('scoped');
            await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee', accountScopedWriteV2At: new Date() } });
            expect(await sessionStart(owner.id)).toBeUndefined();
        }, { authentication: 'real' });
    });

    it('resolves retained Group and direct Machine restrictions and keeps escape to Full scoped to each grant', async () => {
        const { owner, recipient, other, machine } = await fixture();
        const team = await db.team.create({ data: { name: 'Machine sharing Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });
        const peer = await db.teamMembership.create({ data: { teamId: team.id, accountId: other.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Developers') } });
        await db.teamGroupMembership.createMany({ data: [member, peer].map(({ id }) =>
            ({ teamId: team.id, teamGroupId: group.id, teamMembershipId: id, nativeContribution: true })) });
        const groupPrincipal = { kind: 'group', teamId: team.id, groupId: group.id };
        const accountPrincipal = { kind: 'account', accountId: recipient.id };
        const url = `/v1/machines/${machine.id}/access`;
        const bearers = new Map(await Promise.all([owner, recipient, other].map(async ({ id }) =>
            [id, await auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })] as const,
        )));
        const actionHeaders = (id: string) => ({ ...headers(id), authorization: `Bearer ${bearers.get(id)}` });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const write = (id: string, principal: typeof accountPrincipal | typeof groupPrincipal, change: Record<string, unknown>) =>
                app.inject({ method: 'PUT', url, headers: actionHeaders(id), payload: { principal, ...change } });
            const save = async (...args: Parameters<typeof write>) => {
                const response = await write(...args);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ kind: 'saved' });
            };
            const read = async (id: string, query = '?includeAccessClass=1&includeGrantAccessClass=1') => {
                const response = await app.inject({ method: 'GET', url: url + query, headers: actionHeaders(id) });
                expect(response.statusCode, response.body).toBe(200);
                return MachineAccessGrantsListResponseV1Schema.parse(response.json());
            };

            await save(owner.id, accountPrincipal, { level: 'admin' });
            await save(owner.id, groupPrincipal, { level: 'view' });
            expect((await read(recipient.id)).access).toMatchObject({ role: 'manage', effectiveAccessClass: 'full' });
            await db.machineGrant.update({ where: { machineId_teamGroupId: { machineId: machine.id, teamGroupId: group.id } },
                data: { accessClass: 'restricted' } });
            expect((await read(recipient.id)).access).toMatchObject({ role: 'manage', effectiveAccessClass: 'restricted' });
            expect((await read(other.id)).access.effectiveAccessClass).toBe('restricted');
            await save(owner.id, groupPrincipal, { level: 'view', accessClass: 'full' });
            await db.machineGrant.update({ where: { machineId_accountId: { machineId: machine.id, accountId: recipient.id } }, data: { accessClass: 'restricted' } });
            await save(owner.id, accountPrincipal, { level: 'view' });
            const legacy = await read(recipient.id, '?includeAccessClass=1');
            expect(legacy.access).toMatchObject({ role: 'use', effectiveAccessClass: 'restricted' });
            for (const source of legacy.ownAccessSources) expect(source).not.toHaveProperty('accessClass');
            expect((await read(recipient.id)).ownAccessSources).toContainEqual(expect.objectContaining({
                principal: accountPrincipal, accessClass: 'restricted', selfRestricted: false,
            }));
            expect((await write(other.id, accountPrincipal, { restrictSelf: true })).json()).toEqual({ kind: 'refused', code: 'access_denied' });
            expect((await write(other.id, { ...groupPrincipal, teamId: 'other-team' }, { restrictSelf: true })).json())
                .toEqual({ kind: 'refused', code: 'access_denied' });
            await db.machineGrant.update({ where: { machineId_accountId: { machineId: machine.id, accountId: recipient.id } }, data: { accountSelfRestricted: true } });
            await save(owner.id, accountPrincipal, { level: 'view', accessClass: 'full' });
            expect((await read(recipient.id)).access.effectiveAccessClass).toBe('restricted');
            expect((await read(owner.id)).grants).toEqual(expect.arrayContaining([
                expect.objectContaining({ principal: accountPrincipal, accessClass: 'full' }),
                expect.objectContaining({ principal: groupPrincipal, accessClass: 'full' }),
            ]));
            const retainedGroupGrant = await db.machineGrant.findUniqueOrThrow({ where: { machineId_teamGroupId: { machineId: machine.id, teamGroupId: group.id } } });
            await db.machineGrantMemberRestriction.create({ data: { machineGrantId: retainedGroupGrant.id, teamMembershipId: member.id } });
            await save(recipient.id, accountPrincipal, { restrictSelf: false });
            expect((await read(recipient.id)).access.effectiveAccessClass).toBe('restricted');
            expect((await read(other.id)).access.effectiveAccessClass).toBe('full');
            await save(recipient.id, groupPrincipal, { restrictSelf: false });
            expect((await read(recipient.id)).access.effectiveAccessClass).toBe('full');
        }, { authentication: 'real' });
    });

    it('sets and removes exact grants, discovers recipients, conceals unrelated reads and stamps leave identity', async () => {
        const { owner, recipient, other, machine } = await fixture();
        const team = await db.team.create({ data: { name: 'Overlapping Machine source' } });
        await db.teamMembership.createMany({ data: [owner.id, recipient.id].map(accountId => ({ teamId: team.id, accountId, role: 'member' })) });
        await db.machineGrant.create({ data: { principalKind: 'team', machineId: machine.id, teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id } });
        await withAuthenticatedTestApp(machinesRoutes, async (app) => {
            const base = `/v1/machines/${machine.id}`;
            const principal = { kind: 'account', accountId: recipient.id };
            for (const level of ['view', 'view', 'admin', 'view'] as const) {
                const response = await app.inject({ method: 'PUT', url: `${base}/access`, headers: headers(owner.id), payload: { principal, level } });
                expect(response.statusCode, response.body).toBe(200);
                expect(MachineAccessMutationResultV1Schema.parse(response.json()), response.body)
                    .toMatchObject({ kind: 'saved', grant: { machineId: machine.id, principal, level }, readiness: 'ready' });
                expect(await db.machineGrant.findUniqueOrThrow({ where: { principalKind: 'account', machineId_accountId: {
                    machineId: machine.id, accountId: recipient.id,
                } } })).toMatchObject({ accessLevel: level });
            }
            const recipientAccess = await app.inject({ method: 'GET', url: `${base}/access`, headers: headers(recipient.id) });
            expect(recipientAccess.statusCode, recipientAccess.body).toBe(200);
            expect(recipientAccess.json()).toMatchObject({ canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [
                { principal }, { principal: { kind: 'team', teamId: team.id } },
            ] });
            const recipientChangeBefore = await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: recipient.id, kind: 'machineRecipientAccess', entityId: machine.id,
            } } });
            const removedTeam = await app.inject({ method: 'DELETE', url: `${base}/access`, headers: headers(owner.id),
                payload: { principal: { kind: 'team', teamId: team.id } } });
            expect(removedTeam.statusCode, removedTeam.body).toBe(200);
            expect(removedTeam.json()).toMatchObject({ kind: 'removed' });
            const directOnlyAccess = await app.inject({ method: 'GET', url: `${base}/access`, headers: headers(recipient.id) });
            expect(directOnlyAccess.statusCode, directOnlyAccess.body).toBe(200);
            expect(directOnlyAccess.json()).toMatchObject({ access: { role: 'use' }, ownDirectGrant: true, ownAccessSources: [{ principal }] });
            expect((await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: recipient.id, kind: 'machineRecipientAccess', entityId: machine.id,
            } } })).cursor).toBeGreaterThan(recipientChangeBefore.cursor);
            const list = await app.inject({ method: 'GET', url: '/v1/machines', headers: headers(recipient.id) });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json()).toContainEqual(expect.objectContaining({ id: machine.id, access: { custodian: { accountId: owner.id, displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } }));
            const detail = await app.inject({ method: 'GET', url: base, headers: headers(recipient.id) });
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ machine: { id: machine.id, dataEncryptionKey: null } });
            const absent = await app.inject({ method: 'GET', url: base, headers: headers(other.id) });
            expect(absent.statusCode).toBe(404);
            const denied = await app.inject({ method: 'PUT', url: `${base}/access`, headers: headers(recipient.id), payload: { principal: { kind: 'account', accountId: other.id }, level: 'admin' } });
            expect(denied.json()).toEqual({ kind: 'refused', code: 'access_denied' });
            const forged = await app.inject({ method: 'DELETE', url: `${base}/access`, headers: headers(recipient.id), payload: { principal: { kind: 'account', accountId: owner.id }, leave: true } });
            expect(forged.statusCode).toBe(400);
            const left = await app.inject({ method: 'DELETE', url: `${base}/access`, headers: headers(recipient.id), payload: {} });
            expect(left.statusCode, left.body).toBe(200);
            expect(left.json()).toMatchObject({ kind: 'left', effectiveAccess: 'none' });
            const revoked = await app.inject({ method: 'GET', url: base, headers: headers(recipient.id) });
            expect(revoked.statusCode).toBe(404);
        });
    });

    it('recovers the exact pre-effect blocked input after Use is restored and delivers the following input', async () => {
        await getOrCreateServerIdentityId();
        const { owner, other: requester, machine } = await fixture();
        await db.machine.update({ where: { id: machine.id }, data: {
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        await withAuthenticatedTestApp(app => { machinesRoutes(app); sessionPendingRoutes(app); }, async app => {
            const principal = { kind: 'account', accountId: requester.id } as const;
            const grant = () => app.inject({ method: 'PUT', url: `/v1/machines/${machine.id}/access`,
                headers: headers(owner.id), payload: { principal, level: 'view' } });
            expect((await grant()).json()).toMatchObject({ kind: 'saved', readiness: 'ready' });
            const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(),
                metadata: '{}', encryptionMode: 'plain' } });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id,
                sessionId: session.id, machineId: machine.id, data: 'fixture-key' }))).toMatchObject({ ok: true });
            const input = { actorUserId: requester.id, authentication: createPresentUserSessionAccessAuthentication(),
                sessionId: session.id, targetMachineId: machine.id, messageRole: 'user',
                requestedAction: { v: 1, kind: 'send_now' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retained input' } } } } as const;
            const localId = randomUUID();
            const accepted = await enqueuePendingMessage({ ...input, localId });
            expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, didWrite: true });
            const original = await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: session.id, localId } },
            });
            const removed = await app.inject({ method: 'DELETE', url: `/v1/machines/${machine.id}/access`,
                headers: headers(owner.id), payload: { principal } });
            expect(removed.json()).toMatchObject({ kind: 'removed' });
            // The requester owns this Session, so its withdrawn Machine binding has a typed owner-visible refusal.
            expect(await enqueuePendingMessage({ ...input, localId: randomUUID() })).toMatchObject({
                ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_machine_binding_unavailable',
            });
            expect(await blockPendingDelivery({ actorUserId: requester.id, sessionId: session.id, localId,
                reason: 'session_input_target_unavailable' })).toMatchObject({ ok: true, pendingBlockedCount: 1 });
            expect((await grant()).json()).toMatchObject({ kind: 'saved', readiness: 'ready' });
            const nextLocalId = randomUUID();
            expect(await enqueuePendingMessage({ ...input, localId: nextLocalId,
                requestedAction: { v: 1, kind: 'enqueue' } }))
                .toMatchObject({ ok: true, didWrite: true, pendingCount: 2, pendingBlockedCount: 1 });
            expect(await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: session.id, localId } },
            })).toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' });
            const action = await app.inject({ method: 'PATCH',
                url: `/v2/sessions/${session.id}/pending/${localId}/action`, headers: headers(requester.id),
                payload: { requestedAction: { v: 1, kind: 'send_now' } } });
            expect(action.statusCode, action.body).toBe(200);
            expect(action.json()).toMatchObject({ ok: true, pendingCount: 2, pendingBlockedCount: 0 });
            expect(await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: session.id, localId } },
            })).toMatchObject({ id: original.id, content: original.content, inputAdmissionReceipt: original.inputAdmissionReceipt,
                status: 'queued', deliveryState: null, deliveryBlockedReason: null, providerAction: null });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({
                pendingActivationRequestId: localId, pendingActivationStatus: 'waiting', pendingActivationFailureCode: null,
            });
            const binding = { accountId: requester.id, machineId: machine.id, sessionId: session.id };
            const presence = createSessionPublisherPresence();
            const registered = await presence.registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error(`publisher registration failed: ${registered.status}`);
            const publisherAuthority = { ...binding, committedFence: registered.committedFence };
            for (const requestId of [localId, nextLocalId]) {
                expect(await materializeNextPendingMessage({ actorUserId: requester.id, sessionId: session.id,
                    publisherAuthority, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready',
                    foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true, message: { localId: requestId } });
                expect(await resolveAcceptedPendingDelivery({ actorUserId: requester.id, sessionId: session.id,
                    publisherAuthority, localId: requestId })).toMatchObject({ ok: true, didResolve: true });
            }
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
            expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, orderBy: { seq: 'asc' },
                select: { localId: true, authorAccountId: true } })).toEqual([
                { localId, authorAccountId: requester.id }, { localId: nextLocalId, authorAccountId: requester.id },
            ]);
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
                .toMatchObject({ pendingCount: 0, pendingBlockedCount: 0, pendingActivationRequestId: null });
        });
    });

    it.each(['waiting', 'failed'] as const)('reverts a controller grant from a stale Use draft with an active guest binding and %s activation', async status => {
        const { owner, machine: original } = await fixture();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, requester.id);
        const controller = await db.machine.create({ data: { ...original, id: randomUUID(),
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey, active: true,
        } });
        const guest = await db.machine.create({ data: { ...controller, id: randomUUID(), installationId: randomUUID(), active: false,
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const managed = await db.managedMachine.create({ data: {
            homeId: await getOrCreateServerIdentityId(), custodianAccountId: owner.id,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId!, enrolledMachineId: guest.id,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
        } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const base = `/v1/machines/${controller.id}/access`;
            const principal = { kind: 'account' as const, accountId: requester.id };
            const write = (machineId: string, level: 'view' | 'admin') => app.inject({ method: 'PUT',
                url: `/v1/machines/${machineId}/access`, headers: headers(owner.id), payload: { principal, level } });
            for (const target of [guest, controller]) expect((await write(target.id, 'view')).json()).toMatchObject({ kind: 'saved' });
            const initial = await app.inject({ method: 'GET', url: base, headers: headers(owner.id) });
            const staleGrant = MachineAccessGrantsListResponseV1Schema.parse(initial.json()).grants[0]!;
            expect(staleGrant).toMatchObject({ principal, level: 'view' });
            // Retain the real client's pre-upgrade draft; the PUT contract has no read revision.
            const staleDraft = { principal: staleGrant.principal, level: staleGrant.level };
            for (const target of [guest, controller]) expect((await write(target.id, 'admin')).json()).toMatchObject({ kind: 'saved' });
            const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: requester.id, sessionId: session.id,
                machineId: guest.id, data: 'fixture-key' }))).toMatchObject({ ok: true });
            const input = { actorUserId: requester.id, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
                localId: randomUUID(), targetMachineId: guest.id, requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retained input' } } } } as const;
            expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
            expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({ ok: true });
            const waiting = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(waiting.pendingActivationStatus).toBe('waiting');
            expect(waiting.pendingActivationManagedTarget).toMatchObject({ managedId: managed.id, enrolledMachineId: guest.id,
                controller: { machineId: controller.id, installationId: controller.installationId } });
            if (status === 'failed') expect(await markPendingActivationFailed({ actorUserId: requester.id, sessionId: session.id,
                requestId: input.localId, requestedAt: waiting.pendingActivationRequestedAt!.getTime(), failureCode: 'managed_start_failed' }))
                .toMatchObject({ ok: true, didFail: true });
            const revert = () => app.inject({ method: 'PUT', url: base, headers: headers(owner.id), payload: staleDraft });
            const response = await revert();
            expect(response.statusCode, response.body).toBe(200);
            expect(MachineAccessMutationResultV1Schema.parse(response.json())).toMatchObject({ kind: 'saved', grant: { level: 'view' }, readiness: 'ready' });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({ enrolledMachineId: guest.id, creationState: 'active' });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ pendingCount: 1, pendingActivationStatus: status });
            expect(await db.accessKey.count({ where: { sessionId: session.id, machineId: guest.id } })).toBe(1);
            if (status !== 'failed') return;

            // Diagnostic fallback only: a real SQLite constraint exception is NOT
            // claimed as the historical 500's cause. Prove the real route logs it safely.
            expect((await write(controller.id, 'admin')).json()).toMatchObject({ kind: 'saved' });
            const records: Record<string, unknown>[] = [];
            const stream = Reflect.get(logger, symbols.streamSym) as DestinationStream;
            const sink = vi.spyOn(stream, 'write').mockImplementation(chunk => { records.push(JSON.parse(String(chunk))); });
            try {
                await db.$executeRawUnsafe(`CREATE TRIGGER qb106_reject_downgrade BEFORE UPDATE ON MachineGrant
                    WHEN NEW.accessLevel = 'view' BEGIN SELECT RAISE(ABORT, 'private-fixture-failure'); END`);
                const failed = await revert();
                expect(failed.statusCode).toBe(500);
                expect(failed.json()).toMatchObject({ code: 'internal_error' });
                expect(records).toEqual(expect.arrayContaining([expect.objectContaining({ module: 'fastify-error',
                    httpRequestId: expect.any(String), errorClass: 'PrismaClientKnownRequestError', errorCode: 'P2003',
                    stackFrames: expect.arrayContaining([expect.objectContaining({ file: expect.any(String), line: expect.any(Number) })]),
                })]));
                expect(JSON.stringify(records)).not.toContain('private-fixture-failure');
                const committed = await app.inject({ method: 'GET', url: base, headers: headers(owner.id) });
                expect(MachineAccessGrantsListResponseV1Schema.parse(committed.json()).grants[0]?.level).toBe('admin');
                await db.$executeRawUnsafe('DROP TRIGGER qb106_reject_downgrade');
                expect((await revert()).json()).toMatchObject({ kind: 'saved', grant: { level: 'view' } });
            } finally {
                sink.mockRestore();
                await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS qb106_reject_downgrade');
            }
        });
    });

    it.each(['absent', 'malformed-present'] as const)('never prepares a share itself from predecessor %s owner material', async envelopeState => {
        // Actual ../0.2 factory basis f2dd8f01185784676b639cec5cf8a5ed79973301:
        // client/encryptionKey.ts#resolveMachineEncryptionContext + api.ts registration.
        // Captured by executing that factory and its encryptLegacy serializer with
        // secret=21*32 and the edited objects below; no current factory produced these bytes.
        const predecessorMetadata = 'LGwj+2OZUgTFSNE0XwZuM6nr3ZIrIZYFjPoqt7APLvxjr4VdACdgCgmQOuF5+WZE8mTKZ7x7hvmP8gq7jFGOwSfS/pu3Rk7MBTktTarigh7iimerlHdrpgjuPkkTsxG/egpFEHqJKmHuvLn6Z5dHAHexOSL6zcnVVSmGQlv8Cd5o9mvjVVLWc33CuDXwl0a5Ll6hBotnkIDju9BnXEQr1pdVvCnDmNUDmZA2948QAmGEKe81TmGtgvGnLXycff3cto2qXErTpDZ058TByuX3XmU/HOC/cAzgt2WkAa6e3eRT3JEyz8A3UqvnovzZgpGIfKiZwuLsndtU+w8mCPEoNNwMG1WUsVKqd0IYLN7chu0cEQNAppZuUd9rE64n';
        const predecessorState = '14cnqX/ggtSHjD7iqiDsO7i5Hhm7GreLcs34Md0oRQeflMjEkRWAAsNJslOSrF63VB10zPV0ATiUYsbMkWHcHp8Bgfgui5auJ17aNrlY4yWr6eYUFlj83X1u2+Ex3D+WdgZrkT2gdZr2hXj7jsPCQAExMrLw5mY+FlM1JAqqRlP23e+oKAhBSp1mSuUgj35VL7rQ';
        const secret = new Uint8Array(32).fill(21);
        const ownerKey = deriveAccountMachineKeyFromRecoverySecret(secret);
        const ownerKeys = tweetnacl.box.keyPair.fromSecretKey(ownerKey);
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(ownerKeys.publicKey, envelopeState === 'absent' ? tweetnacl.sign.keyPair.fromSeed(secret) : undefined),
            encryptionMode: 'e2ee' } });
        if (envelopeState === 'absent') await enrollE2eeFixtureAccount(owner.id, secret);
        const recipient = await createEncryptionFixtureAccount('e2ee');
        await makeShareEligibleForTest(owner.id, recipient.id);
        const machine = await db.machine.create({ data: {
            id: `machine-${randomUUID()}`, accountId: owner.id,
            metadata: predecessorMetadata, metadataVersion: 5,
            daemonState: predecessorState, daemonStateVersion: 7, active: false,
            dataEncryptionKey: envelopeState === 'absent' ? null : new Uint8Array([0, 1, 2]),
            installationId: `installation-${randomUUID()}`,
        } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const base = `/v1/machines/${machine.id}`;
            if (envelopeState === 'absent') {
                const grant = await app.inject({ method: 'PUT', url: `${base}/access`, headers: headers(owner.id), payload: { principal: { kind: 'account', accountId: recipient.id }, level: 'view' } });
                expect(grant.json()).toMatchObject({ kind: 'saved', readiness: 'key_pending' });
            }
            const before = await app.inject({ method: 'GET', url: `${base}/data-key-envelopes`, headers: headers(owner.id) });
            expect(before.json()).toMatchObject({ kind: 'refused' });
            if (envelopeState === 'absent') {
                const censusHeaders = { ...headers(owner.id), accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1 };
                const discovery = await app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true&daemonStateScope=active', headers: censusHeaders });
                expect(discovery.statusCode).toBe(200);
                expect(discovery.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: machine.id,
                    active: false, daemonState: predecessorState, recipientWorkPending: true, recipientWorkCursor: expect.any(Number) })]));
                expect(discovery.headers.etag).toBeUndefined();
                const selected = await app.inject({ method: 'POST', url: '/v1/machines/read-batch', headers: headers(owner.id),
                    payload: { machineIds: [machine.id] } });
                expect(selected.json()).toMatchObject({ results: [{ status: 'found', machine: { recipientWorkPending: true } }] });
                // The owner's own computer converts it: machineAccessGrantEnvelopeHost.composed.test.ts in the CLI.
                return;
            }
            const paths: string[] = [];
            const request = async (method: 'GET' | 'POST' | 'PATCH', url: unknown, body?: unknown) => {
                const path = new URL(String(url)).pathname + new URL(String(url)).search;
                paths.push(`${method} ${path}`);
                if (path === '/v1/account/encryption') {
                    const persisted = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
                    return { status: 200, data: { mode: persisted.encryptionMode, updatedAt: 1 } };
                }
                const response = await app.inject({ method, url: path, headers: headers(owner.id), ...(body === undefined ? {} : { payload: body }) });
                return { status: response.statusCode, data: response.json() };
            };
            vi.mocked(axios.get).mockImplementation(url => request('GET', url));
            vi.mocked(axios.post).mockImplementation((url, body) => request('POST', url, body));
            vi.mocked(axios.patch).mockImplementation((url, body) => request('PATCH', url, body));
            const token = `header.${Buffer.from(JSON.stringify({ sub: owner.id })).toString('base64url')}.signature`;
            const result = await prepareMachineAccessKeyEnvelopes({ credentials: { token, encryption: { type: 'legacy', secret } }, serverHttpBaseUrl: 'https://owner-home.test', serverId: 'owner-home', serverIdentityId: await getOrCreateServerIdentityId(), machineId: machine.id });
            const retained = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            expect(result).toMatchObject({ kind: 'unavailable' });
            expect(retained).toEqual(machine);
            expect(await db.machineKeyEnvelope.count({ where: { machineId: machine.id } })).toBe(0);
            expect(paths.some(path => path.startsWith('POST ') || path.startsWith('PATCH '))).toBe(false);
        });
    });

    it('opens the shared Machine copy after the recipient replaces their recovery key', async () => {
        const ownerKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: 'e2ee' } });
        const other = await createEncryptionFixtureAccount('e2ee');
        const dataKey = tweetnacl.randomBytes(32);
        const metadata = { host: 'shared workstation', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' };
        const ownerWrap = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey,
            recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
            metadata: privacyKit.encodeBase64(encryptWithDataKey(metadata, dataKey)), dataEncryptionKey: new Uint8Array(ownerWrap),
        } });
        await withAuthenticatedTestApp(async app => {
            await machinesRoutes(app);
            registerAccountEncryptionRoutes(app);
        }, async app => {
            const signIn = async (accountId: string) => ({
                authorization: `Bearer ${await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' })}`,
                'x-happier-account-stored-content-protocol': '4',
            });
            const base = `/v1/machines/${machine.id}`;
            const ownerHeaders = await signIn(owner.id);
            const readCensus = async () => {
                const response = await app.inject({ method: 'GET', url: `${base}/data-key-envelopes`, headers: ownerHeaders });
                expect(response.statusCode).toBe(200);
                return MachineAccessRecipientCensusResponseV1Schema.parse(response.json());
            };
            const read = (headers: Awaited<ReturnType<typeof signIn>>) => app.inject({ method: 'GET', url: base, headers });
            let wrappedKey: string | undefined;
            const rotated = await createRotatedE2eeAccount({ beforeRotation: async accountId => {
                await makeShareEligibleForTest(owner.id, accountId);
                const saved = await app.inject({ method: 'PUT', url: `${base}/access`, headers: ownerHeaders,
                    payload: { principal: { kind: 'account', accountId }, level: 'view' } });
                expect(saved.statusCode).toBe(200);
                expect(MachineAccessMutationResultV1Schema.parse(saved.json()).kind).toBe('saved');

                const census = await readCensus();
                const recipientKey = await sealEnrolledRecipientKey(accountId, dataKey, 'machine');
                const commit = (commitHeaders: Awaited<ReturnType<typeof signIn>>) => app.inject({ method: 'PATCH', url: `${base}/data-key-envelopes`, headers: commitHeaders, payload: {
                    expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint,
                    expectedCallerDataEncryptionKey: census.callerDataEncryptionKey,
                    expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
                    recipientKeyEnvelopes: [recipientKey],
                } });
                const terminal = { signIn: 'new', kind: 'terminal', authority: 'account_automation' } as const;
                // The owner's work on another person's computer can't replace the key copies of this Machine.
                const elsewhere = await commit({ ...ownerHeaders, authorization: `Bearer ${await auth.createToken(owner.id,
                    { otherComputer: { v: 1, machineId: 'another-persons-computer' } }, terminal)}` });
                expect(elsewhere.statusCode, elsewhere.body).toBe(403);
                expect(elsewhere.json()).toEqual({ error: 'present_user_required' });
                expect((await readCensus()).recipients.find(row => row.recipientAccountId === accountId)?.encryptedDataKey).toBeNull();
                const ownCli = { ...ownerHeaders, authorization: `Bearer ${await auth.createToken(owner.id, undefined, terminal)}` };
                for (const own of [ownCli, ownerHeaders]) {
                    const committed = await commit(own);
                    expect(committed.statusCode).toBe(200);
                    expect(committed.json()).toMatchObject({ appliedRecipientAccountIds: [accountId] });
                }
                const before = await read(await signIn(accountId));
                expect(before.statusCode).toBe(200);
                expect(before.json().machine.dataEncryptionKey === recipientKey.encryptedDataKey).toBe(true);
                wrappedKey = recipientKey.encryptedDataKey;
            } });

            const recipientHeaders = await signIn(rotated.accountId);
            const after = await read(recipientHeaders);
            expect(after.statusCode).toBe(200);
            const opening = after.json<{ machine: { dataEncryptionKey: string | null; access: { accessState: string } } }>().machine;
            expect(opening.dataEncryptionKey === wrappedKey, 'the Machine still returns the recipient copy').toBe(true);
            expect(opening.access.accessState).toBe('ready');
            expect((await readCensus()).recipients.find(row => row.recipientAccountId === rotated.accountId)?.encryptedDataKey).toBeNull();
            expect((await read(ownerHeaders)).json().machine.recipientWorkPending).toBe(true);

            const homeId = await getOrCreateServerIdentityId();
            const response = await app.inject({ method: 'POST', url: ACCOUNT_RECOVERY_HISTORY_PATH_V1, headers: recipientHeaders,
                payload: { homeId, accountId: rotated.accountId } });
            expect(response.statusCode).toBe(200);
            const { binding, historyCapsule } = AccountRecoveryHistoryReadResponseV1Schema.parse(response.json());
            const history = openAccountRecoveryHistoryV1({ contentRoot: rotated.rotatedRoot, capsule: privacyKit.decodeBase64(historyCapsule, 'base64url'),
                scope: { homeId, accountId: rotated.accountId, locator: privacyKit.decodeBase64(binding.ed25519Pk, 'base64url') } });
            const predecessorRoot = history?.predecessorContentRoots[0];
            if (!predecessorRoot || !opening.dataEncryptionKey) throw new Error('Expected the retained Machine key and its recovery history');
            const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(predecessorRoot));
            const opened = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(opening.dataEncryptionKey),
                recipient, purpose: 'machine', kem: await loadXWingDraft11() });
            expect(opened !== null && privacyKit.encodeBase64(opened) === privacyKit.encodeBase64(dataKey)).toBe(true);

            expect((await read(await signIn(other.id))).statusCode).toBe(404);
            const removed = await app.inject({ method: 'DELETE', url: `${base}/access`, headers: ownerHeaders,
                payload: { principal: { kind: 'account', accountId: rotated.accountId } } });
            expect(removed.statusCode).toBe(200);
            expect(MachineAccessMutationResultV1Schema.parse(removed.json()).kind).toBe('removed');
            expect((await read(recipientHeaders)).statusCode).toBe(404);
        }, { authentication: 'real' });
    });

    it('retains legacy owner content while withholding pending recipients and their unrelated audience census', async () => {
        const ownerKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: 'e2ee' } });
        const recipient = await createEncryptionFixtureAccount('e2ee');
        await makeShareEligibleForTest(owner.id, recipient.id);
        const dataKey = tweetnacl.randomBytes(32);
        const envelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes });
        const machine = await db.machine.create({ data: {
            id: `machine-${randomUUID()}`, accountId: owner.id,
            metadata: privacyKit.encodeBase64(encryptWithDataKey({ host: 'workstation', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' }, dataKey)),
            daemonState: privacyKit.encodeBase64(encryptWithDataKey({ status: 'running' }, dataKey)), dataEncryptionKey: new Uint8Array(envelope),
            installationId: `installation-${randomUUID()}`,
        } });
        await withAuthenticatedTestApp(machinesRoutes, async (app) => {
            const base = `/v1/machines/${machine.id}`;
            const saved = await app.inject({ method: 'PUT', url: `${base}/access`, headers: headers(owner.id), payload: { principal: { kind: 'account', accountId: recipient.id }, level: 'view' } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toMatchObject({ kind: 'saved', readiness: 'key_pending' });
            const own = await app.inject({ method: 'GET', url: base, headers: headers(owner.id) });
            expect(own.statusCode, own.body).toBe(200);
            expect(own.json()).toMatchObject({ machine: { metadata: machine.metadata, daemonState: machine.daemonState, dataEncryptionKey: privacyKit.encodeBase64(envelope) } });
            const pending = await app.inject({ method: 'GET', url: base, headers: headers(recipient.id) });
            expect(pending.statusCode, pending.body).toBe(200);
            expect(pending.json()).toMatchObject({ machine: { metadata: null, daemonState: null, dataEncryptionKey: null, access: { accessState: 'key_pending' } } });
            const pendingList = await app.inject({ method: 'GET', url: '/v1/machines', headers: headers(recipient.id) });
            expect(pendingList.statusCode, pendingList.body).toBe(200);
            expect(pendingList.json()).toEqual([pending.json().machine]);
            expect(pending.json().machine.keyBasis).toEqual({ dataEncryptionKey: privacyKit.encodeBase64(envelope), metadataVersion: machine.metadataVersion, daemonStateVersion: machine.daemonStateVersion });
            const deniedCensus = await app.inject({ method: 'GET', url: `${base}/data-key-envelopes`, headers: headers(recipient.id) });
            expect(deniedCensus.json()).toEqual({ kind: 'refused', code: 'access_denied' });

            const ownerCensusResponse = await app.inject({ method: 'GET', url: `${base}/data-key-envelopes`, headers: headers(owner.id) });
            expect(ownerCensusResponse.statusCode, ownerCensusResponse.body).toBe(200);
            const census = MachineAccessRecipientCensusResponseV1Schema.parse(ownerCensusResponse.json());
            const recipientKey = await sealEnrolledRecipientKey(recipient.id, dataKey, 'machine');
            const recipientEnvelope = recipientKey.encryptedDataKey;
            const committed = await app.inject({ method: 'PATCH', url: `${base}/data-key-envelopes`, headers: headers(owner.id), payload: {
                expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint,
                expectedCallerDataEncryptionKey: census.callerDataEncryptionKey,
                expectedMetadataVersion: census.content.metadataVersion,
                expectedDaemonStateVersion: census.content.daemonStateVersion,
                recipientKeyEnvelopes: [recipientKey],
            } });
            expect(committed.statusCode, committed.body).toBe(200);
            expect(committed.json()).toEqual({ appliedRecipientAccountIds: [recipient.id], skippedRecipientAccountIds: [] });
            const ready = await app.inject({ method: 'GET', url: base, headers: headers(recipient.id) });
            expect(ready.statusCode, ready.body).toBe(200);
            expect(ready.json()).toMatchObject({ machine: {
                metadata: machine.metadata, daemonState: machine.daemonState,
                dataEncryptionKey: recipientEnvelope,
                access: { resourceMode: 'e2ee', accessState: 'ready' },
            } });
            expect(ready.json().machine.keyBasis).toEqual({ dataEncryptionKey: privacyKit.encodeBase64(envelope), metadataVersion: machine.metadataVersion, daemonStateVersion: machine.daemonStateVersion });
            expect(ready.json().machine.dataEncryptionKey).not.toBe(ready.json().machine.keyBasis.dataEncryptionKey);
            const readyList = await app.inject({ method: 'GET', url: '/v1/machines', headers: headers(recipient.id) });
            expect(readyList.statusCode, readyList.body).toBe(200);
            expect(readyList.json()).toEqual([ready.json().machine]);
            const bootstrap = await app.inject({ method: 'GET', url: '/v1/machines', headers: { ...headers(recipient.id), 'x-test-auth-token-kind': 'api_token' } });
            expect(bootstrap.statusCode, bootstrap.body).toBe(200);
            expect(bootstrap.json()).toEqual([expect.objectContaining({
                id: machine.id, installationId: machine.installationId, dataEncryptionKey: recipientEnvelope,
                access: { custodian: { accountId: owner.id, displayName: expect.any(String) }, role: 'use', resourceMode: 'e2ee', accessState: 'ready' },
            })]);
            expect(bootstrap.json()[0]).not.toHaveProperty('metadata');
            expect(bootstrap.json()[0]).not.toHaveProperty('daemonState');
            expect(bootstrap.body).not.toContain(privacyKit.encodeBase64(envelope));
            await db.account.update({ where: { id: recipient.id }, data: createSignedAccountContentBinding() });
            const stale = await app.inject({ method: 'GET', url: base, headers: headers(recipient.id) });
            expect(stale.statusCode, stale.body).toBe(200);
            expect(stale.json()).toMatchObject({ machine: { metadata: null, daemonState: null, dataEncryptionKey: null, access: { accessState: 'key_pending' } } });
            const staleList = await app.inject({ method: 'GET', url: '/v1/machines', headers: headers(recipient.id) });
            expect(staleList.statusCode, staleList.body).toBe(200);
            expect(staleList.json()).toEqual([stale.json().machine]);
            expect(stale.json().machine.keyBasis).toEqual({ dataEncryptionKey: privacyKit.encodeBase64(envelope), metadataVersion: machine.metadataVersion, daemonStateVersion: machine.daemonStateVersion });
        });
    });

    it('reads the same Machine under the signed grant-set admission before and after the person saves a grant', async () => {
        const { owner, other: recipient, machine } = await fixture();
        const otherMachine = await db.machine.create({ data: {
            id: `other-machine-${randomUUID()}`, accountId: owner.id,
            metadata: machine.metadata, dataEncryptionKey: machine.dataEncryptionKey,
        } });
        const installationKeys = installationKeyPairFixture();
        await db.machine.update({ where: { id: machine.id }, data: {
            installationMlDsa65PublicKey: new Uint8Array(installationKeys.publicKey),
        } });
        const root = 'machines.access.grant.set';
        const read = 'machines.access.grants.list';
        const issued = await auth.createApiToken({
            accountId: owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, 'Machine access write'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [root] }, targets: { sessions: [], machines: [machine.id] } },
        });
        const principal = (await auth.verifyTokenForRoute(issued.token))?.apiTokenPrincipal;
        if (!principal) throw new Error('Missing authenticated fixture principal');
        const target = { kind: 'machine' as const, machineId: machine.id };
        const requestId = randomUUID();
        const serverIdentityId = await getOrCreateServerIdentityId();
        const body = { principal: { kind: 'account' as const, accountId: recipient.id }, level: 'view' as const };
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId, accountId: principal.accountId,
            principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
            machineId: machine.id, actionId: root, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
                v: 1, requestId, target, input: { serverId: serverIdentityId, machineId: machine.id, ...body },
            }), target,
        });
        const path = `/v1/machines/${machine.id}/access`;
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        machinesRoutes(app);
        await app.ready();
        const send = (effectActionId: typeof root | typeof read, method: 'GET' | 'PUT', url: string, payload?: typeof body) =>
            app.inject({ method, url, ...(payload ? { payload } : {}), headers: {
                'x-happier-account-stored-content-protocol': '4',
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId, target,
                    installationId: machine.installationId!, requestId, method, path: url, body: payload, privateKey: installationKeys.secretKey,
                }),
            } });
        const persistedGrant = () => db.machineGrant.findUnique({
            where: { machineId_accountId: { machineId: machine.id, accountId: recipient.id } },
        });
        try {
            const before = await send(read, 'GET', path);
            expect(await persistedGrant()).toBeNull();
            // A computer reads who has access; only the person's own app sign-in changes it (a406e279f0e).
            const signedWrite = await send(root, 'PUT', path, body);
            expect(signedWrite.statusCode, signedWrite.body).toBe(403);
            expect(signedWrite.json()).toEqual({ error: 'present_user_required' });
            expect(await persistedGrant()).toBeNull();
            const person = await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const write = await app.inject({ method: 'PUT', url: path, payload: body, headers: {
                authorization: `Bearer ${person}`, 'x-happier-account-stored-content-protocol': '4' } });
            expect(write.statusCode, write.body).toBe(200);
            expect(write.json()).toMatchObject({ kind: 'saved' });
            expect(await persistedGrant()).not.toBeNull();
            const after = await send(read, 'GET', path);
            expect(before.statusCode, before.body).toBe(200);
            expect(before.json().grants).toEqual([]);
            expect(after.statusCode, after.body).toBe(200);
            expect(after.json().grants).toEqual(expect.arrayContaining([expect.objectContaining({ principal: body.principal })]));
            // Existing daemons can sign the same settlement read with the root id.
            expect((await send(root, 'GET', path)).statusCode).toBe(200);
            expect((await send(read, 'GET', `/v1/machines/${otherMachine.id}/access`)).statusCode).toBe(401);
            expect((await send(read, 'GET', `${path}?extra=1`)).statusCode).toBe(401);
            expect((await send(read, 'PUT', path, body)).statusCode).toBe(401);
        } finally { await app.close(); }
    });

    it('admits an exact signed grant-set key continuation from another installation and rechecks current resource authority', async () => {
        const { owner, recipient, machine } = await fixture();
        const installationKeys = installationKeyPairFixture();
        const executor = await db.machine.create({ data: {
            id: `executor-${randomUUID()}`, accountId: owner.id,
            metadata: machine.metadata, daemonState: machine.daemonState, dataEncryptionKey: machine.dataEncryptionKey,
            installationId: `installation-${randomUUID()}`, installationMlDsa65PublicKey: new Uint8Array(installationKeys.publicKey),
        } });
        const issued = await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, 'Machine access continuation') });
        const principal = (await auth.verifyTokenForRoute(issued.token))?.apiTokenPrincipal;
        if (!principal) throw new Error('Missing authenticated fixture principal');
        const target = { kind: 'machine' as const, machineId: executor.id };
        const requestId = randomUUID();
        const serverIdentityId = await getOrCreateServerIdentityId();
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId, accountId: principal.accountId,
            principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
            machineId: executor.id, actionId: 'machines.access.grant.set', requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
                v: 1, requestId, target, input: { serverId: serverIdentityId, machineId: machine.id, principal: { kind: 'account', accountId: recipient.id }, level: 'view' },
            }), target,
        });
        const path = `/v1/machines/${machine.id}/data-key-envelopes?limit=1`;
        const signHeaders = (request: Readonly<{ method: 'GET' | 'PATCH'; path: string; body?: object }>) => ({
            'x-happier-account-stored-content-protocol': '4',
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'machines.access.grant.set',
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                authorizationToken: authorization.token, effectActionId: 'machines.access.grant.set', target,
                installationId: executor.installationId!, requestId, ...request, privateKey: installationKeys.secretKey,
            }),
        });
        const signedHeaders = signHeaders({ method: 'GET', path });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        machinesRoutes(app);
        await app.ready();
        try {
            const admitted = await app.inject({ method: 'GET', url: path, headers: signedHeaders });
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).toMatchObject({ machineId: machine.id, encryptionMode: 'plain', callerDataEncryptionKey: null });
            // The API token's Action also reaches the key commit; a Plain Machine then needs no copies.
            const commit = { method: 'PATCH' as const, path: `/v1/machines/${machine.id}/data-key-envelopes`, body: {
                expectedMachineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(machine.dataEncryptionKey!),
                expectedCallerDataEncryptionKey: privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                    dataKey: tweetnacl.randomBytes(32), recipientPublicKey: tweetnacl.box.keyPair().publicKey, randomBytes: tweetnacl.randomBytes }))),
                expectedMetadataVersion: machine.metadataVersion, expectedDaemonStateVersion: machine.daemonStateVersion,
                recipientKeyEnvelopes: [],
            } };
            const committed = await app.inject({ method: commit.method, url: commit.path, payload: commit.body, headers: signHeaders(commit) });
            expect(committed.statusCode, committed.body).toBe(200);
            expect(committed.json()).toEqual({ kind: 'refused', code: 'data_key_not_required' });
            const substitutedQuery = await app.inject({ method: 'GET', url: path.replace('limit=1', 'limit=2'), headers: signedHeaders });
            expect(substitutedQuery.statusCode, substitutedQuery.body).toBe(401);
            await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
            const noLongerAdmitted = await app.inject({ method: 'GET', url: path, headers: signedHeaders });
            expect(noLongerAdmitted.statusCode, noLongerAdmitted.body).toBe(200);
            expect(noLongerAdmitted.json()).toEqual({ kind: 'refused', code: 'access_denied' });
        } finally { await app.close(); }
    });

    it('does not promote a signed foreign Manager to original-custodian content-key conversion authority', async () => {
        const { owner, other: manager, machine } = await fixture();
        await withAuthenticatedTestApp(machinesRoutes, async (app) => {
            const grant = await app.inject({ method: 'PUT', url: `/v1/machines/${machine.id}/access`, headers: headers(owner.id), payload: {
                principal: { kind: 'account', accountId: manager.id }, level: 'admin',
            } });
            expect(grant.statusCode, grant.body).toBe(200);
            expect(grant.json(), grant.body).toMatchObject({ kind: 'saved', readiness: 'ready' });
            const access = await app.inject({ method: 'GET', url: `/v1/machines/${machine.id}/access`, headers: headers(manager.id) });
            expect(access.statusCode, access.body).toBe(200);
            expect(access.json()).toMatchObject({ canManage: true, access: { role: 'manage', accessState: 'ready' } });
        });
        const installationKeys = installationKeyPairFixture();
        const executor = await db.machine.create({ data: {
            id: `executor-${randomUUID()}`, accountId: manager.id,
            metadata: machine.metadata, daemonState: machine.daemonState, dataEncryptionKey: machine.dataEncryptionKey,
            installationId: `installation-${randomUUID()}`, installationMlDsa65PublicKey: new Uint8Array(installationKeys.publicKey),
        } });
        const issued = await auth.createApiToken({ accountId: manager.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(manager.id, 'Foreign Machine Manager continuation') });
        const principal = (await auth.verifyTokenForRoute(issued.token))?.apiTokenPrincipal;
        if (!principal) throw new Error('Missing authenticated fixture principal');
        const target = { kind: 'machine' as const, machineId: executor.id };
        const requestId = randomUUID();
        const serverIdentityId = await getOrCreateServerIdentityId();
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId, accountId: principal.accountId,
            principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
            machineId: executor.id, actionId: 'machines.access.grant.set', requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
                v: 1, requestId, target, input: { serverId: serverIdentityId, machineId: machine.id, principal: { kind: 'account', accountId: manager.id }, level: 'admin' },
            }), target,
        });
        const path = `/v1/machines/${machine.id}/content-key/transition`;
        const wrappingKey = tweetnacl.box.keyPair();
        const dataKey = tweetnacl.randomBytes(32);
        const body = {
            machineId: machine.id,
            expected: { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadataVersion: machine.metadataVersion, daemonStateVersion: machine.daemonStateVersion },
            next: {
                dataEncryptionKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: wrappingKey.publicKey, randomBytes: tweetnacl.randomBytes })),
                metadata: privacyKit.encodeBase64(encryptWithDataKey({ host: 'converted' }, dataKey)), daemonState: null,
            },
        };
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        machinesRoutes(app);
        await app.ready();
        try {
            const response = await app.inject({ method: 'POST', url: path, payload: body, headers: {
                'x-happier-account-stored-content-protocol': '4',
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'machines.access.grant.set',
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, effectActionId: 'machines.access.grant.set', target,
                    installationId: executor.installationId!, requestId, method: 'POST', path, body, privateKey: installationKeys.secretKey,
                }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ kind: 'refused', code: 'forbidden' });
            const unchanged = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            expect(unchanged).toMatchObject({ accountId: owner.id, metadata: machine.metadata, metadataVersion: machine.metadataVersion, daemonState: machine.daemonState, daemonStateVersion: machine.daemonStateVersion });
            expect(unchanged.dataEncryptionKey).toEqual(machine.dataEncryptionKey);
        } finally { await app.close(); }
    });
});
