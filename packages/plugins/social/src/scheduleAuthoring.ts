import type { JsonValue, PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { input } from '@happier-dev/plugin-sdk/automations';
import type { ConnectedAccountsService, QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, socialActionId } from './actionIds.js';
import { selectedRowAccount } from './accountSelection.js';
import { describeBrokerSocialPart } from './brokerSchedule.js';
import { draftInput } from './postDraft.js';
import { hashContent } from './postHash.js';
import {
    collection, historyError, isReconciledFailure, isReschedulableBrokerCredentialFailure, recordedPosts, savedPost, scheduledDraftContent, scheduledPublicationClaim,
    selectedScheduledDraft, selectedScheduledOutcome, withScheduledDraft, type SavedPost, type SavedPostValue, type StoredPart,
} from './postRecords.js';
import {
    activeScheduledPost, cloudStore, disableSchedule, isQueuedScheduleTarget, oneShotSchedule, postStore, prepareCloudMediaHandoffs,
    readSchedule, scheduleRows, type ScheduleAccountContext, type ScheduledMediaHandoff, type ScheduledTargets,
} from './scheduleState.js';
import type { publishInput, SingleScheduleInput, updateInput } from './scheduleInputs.js';
import { asObject, refusal } from './providers/contract.js';
import { readableLinks } from './utm.js';

export type ScheduleAuthoringContext = ScheduleAccountContext & {
    invokedAtMs: number;
    services: { connectedAccounts: Pick<ConnectedAccountsService, 'getBinding'> };
};
type PreparedScheduleTarget = { value: SavedPostValue; mediaHandoffs: ScheduledMediaHandoff[] };
type CloudPublicationReceipt = { scheduledPostId: string; runId: string };
type ScheduleUpdateReceipt = {
    scheduledPostId: string;
    scheduledAt: number;
    contentHash: string | null;
    revision?: number;
    inverseParts?: ReturnType<typeof draftInput>;
    permissionWithdrawalPending?: true;
};
type PrepareEditedParts = (draft: StoredPart[], options: { account: QualifiedConnectedAccountRef;
    project: SingleScheduleInput['project'] | undefined; cloud: boolean; contentHash: string | undefined },
) => Promise<{ parts: StoredPart[]; contentHash: string }>;

export const PUBLISH_SCHEDULED = 'publish-scheduled';
export function scheduledWorkflow(accountInput: 'account' | 'contributedAccount'): PluginWorkflowContributionV1['definition'] {
    return {
        version: 1, defaults: {},
        inputs: [
            { name: 'scheduledPostId', valueType: 'string', required: true },
            { name: accountInput, valueType: 'json', required: true },
        ],
        blocks: [{
            kind: 'action', id: 'publish', name: 'Publish scheduled social post',
            actionId: socialActionId(SOCIAL_ACTIONS.scheduledPublish),
            input: { scheduledPostId: input('scheduledPostId'), [accountInput]: input(accountInput) },
        }],
    };
}
const publishScheduledTitle = 'Publish scheduled social post';
export const publishScheduled = { title: { key: 'plugin.social.workflows.publishScheduled.title', fallback: publishScheduledTitle }, definition: scheduledWorkflow('account') };
/** What a schedule sends, for the person asked about it: each post's words and the names of its files, told once. */
export function describeScheduledPosts(posts: readonly Pick<SavedPostValue, 'parts'>[]) {
    const words = new Set(posts.map(({ parts }) => parts.map(({ text, article, media }) =>
        [article?.title, readableLinks(text), ...(media ?? []).map(({ path }) => path.split(/[\\/]/u).pop())].filter(Boolean).join('\n')).join('\n\n')));
    const description = [...words].join('\n\n');
    // The display holds 2,000 characters; the whole post stays in Social.
    return description.length > 2_000 ? `${description.slice(0, 1_998).replace(/[\uD800-\uDBFF]$/, '')}\u2026` : description;
}
function scheduledDisplay(posts: readonly Pick<SavedPostValue, 'parts'>[]) {
    return { name: publishScheduledTitle, description: describeScheduledPosts(posts) };
}
function scheduledComposeWorkflow(): PluginWorkflowContributionV1['definition'] {
    return {
        version: 1, defaults: {},
        inputs: [{ name: 'targets', valueType: 'json', required: true }],
        blocks: [{
            kind: 'action', id: 'publish', name: 'Publish scheduled social posts',
            actionId: socialActionId(SOCIAL_ACTIONS.scheduledPublish), input: { targets: input('targets') },
        }],
    };
}

export function withSecondaryFailure(error: unknown, code: string, details: { code: string }) {
    const original = isPluginError(error) ? error.data : undefined;
    return new PluginError({
        code: 'action_failed', ...original,
        diagnostics: [...(original?.diagnostics ?? []), { code, severity: 'warning', details }],
    }, { cause: error });
}

export async function discardPreparedSchedules(
    rows: readonly Pick<SavedPost, 'rowId' | 'revision'>[], siteId: string | undefined, context: ScheduleAccountContext,
) {
    if (context.signal.aborted) return;
    const store = postStore(context, { siteId });
    const cleaned = await Promise.allSettled(rows.map(({ rowId, revision }) => store.delete(rowId, revision)));
    const failed = cleaned.find(row => row.status === 'rejected');
    if (failed) throw failed.reason;
}

export async function savePreparedSchedule({ value }: PreparedScheduleTarget,
    teamId: string | null, context: ScheduleAccountContext) {
    return value.siteId === undefined
        ? collection(context).put(value, { expectedRevision: 'absent', signal: context.signal })
        : cloudStore(context).create(value, teamId);
}

function scheduledTarget({ value }: Pick<SavedPost, 'value'>): ScheduledTargets[number] {
    return value.account.service.pluginId === SOCIAL_PLUGIN_ID
        ? { scheduledPostId: value.id, account: value.account }
        : { scheduledPostId: value.id, contributedAccount: value.account };
}

export async function activateSchedule({ saved, pending, mediaHandoffs, scheduledAt, project, siteId, teamId, grouped }: Readonly<{
    saved: SavedPost[];
    pending?: readonly PreparedScheduleTarget[];
    mediaHandoffs: ScheduledMediaHandoff[];
    scheduledAt: number;
    project: SingleScheduleInput['project'];
    siteId?: string;
    teamId: string | null;
    grouped: boolean;
}>, context: ScheduleAccountContext) {
    const { signal, services } = context;
    const drafts = pending ?? saved;
    const first = drafts[0];
    if (!first) throw refusal('invalid_input');
    const { id: scheduledPostId, account } = first.value;
    const inputName = account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    const scheduledTargets = drafts.map(scheduledTarget);
    const prepareSchedule: NonNullable<NonNullable<ActionExecutionOptions['cloudSocialPost']>['prepareSchedule']> | undefined =
        pending && (async slot => {
            const broker = services.actions.cloudSocialSchedule;
            if (!broker) throw refusal('broker_signer_unavailable');
            const review = await broker.review({ ...slot, targets: pending.map(({ value }) => ({ account: value.account, parts: value.parts.map(describeBrokerSocialPart) })) });
            for (const [index, draft] of pending.entries()) {
                const entryDigest = review.entryDigests[index];
                if (!entryDigest) throw refusal('broker_signer_unavailable');
                const value = { ...draft.value, brokerPublication: { brokerId: review.brokerId, entryDigest,
                    permission: review.permission, stop: review.stop } };
                saved.push(await savePreparedSchedule({ ...draft, value }, teamId, context));
            }
        });
    const additionalScheduledPostIds = scheduledTargets.slice(1).map(target => target.scheduledPostId);
    const result = await services.actions.execute('workflow.trigger.add', {
        // A catalog target shares its input across triggers. Each post freezes its own copy of this definition.
        target: { kind: 'inline', definition: grouped ? scheduledComposeWorkflow() : scheduledWorkflow(inputName) },
        display: scheduledDisplay(drafts.map(({ value }) => value)),
        project, inputs: grouped ? { targets: scheduledTargets } : { scheduledPostId, [inputName]: account },
        ...(siteId === undefined ? {} : { cloudGrowth: { siteId, teamId, jobKind: 'social_publish' as const, scheduledPostId, mediaHandoffs,
            ...(additionalScheduledPostIds.length ? { additionalScheduledPostIds } : {}) } }),
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
    }, { signal, ...(prepareSchedule ? { cloudSocialPost: { prepareSchedule } } : {}) }).catch(async error => {
        // The timer approval can still be open when its waiter stops.
        if (signal.aborted || (isPluginError(error) && error.code === 'cancelled')) throw error;
        if (isPluginError(error) && !isActionOutcomeUnknownErrorCodeV1(error.code)) {
            try {
                await discardPreparedSchedules(saved, siteId, context);
            } catch (cleanup) {
                throw withSecondaryFailure(error, 'social_draft_cleanup_failed', historyError(cleanup));
            }
        } else {
            // A live waiter can report uncertainty once its timer call has settled.
            const recorded = await Promise.allSettled(saved.map(row => postStore(context, row.value).put(
                { ...row.value, outcome: { status: 'outcome_unknown' } }, row.revision)));
            const failed = recorded.find(row => row.status === 'rejected');
            if (failed) throw withSecondaryFailure(error, 'social_history_write_failed', historyError(failed.reason));
        }
        throw error;
    });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    const { automationId, revision } = result.set;
    try {
        if (pending && saved.length !== pending.length) throw refusal('broker_signer_unavailable');
        for (const row of saved) {
            await postStore(context, row.value).put({ ...row.value, automationId }, row.revision);
        }
    } catch (error) {
        try {
            if (await disableSchedule(automationId, revision, context)) throw refusal('approval_required');
        } catch (cleanupError) {
            throw withSecondaryFailure(error, 'social_automation_cleanup_failed', {
                code: isPluginError(cleanupError) ? cleanupError.code : 'action_failed',
            });
        }
        throw error;
    }
    return automationId;
}

/** A failed send with no provider effect can be edited and scheduled again. */
export function canEditFailedScheduledPost(outcome: JsonValue | null): boolean {
    const failure = asObject(outcome);
    return failure.status === 'failed' && recordedPosts(failure).length === 0 &&
        (failure.code === 'media_file_missing' || failure.code === 'media_changed' || failure.code === 'media_digest_required'
            || isReschedulableBrokerCredentialFailure(failure));
}

/** The copy and result the post's schedule would use, so sending or settling by hand and the schedule agree on one result. */
export async function currentPublication(value: SavedPostValue, context: ScheduleAccountContext, cloudRunNowPostId?: string) {
    const { automationId } = value;
    if (automationId === null || (!value.approvedDrafts && cloudRunNowPostId === undefined)) {
        return { row: value, draftRevision: undefined, reviewedRevision: undefined };
    }
    const schedule = await readSchedule(automationId, context);
    if (isPluginActionApprovalRequestCreated(schedule)) throw refusal('approval_required');
    const revision = oneShotSchedule(schedule)?.revision;
    // The initial row has no embedded revision. Read it after the trigger so a
    // newly activated edit cannot lend its revision to the older copy.
    const current = !value.approvedDrafts && cloudRunNowPostId !== undefined
        ? (await savedPost(cloudRunNowPostId, context)).value : value;
    const draft = revision === undefined ? null : selectedScheduledDraft(current, revision);
    const draftRevision = draft ? revision : undefined;
    // A settled post keeps its own active copy when the rest of its group is moved.
    const reviewedRevision = draftRevision ?? current.activeDraftRevision;
    if (cloudRunNowPostId !== undefined && (current.automationId !== automationId || reviewedRevision === undefined)) {
        throw refusal('currentness_conflict');
    }
    return { row: activeScheduledPost(current, draftRevision), draftRevision, reviewedRevision };
}

export async function readPublicationPress(request: Exclude<ReturnType<typeof publishInput.parse>, { targets: unknown }>,
    context: ScheduleAuthoringContext, saved: SavedPost,
) {
    const { startIndex = 0, contentHash } = request;
    const scheduledPostId = saved.rowId;
    const cloudPostId = saved.value.siteId === undefined ? undefined : scheduledPostId;
    const { row, draftRevision, reviewedRevision } = await currentPublication(saved.value, context, cloudPostId);
    const outcome = asObject(row.outcome);
    if (row.outcome !== null && (outcome.status !== 'partial' && outcome.status !== 'failed' || isReconciledFailure(outcome))) {
        throw refusal('already_settled');
    }
    const previous = recordedPosts(outcome);
    const remaining = row.parts.slice(startIndex);
    const requestedDraft = request.parts;
    if (startIndex !== previous.length || (!pluginJsonValuesEqual(requestedDraft, draftInput(remaining, { includeDelivery: true })) &&
        !pluginJsonValuesEqual(requestedDraft, draftInput(remaining)) &&
        !pluginJsonValuesEqual(requestedDraft, draftInput(remaining, { includeMediaIdentity: false })))) {
        throw refusal('scheduled_parts_mismatch');
    }
    if (contentHash !== undefined && row.contentHash !== undefined && contentHash !== row.contentHash &&
        (startIndex === 0 || contentHash !== hashContent(row.parts.slice(startIndex)))) throw refusal('content_hash_mismatch');
    await selectedRowAccount(row, context, request);
    return { row, draftRevision, reviewedRevision, previous, outcome };
}

export async function runCloudPublication(
    { row, reviewedRevision, outcome }: Awaited<ReturnType<typeof readPublicationPress>>,
    context: ScheduleAccountContext, publicationPressId: string,
): Promise<CloudPublicationReceipt | ActionApprovalRequestCreatedResult> {
    const scheduledPostId = row.id;
    if (row.automationId === null) throw refusal('scheduled_automation_required');
    const pin = row.brokerPublication;
    const preparePress = context.services.actions.cloudSocialSchedule?.preparePress;
    if (pin && !preparePress) throw refusal('broker_signer_unavailable');
    const continuationOperationId = typeof outcome.brokerOperationId === 'string' ? outcome.brokerOperationId : undefined;
    if (pin && row.outcome !== null && !continuationOperationId) throw refusal('cloud_effect_outcome_unknown');
    const receipt = await context.services.actions.execute('workflow.trigger.run_now', {
        automationId: row.automationId, idempotencyKey: publicationPressId, scheduledSocialPostId: scheduledPostId,
        scheduledSocialDraftRevision: reviewedRevision,
    }, { signal: context.signal, ...(pin && preparePress ? { cloudSocialPost: {
        pressSchedule: () => preparePress({
            account: row.account, brokerId: pin.brokerId, entryDigest: pin.entryDigest, permission: pin.permission,
            ...(continuationOperationId ? { continuationOperationId } : {}),
            parts: row.parts.map(describeBrokerSocialPart),
        }),
    } } : {}) });
    if (isPluginActionApprovalRequestCreated(receipt)) return receipt;
    return { scheduledPostId, runId: receipt.run.id };
}

export function participatesInScheduleMove(row: SavedPost, selected: SavedPost) {
    const { outcome } = row.value;
    return asObject(outcome).status !== 'cancelled'
        && (selected.value.siteId === undefined || row.rowId === selected.rowId || isQueuedScheduleTarget(row)
            || isReschedulableBrokerCredentialFailure(outcome)
            || asObject(outcome).code === scheduledPublicationClaim.code);
}

export async function updateScheduleDraft(request: ReturnType<typeof updateInput.parse>, context: ScheduleAuthoringContext,
    prepareEditedParts: PrepareEditedParts, saved: SavedPost,
): Promise<ScheduleUpdateReceipt | ActionApprovalRequestCreatedResult> {
    const { scheduledPostId, scheduledAt, contentHash, campaign, keywordListIds, publicToken, cloudCredential: selectedCredential } = request;
    const { invokedAtMs, signal, services } = context;
    const editsCopy = request.parts !== undefined;
    if ((!editsCopy && scheduledAt === undefined && campaign === undefined && keywordListIds === undefined && publicToken === undefined && selectedCredential === undefined) ||
        (scheduledAt !== undefined && scheduledAt <= invokedAtMs)) throw refusal('invalid_input');
    const activatesDraft = scheduledAt !== undefined || editsCopy || selectedCredential !== undefined;
    const matchesExpectedRevision = request.expectedRevision === undefined || request.expectedRevision === saved.revision;
    if (!matchesExpectedRevision && (!activatesDraft || request.expectedRevision !== saved.revision - 1
        || !saved.value.approvedDrafts?.length)) throw refusal('scheduled_post_revision_conflict');
    if (selectedCredential !== undefined && saved.value.siteId === undefined) throw refusal('invalid_input');
    const automation = saved.value.automationId ? await readSchedule(saved.value.automationId, context) : undefined;
    if (isPluginActionApprovalRequestCreated(automation)) return automation;
    const trigger = oneShotSchedule(automation);
    const boundTargets = automation?.context?.inputs?.targets;
    const nextTriggerRevision = trigger === undefined ? undefined : trigger.revision + 1;
    const pendingEdit = boundTargets === undefined || nextTriggerRevision === undefined ? undefined
        : saved.value.approvedDrafts?.find(draft => draft.triggerRevision === nextTriggerRevision);
    if (!matchesExpectedRevision && !pendingEdit) throw refusal('scheduled_post_revision_conflict');
    const row = activeScheduledPost(saved.value, trigger?.revision);
    const failure = asObject(row.outcome);
    if (failure.code === scheduledPublicationClaim.code) throw refusal('publish_in_progress');
    const reschedulesBrokerFailure = scheduledAt !== undefined && isReschedulableBrokerCredentialFailure(failure);
    if (row.outcome !== null && !((editsCopy || reschedulesBrokerFailure) && canEditFailedScheduledPost(row.outcome))) {
        throw refusal('already_settled');
    }
    const account = await selectedRowAccount(row, context, request);
    if (row.publicToken !== undefined && publicToken !== undefined && row.publicToken !== publicToken) {
        throw refusal('invalid_input');
    }
    if (!automation?.enabled || (!row.siteId && !automation.project) || !trigger) throw refusal('scheduled_automation_required');

    let updatedParts = row.parts;
    let updatedHash = row.contentHash;
    if (request.parts !== undefined) {
        const attachments = row.parts.flatMap(part => part.media ?? []);
        const draft = request.parts.map(part => ({ ...part, ...(part.media ? { media: part.media.map(media => {
            const retained = attachments.find(saved => saved.path === media.path);
            if (!retained || (media.sha256 !== undefined && media.sha256 !== retained.sha256)) return media;
            const { altText: _previousAltText, ...retainedReceipt } = retained;
            const { altText, ...updatedMedia } = media;
            return { ...retainedReceipt, ...updatedMedia, ...(altText === undefined ? {} : { altText }) };
        }) } : {}) }));
        const project = automation.project?.machineId === undefined ? undefined : automation.project;
        ({ parts: updatedParts, contentHash: updatedHash } = await prepareEditedParts(draft, { account, project,
            cloud: row.siteId !== undefined, contentHash }));
    } else if (contentHash !== undefined && contentHash !== updatedHash) throw refusal('content_hash_mismatch');
    const store = postStore(context, row);
    const next = { ...row, parts: updatedParts,
        ...(updatedHash === undefined ? {} : { contentHash: updatedHash }),
        scheduledAt: scheduledAt ?? (trigger.schedule.kind === 'once' ? trigger.schedule.scheduledAt : row.scheduledAt), outcome: null,
        ...(row.brokerPublication || selectedCredential === undefined ? {} : { cloudCredential: selectedCredential }),
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(publicToken === undefined ? {} : { publicToken }),
    };
    let updated: SavedPost = saved;
    let permissionWithdrawalPending: true | undefined;
    if (activatesDraft) {
        const nextTriggerRevision = trigger.revision + 1;
        const rows = await scheduleRows(boundTargets, saved, context);
        const pin = row.brokerPublication;
        const movingRows = rows.filter(member => participatesInScheduleMove(member, saved));
        const reviewed = new Map<string, NonNullable<SavedPostValue['brokerPublication']>>();
        if (pin) {
            const broker = services.actions.cloudSocialSchedule;
            if (!broker) throw refusal('broker_signer_unavailable');
            const selected = movingRows.map(member => {
                const draft = member.rowId === saved.rowId ? next : activeScheduledPost(member.value, trigger.revision);
                if (!pluginJsonValuesEqual(draft.brokerPublication?.permission, pin.permission)) throw refusal('scheduled_occurrence_mismatch');
                return { member, draft, pending: member.value.approvedDrafts?.find(item => item.triggerRevision === nextTriggerRevision) };
            });
            for (const { draft, pending } of selected) {
                if (!pending) continue;
                const current = scheduledDraftContent({ ...draft, scheduledAt: next.scheduledAt });
                if (!pending.brokerPublication || !pluginJsonValuesEqual(
                    scheduledDraftContent({ ...pending, brokerPublication: current.brokerPublication }), current,
                )) throw refusal('scheduled_post_revision_conflict');
            }
            const retained = selected[0]?.pending?.brokerPublication?.permission;
            if (retained && selected.every(({ pending }) =>
                pluginJsonValuesEqual(pending?.brokerPublication?.permission, retained))) {
                for (const { member, pending } of selected) reviewed.set(member.rowId, pending!.brokerPublication!);
            } else {
                const result = await broker.review({
                    automationId: automation.automationId, triggerId: trigger.id, triggerRevision: nextTriggerRevision,
                    scheduledAt: next.scheduledAt, replaces: pin.permission, predecessorStop: pin.stop,
                    targets: selected.map(({ draft }) => ({ account: draft.account, parts: draft.parts.map(describeBrokerSocialPart) })),
                });
                // A partial stage has no pins for its missing peers. Review the same
                // copy as a group and use the resulting permission on every draft.
                for (const [index, { member, pending }] of selected.entries()) {
                    const entryDigest = result.entryDigests[index];
                    if (!entryDigest) throw refusal('broker_signer_unavailable');
                    if (pending?.brokerPublication && pending.brokerPublication.entryDigest !== entryDigest) {
                        throw refusal('scheduled_post_revision_conflict');
                    }
                    reviewed.set(member.rowId, { brokerId: result.brokerId, entryDigest, permission: result.permission, stop: result.stop });
                }
            }
        }
        // Pin the edited member first so an interruption leaves the intended copy available to compare on retry.
        // Leave the trigger's target order intact. Home still retains settled siblings as they are.
        const drafts = [saved, ...movingRows.filter(peer => peer.rowId !== saved.rowId)].map(previous => {
            const value = previous.value;
            const currentDraft = selectedScheduledDraft(value, trigger.revision);
            if (!currentDraft) throw refusal('scheduled_post_revision_conflict');
            const currentOutcome = selectedScheduledOutcome(value, trigger.revision);
            if (asObject(currentOutcome).code === scheduledPublicationClaim.code) throw refusal('publish_in_progress');
            const isEdited = previous.rowId === saved.rowId;
            const pending = pin || !isEdited && boundTargets !== undefined
                ? value.approvedDrafts?.find(draft => draft.triggerRevision === nextTriggerRevision) : pendingEdit;
            const candidate = isEdited ? next : {
                ...withScheduledDraft(value, currentDraft), scheduledAt: next.scheduledAt,
                outcome: pin && isReschedulableBrokerCredentialFailure(currentOutcome) ? null : currentOutcome,
            };
            const brokerPublication = reviewed.get(previous.rowId);
            const nextDraft = brokerPublication ? { ...candidate, brokerPublication } : candidate;
            const nextRevisionDraft = {
                triggerRevision: nextTriggerRevision, ...scheduledDraftContent(nextDraft),
                ...(nextDraft.outcome === null ? {} : { outcome: nextDraft.outcome }),
            };
            if (pending && !pluginJsonValuesEqual(
                brokerPublication ? { ...pending, brokerPublication } : pending, nextRevisionDraft,
            )) throw refusal('scheduled_post_revision_conflict');
            const alreadyStaged = pending && pluginJsonValuesEqual(pending, nextRevisionDraft);
            const approvedDrafts = [...(value.approvedDrafts?.map(draft =>
                draft.triggerRevision === trigger.revision ? { ...draft, outcome: currentOutcome } : draft) ?? [{
                triggerRevision: trigger.revision, ...currentDraft, outcome: currentOutcome,
            }]).filter(draft => draft.triggerRevision !== nextTriggerRevision), nextRevisionDraft];
            return { previous, nextDraft, approvedDrafts, pending: alreadyStaged };
        });
        // A pending peer can confirm the time of a move, but cannot approve new copy for this member.
        if (!pin && !pendingEdit && drafts.some(draft => draft.pending)
            && !pluginJsonValuesEqual(scheduledDraftContent({ ...row, scheduledAt: next.scheduledAt }), scheduledDraftContent(next))) {
            throw refusal('scheduled_post_revision_conflict');
        }
        const staged: Array<{ previous: SavedPost; updated: SavedPost; written: boolean }> = [];
        let activatedTriggerRevision: number | undefined;
        try {
            const nextScheduledAt = next.scheduledAt;
            const mediaHandoffs = [];
            for (const draft of drafts) {
                const { previous, nextDraft, approvedDrafts, pending } = draft;
                if (row.siteId !== undefined) mediaHandoffs.push(...await prepareCloudMediaHandoffs(nextDraft.parts, {
                    scheduledPostId: previous.rowId, scheduledAt: nextScheduledAt, teamId: row.teamId ?? null,
                    providerId: nextDraft.account.service.localId,
                }, context));
                if (pending) {
                    staged.push({ previous, updated: previous, written: false });
                } else {
                    const updated = await store.put({ ...previous.value, outcome: nextDraft.outcome, approvedDrafts }, previous.revision);
                    staged.push({ previous, updated, written: true });
                }
            }
            const [anchor, ...additional] = (pin ? movingRows : rows).map(({ rowId }) => rowId);
            const draftsById = new Map(drafts.map(({ previous, nextDraft }) => [previous.rowId, nextDraft]));
            const result = await services.actions.execute('workflow.trigger.update', {
                automationId: automation.automationId, triggerId: trigger.id, expectedRevision: automation.revision,
                patch: { enabled: true,
                    trigger: { kind: 'schedule' as const, schedule: { kind: 'once' as const, scheduledAt: nextScheduledAt }, advanceRevision: true as const },
                    ...(editsCopy ? { display: scheduledDisplay(movingRows.map(({ rowId }) => draftsById.get(rowId)!)) } : {}),
                    ...(row.siteId === undefined ? {} : { cloudGrowth: { siteId: row.siteId, teamId: row.teamId ?? null,
                        jobKind: 'social_publish' as const, scheduledPostId: anchor!, mediaHandoffs,
                        ...(additional.length ? { additionalScheduledPostIds: additional } : {}) } }),
                },
            }, { signal });
            if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
            activatedTriggerRevision = result.triggerRevision;
        } catch (error) {
            if (signal.aborted || !isPluginError(error)) throw error;
            // A deferred trigger update can still be replayed against this draft.
            if (pin && error.code === 'approval_required') throw error;
            if (!isActionOutcomeUnknownErrorCodeV1(error.code)) {
                // A definite refusal releases only drafts written by this attempt.
                const results = await Promise.allSettled(staged.filter(stage => stage.written).map(({ previous, updated }) =>
                    store.put(previous.value, updated.revision)));
                const failed = results.find(result => result.status === 'rejected');
                throw failed ? withSecondaryFailure(error, 'social_schedule_rollback_failed', historyError(failed.reason)) : error;
            }
            if (!pin) throw error;
            const current = await readSchedule(automation.automationId, context).catch(() => undefined);
            if (isPluginActionApprovalRequestCreated(current)) throw error;
            const active = oneShotSchedule(current);
            if (active?.revision !== nextTriggerRevision || active.schedule.kind !== 'once'
                || active.schedule.scheduledAt !== next.scheduledAt) throw error;
            activatedTriggerRevision = active.revision;
        }
        if (activatedTriggerRevision !== nextTriggerRevision) throw refusal('scheduled_post_revision_conflict');
        // The Home owns the cutover. The shared Broker occurrence also protects it
        // while a signed withdrawal is in flight or its answer is lost.
        const authoringBroker = services.actions.cloudSocialSchedule;
        if (pin?.stop && authoringBroker) {
            try {
                await authoringBroker.withdraw({ brokerId: pin.brokerId, permission: pin.permission, stop: pin.stop });
            } catch {
                permissionWithdrawalPending = true;
            }
        }
        // The trigger is already active. The staged drafts survive a failed projection write.
        const projected = await Promise.allSettled(drafts.map(({ nextDraft, approvedDrafts }, index) =>
            store.put({ ...nextDraft, approvedDrafts, activeDraftRevision: activatedTriggerRevision }, staged[index]!.updated.revision)));
        const failed = projected.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        const selected = projected[drafts.findIndex(candidate => candidate.previous.rowId === saved.rowId)];
        if (selected?.status === 'fulfilled') updated = selected.value;
    } else {
        updated = await store.put(next, saved.revision);
    }
    return {
        scheduledPostId, scheduledAt: updated.value.scheduledAt, contentHash: updatedHash ?? null,
        ...(permissionWithdrawalPending ? { permissionWithdrawalPending } : {}),
        ...(request.expectedRevision !== undefined && request.parts !== undefined
            ? { revision: updated.revision, inverseParts: draftInput(row.parts) } : {}),
    };
}
