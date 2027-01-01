import { PluginError } from '@happier-dev/plugin-sdk';
import { buildClaimedTriageTaskAttachment } from '../composer/claimedTaskAttachment.js';
import { observeTriageOutsideTaskSource, takeTriageOutsideTaskForSession } from './outsideTaskTake.js';
import { releaseInternalTaskForSession, takeInternalTaskForSession } from '../internalTasks/takeForSession.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { SessionIdSchema } from '@happier-dev/plugin-sdk/sessions';


import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { createTriageSourceSessionRelations } from '../sessions/sourceSessionRelations.js';
import type {
    TriageLinkEntryToSessionActionResultV1,
    TriageLinkEntryToSessionInputV1,
    TriageReadSourceSessionLinksInputV1,
    TriageReadSourceSessionLinksActionResultV1,
} from './sessionLinksProtocol.js';

/**
 * The registered source-neutral relationship transport.
 *
 * Source-declared roles own their relationships; `linkEntryToSession` owns external links'
 * derived address, its idempotency, the conditional tombstone rewrite, the
 * minted publication id and the conflict verdict; this module transports the
 * caller's intent to the selected owner and projects its answer back, discarding the storage
 * tag on the way out.
 */

export function createTriageLinkEntryToSessionActionHandler(): TriageDataActionHandler<
    TriageLinkEntryToSessionInputV1,
    TriageLinkEntryToSessionActionResultV1
> {
    return async (input, context: TriageDataActionContext) => {
        if ('release' in input) {
            const result = await releaseInternalTaskForSession(input.release.task ?? input.entryRef, input.claimSessionId, input.release, context);
            if (result.kind === 'failed') throw new PluginError({ code: result.code });
            return { v: 1, status: 'linked', taskClaim: { attempt: input.release.attempt, version: result.version } };
        }
        if ('take' in input) {
            if ('kind' in input.take) {
                const source = await observeTriageOutsideTaskSource(input, context);
                if (source.kind === 'unavailable') throw new PluginError({ code: source.failure?.codes[0] ?? 'sourceUnavailable', retryable: source.retryable });
                const collections = bindCorpusCollections(requireTriageAccountStorage(context));
                const link = await createTriageSourceSessionRelations(context, collections).write({
                    entryRef: input.entryRef, sourceInstanceId: input.sourceInstanceId, display: input.display,
                    sessionId: input.claimSessionId, linked: true,
                });
                if (link.status === 'failed') throw link.failure;
                if (link.status !== 'linked') throw new PluginError({ code: 'action_failed' });
                const result = await takeTriageOutsideTaskForSession({
                    sessionId: input.claimSessionId, entryRef: input.entryRef, title: input.take.title, takeKey: context.requestId,
                    archivedTake: input.take.archivedTake,
                }, context);
                if (result.status !== 'taken') {
                    const code = result.status === 'uncertain' ? 'action_outcome_unknown'
                        : 'reason' in result ? result.reason : result.status;
                    const message = result.status === 'refused' ? result.message : undefined;
                    throw new PluginError({ code, ...(message === undefined ? {} : { message }) });
                }
                const firstMessageAttachment = buildClaimedTriageTaskAttachment(result.receipt.task, input.take.title);
                return { v: 1, status: 'linked',
                    ...(result.claimOwnedByCall === true ? { taskClaim: result.receipt } : {}),
                    ...(firstMessageAttachment === null ? {} : { firstMessageAttachment }) };
            }
            const result = await takeInternalTaskForSession(input.entryRef, input.claimSessionId, input.take, context.requestId, context,
                context.admittedTaskStart === undefined ? undefined : { kind: 'existing', admission: context.admittedTaskStart });
            if (result.status === 'failed') {
                throw new PluginError({ code: result.takeRefusal ?? result.failure?.codes[0] ?? 'action_failed' });
            }
            return { v: 1, status: 'linked',
                ...(result.claimOwnedByCall === true ? { taskClaim: result.taskClaim } : {}) };
        }
        const collections = bindCorpusCollections(requireTriageAccountStorage(context));
        const result = await createTriageSourceSessionRelations(context, collections).write({ ...input,
            sessionId: SessionIdSchema.parse(input.sessionId), linked: true });
        if (result.status === 'failed') throw result.failure;
        return { v: 1, status: result.status === 'linked' ? 'linked' : 'failed' };
    };
}

export function createTriageReadSourceSessionLinksActionHandler(): TriageDataActionHandler<
    TriageReadSourceSessionLinksInputV1, TriageReadSourceSessionLinksActionResultV1
> {
    return async (input, context) => {
        const relations = createTriageSourceSessionRelations(context, bindCorpusCollections(requireTriageAccountStorage(context)));
        if ('entries' in input) return { kind: 'entries', entries: await relations.readEntries(input.entries) };
        return await relations.read(input);
    };
}
