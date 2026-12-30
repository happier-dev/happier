import { PluginError } from '@happier-dev/plugin-sdk';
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
            const result = await releaseInternalTaskForSession(input.entryRef, input.claimSessionId, input.release, context);
            if (result.kind !== 'applied') {
                throw new PluginError({ code: result.kind === 'refused' ? result.reason : result.failure?.code ?? 'action_failed' });
            }
            const version = result.observation.snapshot.version;
            if (version === undefined) throw new PluginError({ code: 'action_failed' });
            return { v: 1, status: 'linked', taskClaim: { attempt: input.release.attempt, version } };
        }
        if ('take' in input) {
            const result = await takeInternalTaskForSession(input.entryRef, input.claimSessionId, input.take, context.requestId, context);
            if (result.status === 'failed') {
                throw new PluginError({ code: result.takeRefusal ?? result.failure?.codes[0] ?? 'action_failed' });
            }
            return { v: 1, ...result };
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
