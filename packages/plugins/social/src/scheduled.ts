import { randomUUID } from 'node:crypto';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, socialActionId } from './actionIds.js';
import { draftInput } from './postDraft.js';
import { hashContent } from './postHash.js';
import {
    closed, collection, historyError, isReconciledFailure, isSocialQueuePost, jsonValue, postRefs, publicationTimeFields, readScheduledPostHistoryPage, recordedPosts, recordedPublicationTime,
    recordPublication, retainedScheduledPublication, savedPost, scheduledPosts, scheduledProject, scheduledPublicationClaim,
    selectedScheduledDraft, selectedScheduledOutcome, providerOperand, text, timestamp, validatedCalendarDayFilter, withScheduledDraft, withScheduledOutcome, type ScheduledCalendarRange,
} from './postRecords.js';
import type { ProviderOperand } from './posting.js';
import { socialCalendarDate } from './postDates.js';
import { provider, publish as publishImmediate, publishCompose, selectedAccount } from './posting.js';
import { composeAccount, exactComposeAccount } from './composePublication.js';
import { hashParts, localParts, requireMediaDigest, snapshotParts } from './media.js';
import { publishThread, resumeRetainedPublication, validateParts, type PublishOutcome } from './providers.js';
import { asObject, refusal, type Adapter, type Part, type Post } from './providers/contract.js';
import type { SavedPost, SavedPostValue, StoredPart } from './postRecords.js';
import {
    activeScheduledPost, cloudStore, disableSchedule, isQueuedScheduleTarget, oneShotSchedule, postStore,
    prepareCloudMediaHandoffs, readSchedule, scheduleRows, scheduledTargetsSchema, type ScheduledMediaHandoff,
} from './scheduleState.js';
export { cancelScheduled } from './scheduleState.js';
import { nativeProvider } from './providerRegistry.js';

import { selectedRowAccount, selectedTeamId } from './accountSelection.js';
import { publishInput, scheduledTeamOperand, updateInput, type ComposeScheduleInput, type SingleScheduleInput, type TargetFailure } from './scheduleInputs.js';
export { publishInput, scheduleInput, updateInput } from './scheduleInputs.js';
import { currentPublication, participatesInScheduleMove, readPublicationPress, runCloudPublication, savePreparedSchedule, updateScheduleDraft, withSecondaryFailure } from './scheduleAuthoring.js';
export { canEditFailedScheduledPost, publishScheduled, PUBLISH_SCHEDULED, scheduledWorkflow } from './scheduleAuthoring.js';

const singleFireInput = defineProtocolObject({ scheduledPostId: text, ...providerOperand }, closed);
const composeFireInput = defineProtocolObject({ targets: scheduledTargetsSchema }, closed);
export const fireInput = defineProtocolUnion([singleFireInput, composeFireInput]);

export const nextSlotInput = defineProtocolObject({
    targets: defineProtocolArray(composeAccount, { minItems: 1 }), timeZone: text,
    preferredTimes: defineProtocolArray(text, { minItems: 1 }), excludeScheduledPostId: text.optional(),
    /** The start of the day the person chose; absent, the search starts now. */
    notBefore: timestamp.optional(),
}, closed);
export const reconcileInput = defineProtocolObject({
    scheduledPostId: text, ...providerOperand, ...scheduledTeamOperand,
    resolution: defineProtocolUnion([
        defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown') }, closed),
        defineProtocolObject({ status: defineProtocolLiteral('published'), posts: postRefs }, closed),
        defineProtocolObject({ status: defineProtocolLiteral('failed') }, closed),
    ]),
}, closed);

function assertScheduleRequest(request: Pick<SingleScheduleInput, 'scheduledAt' | 'project'>,
    context: PluginInvocationContext) {
    const { scheduledAt, project } = request;
    const { invokedAtMs } = context;
    if (scheduledAt <= invokedAtMs) throw refusal('invalid_input');
    assertScheduledProject(project, context);
}

async function prepareScheduleTarget(request: Pick<SingleScheduleInput, 'project' | 'siteId' | 'scheduledAt' | 'cloudCredential'
    | 'campaign' | 'keywordListIds' | 'publicToken' | 'attributionSiteId' | 'contentHash' | 'parts'>,
    account: QualifiedConnectedAccountRef, teamId: string | null, context: PluginInvocationContext) {
    const { project, siteId, scheduledAt, cloudCredential: selectedCredential, campaign, keywordListIds, publicToken, attributionSiteId } = request;
    if (siteId !== undefined && selectedCredential === undefined) throw refusal('cloud_credential_missing');
    if (siteId !== undefined && (account.service.pluginId !== SOCIAL_PLUGIN_ID || !nativeProvider(account.service.localId)?.cloudEligible)) {
        throw refusal('unsupported_by_provider');
    }
    const draft = request.parts;
    requireMediaDigest(draft, request.contentHash);
    const adapter = await provider(context, account);
    const prepared = await localParts(draft, context, false, project);
    validateParts(adapter, prepared);
    const hashed = await hashParts(draft, prepared);
    const contentHash = hashContent(hashed);
    if (request.contentHash !== undefined && request.contentHash !== contentHash) throw refusal('content_hash_mismatch');
    const frozen = await snapshotParts(hashed, prepared, project, context);
    if (siteId !== undefined && frozen.some(part => part.media?.some(media => !media.artifactId || !media.artifactRevision))) {
        throw refusal('artifact_source_unavailable');
    }
    const scheduledPostId = randomUUID();
    const mediaHandoffs = siteId === undefined ? [] : await prepareCloudMediaHandoffs(
        frozen, { scheduledPostId, scheduledAt, teamId: teamId ?? null, providerId: account.service.localId }, context,
    );
    const value: SavedPostValue = {
        id: scheduledPostId, account, parts: frozen, contentHash, scheduledAt, automationId: null, outcome: null,
        ...(siteId === undefined ? {} : { siteId }), ...(teamId === null ? {} : { teamId }),
        ...(selectedCredential === undefined ? {} : { cloudCredential: selectedCredential }),
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(publicToken === undefined ? {} : { publicToken }),
        ...(attributionSiteId === undefined ? {} : { attributionSiteId }),
    };
    return { value, mediaHandoffs };
}

function scheduleTargetFailure(error: unknown): TargetFailure {
    if (isPluginError(error)) {
        if (isActionOutcomeUnknownErrorCodeV1(error.code)) return { status: 'outcome_unknown' };
        return { status: 'failed', cause: {
            code: error.code,
            ...(error.details === undefined ? {} : { details: error.details }),
        } };
    }
    return { status: 'failed', cause: { code: 'action_failed' } };
}

export type PreparedComputerSchedule = {
    rows: Pick<SavedPost, 'rowId' | 'revision'>[];
    mediaHandoffs: ScheduledMediaHandoff[];
};

export async function schedule(request: SingleScheduleInput | ComposeScheduleInput, context: PluginInvocationContext): Promise<PreparedComputerSchedule> {
    assertScheduleRequest(request, context);
    if (!('targets' in request)) {
        const teamId = selectedTeamId(request);
        const account = await selectedAccount(context, request);
        const prepared = await prepareScheduleTarget(request, account, teamId, context);
        const { rowId, revision } = await savePreparedSchedule(prepared, teamId, context);
        return { rows: [{ rowId, revision }], mediaHandoffs: prepared.mediaHandoffs };
    }
    const { targets: requested, teamId: team, ...shared } = request;
    const teamId = team ?? null;
    const accounts = requested.map(exactComposeAccount);
    if (accounts.some((account, index) => accounts.slice(0, index).some(previous => sameQualifiedConnectedAccountRef(previous, account)))) {
        throw refusal('invalid_input');
    }
    context.signal.throwIfAborted();
    const preparations = await Promise.allSettled(requested.map((target, index) =>
        prepareScheduleTarget({ ...shared, ...target }, accounts[index]!, teamId, context)));
    const preparedRows = preparations.map(result => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
    });
    const writes = await Promise.allSettled(preparedRows.map(target => savePreparedSchedule(target, teamId, context)));
    const saved = writes.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    const refused = writes.filter(result => result.status === 'rejected');
    if (refused.length) {
        const uncertain = refused.find(({ reason }) => !isPluginError(reason) || isActionOutcomeUnknownErrorCodeV1(reason.code));
        const error = (uncertain ?? refused[0]!).reason;
        if (context.signal.aborted || uncertain) throw error;
        const cleaned = await Promise.allSettled(saved.map(row => postStore(context, row.value).delete(row.rowId, row.revision)));
        const failed = cleaned.find(row => row.status === 'rejected');
        throw failed ? withSecondaryFailure(error, 'social_draft_cleanup_failed', historyError(failed.reason)) : error;
    }
    return {
        rows: saved.map(({ rowId, revision }) => ({ rowId, revision })),
        mediaHandoffs: preparedRows.flatMap(row => row.mediaHandoffs),
    };
}

export function assertScheduledProject(
    project: ReturnType<typeof scheduledProject.parse>, context: PluginInvocationContext,
) {
    if (context.chosenMachine?.machineId !== project.machineId) throw refusal('scheduled_project_mismatch');
}

// Account storage arbitrates dispatch across Machines. This only prevents a local recovery from replacing an active receipt.
const activeSends = new Set<string>();

type SavedPostRevision = SavedPost['revision'];

/** The collection owner supplies these operations for the admitted requester and Account. */
export type ScheduledPostStore = {
    read(id: string, signal: AbortSignal): Promise<SavedPost | null>;
    put(value: SavedPostValue, expectedRevision: SavedPostRevision, signal: AbortSignal): Promise<{ revision: SavedPostRevision }>;
};

export type ScheduledOccurrence = { scheduledPostId: string; automationId: string; siteId: string; scheduledFor: number; occurrenceKey: string; teamId: string | null; triggerRevision?: number; recoveryOnly?: true; manual?: true; readSettledOutcome?: true };

export type ScheduledPublishExecution = {
    store: ScheduledPostStore;
    signal: AbortSignal;
    invokedAtMs: number;
    prepareParts(parts: readonly StoredPart[], signal: AbortSignal, occurrence?: ScheduledOccurrence): Promise<readonly Part[]>;
    acquireProvider(account: QualifiedConnectedAccountRef, signal: AbortSignal, row: SavedPostValue): Promise<Adapter>;
    disableAutomation?(automationId: string): Promise<unknown>;
};

function localExecution(context: PluginInvocationContext, row: SavedPostValue): ScheduledPublishExecution {
    const store = postStore(context, row);
    return {
        store: {
            read: id => savedPost(id, context).catch(error => {
                if (isPluginError(error) && error.code === 'scheduled_post_not_found') return null;
                throw error;
            }),
            put: (value, expectedRevision) => store.put(value, expectedRevision),
        },
        signal: context.signal, invokedAtMs: context.invokedAtMs,
        prepareParts: (parts) => localParts(parts, context, true),
        acquireProvider: account => provider(context, account),
        disableAutomation: automationId => disableAutomation(automationId, context),
    };
}

async function sendSaved(
    saved: SavedPost, execution: ScheduledPublishExecution,
    previous: readonly Post[] = [], expectedHash?: string,
    manual = false, occurrence?: ScheduledOccurrence,
    approvedDraft?: NonNullable<ReturnType<typeof selectedScheduledDraft>>,
    draftRevision?: number,
) {
    const row = saved.value;
    const publication = approvedDraft ? withScheduledDraft(row, approvedDraft) : row;
    const { signal, invokedAtMs, store } = execution;
    const initialOutcome = selectedScheduledOutcome(row, draftRevision);
    const resume = retainedScheduledPublication(initialOutcome);
    let stored = row;
    let revision = saved.revision;
    const writeOutcome = async (outcome: JsonValue) => {
        const next = withScheduledOutcome(stored, outcome, draftRevision);
        const result = await store.put(next, revision, signal);
        stored = next;
        revision = result.revision;
        return result;
    };
    const writeProgress = (outcome: Readonly<Record<string, JsonValue>>) =>
        writeOutcome({ ...outcome, ...publicationTimeFields(outcome, initialOutcome, invokedAtMs) });
    const progress: Record<string, JsonValue> = {
        ...(previous.length ? { posts: previous, failedIndex: previous.length } : {}),
        ...(resume ? { container: resume } : {}),
    };
    await writeProgress({ ...scheduledPublicationClaim, ...progress }).catch(error => {
        if (isPluginError(error) && error.code === 'plugin_collection_conflict') throw refusal('already_settled');
        throw error;
    });
    activeSends.add(row.id);
    try {
        if (resume) {
            const adapter = await execution.acquireProvider(row.account, signal, publication).catch(async error => {
                if (!isPluginError(error) || error.code !== 'reconnect_required' || signal.aborted) throw error;
                const { publishedAt: _publishedAt, ...prior } = asObject(initialOutcome) as Record<string, JsonValue>;
                try {
                    await writeProgress({ ...prior, status: 'outcome_unknown', code: error.code, ...progress });
                } catch (writeError) {
                    throw withSecondaryFailure(error, 'social_history_write_failed', historyError(writeError));
                }
                throw error;
            });
            let retained = resume;
            const lookup = await resumeRetainedPublication(adapter, resume, signal, async container => {
                await writeProgress({
                    ...scheduledPublicationClaim, ...progress, container,
                });
                retained = container;
            });
            if (lookup.status === 'not_published') throw refusal('verified_unsent');
            const posts = [...previous];
            let recovered: PublishOutcome;
            if (lookup.status === 'outcome_unknown') {
                recovered = { ...lookup, posts, failedIndex: posts.length,
                    profileUrl: adapter.info.profileUrl, container: retained };
            } else {
                posts.push(lookup.post);
                recovered = posts.length === publication.parts.length ? { status: 'published', posts }
                    : { status: 'partial', posts, failedIndex: posts.length, cause: { code: 'verified_unsent' } };
            }
            return await recordPublication(recovered, invokedAtMs, writeOutcome, initialOutcome);
        }
        const remaining = publication.parts.slice(previous.length);
        requireMediaDigest(remaining, publication.contentHash ?? expectedHash);
        const draft = await execution.prepareParts(remaining, signal, occurrence);
        const hashed = await hashParts(remaining, draft);
        if ((publication.contentHash !== undefined && publication.contentHash !== hashContent([...publication.parts.slice(0, previous.length), ...hashed])) ||
            (expectedHash !== undefined && expectedHash !== publication.contentHash && expectedHash !== hashContent(hashed))) {
            throw refusal('content_hash_mismatch');
        }
        if (manual && row.automationId !== null && await execution.disableAutomation?.(row.automationId)) throw refusal('approval_required');
        const outcome = await publishThread(() => execution.acquireProvider(row.account, signal, publication), draft, previous, {
            key: draftRevision === undefined || !row.approvedDrafts ? row.id : `${row.id}:${draftRevision}`, signal,
            async checkpoint(container, posts) {
                await writeProgress({
                    ...scheduledPublicationClaim, ...(posts.length ? { posts, failedIndex: posts.length } : {}), container,
                });
            },
        });
        return await recordPublication(outcome, invokedAtMs, writeOutcome, initialOutcome);
    } catch (error) {
        if (!isPluginError(error) || signal.aborted || (resume && error.code !== 'verified_unsent')) throw error;
        const { path } = asObject(error.details);
        const outcome = { status: 'failed', code: error.code, ...progress, ...(typeof path === 'string' ? { mediaPath: path } : {}) };
        try {
            await writeProgress(outcome);
        } catch (writeError) {
            throw withSecondaryFailure(error, 'social_history_write_failed', historyError(writeError));
        }
        throw error;
    } finally {
        activeSends.delete(row.id);
    }
}

/** What one account of a group already settled to; a failure is thrown as the group's typed cause. */
function readSettledOutcome(value: ReturnType<typeof selectedScheduledOutcome>) {
    if (value === null || typeof value !== 'object' || !('status' in value)) return undefined;
    const { status } = value;
    if (status === 'published') return { status, posts: recordedPosts(value) };
    if (status === 'failed') throw refusal(typeof value.code === 'string' ? value.code : 'action_failed');
    if (status === 'partial' || (status === 'outcome_unknown' && !retainedScheduledPublication(value))) {
        return { ...value, status, posts: recordedPosts(value) };
    }
    return undefined;
}

/** Execute an admitted due occurrence using the same saved-row claim and receipt as the local Action. */
export async function executeHostedScheduledPost(
    due: ScheduledOccurrence,
    execution: ScheduledPublishExecution,
) {
    const saved = await execution.store.read(due.scheduledPostId, execution.signal);
    if (!saved) throw refusal('scheduled_post_not_found');
    const row = saved.value;
    if (row.automationId !== due.automationId) throw refusal('scheduled_automation_required');
    if (row.siteId !== due.siteId) throw refusal('scheduled_occurrence_mismatch');
    if ((row.teamId ?? null) !== due.teamId) throw refusal('connected_account_not_authorized');
    if (!due.manual && asObject(row.outcome).status === 'cancelled') {
        return { status: 'cancelled' as const };
    }
    const approvedDraft = due.triggerRevision === undefined ? null : selectedScheduledDraft(row, due.triggerRevision);
    const missingDraft = due.triggerRevision !== undefined && !approvedDraft;
    if (due.readSettledOutcome) {
        // Rescheduling the rest of a group leaves an already settled account at its earlier draft and time.
        const settled = readSettledOutcome(missingDraft ? row.outcome : selectedScheduledOutcome(row, due.triggerRevision));
        if (settled) return { ...settled, retained: true as const };
    }
    if (missingDraft) throw refusal('scheduled_occurrence_mismatch');
    const selected = approvedDraft ?? row;
    if (!due.manual && execution.invokedAtMs < selected.scheduledAt) throw refusal('not_due');
    const selectedOutcome = selectedScheduledOutcome(row, due.triggerRevision);
    const resume = retainedScheduledPublication(selectedOutcome);
    const outcome = asObject(selectedOutcome);
    if (due.scheduledFor !== selected.scheduledAt) throw refusal('scheduled_occurrence_mismatch');
    const canPublishRest = due.manual && (outcome.status === 'partial' || outcome.status === 'failed')
        && !isReconciledFailure(outcome);
    if ((selectedOutcome != null || due.recoveryOnly) && !resume && !canPublishRest) throw refusal('already_settled');
    return sendSaved(saved, execution, recordedPosts(outcome), undefined, due.manual === true, due,
        approvedDraft ?? undefined, due.triggerRevision);
}

function requireScheduleCaller(caller: PluginInvocationContext['caller']) {
    if (caller?.kind !== 'automationRun' || caller.cause.kind !== 'trigger' || caller.cause.triggerKind !== 'schedule') {
        throw refusal('scheduled_automation_required');
    }
    return { automationId: caller.automationId, cause: caller.cause };
}

async function fireTarget(request: ReturnType<typeof singleFireInput.parse>, context: PluginInvocationContext,
    caller: ReturnType<typeof requireScheduleCaller>, admittedAccount?: QualifiedConnectedAccountRef) {
    const { scheduledPostId } = request;
    const { invokedAtMs } = context;
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    if (row.siteId !== undefined) throw refusal('scheduled_automation_required');
    if (caller.automationId !== row.automationId) throw refusal('scheduled_automation_required');
    if (admittedAccount && !sameQualifiedConnectedAccountRef(admittedAccount, row.account)) {
        throw refusal('connected_account_not_authorized');
    }
    if (asObject(row.outcome).status === 'cancelled') {
        if (!admittedAccount) await selectedRowAccount(row, context, request);
        return { status: 'cancelled' as const };
    }
    const approvedDraft = selectedScheduledDraft(row, caller.cause.triggerRevision);
    if (!approvedDraft) throw refusal('scheduled_occurrence_mismatch');
    if (invokedAtMs < approvedDraft.scheduledAt) throw refusal('not_due');
    const selectedOutcome = selectedScheduledOutcome(row, caller.cause.triggerRevision);
    if (admittedAccount) {
        // An account of the group that was already sent by hand keeps its own result.
        const settled = readSettledOutcome(selectedOutcome);
        if (settled) return settled;
    }
    if (selectedOutcome != null && !retainedScheduledPublication(selectedOutcome)) {
        throw refusal('already_settled');
    }
    if (caller.cause.evidence.scheduledFor !== approvedDraft.scheduledAt) throw refusal('scheduled_occurrence_mismatch');
    if (!admittedAccount) await selectedRowAccount(row, context, request);
    return sendSaved(saved, localExecution(context, row), recordedPosts(asObject(selectedOutcome)), undefined, false,
        undefined, approvedDraft, caller.cause.triggerRevision);
}

export async function fire(request: ReturnType<typeof fireInput.parse>, context: PluginInvocationContext) {
    if ('targets' in request) context.signal.throwIfAborted();
    const caller = requireScheduleCaller(context.caller);
    if (!('targets' in request)) return fireTarget(request, context, caller);
    const accounts = request.targets.map(exactComposeAccount);
    // Each target owns an independent saved row, CAS claim, and per-row idempotency key.
    const settled = await Promise.allSettled(request.targets.map(async (target, index) => {
        context.signal.throwIfAborted();
        const account = accounts[index]!;
        const outcome = await fireTarget(target, context, caller, account);
        return { account, scheduledPostId: target.scheduledPostId, outcome };
    }));
    context.signal.throwIfAborted();
    const targets = settled.map((result, index) => {
        if (result.status === 'fulfilled') return result.value;
        const target = request.targets[index]!;
        return { account: accounts[index]!, scheduledPostId: target.scheduledPostId, outcome: scheduleTargetFailure(result.reason) };
    });
    return { targets };
}

export async function publish(request: ReturnType<typeof publishInput.parse>, context: PluginInvocationContext) {
    if ('targets' in request) return publishCompose(request, context);
    const { scheduledPostId, startIndex = 0, contentHash } = request;
    if (!scheduledPostId) {
        if (startIndex !== 0) throw refusal('invalid_input');
        return publishImmediate(request, context);
    }
    const saved = await savedPost(scheduledPostId, context);
    if (saved.value.brokerPublication) throw refusal('broker_signer_unavailable');
    const press = await readPublicationPress(request, context, saved);
    const { row, draftRevision, previous } = press;
    if (row.siteId !== undefined) return runCloudPublication(press, context, randomUUID());
    return sendSaved({ ...saved, value: row }, localExecution(context, row), previous, contentHash, true, undefined, undefined, draftRevision);
}

export function canReconcileScheduledPostOutcome(outcome: JsonValue | null): boolean {
    if (outcome === null) return false;
    const current = asObject(outcome);
    return current.status === 'outcome_unknown' || isReconciledFailure(current);
}

export async function reconcile(request: ReturnType<typeof reconcileInput.parse>, context: PluginInvocationContext) {
    const { scheduledPostId, resolution } = request;
    const saved = await savedPost(scheduledPostId, context);
    const { row, draftRevision } = await currentPublication(saved.value, context);
    const current = asObject(row.outcome);
    if (activeSends.has(row.id)) throw refusal('publish_in_progress');
    if (!canReconcileScheduledPostOutcome(row.outcome) && !(row.outcome === null && row.automationId === null)) {
        throw refusal('already_settled');
    }
    const account = await selectedRowAccount(row, context, request);
    const previous = recordedPosts(current);
    let outcome: Record<string, JsonValue>;
    if (resolution.status === 'published') {
        if (resolution.posts.length !== row.parts.length || previous.some((post, index) => post.id !== resolution.posts[index]?.id)) {
            throw refusal('scheduled_parts_mismatch');
        }
        outcome = resolution;
    } else if (resolution.status === 'failed') {
        // A provider can confirm late. Keep the known prefix and close the retry path for this row.
        outcome = { status: 'failed', code: 'verified_unsent', posts: previous, failedIndex: previous.length };
    } else {
        const profileUrl = typeof current.profileUrl === 'string' ? current.profileUrl : (await provider(context, account)).info.profileUrl;
        outcome = { status: 'outcome_unknown' as const, posts: previous, failedIndex: previous.length, profileUrl };
    }
    const receipt = { ...outcome, ...publicationTimeFields(outcome, row.outcome, context.invokedAtMs) };
    await postStore(context, row).put(withScheduledOutcome(row, receipt, draftRevision), saved.revision);
    return receipt;
}

function needsAttention(value: SavedPostValue['outcome']) {
    const outcome = asObject(value);
    return outcome.status === 'outcome_unknown'
        || ((outcome.status === 'failed' || outcome.status === 'partial') && !isReconciledFailure(outcome));
}

async function countScheduledAttention(campaign: string | undefined, context: PluginInvocationContext) {
    const { services, signal } = context;
    let needYou = 0;
    // The schedule tells which of its copies a row stands for, so the count agrees with the list.
    const scheduled = new Map<string, SavedPostValue[]>();
    let cursor: string | undefined;
    do {
        signal.throwIfAborted();
        const page = await readScheduledPostHistoryPage(cursor, context);
        if (isPluginActionApprovalRequestCreated(page)) return page;
        for (const { value } of page.rows) {
            if (campaign !== undefined && value.campaign !== campaign) continue;
            const attention = needsAttention(value.outcome);
            if (value.automationId !== null && (value.outcome === null || (attention && value.approvedDrafts))) {
                const rows = scheduled.get(value.automationId);
                if (rows) rows.push(value);
                else scheduled.set(value.automationId, [value]);
            } else if (attention) needYou++;
        }
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    if (scheduled.size > 0) {
        const projection = await services.actions.execute('workflow.trigger.list', {
            scope: 'account_inline', automationIds: [...scheduled.keys()],
        }, { signal });
        if (!('sets' in projection)) return projection;
        const sets = new Map(projection.sets.map(set => [set.automationId, set]));
        for (const [automationId, rows] of scheduled) {
            const set = sets.get(automationId);
            const missed = Boolean(set?.enabled && set.missedSchedules?.length);
            const revision = oneShotSchedule(set)?.revision;
            for (const row of rows) {
                const { outcome } = activeScheduledPost(row, revision);
                if (outcome === null ? missed : needsAttention(outcome)) needYou++;
            }
        }
    }
    return { needYou };
}

function scheduledCalendarFilter(range: ScheduledCalendarRange) {
    const matches = validatedCalendarDayFilter(range);
    return (at: number, network: string) => matches(socialCalendarDate(at, range.timeZone), network);
}

export async function listScheduled({ cursor, campaign, summary, calendar }: {
    cursor?: string; campaign?: string; summary?: true; calendar?: ScheduledCalendarRange;
}, context: PluginInvocationContext) {
    if (summary) {
        if (cursor !== undefined || calendar !== undefined) throw refusal('invalid_input');
        return countScheduledAttention(campaign, context);
    }
    const { signal, services } = context;
    const scheduleRange = calendar ? scheduledCalendarFilter(calendar) : undefined;
    const page = await readScheduledPostHistoryPage(cursor, context);
    if (isPluginActionApprovalRequestCreated(page)) return page;
    const { rows: publications, nextCursor } = page;
    const rows = campaign === undefined ? publications : publications.filter(({ value }) => value.campaign === campaign);
    const automationIds = [...new Set(rows.flatMap(({ value }) => value.automationId ?? []))];
    const projection = automationIds.length > 0
        ? await services.actions.execute('workflow.trigger.list', { scope: 'account_inline', automationIds }, { signal }) : { sets: [] };
    if (!('sets' in projection)) return projection;
    const automations = new Map(projection.sets.map(set => [set.automationId, set]));
    const items = rows.flatMap(({ value, revision }) => {
        const automation = value.automationId === null ? undefined : automations.get(value.automationId);
        const row = value.approvedDrafts ? activeScheduledPost(value, oneShotSchedule(automation)?.revision) : value;
        if (row.automationId === null && row.outcome === null) return [];
        if (scheduleRange) {
            const at = recordedPublicationTime(row.outcome) ??
                (isSocialQueuePost(row.outcome === null ? null : asObject(row.outcome), automation?.enabled ?? false)
                    ? row.scheduledAt : undefined);
            if (at === undefined || !scheduleRange(at, row.account.service.localId)) return [];
        }
        return [{ ...row, revision, parts: draftInput(row.parts), automation: automation ?? null }];
    });
    return jsonValue.parse({ items, nextCursor });
}

export async function nextSlot(request: ReturnType<typeof nextSlotInput.parse>, context: PluginInvocationContext) {
    const { services, signal, invokedAtMs } = context;
    const active = await services.actions.execute('workflow.trigger.list', { scope: 'account_inline' }, { signal });
    if (isPluginActionApprovalRequestCreated(active)) return active;
    const schedules = active.sets.flatMap(set => {
        if (!set.enabled || !set.context?.inlineDefinition?.blocks.some(block =>
            block.kind === 'action' && block.actionId === socialActionId(SOCIAL_ACTIONS.scheduledPublish))) return [];
        const operands = asObject(set.context.inputs);
        const targets = scheduledTargetsSchema.safeParse(operands.targets ?? [operands]);
        return targets.success ? [{ set, targets: targets.data }] : [];
    });
    const edited = request.excludeScheduledPostId === undefined ? undefined : schedules.find(({ targets }) =>
        targets.some(target => target.scheduledPostId === request.excludeScheduledPostId));
    let accounts = request.targets.map(exactComposeAccount);
    if (edited && edited.targets.length > 1 && request.excludeScheduledPostId !== undefined) {
        const selected = await savedPost(request.excludeScheduledPostId, context);
        const rows = await scheduleRows(edited.targets, selected, context);
        accounts = rows.filter(row => participatesInScheduleMove(row, selected)).map(({ value }) => value.account);
    } else if (edited) {
        accounts = edited.targets.map(exactComposeAccount);
    }
    const occupied = new Set<number>();
    for (const schedule of schedules) {
        if (schedule === edited) continue;
        const { set, targets } = schedule;
        const times = set.triggers.flatMap(trigger =>
            trigger.enabled && trigger.kind === 'schedule' && trigger.nextRunAt !== null && trigger.nextRunAt > invokedAtMs
                ? [trigger.nextRunAt] : []);
        if (!times.some(time => !occupied.has(time))) continue;
        const matching = targets.filter(target => {
            const scheduledAccount = exactComposeAccount(target);
            return accounts.some(account => sameQualifiedConnectedAccountRef(account, scheduledAccount));
        });
        if (matching.length === 0) continue;
        if (targets.length > 1) {
            const rows = await Promise.all(matching.map(target => savedPost(target.scheduledPostId, context)));
            if (!rows.some(row => row.value.automationId === set.automationId && isQueuedScheduleTarget(row))) continue;
        }
        for (const time of times) occupied.add(time);
    }
    const preview = await services.actions.execute(AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1, {
        timeZone: request.timeZone, preferredTimes: [...request.preferredTimes], occupied: [...occupied],
        ...(request.notBefore === undefined ? {} : { notBefore: request.notBefore }),
    }, { signal });
    if (isPluginActionApprovalRequestCreated(preview)) return preview;
    if (preview.status !== 'ready') throw refusal('invalid_schedule');
    return { scheduledAt: preview.nextRunAt };
}

async function disableAutomation(automationId: string, context: PluginInvocationContext) {
    const current = await readSchedule(automationId, context);
    if (isPluginActionApprovalRequestCreated(current)) return current;
    if (!current?.enabled) return;
    const targets = current.context?.inputs?.targets;
    if (targets !== undefined && scheduledTargetsSchema.parse(targets).length > 1) return;
    return disableSchedule(automationId, current.revision, context);
}

export async function updateScheduled(request: ReturnType<typeof updateInput.parse>, context: PluginInvocationContext) {
    const saved = await savedPost(request.scheduledPostId, context);
    if (saved.value.brokerPublication) throw refusal('broker_signer_unavailable');
    return updateScheduleDraft(request, context, async (draft, { account, project, cloud, contentHash }) => {
        if (cloud && draft.some(part => part.media?.some(media => !media.artifactId || !media.artifactRevision))) {
            throw refusal('artifact_source_unavailable');
        }
        const adapter = await provider(context, account);
        requireMediaDigest(draft, contentHash);
        const prepared = await localParts(draft, context, true, project);
        validateParts(adapter, prepared);
        const hashed = await hashParts(draft, prepared);
        const updatedHash = hashContent(hashed);
        if (contentHash !== undefined && contentHash !== updatedHash) throw refusal('content_hash_mismatch');
        const updatedParts = await snapshotParts(hashed, prepared, project, context);
        if (cloud && updatedParts.some(part => part.media?.some(media => !media.artifactId || !media.artifactRevision))) {
            throw refusal('artifact_source_unavailable');
        }
        return { parts: updatedParts, contentHash: updatedHash };
    }, saved);
}
