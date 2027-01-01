import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import {
    isActionOutcomeUnknownErrorCodeV1,
    parseActionExecuteFailure,
    type ActionExecuteFailure,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { INTERNAL_TASK_READ_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { DiscussionCreateResultV1Schema, DiscussionPostActionInputV1Schema, DiscussionPostResultV1Schema, DiscussionReadResultV1Schema, type DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { buildReturnedTaskEditionPart, readDiscussionReturnedEditions } from '@happier-dev/protocol/discussions/content';
import type { DiscussionParticipantsListResponseV1 } from '@happier-dev/protocol/discussions/participants';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { addSharePrincipalV1, itemShareRecordUnavailableV1 } from '@happier-dev/protocol/teams/itemSharePressV1';
import { editItemShareV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { readTodoResponsibleAccountIdV1, resolveTodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { createDiscussionClient, type DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';
import { readScopedAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { createArtifactEditionShare, type EditionOpened } from '@/components/sharing/documents/artifactEditionShare';
import { readShareRecipientReadiness } from '@/components/sharing/readShareRecipientReadiness';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { openItemShareRecord } from '@/sync/ops/teams/shareRecordTransport';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { EditionReadersWithoutKeyError, TaskReturnEditionShareError, type RefusedReader } from './taskReturnEditionShareError';

const RETURN_BODY_VERSION = 1;
type DiscussionPostActionInput = ReturnType<typeof DiscussionPostActionInputV1Schema.parse>;

type Edition = Readonly<{ artifactId: string; bodyVersion: typeof RETURN_BODY_VERSION }>;
type ReturnFailure = Readonly<{
    kind: 'refused' | 'unknown';
    failure: ActionExecuteFailure;
    postMayHaveReachedHome: boolean;
    expectedTaskVersion?: number;
}> & (
    | Readonly<{ copied?: never; edition?: never }>
    | Readonly<{ copied: 'saved'; edition: Edition }>
);
type ReturnResult =
    | Readonly<{ kind: 'returned'; message: DiscussionOpenedMessageV1; edition: Edition }>
    | ReturnFailure;

type ReturnInput = Readonly<{
    scope: ServerAccountScope;
    task: TaskResourceAddressV1;
    edition: Omit<Parameters<typeof createArtifactEditionShare>[0], 'copyId' | 'scope'>;
    text: string;
    recipients: readonly PrincipalRefV1[];
    reviewedAudience: string;
    localId: string;
    copyId: string;
    /** A replay of this submission after an uncertain post. */
    retry?: Readonly<{ expectedTaskVersion: number }>;
}>;

export function readReturnedTaskEdition(content: DiscussionOpenedMessageV1['content']): (Edition & { title: string }) | null {
    return readDiscussionReturnedEditions(content)[0] ?? null;
}

type EditionShare = Parameters<typeof createArtifactEditionShare>[0];
export type TaskReturnEdition = Readonly<Pick<EditionShare, 'artifactId' | 'bodyVersion' | 'copyId'> & {
    title: string;
    kind?: string;
    mime?: string;
}>;

/** Whom a copy for this Discussion is given to, by principal key: its owner and everybody it is shared with, but not the person. */
export function recipientsOf(roster: DiscussionParticipantsListResponseV1, accountId: string): Map<string, PrincipalRefV1> {
    const owner: PrincipalRefV1 = { kind: 'account', accountId: roster.ownerAccountId };
    return new Map([owner, ...roster.grants.map(grant => grant.principal)].flatMap(principal =>
        principal.kind === 'account' && principal.accountId === accountId ? [] : [[sharePrincipalKey(principal), principal] as const]));
}

/** The name the reviewed roster shows for one of its people. */
export function readerName(roster: DiscussionParticipantsListResponseV1, principal: PrincipalRefV1): string | null {
    const named = principal.kind === 'account' ? roster.audiencePreview?.namedReaders.find(reader => reader.accountId === principal.accountId)?.name : null;
    return named ?? roster.grants.find(grant => sharePrincipalKey(grant.principal) === sharePrincipalKey(principal))?.display?.name ?? null;
}

/**
 * Refuses, by name, when somebody the copy is for certainly holds no key to it and the review didn't say so. Who the Home
 * says nothing of goes on, and so do a Team's members: their copy opens once their key is there. Asked once before the copies are made: somebody whose
 * key goes or comes in between sees the message with a closed document that says why, and another press asks again.
 */
async function requireReaderKeys(scope: ServerAccountScope, recipients: readonly PrincipalRefV1[], nameOf: (reader: PrincipalRefV1) => string | null) {
    const accountIds = recipients.flatMap(principal => principal.kind === 'account' ? [principal.accountId] : []);
    const answers = accountIds.length === 0 ? null : await readShareRecipientReadiness(scope, accountIds, new AbortController().signal);
    const names = (answers ?? []).flatMap((answer, index) => {
        if (answer.status === 'rejected') throw answer.reason;
        return answer.value?.status === 'unavailable'
            ? [nameOf({ kind: 'account', accountId: accountIds[index]! })] : [];
    });
    if (names.length > 0) throw new EditionReadersWithoutKeyError(names);
}

type EditionCopies = Readonly<{
    editions: readonly TaskReturnEdition[];
    omitted: ReadonlySet<string>;
    /**
     * By principal key, whom the review named as unable to open it now. They get it like everybody else, so it opens for
     * them once they hold a key, and they never stop it. Without it somebody who holds no key does.
     */
    closedTo?: ReadonlySet<string>;
    /** Makes what the copies are taken of, once the reviewed people are known to be the same. */
    prepare?: () => Promise<void>;
    /** Somebody can open a copy now, or perhaps can, whatever comes after. */
    onOpened?: (opened: Exclude<EditionOpened, false>, edition: TaskReturnEdition) => void;
}>;

const isIneligibleReader = (errorCode: string) => errorCode === 'artifact_subject_ineligible' || errorCode === 'artifact_subject_not_found';

/** Gives these people a copy of each version, once each of them can open it or was named as somebody who can't. The next call goes on with the same copies. */
function createEditionCopies(scope: ServerAccountScope) {
    const shares = new Map<string, ReturnType<typeof createArtifactEditionShare>>();
    return async (input: EditionCopies & Readonly<{ recipients: readonly PrincipalRefV1[]; nameOf: (reader: PrincipalRefV1) => string | null }>) => {
        const { nameOf } = input;
        const isClosedTo = (reader: PrincipalRefV1) => input.closedTo?.has(sharePrincipalKey(reader)) === true;
        const able = input.recipients.filter(reader => !isClosedTo(reader));
        if (input.editions.some(edition => !input.omitted.has(edition.copyId))) await requireReaderKeys(scope, able, nameOf);
        await input.prepare?.();
        for (const edition of input.editions) {
            const { artifactId, bodyVersion, copyId, title, kind, mime } = edition;
            if (input.omitted.has(copyId)) continue;
            const share = shares.get(copyId) ?? createArtifactEditionShare({
                artifactId, bodyVersion, copyId, scope, shown: { title, rawHeader: { kind, mime } },
            });
            shares.set(copyId, share);
            const result = await share.share({ recipients: able, signedInLink: false });
            const opened = able.length > 0 && (result.kind === 'shared' || result.opened);
            if (opened) input.onOpened?.(opened, edition);
            const stopUnlessGiven = (given: typeof result) => {
                if (given.kind === 'refused') {
                    throw new TaskReturnEditionShareError(title, given.failure, given.stoppedAt
                        ? { name: nameOf(given.stoppedAt), person: given.stoppedAt.kind === 'account' } : null);
                }
                if (given.kind === 'unknown') throw given.failure;
            };
            stopUnlessGiven(result);
            for (const reader of input.recipients.filter(isClosedTo)) {
                const later = await share.share({ recipients: [reader], signedInLink: false });
                // Whom the Home can't give a copy at all was named already as somebody who can't open it. Any other refusal stops.
                if (later.kind === 'refused' && isIneligibleReader(later.failure.errorCode)) continue;
                stopUnlessGiven(later);
            }
        }
    };
}

/** Prepares the selected copies for the current explicit grantees covered by the review. */
export function createTaskReturnEditionApproval(scope: ServerAccountScope) {
    const copies = createEditionCopies(scope);
    return async (input: EditionCopies & Readonly<{
        shown: DiscussionParticipantsListResponseV1;
        reviewedAudience: string;
        readCurrent: () => Promise<DiscussionClientOutcome<DiscussionParticipantsListResponseV1>>;
    }>) => {
        const refuse = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode, effectAttempted: false });
        const current = await input.readCurrent();
        if (current.kind === 'failed') throw { ...refuse(current.errorCode), failureCause: current.failureCause };
        if (current.kind !== 'succeeded') throw refuse('approval_required');
        const recipients = recipientsOf(input.shown, scope.accountId);
        const currentRecipients = recipientsOf(current.value, scope.accountId);
        if (current.value.audiencePreview?.matchesReviewedAudience !== true
            || [...currentRecipients.keys()].some(key => !recipients.has(key))) {
            throw refuse('discussion_audience_changed');
        }
        await copies({ editions: input.editions, omitted: input.omitted, closedTo: input.closedTo, prepare: input.prepare, onOpened: input.onOpened,
            recipients: [...currentRecipients.values()], nameOf: reader => readerName(current.value, reader) });
        return { narrowedInput: { reviewedAudience: input.reviewedAudience,
            ...(input.omitted.size ? { omittedEditionIds: [...input.omitted] } : {}) } };
    };
}

const refusal = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

const editionContext = (scope: ServerAccountScope, signal?: AbortSignal) =>
    ({ surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId, signal } as const);

type SentEdition =
    | Readonly<{ kind: 'sent'; message: DiscussionOpenedMessageV1 }>
    | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure; postMayHaveReachedHome: boolean }>;
type EditionMessage = Readonly<{ scope: ServerAccountScope; localId: string; copyId: string }>;
const notSent = (failure: ActionExecuteFailure, postMayHaveReachedHome = false): SentEdition => ({ kind: 'failed', failure, postMayHaveReachedHome });

/** The message is there only when it is the person's own and names this copy. */
const acknowledgeEdition = ({ scope, localId, copyId }: EditionMessage, message: DiscussionOpenedMessageV1): SentEdition =>
    message.localId !== localId || message.authorAccountId !== scope.accountId || readReturnedTaskEdition(message.content)?.artifactId !== copyId
        ? notSent(refusal('outcome_unknown'), true) : { kind: 'sent', message };

/** What a send answered with. */
function readSentEdition(sent: Awaited<ReturnType<ReturnType<typeof createFrontDoorActionExecute>>>, edition: EditionMessage,
    readMessage: (result: unknown) => DiscussionOpenedMessageV1 | undefined): SentEdition {
    if (!sent.ok) return notSent(sent, sent.effectAttempted === true && isActionOutcomeUnknownErrorCodeV1(sent.errorCode));
    if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(sent.result).success) return notSent(refusal('approval_required'));
    const message = readMessage(sent.result);
    return message ? acknowledgeEdition(edition, message) : notSent(refusal('outcome_unknown'), true);
}

/** A message that names one copy. An uncertain post is looked for under its local ID before it is sent again. */
async function sendEditionMessage(input: EditionMessage & Readonly<{
    post: DiscussionPostActionInput;
    retry: boolean;
    /** What has to stand before the message can name it; not run for a message that is there already. */
    prepare?: () => Promise<ActionExecuteFailure | undefined>;
}>, signal?: AbortSignal): Promise<SentEdition> {
    const { post, localId } = input;
    const context = editionContext(input.scope, signal);
    const execute = createFrontDoorActionExecute();
    if (input.retry) {
        const read = await execute('discussion.read', {
            ...('discussionId' in post ? { discussionId: post.discussionId } : { anchorTask: post.anchorTask }), localId }, context);
        if (read.ok) {
            const value = DiscussionReadResultV1Schema.safeParse(read.result);
            if (!value.success) return notSent(refusal('outcome_unknown'), true);
            const [saved] = value.data.messages;
            if (saved) return acknowledgeEdition(input, saved);
        } else if (read.errorCode !== 'discussion_not_found') return notSent(read, true);
    }
    const unprepared = await input.prepare?.();
    if (unprepared) return notSent(unprepared);
    const sent = readSentEdition(await execute('discussion.post', post, context), input, result => DiscussionPostResultV1Schema.safeParse(result).data?.message);
    // The first request may have committed after the lookup. The next one finds it.
    return input.retry && sent.kind === 'failed' && sent.failure.errorCode === 'discussion_idempotency_conflict'
        ? { ...sent, postMayHaveReachedHome: true } : sent;
}

type EditionPostResult = Readonly<{ kind: 'posted'; discussionId: string }>
    | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure; /** Some or all of the people can open the copy already. */ shared: EditionOpened;
        /** An earlier press may have delivered the message, whatever stopped this one. */ mayHaveArrived: boolean;
        /** Who holds no key to it, where that is why nothing was made. */ withoutKey?: readonly (string | null)[];
        /** Whom the Home doesn't give it to. */ reader?: RefusedReader | null }>;
type EditionPrepare = Pick<EditionCopies, 'prepare'>;

/**
 * Sends a message that names one copy, after the people it is for have it. The window keeps this instance, so a second
 * press goes on with the same copy and the same message.
 */
function createEditionPost<Review extends EditionPrepare>(edition: Omit<TaskReturnEdition, 'copyId'>, send: (review: Review, copies: Pick<EditionCopies, 'editions' | 'omitted' | 'onOpened'>, ids: Readonly<{
    copyId: string; localId: string; retry: boolean }>) => ReturnType<typeof sendEditionMessage>) {
    const copyId = randomUUID();
    const localId = randomUUID();
    const editions = [{ ...edition, copyId }];
    let shared: EditionOpened = false;
    let uncertain = false;
    return async (review: Review): Promise<EditionPostResult> => {
        try {
            const sent = await send(review, { editions, omitted: new Set(), onOpened: opened => { if (shared !== true) shared = opened; } },
                { copyId, localId, retry: uncertain });
            if (sent.kind === 'sent') return { kind: 'posted', discussionId: sent.message.discussionId };
            uncertain = sent.postMayHaveReachedHome;
            return { kind: 'failed', failure: sent.failure, shared, mayHaveArrived: uncertain };
        } catch (error) {
            if (error instanceof EditionReadersWithoutKeyError) return { kind: 'failed', failure: error.failure, shared, mayHaveArrived: uncertain, withoutKey: error.names };
            const failure = parseActionExecuteFailure(error instanceof TaskReturnEditionShareError ? error.failure : error)
                ?? { ok: false as const, errorCode: 'action_not_admitted', error: 'action_not_admitted' };
            return { kind: 'failed', failure, shared, mayHaveArrived: uncertain, reader: error instanceof TaskReturnEditionShareError ? error.reader : null };
        }
    };
}

/** Posts one version of a document into a Discussion, to the people who can read it there. */
export function createDiscussionEditionPost({ scope, discussionId, edition }: Readonly<{ scope: ServerAccountScope; discussionId: string; edition: Omit<TaskReturnEdition, 'copyId'> }>) {
    const share = createTaskReturnEditionApproval(scope);
    return createEditionPost(edition, (review: Omit<Parameters<typeof share>[0], 'editions' | 'omitted' | 'onOpened'>, copies, { copyId, localId, retry }) =>
        sendEditionMessage({ scope, localId, copyId, retry,
            post: { discussionId, localId, reviewedAudience: review.reviewedAudience,
                content: { v: 1, parts: [buildReturnedTaskEditionPart(copyId, edition.title)] } },
            prepare: async () => {
                await share({ ...review, ...copies });
                return undefined;
            } }));
}

/** Who will read a Discussion with only this person, before it is there. A mode that can't be read refuses, so nothing is promised. */
export async function readPersonAudience(scope: ServerAccountScope, person: Readonly<{ accountId: string; name: string }>, signal: AbortSignal): Promise<DiscussionParticipantsListResponseV1> {
    const mode = await readScopedAccountEncryptionMode(scope, signal);
    const receipt = `new:${person.accountId}`;
    return { discussionId: receipt, ownerAccountId: scope.accountId, access: 'owner', participants: [],
        grants: [{ principal: { kind: 'account', accountId: person.accountId }, accessLevel: 'view', createdAt: 0, createdByAccountId: scope.accountId, display: { name: person.name } }],
        audiencePreview: { reviewedAudience: receipt, homeReadable: mode === 'plain', namedReaders: [person].map(({ accountId, name }) => ({ accountId, name })),
            hasUnnamedReaders: false, includesFutureTeamMembers: false } };
}

/** Sends one version of a document to one person, as the first message of a new Discussion with only them. */
export function createPersonEditionPost({ scope, person, edition }: Readonly<{ scope: ServerAccountScope; person: Readonly<{ accountId: string; name: string }>; edition: Omit<TaskReturnEdition, 'copyId'> }>) {
    const participant = { kind: 'account', accountId: person.accountId } as const;
    const share = createEditionCopies(scope);
    const creationLocalId = randomUUID();
    return createEditionPost(edition, async (review: EditionPrepare, copies, { copyId, localId, retry }) => {
        await share({ ...copies, prepare: review.prepare, recipients: [participant], nameOf: () => person.name });
        // The same creation again gives the Discussion that stands already, and its key to somebody who still waits for it.
        const created = await createFrontDoorActionExecute()('discussion.create', { title: edition.title.normalize('NFC'), creationLocalId, participants: [participant],
            firstMessage: { localId, content: { v: 1, parts: [buildReturnedTaskEditionPart(copyId, edition.title)] } } }, editionContext(scope));
        const sent = readSentEdition(created, { scope, localId, copyId }, result => DiscussionCreateResultV1Schema.safeParse(result).data?.firstMessage);
        // A refusal of this press says nothing about an earlier one whose answer was lost.
        return retry && sent.kind === 'failed' ? { ...sent, postMayHaveReachedHome: true } : sent;
    });
}

function taskReturnAnchor(task: TaskResourceAddressV1) {
    return { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.taskId, task.ownerAccountId) };
}

export function readTaskReturnAudience(scope: ServerAccountScope, task: TaskResourceAddressV1, signal?: AbortSignal, reviewedAudience?: string) {
    return createDiscussionClient({ scope, availability: 'available' }).taskAudience(taskReturnAnchor(task), signal, reviewedAudience);
}

export async function returnTaskEdition(input: ReturnInput, signal?: AbortSignal): Promise<ReturnResult> {
    const { scope, task, edition, copyId, localId } = input;
    const context = editionContext(scope, signal);
    const anchorTask = taskReturnAnchor(task);
    let expectedTaskVersion = input.retry?.expectedTaskVersion;
    const post = {
        anchorTask, localId, reviewedAudience: input.reviewedAudience,
        content: { v: 1, parts: [
            { t: 'text', text: input.text.normalize('NFC') },
            buildReturnedTaskEditionPart(copyId, edition.shown.title ?? undefined),
        ] },
    };
    const copy: Edition = { artifactId: copyId, bodyVersion: RETURN_BODY_VERSION };
    let copied: 'saved' | undefined = input.retry ? 'saved' : undefined;
    let postMayHaveReachedHome = input.retry !== undefined;
    function failed(failure: ActionExecuteFailure): ReturnFailure {
        const kind = postMayHaveReachedHome || isActionOutcomeUnknownErrorCodeV1(failure.errorCode) ? 'unknown' : 'refused';
        const result = { kind, failure, postMayHaveReachedHome, expectedTaskVersion } as const;
        return copied ? { ...result, copied, edition: copy } : result;
    }
    const refused = (code: string) => failed(refusal(code));
    if (!ArtifactCreateIdV1Schema.safeParse(copyId).success || copyId === edition.artifactId) {
        return refused('artifact_invalid_id');
    }

    const execute = createFrontDoorActionExecute();
    const setReadyForReview = async (message: DiscussionOpenedMessageV1): Promise<void> => {
        if (message.producerV1) return;
        const read = await execute(INTERNAL_TASK_READ_ACTION_ID_V1, task, context);
        if (!read.ok) return;
        const current = InternalTaskReadOutputSchema.safeParse(read.result);
        if (!current.success || current.data.status !== 'applied') return;
        const { todo } = current.data;
        const state = resolveTodoStateV1(todo);
        if (todo.attemptBinding || readTodoResponsibleAccountIdV1(todo) !== message.authorAccountId
            || (todo.ask?.at ?? 0) > message.createdAt || state === 'completed' || state === 'canceled'
            || state === 'ready_for_review' || todo.version === undefined) return;
        await execute(INTERNAL_TASK_TRANSITION_ACTION_ID_V1, { ...task, state: 'ready_for_review', expectedVersion: todo.version }, context);
    };
    let shareAccount: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
    try {
        if (!input.retry) {
            const read = await execute(INTERNAL_TASK_READ_ACTION_ID_V1, task, context);
            if (!read.ok) return failed(read);
            const current = InternalTaskReadOutputSchema.parse(read.result);
            if (current.status !== 'applied') return refused('reason' in current ? current.reason : 'task_storage_unavailable');
            if (readTodoResponsibleAccountIdV1(current.todo) !== scope.accountId) return refused('task_not_responsible');
            expectedTaskVersion = current.todo.version;
            if (expectedTaskVersion === undefined) return refused('task_storage_unavailable');

            const readers = await readTaskReturnAudience(scope, task, signal, input.reviewedAudience);
            if (readers.kind === 'failed') {
                return failed({ ok: false, errorCode: readers.errorCode, error: readers.errorCode, effectAttempted: false,
                    requestId: readers.requestId, failureCause: readers.failureCause });
            }
            const matches = readers.kind === 'succeeded' ? readers.value.audiencePreview?.matchesReviewedAudience : undefined;
            if (matches === false) return refused('discussion_audience_changed');
            if (matches !== true) return refused('discussion_publication_context_unavailable');

        }

        const request = DiscussionPostActionInputV1Schema.safeParse({
            ...post, returnedEdition: { artifactId: copyId, recipients: input.recipients, expectedTaskVersion },
        });
        if (!request.success) return refused('discussion_invalid_content');
        if (!input.retry) {
            const saved = await createArtifactEditionShare({ ...edition, copyId, scope })
                .share({ recipients: [], signedInLink: false }, signal);
            copied = saved.kind === 'shared' || saved.copied ? 'saved' : undefined;
            if (saved.kind !== 'shared') return failed(saved.failure);
        }

        // Open the owner's record before sending. Only an acknowledged post can add readers to it.
        let record: Awaited<ReturnType<typeof openItemShareRecord>> | undefined;
        if (input.recipients.length > 0) {
            try {
                shareAccount = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                record = await openItemShareRecord(shareAccount, 'artifact', signal);
                if (record.mode === 'needs_key') return failed(itemShareRecordUnavailableV1());
                if (record.mode === 'e2ee') await record.store.read();
            } catch {
                return failed(itemShareRecordUnavailableV1());
            }
        }

        const sent = await sendEditionMessage({ scope, post: request.data, localId, copyId, retry: input.retry !== undefined }, signal);
        if (sent.kind === 'failed') {
            postMayHaveReachedHome = sent.postMayHaveReachedHome;
            return failed(sent.failure);
        }

        if (record?.mode === 'e2ee') {
            try {
                await record.store.edit(document => editItemShareV1(document, copyId, entry =>
                    input.recipients.reduce((current, principal) => addSharePrincipalV1(principal)(current), entry)));
            } catch {
                // Retry the same post if its readers could not be recorded.
                postMayHaveReachedHome = true;
                return failed(itemShareRecordUnavailableV1());
            }
        }
        // The published return is already durable. A refused or interrupted transition does not undo it.
        await Promise.all([
            record?.mode === 'e2ee' ? shareAccount?.fetchArtifact(copyId, { fresh: true, ownerOnly: true, signal }).catch(() => undefined) : undefined,
            setReadyForReview(sent.message).catch(() => undefined),
        ]);
        return { kind: 'returned', message: sent.message, edition: copy };
    } catch (error) {
        const cause = parseActionExecuteFailure(error);
        return cause ? failed(cause) : refused(signal?.aborted ? 'canceled' : 'action_not_admitted');
    } finally {
        shareAccount?.dispose();
    }
}
