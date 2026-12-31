import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readStoredHappierMetaEnvelope, WORKER_UPDATE_META_KIND_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { isHostSentInput } from '@happier-dev/session-core/messages';
import { WorkerUpdateV1Schema, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

/**
 * What a worker brought back, on the input that wakes its Agent. The input's text is written for the Agent only.
 * Anybody can put this kind on a message, so it counts only on input the host sent; on any other the sender's own words stay.
 */
export function readWorkerUpdateInput(message: Parameters<typeof isHostSentInput>[0], ownerAccountId: string | undefined): WorkerUpdateV1 | null {
    const envelope = readStoredHappierMetaEnvelope((message.meta as { happier?: unknown } | null | undefined)?.happier);
    if (envelope?.kind !== WORKER_UPDATE_META_KIND_V1 || !isHostSentInput(message, ownerAccountId)) return null;
    const update = createStoredReadSchema(WorkerUpdateV1Schema).safeParse(envelope.payload);
    return update.success ? update.data : null;
}
