import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import type { Socket } from 'socket.io';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createFakeSocket, getSocketHandler } from '../testkit/socketHarness';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from './machineSocketInstallationProof';

const dbMocks = vi.hoisted(() => ({
    machineFindFirst: vi.fn(),
    machineFindMany: vi.fn(),
    accountFindMany: vi.fn(),
    accountSignInFindMany: vi.fn(),
    inTx: vi.fn(),
    inReadSnapshot: vi.fn(),
    acquireAccountFence: vi.fn(),
    resolveEffectiveMachineRoleInTx: vi.fn(),
    readMachineRoleGraphForMachinesInTx: vi.fn(),
    resolveMachineAdmissionInTx: vi.fn(),
    readMachineAccessKeySessionBindingsInTx: vi.fn(),
    forwardServerOwnedRpc: vi.fn(),
    isSignedCredentialCurrent: vi.fn(),
    isSignedCredentialAccountCurrent: vi.fn((account: { tokenEpoch: number; status: string } | null, tokenEpoch: number | undefined) => (
        account !== null && tokenEpoch !== undefined && account.status === 'active' && account.tokenEpoch === tokenEpoch
    )),
}));

vi.mock('@/storage/db', () => ({
    db: {
        machine: {
            findFirst: dbMocks.machineFindFirst,
            findMany: dbMocks.machineFindMany,
        },
        account: {
            findMany: dbMocks.accountFindMany,
        },
        accountSignIn: {
            findMany: dbMocks.accountSignInFindMany,
        },
    },
}));

vi.mock('@/storage/inTx', () => ({
    inTx: dbMocks.inTx,
    inReadSnapshot: dbMocks.inReadSnapshot,
    afterTx: (_tx: unknown, fn: () => void) => fn(),
    TransactionReplayRequiredError: class TransactionReplayRequiredError extends Error {},
}));

vi.mock('@/app/encryption/accountSessionOwnerMetadataFence', () => ({
    acquireAccountSessionOwnerMetadataFenceInTx: dbMocks.acquireAccountFence,
    AccountSessionOwnerMetadataFenceAccountNotFoundError: class AccountSessionOwnerMetadataFenceAccountNotFoundError extends Error {},
}));

vi.mock('@/app/auth/auth', () => ({
    auth: {
        isSignedCredentialCurrent: dbMocks.isSignedCredentialCurrent,
        isSignedCredentialAccountCurrent: dbMocks.isSignedCredentialAccountCurrent,
    },
}));

vi.mock('../../machines/machineAccess', () => ({
    resolveCurrentMachineRecipientAccountIdsInTx: vi.fn(async () => []),
    lockMachinePublicationInTx: vi.fn(async () => {}),
    resolveEffectiveMachineRoleInTx: dbMocks.resolveEffectiveMachineRoleInTx,
    resolveMachineAdmissionInTx: dbMocks.resolveMachineAdmissionInTx,
}));

vi.mock('../../machines/machineRole', async importOriginal => ({
    ...await importOriginal<typeof import('../../machines/machineRole')>(),
    readMachineRoleGraphForMachinesInTx: dbMocks.readMachineRoleGraphForMachinesInTx,
}));

vi.mock('@/app/accessKeys/sessionMachineAccessKeyMutations', () => ({
    readMachineAccessKeySessionBindingsInTx: dbMocks.readMachineAccessKeySessionBindingsInTx,
}));

vi.mock('@/app/events/connectionEventRouter', () => ({
    eventRouter: {
        forwardServerOwnedRpc: dbMocks.forwardServerOwnedRpc,
    },
}));

vi.mock('@/app/events/eventRouter', () => ({
    buildMachineActivityEphemeral: vi.fn(),
    eventRouter: { emitEphemeral: vi.fn() },
}));

vi.mock('@/app/activity/remoteAlerts/submitMachineRemoteAlerts', () => ({
    submitMachineRemoteAlerts: vi.fn(),
}));

vi.mock('@/app/changes/markAccountChanged', () => ({
    acquireAccountChangePublicationLocksInTx: vi.fn(),
    markAccountChanged: vi.fn(),
}));

describe('server machine paths pass 2 cost contracts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        dbMocks.machineFindMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] } } }) => {
            const ids = args?.where?.id?.in ?? [];
            return ids.map(id => ({
                id,
                accountId: 'user-1',
                revokedAt: null,
                replacedByMachineId: null,
                installationId: `inst-${id}`,
            }));
        });
        dbMocks.machineFindFirst.mockResolvedValue({
            id: 'machine-1',
            accountId: 'user-1',
            revokedAt: null,
            replacedByMachineId: null,
            installationId: 'inst-machine-1',
        });
        dbMocks.accountFindMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] } } }) => {
            const ids = args?.where?.id?.in ?? [];
            return ids.map(id => ({ id, tokenEpoch: 1, status: 'active', legacySignInsRevoked: false }));
        });
        dbMocks.accountSignInFindMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] } } }) => {
            const ids = args?.where?.id?.in ?? [];
            return ids.map(id => ({
                id,
                accountId: 'user-1',
                account: { tokenEpoch: 1, status: 'active', legacySignInsRevoked: false },
            }));
        });
        dbMocks.isSignedCredentialCurrent.mockResolvedValue({ legacySignIn: true });
    });

    it('admits a server-routed machine transfer once instead of querying DB per chunk (102 -> 1 SQL)', async () => {
        const { machineTransferHandler } = await import('./machineTransferHandler');
        const emit = vi.fn();
        const io = { to: vi.fn(() => ({ emit })) } as any;
        const socket = createFakeSocket({ emit: vi.fn(), id: 'transfer-socket-1' }) as any;
        socket.data = { clientType: 'machine-scoped', machineId: 'machine-source' };

        machineTransferHandler('user-1', socket, { io });
        const handler = getSocketHandler(socket, SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE);

        await handler({
            targetMachineId: 'machine-target',
            envelope: {
                transferId: 'transfer_bulk_1',
                kind: 'open',
                manifestHash: 'sha256:abc',
                recipientPublicKeyBase64: Buffer.alloc(32).toString('base64'),
            },
        });
        for (let seq = 1; seq <= 100; seq++) {
            await handler({
                targetMachineId: 'machine-target',
                envelope: { transferId: 'transfer_bulk_1', kind: 'chunk', sequence: seq, payloadBase64: 'YQ==' },
            });
        }
        await handler({
            targetMachineId: 'machine-target',
            envelope: { transferId: 'transfer_bulk_1', kind: 'finish', manifestHash: 'sha256:abc' },
        });

        expect(emit).toHaveBeenCalledTimes(102);
        // Must query DB once at transfer admission, not 102 times (once per chunk)
        expect(dbMocks.machineFindMany).toHaveBeenCalledTimes(1);
    });

    it('batches reconfirmMachineScopedSocketAdmissions across 50 sockets instead of 100 sequential queries', async () => {
        const { reconfirmMachineScopedSocketAdmissions } = await import('./machinePublication');
        const sockets = Array.from({ length: 50 }, (_, i) => {
            const s = Object.assign(createFakeSocket({ id: `sock-${i}` }), { disconnect: vi.fn() }) as any;
            s.data = {
                userId: 'user-1',
                clientType: 'machine-scoped',
                machineId: `machine-${i}`,
                signInId: `signin-${i}`,
                signedCredential: { accountId: 'user-1', tokenEpoch: 1, signInId: `signin-${i}` },
            };
            return s as Socket;
        });
        // Mark one machine revoked to prove batch check still enforces disconnect
        dbMocks.machineFindMany.mockImplementationOnce(async (args?: { where?: { id?: { in?: string[] } } }) => {
            const ids = args?.where?.id?.in ?? [];
            return ids.map(id => ({
                id,
                accountId: 'user-1',
                revokedAt: id === 'machine-7' ? new Date() : null,
                replacedByMachineId: null,
                installationId: `inst-${id}`,
            }));
        });

        await reconfirmMachineScopedSocketAdmissions(sockets);

        expect(sockets[7]!.disconnect).toHaveBeenCalledWith(true);
        expect(sockets[0]!.disconnect).not.toHaveBeenCalled();
        expect(dbMocks.machineFindFirst).toHaveBeenCalledTimes(0);
        expect(dbMocks.isSignedCredentialCurrent).toHaveBeenCalledTimes(0);
        expect(dbMocks.machineFindMany).toHaveBeenCalledTimes(1);
        expect(dbMocks.accountSignInFindMany).toHaveBeenCalledTimes(1);
    });

    it('does not acquire an exclusive Account FOR UPDATE lock on GET machineContentRootUpgradeInTx', async () => {
        const { machineContentRootUpgradeInTx } = await import('@/app/machines/machineContentRootUpgrade');
        const tx = {
            account: {
                findUnique: vi.fn().mockResolvedValue(null),
            },
        } as any;
        const request = {
            userId: 'account-1',
            authTokenKind: 'account',
            authAuthority: 'present_user',
            authLegacySignIn: false,
            authTokenEpoch: 1,
            authSignInId: 'signin-1',
            method: 'GET',
            headers: {},
        } as unknown as FastifyRequest;

        const result = await machineContentRootUpgradeInTx(tx, request, 'machine-1');
        expect(result).toEqual({ status: 403 });
        expect(dbMocks.acquireAccountFence).not.toHaveBeenCalled();
    });

    it('collapses recoverMachineAccessLossCustody from N+2 snapshots to 2 snapshots across 15 subjects', async () => {
        const { recoverMachineAccessLossCustody } = await import('@/app/machines/machineAccessCustody');
        const subjectIds = Array.from({ length: 15 }, (_, i) => `subject-${i}`);
        dbMocks.inReadSnapshot.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
        dbMocks.resolveMachineAdmissionInTx.mockResolvedValue({
            kind: 'admitted',
            actorAccountId: 'custodian-1',
            custodianAccountId: 'custodian-1',
            machineId: 'machine-1',
            installationId: 'inst-1',
            role: 'manage',
            encryptionMode: 'plain',
        });
        dbMocks.readMachineAccessKeySessionBindingsInTx.mockResolvedValue(
            subjectIds.slice(0, 10).map(accountId => ({ accountId })),
        );
        dbMocks.resolveEffectiveMachineRoleInTx.mockImplementation(async (_tx: unknown, input: { actorAccountId: string }) => (
            input.actorAccountId === 'subject-0' ? 'manage' : input.actorAccountId === 'subject-1' ? 'use' : null
        ));
        // subject-0 may still do everything, subject-1 may still use the computer, the others lost it.
        const grant = (accountId: string, accessLevel: 'admin' | 'view') => ({ id: `grant-${accountId}`, accountId, accessLevel,
            accessClass: 'full', accountSelfRestricted: false, account: { status: 'active' } });
        dbMocks.readMachineRoleGraphForMachinesInTx.mockResolvedValue(new Map([['machine-1', { id: 'machine-1', accountId: 'custodian-1',
            kind: 'persistent', accessClass: 'full', managedResource: null, teamGrants: [], groupGrants: [],
            accountGrants: [grant('subject-0', 'admin'), grant('subject-1', 'view')] }]]));
        dbMocks.forwardServerOwnedRpc.mockImplementation(async (args: { callParams: { kind?: string } }) => {
            if (args.callParams.kind === 'requesters') {
                return { ok: true, result: { kind: 'requesters', coverage: 'complete', accountIds: subjectIds } };
            }
            return { ok: true, result: { kind: 'settled' } };
        });

        await recoverMachineAccessLossCustody({
            machineId: 'machine-1',
            expectedCustodianAccountId: 'custodian-1',
            expectedInstallationId: 'inst-1',
        });

        // 1 census call + 14 cleanup calls (subject-0 has 'manage' and is skipped)
        expect(dbMocks.forwardServerOwnedRpc).toHaveBeenCalledTimes(15);
        // Must collapse N+2 (17) inReadSnapshot transactions to 2 (pre-census + post-census)
        expect(dbMocks.inReadSnapshot).toHaveBeenCalledTimes(2);
        expect(dbMocks.resolveMachineAdmissionInTx).toHaveBeenCalledTimes(2);
    });
});
