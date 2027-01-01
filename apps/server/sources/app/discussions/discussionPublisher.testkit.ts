import { expect } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import type { VerifiedEphemeralSessionRunnerPrincipal } from '@happier-dev/protocol/ephemeralRunner/principal';
import { decodeBase64 } from 'privacy-kit';
import { db } from '@/storage/db';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createAuthenticatedFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';

export const plainMachine = (accountId: string) => db.machine.create({ data: { id: crypto.randomUUID(), installationId: crypto.randomUUID(), accountId,
    metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
    operationProtocolCapabilitiesRevision: 1 } });

export async function publisherSocket(accountId: string, sessionId: string, runner?: Readonly<{
    machineId: string; principal: VerifiedEphemeralSessionRunnerPrincipal;
}>, ownMachineId?: string) {
    const machineId = runner?.machineId ?? ownMachineId;
    const machine = machineId ? await db.machine.findUniqueOrThrow({ where: { id: machineId } }) : await plainMachine(accountId);
    if (!runner) await db.accessKey.create({ data: { accountId, machineId: machine.id, sessionId, data: 'encrypted' } });
    const socket = createAuthenticatedFakeSocket(runner ? { data: { ephemeralRunnerAdmission: { kind: 'session-runtime', principal: runner.principal } } } : {});
    const presence = createSessionPublisherPresence();
    // Only Socket.IO is replaced. Current publisher admission and all writes remain real.
    sessionUpdateHandler(accountId, socket as never, { connectionType: 'session-scoped', socket, userId: accountId, sessionId } as never,
        { presence, binding: { accountId, machineId: machine.id, sessionId } },
        runner ? { principalKind: 'ephemeral-session-runner', principal: runner.principal } : undefined);
    let snapshotAck: unknown;
    await getSocketHandler(socket, 'session-runtime-activity-snapshot')({ sessionId, mutationId: crypto.randomUUID(), snapshot: { state: 'idle', activeCount: 0 } }, (value: unknown) => { snapshotAck = value; });
    expect(snapshotAck).toMatchObject({ status: expect.stringMatching(/^(applied|unchanged)$/) });
    return { socket, machine, presence };
}
