import type { UserTextMessage } from '@happier-dev/session-core/messages';

import type { PendingMessage } from '@/sync/domains/state/storageTypes';

type PendingMessageUserTextSource = Pick<PendingMessage, 'id' | 'localId' | 'createdAt' | 'text' | 'displayText' | 'rawRecord' | 'accountActor' | 'admittedReactionWake' | 'pendingSentWithLimitedAccess'>;

export function readPendingMessageMeta(message: Pick<PendingMessage, 'rawRecord'>): UserTextMessage['meta'] {
    const record: unknown = message.rawRecord;
    if (typeof record !== 'object' || record === null) return undefined;
    return (record as { meta?: UserTextMessage['meta'] }).meta;
}

/**
 * A queued prompt as the user-text message it becomes, so the one display resolution
 * (`prepareUserTextMessageBody`) sizes and paints it exactly as its committed twin.
 */
export function pendingMessageAsUserText(message: PendingMessageUserTextSource): UserTextMessage & Pick<PendingMessage, 'pendingSentWithLimitedAccess'> {
    const meta = readPendingMessageMeta(message);
    return {
        kind: 'user-text',
        id: message.id,
        localId: message.localId,
        createdAt: message.createdAt,
        text: message.text,
        ...(message.displayText === undefined ? {} : { displayText: message.displayText }),
        ...(meta === undefined ? {} : { meta }),
        ...(message.admittedReactionWake ? { admittedReactionWake: message.admittedReactionWake } : {}),
        ...(message.pendingSentWithLimitedAccess ? { pendingSentWithLimitedAccess: true } : {}),
        ...(message.accountActor === undefined ? {} : { accountActor: message.accountActor }),
    };
}
