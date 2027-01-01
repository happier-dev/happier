import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { listMachineAccessGrantsInTx, removeMachineAccessGrantInTx, resolveMachineAdmission } from './machineAccess';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';

describe('Finding #7 security-boundary proof: revocation and downgrade enforcement at natural boundary + socket eviction', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-finding7-proof-' });
    }, 60_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('evicts open machine sockets on revoke and refuses both downgraded manage calls and revoked reconnects without turn-boundary custody RPCs', async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const bob = await db.account.create({
            data: { publicKey: `pk-bob-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                kind: 'persistent',
                installationId: `inst-${randomUUID()}`,
                installationMlDsa65PublicKey: new Uint8Array(32).fill(1),
                active: true,
                metadata: encodePlainMachineStoredContent({
                    host: 'devbox',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/custodian',
                    happyHomeDir: '/home/custodian/.happier',
                }),
                metadataVersion: 1,
                daemonState: encodePlainMachineStoredContent({ status: 'running' }),
                daemonStateVersion: 1,
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                seq: 1,
            },
        });

        const disconnectSpy = vi.spyOn(eventRouter, 'disconnectMachineAndSessionSockets');
        try {
            // 1. Grant manage to bob -> admitted for manage.
            const granted = await inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id,
                machineId,
                principal: { kind: 'account', accountId: bob.id },
                level: 'admin',
            }));
            expect(granted.kind).toBe('saved');

            const admittedManage = await resolveMachineAdmission({
                actorAccountId: bob.id,
                machineId,
                requiredRole: 'manage',
                actionId: 'machines.services.list',
            });
            expect(admittedManage).toMatchObject({ kind: 'admitted', role: 'manage' });

            // 2. Downgrade bob from manage -> use -> natural-boundary manage admission fails.
            const downgraded = await inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id,
                machineId,
                principal: { kind: 'account', accountId: bob.id },
                level: 'view',
            }));
            expect(downgraded.kind).toBe('saved');

            const deniedManage = await resolveMachineAdmission({
                actorAccountId: bob.id,
                machineId,
                requiredRole: 'manage',
                actionId: 'machines.services.list',
            });
            expect(deniedManage).toMatchObject({ kind: 'denied' });

            const stillUse = await resolveMachineAdmission({
                actorAccountId: bob.id,
                machineId,
                requiredRole: 'use',
                actionId: 'machines.services.list',
            });
            expect(stillUse).toMatchObject({ kind: 'admitted', role: 'use' });

            // 3. Revoke bob -> open interactive sockets are evicted AND reconnect/admission fails immediately.
            disconnectSpy.mockClear();
            const revoked = await inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id,
                machineId,
                principal: { kind: 'account', accountId: bob.id },
            }));
            expect(revoked).toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
            expect(disconnectSpy).toHaveBeenCalledWith({
                accountId: bob.id,
                machineId,
                sessionBindings: [],
            });

            const deniedAfterRevoke = await resolveMachineAdmission({
                actorAccountId: bob.id,
                machineId,
                requiredRole: 'use',
                actionId: 'machines.services.list',
            });
            expect(deniedAfterRevoke).toMatchObject({ kind: 'denied', code: 'access_denied' });
        } finally {
            disconnectSpy.mockRestore();
        }
    });

    it('revokes guest Can use access and immediately refuses guest access readback', async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-revoke-owner-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const guest = await db.account.create({
            data: { publicKey: `pk-revoke-guest-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const machineId = `machine-revoke-${randomUUID()}`;
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                kind: 'persistent',
                installationId: `inst-revoke-${randomUUID()}`,
                installationMlDsa65PublicKey: new Uint8Array(32).fill(2),
                active: true,
                metadata: encodePlainMachineStoredContent({
                    host: 'devbox-revoke',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/custodian',
                    happyHomeDir: '/home/custodian/.happier',
                }),
                metadataVersion: 1,
                daemonState: encodePlainMachineStoredContent({ status: 'running' }),
                daemonStateVersion: 1,
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                seq: 1,
            },
        });

        const granted = await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id,
            machineId,
            principal: { kind: 'account', accountId: guest.id },
            level: 'view',
        }));
        expect(granted).toMatchObject({ kind: 'saved', grant: { level: 'view' } });

        const guestBefore = await inTx(tx => listMachineAccessGrantsInTx(tx, {
            actorAccountId: guest.id,
            machineId,
        }));
        expect(guestBefore).toMatchObject({ access: { role: 'use' } });

        const revoked = await inTx(tx => removeMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id,
            machineId,
            principal: { kind: 'account', accountId: guest.id },
        }));
        expect(revoked).toEqual({ kind: 'removed', effectiveAccess: 'none' });

        const guestAfter = await inTx(tx => listMachineAccessGrantsInTx(tx, {
            actorAccountId: guest.id,
            machineId,
        }));
        expect(guestAfter).toEqual({ kind: 'refused', code: 'access_denied' });
    });
});
