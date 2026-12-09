import { MachineTransferSendEnvelopeSchema } from '@happier-dev/protocol/machines/transfer/transferStream';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { readMachineAvailabilityStates } from '@/app/machines/machineStateGuards';
import { Server, Socket } from 'socket.io';

import {
  transferRelayLifecycle,
  type TransferRelayLogicalIdentity,
} from './transferRelayLifecycle';

const MACHINE_TRANSFER_MAX_BYTES_ERROR = 'Server-routed machine transfer exceeds the configured max-bytes limit';
const MACHINE_TRANSFER_MAX_ACTIVE_TRANSFERS_ERROR =
  'Server-routed machine transfer exceeds the configured active-transfer limit';

// Transfers admitted once at open/first-frame skip per-chunk DB availability queries;
// revocation/replacement disconnects the machine-scoped socket and clears active keys.
const admittedMachineTransfers = new Set<string>();

function buildAdmittedTransferKey(identity: TransferRelayLogicalIdentity): string {
  const [a, b] = identity.participants;
  const p0 = a <= b ? a : b;
  const p1 = a <= b ? b : a;
  return `${identity.userId.length}:${identity.userId}|${p0.length}:${p0}|${p1.length}:${p1}|${identity.transferId}`;
}

type MachineTransferScopeKey = string;

function buildMachineTransferScopeKey(params: Readonly<{
  userId: string;
  sourceMachineId: string;
}>): MachineTransferScopeKey {
  return `${params.userId}:${params.sourceMachineId}`;
}

function buildMachineTransferLogicalIdentity(params: Readonly<{
  userId: string;
  sourceMachineId: string;
  targetMachineId: string;
  transferId: string;
}>): TransferRelayLogicalIdentity {
  return {
    namespace: 'machine-transfer-v1',
    userId: params.userId,
    transferId: params.transferId,
    participants: [
      `machine:${params.sourceMachineId}`,
      `machine:${params.targetMachineId}`,
    ],
  };
}

function getServerRoutedChunkPayloadSizeBytes(raw: unknown): number | null {
  try {
    const payloadBase64 = typeof raw === 'object' && raw !== null && 'payloadBase64' in raw
      ? (raw as { payloadBase64?: unknown }).payloadBase64
      : null;
    if (typeof payloadBase64 !== 'string') {
      return null;
    }

    const encryptedDataKeyEnvelopeBase64 = typeof raw === 'object' && raw !== null && 'encryptedDataKeyEnvelopeBase64' in raw
      ? (raw as { encryptedDataKeyEnvelopeBase64?: unknown }).encryptedDataKeyEnvelopeBase64
      : null;

    const payloadBytes = Buffer.byteLength(payloadBase64, 'base64');
    const dataKeyBytes = typeof encryptedDataKeyEnvelopeBase64 === 'string'
      ? Buffer.byteLength(encryptedDataKeyEnvelopeBase64, 'base64')
      : 0;

    return payloadBytes + dataKeyBytes;
  } catch {
    return null;
  }
}

function emitMachineTransferAbort(params: Readonly<{
  io: Server;
  userId: string;
  deliverToMachineId: string;
  sourceMachineId: string;
  targetMachineId: string;
  transferId: string;
  reason: string;
}>): void {
  params.io
    .to(`machine:${params.deliverToMachineId}:${params.userId}`)
    .emit(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, {
      sourceMachineId: params.sourceMachineId,
      targetMachineId: params.targetMachineId,
      envelope: {
        transferId: params.transferId,
        kind: 'abort',
        reason: params.reason,
      },
    });
}

export function machineTransferHandler(
  userId: string,
  socket: Socket,
  ctx: Readonly<{
    io: Server;
    serverRoutedTransferEnabled?: boolean;
    serverRoutedTransferMaxBytes?: number | null;
    serverRoutedTransferMaxActiveTransfersPerSocket?: number | null;
  }>,
) {
  // Cross-socket accounting. Prevents bypassing max-bytes/active-transfer budgets by opening
  // multiple machine-scoped sockets and splitting the same logical transfer across them.
  const maxActiveTransfersPerSocket = (
    typeof ctx.serverRoutedTransferMaxActiveTransfersPerSocket === 'number'
      && Number.isFinite(ctx.serverRoutedTransferMaxActiveTransfersPerSocket)
      && ctx.serverRoutedTransferMaxActiveTransfersPerSocket > 0
  )
    ? Math.floor(ctx.serverRoutedTransferMaxActiveTransfersPerSocket)
    : 128;
  const socketAdmittedTransferKeys = new Set<string>();

  socket.on(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, async (raw: unknown) => {
    const sourceMachineId = typeof (socket.data as any)?.machineId === 'string' ? (socket.data as any).machineId : '';
    const clientType = (socket.data as any)?.clientType;
    if (clientType !== 'machine-scoped' || !sourceMachineId) {
      socket.emit(SOCKET_RPC_EVENTS.ERROR, {
        type: 'machine-transfer',
        error: 'Machine transfer requires a machine-scoped socket',
      });
      return;
    }

    const parsed = MachineTransferSendEnvelopeSchema.safeParse(raw);
    if (!parsed.success) {
      socket.emit(SOCKET_RPC_EVENTS.ERROR, {
        type: 'machine-transfer',
        error: 'Invalid machine transfer payload',
      });
      return;
    }

    const transferId = parsed.data.envelope.transferId;
    const targetMachineId = parsed.data.targetMachineId;
    const logicalIdentity = buildMachineTransferLogicalIdentity({
      userId,
      sourceMachineId,
      targetMachineId,
      transferId,
    });
    const admittedKey = buildAdmittedTransferKey(logicalIdentity);

    if (!admittedMachineTransfers.has(admittedKey)) {
      const states = await readMachineAvailabilityStates({
        accountId: userId,
        machineIds: [sourceMachineId, targetMachineId],
      });
      const sourceState = states.get(sourceMachineId) ?? 'missing';
      const targetState = states.get(targetMachineId) ?? 'missing';
      const unavailableState = sourceState !== 'available' ? sourceState : targetState;
      if (unavailableState !== 'available') {
        if (parsed.data.envelope.kind === 'open') {
          // The requester settles by transfer id. Only its socket receives this
          // refusal, since the peer was never admitted to the transfer.
          socket.emit(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, {
            sourceMachineId: targetMachineId,
            targetMachineId: sourceMachineId,
            envelope: { kind: 'abort', transferId, reason: 'transport_unavailable' },
          });
        }
        socket.emit(SOCKET_RPC_EVENTS.ERROR, {
          type: 'machine-transfer',
          error: unavailableState === 'replaced' ? 'Machine replaced' : 'Machine unavailable',
        });
        return;
      }
    }

    if (ctx.serverRoutedTransferEnabled === false) {
      admittedMachineTransfers.delete(admittedKey);
      socketAdmittedTransferKeys.delete(admittedKey);
      emitMachineTransferAbort({
        io: ctx.io,
        userId,
        deliverToMachineId: sourceMachineId,
        sourceMachineId: targetMachineId,
        targetMachineId: sourceMachineId,
        transferId,
        reason: 'Server-routed machine transfer is disabled on this server',
      });
      socket.emit(SOCKET_RPC_EVENTS.ERROR, {
        type: 'machine-transfer',
        error: 'Server-routed machine transfer is disabled on this server',
      });
      return;
    }

    const payloadSizeBytes = parsed.data.envelope.kind === 'chunk'
      ? getServerRoutedChunkPayloadSizeBytes(parsed.data.envelope)
      : null;
    const scopeKey = buildMachineTransferScopeKey({ userId, sourceMachineId });
    const sourceParticipantKey = `machine:${sourceMachineId}`;
    const onParticipantDisconnect = () => {
      admittedMachineTransfers.delete(admittedKey);
      socketAdmittedTransferKeys.delete(admittedKey);
      emitMachineTransferAbort({
        io: ctx.io,
        userId,
        deliverToMachineId: targetMachineId,
        sourceMachineId,
        targetMachineId,
        transferId,
        reason: 'machine_transfer_socket_disconnected',
      });
    };

    if (parsed.data.envelope.kind === 'finish' || parsed.data.envelope.kind === 'abort') {
      admittedMachineTransfers.delete(admittedKey);
      socketAdmittedTransferKeys.delete(admittedKey);
      transferRelayLifecycle.terminateTransfer(logicalIdentity);
    } else if (parsed.data.envelope.kind === 'open' || parsed.data.envelope.kind === 'chunk') {
      if (parsed.data.envelope.kind === 'chunk' && payloadSizeBytes === null) {
        socket.emit(SOCKET_RPC_EVENTS.ERROR, {
          type: 'machine-transfer',
          error: 'Invalid machine transfer payload',
        });
        return;
      }

      const lifecycleResult = transferRelayLifecycle.trackTransferFrame({
        identity: logicalIdentity,
        scopeKey,
        participant: sourceParticipantKey,
        socketId: socket.id,
        payloadSizeBytes: payloadSizeBytes ?? 0,
        maxActiveTransfers: maxActiveTransfersPerSocket,
        maxBytes: parsed.data.envelope.kind === 'chunk' && typeof ctx.serverRoutedTransferMaxBytes === 'number'
          ? ctx.serverRoutedTransferMaxBytes
          : null,
        releaseActiveOnMaxBytes: false,
        onParticipantDisconnect,
      });

      if (lifecycleResult.kind === 'blocked') {
        socket.emit(SOCKET_RPC_EVENTS.ERROR, {
          type: 'machine-transfer',
          error: MACHINE_TRANSFER_MAX_BYTES_ERROR,
        });
        return;
      }

      if (lifecycleResult.kind === 'active-limit-exceeded') {
        emitMachineTransferAbort({
          io: ctx.io,
          userId,
          deliverToMachineId: targetMachineId,
          sourceMachineId,
          targetMachineId,
          transferId,
          reason: MACHINE_TRANSFER_MAX_ACTIVE_TRANSFERS_ERROR,
        });
        socket.emit(SOCKET_RPC_EVENTS.ERROR, {
          type: 'machine-transfer',
          error: MACHINE_TRANSFER_MAX_ACTIVE_TRANSFERS_ERROR,
        });
        return;
      }

      if (lifecycleResult.kind === 'max-bytes-exceeded') {
        admittedMachineTransfers.delete(admittedKey);
        socketAdmittedTransferKeys.delete(admittedKey);
        emitMachineTransferAbort({
          io: ctx.io,
          userId,
          deliverToMachineId: targetMachineId,
          sourceMachineId,
          targetMachineId,
          transferId,
          reason: MACHINE_TRANSFER_MAX_BYTES_ERROR,
        });
        socket.emit(SOCKET_RPC_EVENTS.ERROR, {
          type: 'machine-transfer',
          error: MACHINE_TRANSFER_MAX_BYTES_ERROR,
        });
        return;
      }
      admittedMachineTransfers.add(admittedKey);
      socketAdmittedTransferKeys.add(admittedKey);
    } else {
      transferRelayLifecycle.observeTransferFrame({
        identity: logicalIdentity,
        participant: sourceParticipantKey,
        socketId: socket.id,
        onParticipantDisconnect,
      });
    }

    ctx.io
      .to(`machine:${parsed.data.targetMachineId}:${userId}`)
      .emit(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE, {
        sourceMachineId,
        targetMachineId: parsed.data.targetMachineId,
        envelope: parsed.data.envelope,
      });
  });

  socket.on('disconnect', () => {
    for (const key of socketAdmittedTransferKeys) {
      admittedMachineTransfers.delete(key);
    }
    socketAdmittedTransferKeys.clear();
    transferRelayLifecycle.disconnectSocket(socket.id);
  });
}
