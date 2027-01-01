import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { MachineMetadataFieldPortV1, MachineMetadataFieldReadV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { Machine, MachineMetadata } from '../types';
import type { MachinePublicationOutcome } from '../apiMachine';
import { backoff } from '@/utils/time';
import type { MachineUpdateMetadataRequest } from '@happier-dev/protocol/machines/metadataUpdate';
import type { MachineContentCodec } from './machineStoredContent';
import { emitSocketWithAck } from '@/session/transport/shared/socketAck';
import { MachineUpdateMetadataResponseSchema } from '@happier-dev/protocol/machines/metadataUpdate';
import { parseMachinePublishedMetadataV1, StoredMachinePublishedMetadataV1Schema, projectMachinePublishedMetadataFromRowV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { MachineFinitePolicyFieldV1 } from '@happier-dev/protocol/machines/machineFinitePolicyV1';
import { MachineServiceWatchesFieldV1 } from '@happier-dev/protocol/machines/machineServiceWatchesV1';

const machineMetadataUpdateAnswer = answerReader(MachineUpdateMetadataResponseSchema);

export type MachineMetadataChange = Readonly<{
  serviceWatchesChanged: boolean;
  finitePolicyChanged: boolean;
  contentKeyBasisChanged?: boolean;
}>;

/** Ingress has already admitted both values. Publish the changed field fact
 * once here, retaining unchanged watch identity across unrelated envelopes. */
export function projectMachineMetadataChange(previous: Machine['metadata'], next: Machine['metadata']): Readonly<{
  metadata: Machine['metadata']; change: MachineMetadataChange;
}> {
  const serviceWatchesChanged = previous === null || next === null ? previous !== next
    : !MachineServiceWatchesFieldV1.equal(previous.serviceWatchesV1 ?? MachineServiceWatchesFieldV1.defaultValue(),
      next.serviceWatchesV1 ?? MachineServiceWatchesFieldV1.defaultValue());
  const finitePolicyChanged = previous === null || next === null ? previous !== next
    : !MachineFinitePolicyFieldV1.equal(previous.finitePolicyV1 ?? MachineFinitePolicyFieldV1.defaultValue(),
      next.finitePolicyV1 ?? MachineFinitePolicyFieldV1.defaultValue());
  return { metadata: !serviceWatchesChanged && previous?.serviceWatchesV1 !== undefined && next?.serviceWatchesV1 !== undefined
    ? { ...next, serviceWatchesV1: previous.serviceWatchesV1 } : next,
    change: { serviceWatchesChanged, finitePolicyChanged } satisfies MachineMetadataChange };
}

export type MachineMetadataPublicationContext = Readonly<{
  getMachine: () => Machine;
  socket: Parameters<typeof emitSocketWithAck<unknown, 'machine-update-metadata', MachineUpdateMetadataRequest>>[0]['socket'];
  codec: MachineContentCodec;
  expectedDataEncryptionKey: string | null;
  isContentCurrent: () => boolean;
  retireAndRefreshContent: () => Promise<void>;
  notifyMetadataChanged: (change: MachineMetadataChange) => void;
}>;
type OpenedMachineMetadataSnapshot =
  | Exclude<MachineMetadataFieldReadV1, { status: 'ready' }>
  | Readonly<{ status: 'ready'; metadata: MachineMetadata; metadataVersion: number }>;

export function readOpenedMachineMetadataSnapshot(machine: Machine, contentReady: boolean): OpenedMachineMetadataSnapshot {
  if (!contentReady) return { status: 'locked' };
  if (machine.metadata === null) return { status: 'unavailable' };
  if (!Number.isSafeInteger(machine.metadataVersion) || machine.metadataVersion < 0) return { status: 'invalid' };
  // Machine.metadata is the admitted ingress value, not an unopened envelope.
  return { status: 'ready', metadata: machine.metadata, metadataVersion: machine.metadataVersion };
}

/** Only an admitted snapshot at the written revision can carry encrypted metadata fields. */
export function prepareMachineMetadataPublication(
  codec: MachineContentCodec,
  input: Parameters<MachineMetadataFieldPortV1['compareAndSwap']>[0],
  incumbent: Pick<Machine, 'metadata' | 'metadataVersion'>,
) {
  return parseMachinePublishedMetadataV1(input.metadata,
    codec.mode === 'e2ee' && incumbent.metadataVersion === input.expectedMetadataVersion
      ? incumbent.metadata ?? undefined : undefined);
}

/** Only an admitted snapshot at the written revision can carry encrypted metadata fields. */
export function encodeMachineMetadataPublication(
  codec: MachineContentCodec,
  input: Parameters<MachineMetadataFieldPortV1['compareAndSwap']>[0],
  incumbent: Pick<Machine, 'metadata' | 'metadataVersion'>,
): string {
  return codec.encodeStored(prepareMachineMetadataPublication(codec, input, incumbent));
}

/** Keep uncertain writes on their original CAS basis. Only a newer foreign
 * conflict rebases the reducer; equal committed content settles our demand. */
export async function publishMachineMetadataUpdate(context: Readonly<{
  getMachine(): Machine;
  shouldSuppress(): boolean;
  prepareWrite(): Promise<void>;
  publishAttempt: MachineMetadataFieldPortV1['compareAndSwap'];
  /** A best-effort publication settles as soon as the Machine socket is known to be down. */
  isDisconnected?: () => boolean;
}>, handler: (metadata: MachineMetadata | null) => MachineMetadata): Promise<MachinePublicationOutcome> {
  let attempt: Parameters<MachineMetadataFieldPortV1['compareAndSwap']>[0] | undefined;
  return backoff(async () => {
    if (context.shouldSuppress()) return 'suppressed';
    if (context.isDisconnected?.()) return 'not_connected';
    await context.prepareWrite();
    if (!attempt) {
      const machine = context.getMachine();
      const expectedMetadataVersion = machine.metadataVersion;
      const current = machine.metadata === null ? null : StoredMachinePublishedMetadataV1Schema.parse(machine.metadata);
      const updated = handler(current);
      if (machine.metadata !== null && sameStrictJsonValue(updated, machine.metadata, { omitUndefinedObjectMembers: true })) return 'unchanged';
      attempt = { metadata: updated, expectedMetadataVersion };
    }
    const answer = await context.publishAttempt(attempt);
    if (answer.status === 'applied') return 'published';
    if (answer.status === 'conflict') {
      if (answer.metadataVersion > attempt.expectedMetadataVersion) {
        if (sameStrictJsonValue(answer.metadata, attempt.metadata, { omitUndefinedObjectMembers: true })) return 'published';
        attempt = undefined;
      }
      throw new Error('Metadata version mismatch');
    }
    throw new Error('Unexpected machine metadata update acknowledgement');
  });
}

/** One incumbent codec/key-bound socket write. Retry policy belongs to its caller. */
export async function publishMachineMetadataOnce(context: MachineMetadataPublicationContext,
  input: Parameters<MachineMetadataFieldPortV1['compareAndSwap']>[0]): Promise<Awaited<ReturnType<MachineMetadataFieldPortV1['compareAndSwap']>>> {
  let machine = context.getMachine();
  const { codec } = context;
  if (!context.isContentCurrent()) return { status: 'locked' };
  if (machine.metadataVersion !== input.expectedMetadataVersion) {
    const snapshot = readOpenedMachineMetadataSnapshot(machine, true);
    return snapshot.status === 'ready' ? { ...snapshot, status: 'conflict' } : snapshot;
  }
  const published = prepareMachineMetadataPublication(codec, input, machine);
  const answer = machineMetadataUpdateAnswer.parse(await emitSocketWithAck({
    socket: context.socket, event: 'machine-update-metadata', timeoutMs: null, payload: {
      machineId: machine.id, metadata: codec.encodeStored(published), expectedVersion: input.expectedMetadataVersion,
      expectedDataEncryptionKey: context.expectedDataEncryptionKey,
    },
  }));
  if (!context.isContentCurrent() && !('result' in answer && answer.result === 'key-mismatch')) {
    throw Object.assign(new Error('Machine content key changed during publication'), { retryable: false });
  }
  if (!('result' in answer)) throw Object.assign(new Error('Machine content publication requires a client update'), { code: answer.error, retryable: false });
  if (answer.result === 'key-mismatch') {
    await context.retireAndRefreshContent();
    throw new Error('Machine content key mismatch');
  }
  if (answer.result === 'error') {
    throw Object.assign(new Error(`Machine metadata update failed: ${answer.message ?? 'Server rejected the publication'}`),
      { retryable: false });
  }
  // A same-key refresh can replace the cache while retaining this admitted codec.
  machine = context.getMachine();
  if (answer.version > machine.metadataVersion || answer.result === 'success' && answer.version === machine.metadataVersion) {
    const storedMetadata = answer.metadata === undefined
      ? StoredMachinePublishedMetadataV1Schema.parse(JSON.parse(JSON.stringify(published)))
      : StoredMachinePublishedMetadataV1Schema.parse(codec.decodeStored(answer.metadata));
    const publication = projectMachineMetadataChange(machine.metadata,
      projectMachinePublishedMetadataFromRowV1(storedMetadata, machine.metadata?.devcontainerChild));
    machine.metadata = publication.metadata;
    machine.metadataVersion = answer.version;
    if (machine.keyBasis) machine.keyBasis = { ...machine.keyBasis, metadataVersion: answer.version };
    context.notifyMetadataChanged(publication.change);
  }
  const snapshot = readOpenedMachineMetadataSnapshot(machine, true);
  return snapshot.status === 'ready' ? { ...snapshot, status: answer.result === 'success' ? 'applied' : 'conflict' } : snapshot;
}
