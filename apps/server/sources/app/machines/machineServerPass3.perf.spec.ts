import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

const mocks = vi.hoisted(() => ({
    markAccountChanged: vi.fn(async () => ({ accountId: 'a', resolveCursor: () => 1 })),
    markAccountsChanged: vi.fn(async () => []),
    markAccountProjectionChanges: vi.fn(async () => []),
    readMachineAudienceAccountIdsForMachinesInTx: vi.fn(),
    resolveCurrentMachineRecipientAccountIdsInTx: vi.fn(),
    resolveEffectiveMachineAccessForMachinesInTx: vi.fn(),
    resolveMachineAdmission: vi.fn(),
    resolveMachineAdmissionFromFactsInTx: vi.fn(),
    resolveEffectiveMachineRoleInTx: vi.fn(),
    resolveMachineTargetAdmissionsInTx: vi.fn(async () => []),
    readAccessibleMachineOpeningsInTx: vi.fn(),
    readCurrentServerIdentityId: vi.fn(async () => 'home-1'),
    readWorkflowRunOriginWakeCandidatesInTx: vi.fn(async (): Promise<unknown[]> => []),
    readManagedWakeSessionsInTx: vi.fn(async (): Promise<unknown[]> => []),
    readManagedWakeSessionIdsForGuestsInTx: vi.fn(async (): Promise<string[]> => []),
    readSessionContextWakePlacementsInTx: vi.fn(async (): Promise<Map<string, unknown>> => new Map()),
    readPendingManagedWakeTargetsInTx: vi.fn(async (): Promise<Map<string, unknown>> => new Map()),
    compareAndSwapMachineContentInTx: vi.fn(async () => true),
    dbMachineFindUnique: vi.fn(),
    inReadSnapshot: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    dbProvider: { value: 'postgres' as 'postgres' | 'sqlite' },
}));

vi.mock('@/app/changes/markAccountChanged', () => ({
    markAccountChanged: mocks.markAccountChanged,
    markAccountsChanged: mocks.markAccountsChanged,
    markAccountProjectionChanges: mocks.markAccountProjectionChanges,
}));

vi.mock('@/app/machines/machineRecipientWork', () => ({
    readMachineAudienceAccountIdsForMachinesInTx: mocks.readMachineAudienceAccountIdsForMachinesInTx,
}));

vi.mock('@/app/machines/machineAccess', async () => {
    const { buildMachineAdmissionFactsSelect } = await import('./machineAccessFactsSelect');
    return {
        buildMachineAdmissionFactsSelect,
        resolveCurrentMachineRecipientAccountIdsInTx: mocks.resolveCurrentMachineRecipientAccountIdsInTx,
        resolveEffectiveMachineAccessForMachinesInTx: mocks.resolveEffectiveMachineAccessForMachinesInTx,
        resolveMachineAdmission: mocks.resolveMachineAdmission,
        resolveMachineAdmissionFromFactsInTx: mocks.resolveMachineAdmissionFromFactsInTx,
        resolveEffectiveMachineRoleInTx: mocks.resolveEffectiveMachineRoleInTx,
        resolveMachineTargetAdmissionsInTx: mocks.resolveMachineTargetAdmissionsInTx,
        readAccessibleMachineOpeningsInTx: mocks.readAccessibleMachineOpeningsInTx,
    };
});

vi.mock('@/app/serverIdentity/serverIdentity', () => ({
    readCurrentServerIdentityId: mocks.readCurrentServerIdentityId,
    getOrCreateServerIdentityId: mocks.readCurrentServerIdentityId,
}));

vi.mock('@/app/workflows/workflowRunAttention', () => ({
    readWorkflowRunOriginWakeCandidatesInTx: mocks.readWorkflowRunOriginWakeCandidatesInTx,
}));

vi.mock('./managed/managedWakePlacement', () => ({
    readManagedWakeSessionIdsForGuestsInTx: mocks.readManagedWakeSessionIdsForGuestsInTx,
    readManagedWakeSessionsInTx: mocks.readManagedWakeSessionsInTx,
    readPendingManagedWakeTargetsInTx: mocks.readPendingManagedWakeTargetsInTx,
    readPendingManagedWakeInputTarget: vi.fn(),
    readSessionContextWakePlacementsInTx: mocks.readSessionContextWakePlacementsInTx,
}));

vi.mock('./compareAndSwapMachineContentInTx', () => ({
    compareAndSwapMachineContentInTx: mocks.compareAndSwapMachineContentInTx,
}));

vi.mock('@/storage/db', () => ({
    db: {
        machine: {
            findUnique: mocks.dbMachineFindUnique,
        },
    },
    getDbProviderFromEnv: () => mocks.dbProvider.value,
}));

vi.mock('@/config/databaseProvider', async importOriginal => {
    const actual = await importOriginal<typeof import('@/config/databaseProvider')>();
    return {
        ...actual,
        getDbProviderFromEnv: () => mocks.dbProvider.value,
    };
});

vi.mock('@/storage/inTx', () => ({
    inReadSnapshot: mocks.inReadSnapshot,
    afterTx: vi.fn(),
}));

import { readManagedWakeTargetBindingsInTx } from './managed/managedWakeBinding';
import { readAdmittedManagedWakeTargetsInTx } from './managed/managedWake';
import { invalidateManagedWakeControllerInTx } from './managed/managedWakeAvailability';
import { readMachinePresenceForAccountInTx, retainMachinePresenceTransitionInTx } from '@/app/presence/machinePresenceTransitions';
import { migrateMachineAccountEncryptionInTx } from './migrateMachineAccountEncryptionInTx';
import { registerMachineAdmissionRoutes } from '@/app/api/routes/machines/registerMachineAdmissionRoutes';

function makeStoredManagedRow(index: number) {
    const now = new Date(1_700_000_000_000);
    return {
        id: `managed-${index}`,
        homeId: 'home-1',
        custodianAccountId: 'owner-1',
        presetId: null,
        presetRevision: null,
        controllerMachineId: 'ctrl-1',
        controllerInstallationId: 'ctrl-inst-1',
        enrolledMachineId: `guest-${index}`,
        archivedAt: null,
        creationState: 'active',
        allocation: 'bound',
        desired: 'start',
        desiredWhen: 'now',
        desiredAfterMs: null,
        intentRevision: 1,
        wakeOnAcceptedMessage: true,
        admittedInput: {},
        admittedActionRequestId: null,
        reviewedFacts: null,
        machineSetup: null,
        nativeOperationRef: null,
        recovery: null,
        bootstrapCredentialRef: null,
        cleanup: null,
        presetConfigurationRevision: null,
        presetSetupRevision: null,
        resource: {
            contributionRef: { pluginId: 'happier.docker', localId: 'devcontainer' },
            schemaVersion: 1,
            value: { containerId: `c-${index}` },
        },
        enrollmentIdentity: null,
        workspaceAttachment: null,
        retention: {
            kind: 'until-delete',
        },
        launch: {
            schemaVersion: 1,
            name: `sandbox-${index}`,
            provider: { pluginId: 'happier.docker', localId: 'devcontainer' },
            choices: {},
        },
        observation: {
            v: 1,
            power: 'stopped',
            availability: 'present',
            storage: 'retained',
            observedAt: 1_700_000_000_000,
        },
        createdAt: now,
        updatedAt: now,
        enrolledMachine: { active: false, lastActiveAt: now },
    };
}

describe('server machine paths pass 3 cost contracts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.dbProvider.value = 'postgres';
        mocks.readCurrentServerIdentityId.mockResolvedValue('home-1');
    });

    it('narrows Machine projection in readManagedWakeTargetBindingsInTx (no SELECT m.* or ciphertext blobs)', async () => {
        const pgQueries: string[] = [];
        const txPg = {
            $queryRawUnsafe: vi.fn(async (sql: string) => {
                pgQueries.push(sql);
                if (sql.includes('"ManagedMachine"')) return [makeStoredManagedRow(1)];
                return [{
                    id: 'guest-1',
                    accountId: 'owner-1',
                    kind: 'persistent',
                    installationId: 'guest-inst-1',
                    installationPublicKey: null,
                    active: false,
                    lastActiveAt: new Date(1_700_000_000_000),
                    revokedAt: null,
                    replacedByMachineId: null,
                    account: { status: 'active' },
                }];
            }),
        } as any;
        mocks.resolveEffectiveMachineAccessForMachinesInTx.mockResolvedValue(new Map([
            ['guest-1', new Map([['owner-1', 'manage']])],
            ['ctrl-1', new Map([['owner-1', 'manage']])],
        ]));

        await readManagedWakeTargetBindingsInTx(txPg, [{ actorAccountId: 'owner-1', machineId: 'guest-1' }]);
        const machineQuery = pgQueries.find(q => q.includes('FROM "Machine"'));
        expect(machineQuery).toBeDefined();
        expect(machineQuery).not.toMatch(/SELECT\s+m\.\*/i);
        expect(machineQuery).not.toContain('metadata');
        expect(machineQuery).not.toContain('daemonState');
        expect(machineQuery).not.toContain('dataEncryptionKey');
        expect(machineQuery).not.toContain('presenceTransitions');

        mocks.dbProvider.value = 'sqlite';
        const findManyArgs: Array<Record<string, unknown>> = [];
        const txSqlite = {
            managedMachine: { findMany: vi.fn(async () => [makeStoredManagedRow(1)]) },
            machine: {
                findMany: vi.fn(async (args: Record<string, unknown>) => {
                    findManyArgs.push(args);
                    return [{
                        id: 'guest-1',
                        accountId: 'owner-1',
                        kind: 'persistent',
                        installationId: 'guest-inst-1',
                        installationPublicKey: null,
                        active: false,
                        lastActiveAt: new Date(1_700_000_000_000),
                        revokedAt: null,
                        replacedByMachineId: null,
                        account: { status: 'active' },
                    }];
                }),
            },
        } as any;
        await readManagedWakeTargetBindingsInTx(txSqlite, [{ actorAccountId: 'owner-1', machineId: 'guest-1' }]);
        expect(findManyArgs).toHaveLength(1);
        expect(findManyArgs[0]).toHaveProperty('select');
        expect(findManyArgs[0]).not.toHaveProperty('include');
        const selected = findManyArgs[0]!.select as Record<string, unknown>;
        expect(selected.metadata).toBeUndefined();
        expect(selected.daemonState).toBeUndefined();
        expect(selected.dataEncryptionKey).toBeUndefined();
    });

    it('coalesces wake-binding reads across context/workflow/webhook/reply-handoff origins in readAdmittedManagedWakeTargetsInTx (4 -> 1)', async () => {
        mocks.dbProvider.value = 'sqlite';
        const row = makeStoredManagedRow(1);
        const managedFindMany = vi.fn(async (args: { where?: Record<string, unknown> }) => {
            if (args?.where && 'enrolledMachineId' in args.where) return [row];
            return [row];
        });
        const machineFindMany = vi.fn(async () => [
            {
                id: 'guest-1', accountId: 'owner-1', kind: 'persistent', installationId: 'guest-inst-1',
                installationPublicKey: null, active: false, lastActiveAt: new Date(1_700_000_000_000),
                revokedAt: null, replacedByMachineId: null, account: { status: 'active' },
            },
            {
                id: 'ctrl-1', accountId: 'owner-1', kind: 'persistent', installationId: 'ctrl-inst-1',
                installationPublicKey: null, active: true, lastActiveAt: new Date(),
                revokedAt: null, replacedByMachineId: null, account: { status: 'active' },
            },
        ]);
        mocks.resolveCurrentMachineRecipientAccountIdsInTx.mockResolvedValue(['owner-1']);
        mocks.resolveEffectiveMachineAccessForMachinesInTx.mockResolvedValue(new Map([
            ['guest-1', new Map([['owner-1', 'manage']])],
            ['ctrl-1', new Map([['owner-1', 'manage']])],
        ]));
        mocks.readManagedWakeSessionIdsForGuestsInTx.mockResolvedValue(['sess-1']);
        mocks.readWorkflowRunOriginWakeCandidatesInTx.mockResolvedValue([{ id: 'run-ctx', accountId: 'owner-1', revision: 1, originSessionId: 'sess-1' }]);
        mocks.readManagedWakeSessionsInTx.mockResolvedValue([{ id: 'sess-1', accountId: 'owner-1' }]);
        mocks.readSessionContextWakePlacementsInTx.mockResolvedValue(new Map([
            ['sess-1', { accountId: 'owner-1', homeId: 'home-1', machineId: 'guest-1' }],
        ]));

        const tx = {
            managedMachine: { findMany: managedFindMany },
            machine: { findMany: machineFindMany },
            session: { findMany: vi.fn(async () => []) },
            automationRun: {
                findMany: vi.fn(async (args: { where?: { state?: string; replyHandoffState?: string } }) => {
                    if (args?.where?.replyHandoffState === 'ready') {
                        return [{ id: 'run-handoff', accountId: 'owner-1', revision: 2, replyHandoffId: 'h-1', replyHandoffTargetMachineId: 'guest-1' }];
                    }
                    if (args?.where?.state === 'queued') {
                        return [{ id: 'run-assign', accountId: 'owner-1', revision: 1, assignments: [{ machineId: 'guest-1' }] }];
                    }
                    return [];
                }),
            },
            pluginWebhookDelivery: {
                findMany: vi.fn(async (args: { where?: { targetMachineId?: unknown } }) => {
                    if (args?.where?.targetMachineId !== null) {
                        return [{ id: 'del-1', accountId: 'owner-1', endpointId: 'ep-1', targetMachineId: 'guest-1' }];
                    }
                    return [];
                }),
            },
        } as any;

        await readAdmittedManagedWakeTargetsInTx(tx, {
            actorAccountId: 'owner-1',
            request: { homeId: 'home-1', controller: { machineId: 'ctrl-1', installationId: 'ctrl-inst-1' } },
            managedIds: ['managed-1'],
        });

        // One single batched binding lookup for all 4 origin families instead of 4 separate lookups.
        expect(machineFindMany).toHaveBeenCalledTimes(1);
    });

    it('batches invalidateManagedWakeControllerInTx across 10 guests into 1 markAccountProjectionChanges call', async () => {
        const guests = Array.from({ length: 10 }, (_, i) => ({ enrolledMachineId: `guest-${i}` }));
        const audiences = new Map(guests.map(g => [g.enrolledMachineId, ['owner-1', 'member-1']]));
        mocks.readMachineAudienceAccountIdsForMachinesInTx.mockResolvedValue(audiences);
        const tx = {
            managedMachine: { findMany: vi.fn(async () => guests) },
        } as any;

        await invalidateManagedWakeControllerInTx(tx, 'ctrl-1');
        expect(mocks.markAccountProjectionChanges).toHaveBeenCalledTimes(1);
        expect(mocks.markAccountProjectionChanges).toHaveBeenCalledWith(tx, 'machine', audiences);
        expect(mocks.markAccountsChanged).not.toHaveBeenCalled();
    });

    it('batches machinePresenceTransitions account change writes and merges online/offline trigger reads', async () => {
        const recipients = Array.from({ length: 25 }, (_, i) => `acct-${i}`);
        mocks.readMachineAudienceAccountIdsForMachinesInTx.mockResolvedValue(new Map());

        const txInitial = {
            $queryRaw: vi.fn(async () => [{ presenceTransitions: null }]),
            managedMachine: { findMany: vi.fn(async () => []) },
        } as any;
        await retainMachinePresenceTransitionInTx(txInitial, {
            machineId: 'm-1',
            active: true,
            occurredAt: 1_700_000_000_000,
            recipientAccountIds: recipients,
        });
        expect(mocks.markAccountsChanged).toHaveBeenCalledTimes(1);
        expect(mocks.markAccountChanged).not.toHaveBeenCalled();

        vi.clearAllMocks();
        mocks.readCurrentServerIdentityId.mockResolvedValue('home-1');
        mocks.readMachineAudienceAccountIdsForMachinesInTx.mockResolvedValue(new Map());
        const txOffline = {
            $queryRaw: vi.fn(async () => [{
                presenceTransitions: JSON.stringify({ v: 1, revision: 1, offline: null, online: { revision: 1, occurredAt: 1_700_000_000_000 } }),
            }]),
            $executeRaw: vi.fn(async () => 1),
            managedMachine: { findMany: vi.fn(async () => []) },
            automationTrigger: {
                findMany: vi.fn(async () => [
                    { id: 't-1', automationId: 'a-1', revision: 1, sourceSelectorId: '11111111-1111-4111-8111-111111111111', automation: { accountId: 'acct-0' } },
                    { id: 't-2', automationId: 'a-2', revision: 1, sourceSelectorId: '22222222-2222-4222-8222-222222222222', automation: { accountId: 'acct-1' } },
                ]),
            },
        } as any;
        await retainMachinePresenceTransitionInTx(txOffline, {
            machineId: 'm-1',
            active: false,
            occurredAt: 1_700_000_005_000,
            recipientAccountIds: recipients,
        });
        // 2 triggered accounts use point markAccountChanged with hints; remaining 23 batch into 1 markAccountsChanged.
        expect(mocks.markAccountChanged).toHaveBeenCalledTimes(2);
        expect(mocks.markAccountsChanged).toHaveBeenCalledTimes(1);

        // readMachinePresenceForAccountInTx queries automationTrigger ONCE for both offline & online transitions.
        const triggerFindMany = vi.fn(async () => [
            { id: 't-off', automationId: 'a-1', revision: 1, sourceSelectorId: '11111111-1111-4111-8111-111111111111', eventLocalId: 'machine-offline', automation: { accountId: 'acct-0' } },
            { id: 't-on', automationId: 'a-2', revision: 1, sourceSelectorId: '22222222-2222-4222-8222-222222222222', eventLocalId: 'machine-online', automation: { accountId: 'acct-0' } },
        ]);
        mocks.readAccessibleMachineOpeningsInTx.mockResolvedValue(new Map([
            ['m-1', {
                machine: {
                    presenceTransitions: JSON.stringify({
                        v: 1,
                        revision: 2,
                        offline: { revision: 1, occurredAt: 1_700_000_000_000 },
                        online: { revision: 2, occurredAt: 1_700_000_005_000 },
                    }),
                },
            }],
        ]));
        const readResult = await readMachinePresenceForAccountInTx({ automationTrigger: { findMany: triggerFindMany } } as any, {
            actorAccountId: 'acct-0',
            machineId: 'm-1',
        });
        expect(readResult.kind).toBe('present');
        if (readResult.kind === 'present') {
            expect(readResult.occurrences).toHaveLength(2);
        }
        expect(triggerFindMany).toHaveBeenCalledTimes(1);
    });

    it('batches audience lookup and projection publication in migrateMachineAccountEncryptionInTx across 10 machines × 5 recipients', async () => {
        const plainMetadata = encodePlainMachineStoredContent({ host: 'qa' });
        const rows = Array.from({ length: 10 }, (_, i) => ({
            id: `machine-${i}`,
            kind: 'persistent' as const,
            metadata: plainMetadata,
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 1,
            dataEncryptionKey: null,
            contentPublicKeyFingerprint: null,
        }));
        const items = rows.map(row => ({
            machineId: row.id,
            expectedMetadataVersion: 1,
            expectedDaemonStateVersion: 1,
            expectedDataEncryptionKey: null,
            metadata: plainMetadata,
            daemonState: null,
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            contentPublicKeyFingerprint: null,
        }));
        const audiences = new Map(rows.map(row => [row.id, ['owner-1', 'r-1', 'r-2', 'r-3', 'r-4']]));
        mocks.readMachineAudienceAccountIdsForMachinesInTx.mockResolvedValue(audiences);

        const tx = {
            machine: { findMany: vi.fn(async () => rows) },
        } as any;
        const result = await migrateMachineAccountEncryptionInTx({
            tx,
            accountId: 'owner-1',
            toMode: 'plain',
            directive: { action: 'migrate', items },
        });
        expect(result).toEqual({ status: 'applied' });
        expect(mocks.readMachineAudienceAccountIdsForMachinesInTx).toHaveBeenCalledTimes(1);
        expect(mocks.markAccountProjectionChanges).toHaveBeenCalledTimes(1);
        expect(mocks.resolveCurrentMachineRecipientAccountIdsInTx).not.toHaveBeenCalled();
        expect(mocks.markAccountChanged).not.toHaveBeenCalled();
    });

    it('reuses the initial Machine read in POST /v1/machines/:id/admission/verify (2 reads + inReadSnapshot -> 1 read)', async () => {
        const { publicKey, privateKey } = generateKeyPairSync('ed25519');
        const rawPublicKey = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
        const rawSeed = new Uint8Array(privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32));
        const naclSecretKey = new Uint8Array(64);
        naclSecretKey.set(rawSeed, 0);
        naclSecretKey.set(rawPublicKey, 32);
        const context = {
            actorAccountId: 'acct-1',
            custodianAccountId: 'acct-1',
            machineId: 'machine-1',
            installationId: 'inst-1',
            role: 'manage' as const,
            encryptionMode: 'e2ee' as const,
        };
        const method = 'machine-1:ping';

        let routeHandler: ((req: unknown, reply: unknown) => Promise<unknown>) | undefined;
        const app = {
            authenticate: vi.fn(),
            log: { warn: vi.fn() },
            resolveCurrentSessionMachine: vi.fn(),
            post: vi.fn((_path: string, _opts: unknown, handler: (req: unknown, reply: unknown) => Promise<unknown>) => {
                routeHandler = handler;
            }),
        } as any;
        registerMachineAdmissionRoutes(app);
        expect(routeHandler).toBeDefined();

        const signedProof = signMachineInstallationProof({
            payload: {
                version: 1,
                machineId: 'machine-1',
                installationId: 'inst-1',
                accountId: 'acct-1',
                rpcAdmission: { context, method },
            },
            privateKey: encodeBase64(naclSecretKey, 'base64url'),
        });

        mocks.dbMachineFindUnique.mockResolvedValue({
            id: 'machine-1',
            kind: 'persistent',
            accountId: 'acct-1',
            installationId: 'inst-1',
            installationPublicKey: new Uint8Array(rawPublicKey),
            metadata: '{}',
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
            dataEncryptionKey: null,
            active: true,
            lastActiveAt: new Date(),
            revokedAt: null,
            replacedByMachineId: null,
            operationProtocolCapabilities: null,
            operationProtocolCapabilitiesRevision: null,
            managedResource: null,
            account: { status: 'active', encryptionMode: 'e2ee', username: 'u', firstName: null, lastName: null, avatar: null },
            grants: [],
        });
        mocks.resolveMachineAdmissionFromFactsInTx.mockResolvedValue({
            kind: 'admitted',
            actorAccountId: 'acct-1',
            custodianAccountId: 'acct-1',
            machineId: 'machine-1',
            installationId: 'inst-1',
            role: 'manage',
            encryptionMode: 'e2ee',
        });
        mocks.resolveMachineAdmission.mockResolvedValue({
            kind: 'admitted',
            actorAccountId: 'acct-1',
            custodianAccountId: 'acct-1',
            machineId: 'machine-1',
            installationId: 'inst-1',
            role: 'manage',
            encryptionMode: 'e2ee',
        });

        const sent: Array<{ code: number; body: unknown }> = [];
        const reply = {
            code(status: number) {
                return { send(body: unknown) { sent.push({ code: status, body }); return body; } };
            },
            send(body: unknown) { sent.push({ code: 200, body }); return body; },
        };
        await routeHandler!(
            {
                userId: 'acct-1',
                authAuthority: { kind: 'account', tokenEpoch: 0 },
                params: { id: 'machine-1' },
                body: { v: 1, context, method, proof: signedProof },
            },
            reply,
        );

        expect(sent).toEqual([{ code: 200, body: { v: 1, ok: true } }]);
        expect(mocks.dbMachineFindUnique).toHaveBeenCalledTimes(1);
        expect(mocks.resolveMachineAdmissionFromFactsInTx).toHaveBeenCalledTimes(1);
        expect(mocks.resolveMachineAdmission).not.toHaveBeenCalled();
    });
});
