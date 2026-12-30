import type { TaskPersonTopProps } from '@happier-dev/plugin-ui';

import { projectTriageTaskStartResumeV1, readTriageEntryCreationFailureCodeV1,
    type TriageStartEntrySessionInputV1 } from '../../actions/entrySessionProtocol.js';
import { submitTriageEntrySessionStart } from '../header/startEntrySessionCommand.js';

type Attachment = NonNullable<TriageStartEntrySessionInputV1['delivery']>['attachments'][number];
type TakeAndDeliver = NonNullable<TaskPersonTopProps['takeAndDeliver']>;

/** The App retains this callback for the admitted press, including after the page closes. */
export function createTriageTaskPersonTake(attachment: Attachment, text: string): TakeAndDeliver {
    const { entryRef, sourceInstanceId, display } = attachment;
    let releasedTake: { idempotencyKey: string; resume: NonNullable<TriageStartEntrySessionInputV1['resume']> } | undefined;
    return async ({ session, expectedVersion, idempotencyKey, executeAction }) => {
        const result = await submitTriageEntrySessionStart({ executeAction }, {
            v: 1, workspaceMode: 'reference_only', entryRef, sourceInstanceId, display,
            destination: { kind: 'existing', ...session }, take: { expectedVersion }, finalOpen: 'suppressed',
            delivery: { kind: 'send', text, attachments: [attachment], idempotencyKey, returnResult: true },
            ...(releasedTake?.idempotencyKey === idempotencyKey ? { resume: releasedTake.resume } : {}),
        });
        if ('kind' in result) return { kind: 'notTaken', reason: result.kind };
        switch (result.type) {
            case 'linkPending':
                return { kind: 'notTaken', reason: result.takeRefusal ?? result.failure?.codes[0] ?? result.type };
            case 'rejected':
                return { kind: 'notTaken', reason: result.reason };
            case 'workspacePreparationFailed':
                return { kind: 'notTaken', reason: result.failure?.codes[0] ?? result.reason };
            case 'creationFailed':
                return { kind: 'notTaken', reason: readTriageEntryCreationFailureCodeV1(result) ?? result.type };
            case 'creationPending':
                return { kind: 'notTaken', reason: result.outcome };
            case 'linked':
            case 'opened':
            case 'openPending': {
                // A definite refusal can release the claim. Retry with the writer's new version
                // and the same key. A lost answer still replays the original request.
                if (result.type === 'openPending' && result.takeExpectedVersion !== undefined) {
                    releasedTake = { idempotencyKey, resume: { phase: result.type, sessionId: result.sessionId,
                        disposition: result.disposition, ...projectTriageTaskStartResumeV1(result) } };
                }
                const { delivery, deliveryResult, deliveryFailure } = result;
                if (delivery === 'accepted' || delivery === 'alreadyAccepted' || delivery === 'replied') return { kind: 'taken' };
                const refusal = deliveryResult && 'code' in deliveryResult ? deliveryResult.code : undefined;
                return { kind: 'notDelivered', reason: deliveryFailure?.failureCause?.errorCode
                    ?? deliveryFailure?.diagnostic.codes[0] ?? (typeof refusal === 'string' ? refusal : delivery) };
            }
        }
    };
}
