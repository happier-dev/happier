import type { ActionApprovalRequestCreatedResult, ActionExecutionOptions, ActionsService, PluginAccountActionContext, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionApprovalRequestCreated, SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/plugin-sdk/actions';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { describeBrokerSocialPart } from './brokerSchedule.js';
import { composeTarget, exactComposeAccount } from './composePublication.js';
import {
    collection, historyError, savedPost, scheduledDraftContent, scheduledPublicationClaim, selectedScheduledDraft, selectedScheduledOutcome,
    text, withScheduledDraft, type SavedPost, type SavedPostValue, type StoredPart,
} from './postRecords.js';
import { asObject, refusal } from './providers/contract.js';

export type ScheduleAccountContext = Pick<PluginAccountActionContext, 'signal' | 'accountScope'> & {
    requesterAccount?: Readonly<{ accountId: string }>;
    services: {
        storage: { account?: PluginAccountActionContext['services']['storage']['account'] };
        actions: Pick<ActionsService, 'execute' | 'cloudSocialSchedule'>;
    };
};

export const scheduledTargetsSchema = defineProtocolArray(composeTarget({ scheduledPostId: text }), { minItems: 1 });
export type ScheduledTargets = ReturnType<typeof scheduledTargetsSchema.parse>;
export type ScheduledMediaHandoff = Parameters<NonNullable<NonNullable<NonNullable<ActionExecutionOptions['artifactBinaryTransfer']>['scheduledMediaHandoff']>['prepared']>>[0];
export function cloudStore(context: ScheduleAccountContext) {
    const { signal, services } = context;
    return {
        async create(value: SavedPostValue, teamId: string | null): Promise<SavedPost> {
            if (!value.siteId) throw refusal('invalid_input');
            const result = await services.actions.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.create, {
                // Choosing Home as the sender is the person's yes; the question an Agent's request shows says it too.
                scheduledPostId: value.id, siteId: value.siteId, teamId, cloudDisclosureAccepted: true,
            }, { signal, cloudSocialPost: { value } });
            if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
            return { rowId: value.id, revision: result.revision, value };
        },
        async put(value: SavedPostValue, expectedRevision: number): Promise<SavedPost> {
            const result = await services.actions.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.put, {
                scheduledPostId: value.id, expectedRevision,
            }, { signal, cloudSocialPost: { value } });
            if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
            return { rowId: value.id, revision: result.revision, value };
        },
        async delete(id: string, expectedRevision: number): Promise<void> {
            const result = await services.actions.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.delete, {
                scheduledPostId: id, expectedRevision,
            }, { signal });
            if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
        },
    };
}

export function postStore(context: ScheduleAccountContext, value: SavedPostValue) {
    if (value.siteId !== undefined) return cloudStore(context);
    const store = collection(context);
    return {
        put: (next: SavedPostValue, expectedRevision: number) => store.put(next, { expectedRevision, signal: context.signal }),
        delete: (id: string, expectedRevision: number) => store.delete(id, { expectedRevision, signal: context.signal }),
    };
}

// Named, so that the declarations refer to these results instead of writing them out.
export type Schedule = PluginActionResultById['workflow.trigger.list']['sets'][number];
export type ScheduleTrigger = Extract<Schedule['triggers'][number], { kind: 'schedule' }>;

export function oneShotSchedule(set: Schedule | undefined): ScheduleTrigger | undefined {
    return set?.triggers.filter(trigger => trigger.kind === 'schedule').find(trigger => trigger.schedule.kind === 'once');
}

export function activeScheduledPost(value: SavedPostValue, triggerRevision: number | undefined): SavedPostValue {
    if (triggerRevision === undefined || !value.approvedDrafts || asObject(value.outcome).status === 'cancelled') return value;
    const draft = selectedScheduledDraft(value, triggerRevision);
    return draft ? { ...withScheduledDraft(value, draft), outcome: selectedScheduledOutcome(value, triggerRevision) } : value;
}

export async function readSchedule(automationId: string, context: ScheduleAccountContext): Promise<Schedule | ActionApprovalRequestCreatedResult | undefined> {
    const result = await context.services.actions.execute('workflow.trigger.list', { automationId }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    return result.sets.find(set => set.automationId === automationId);
}

export async function scheduleRows(targets: unknown, selected: SavedPost, context: ScheduleAccountContext) {
    if (targets === undefined) return [selected];
    const rows = [];
    for (const target of scheduledTargetsSchema.parse(targets)) {
        const row = target.scheduledPostId === selected.rowId ? selected : await savedPost(target.scheduledPostId, context);
        if (row.value.automationId !== selected.value.automationId || row.value.siteId !== selected.value.siteId
            || row.value.teamId !== selected.value.teamId || !sameQualifiedConnectedAccountRef(row.value.account, exactComposeAccount(target))) {
            throw refusal('scheduled_occurrence_mismatch');
        }
        rows.push(row);
    }
    if (!rows.some(row => row.rowId === selected.rowId)) throw refusal('scheduled_occurrence_mismatch');
    return rows;
}

export function isQueuedScheduleTarget({ value }: SavedPost) {
    return value.outcome === null;
}

export async function disableSchedule(automationId: string, revision: number, context: ScheduleAccountContext): Promise<ActionApprovalRequestCreatedResult | undefined> {
    const updated = await context.services.actions.execute('workflow.trigger.update', {
        automationId, expectedRevision: revision, patch: { enabled: false },
    }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(updated)) return updated;
}

const MAX_CLOUD_MEDIA_HANDOFF_CONCURRENCY = 6;

export async function prepareCloudMediaHandoffs(
    parts: readonly StoredPart[], binding: { scheduledPostId: string; scheduledAt: number; teamId: string | null; providerId: string },
    context: ScheduleAccountContext,
): Promise<ScheduledMediaHandoff[]> {
    const attachments = parts.flatMap(part => part.media ?? []);
    if (attachments.length === 0) return [];
    const requesterAccountId = context.accountScope?.accountId ?? context.requesterAccount?.accountId;
    if (!requesterAccountId) throw refusal('connected_account_not_authorized');
    const handoffs = new Array<ScheduledMediaHandoff>(attachments.length);
    const concurrency = Math.min(MAX_CLOUD_MEDIA_HANDOFF_CONCURRENCY, attachments.length);
    let nextIndex = 0;
    let failed = false;

    await Promise.all(Array.from({ length: concurrency }, async () => {
        while (!failed) {
            context.signal.throwIfAborted();
            const index = nextIndex++;
            if (index >= attachments.length) return;
            const media = attachments[index]!;
            try {
                const revision = media.artifactRevision;
                if (!media.artifactId || !revision || revision.headerVersion === undefined) {
                    throw refusal('artifact_source_unavailable');
                }
                let handoff: ScheduledMediaHandoff | undefined;
                const result = await context.services.actions.execute('artifact.get', {
                    artifactId: media.artifactId, revision,
                }, { signal: context.signal, artifactBinaryTransfer: { scheduledMediaHandoff: {
                    request: { requesterAccountId, teamId: binding.teamId, scheduledPostId: binding.scheduledPostId,
                        scheduledAt: binding.scheduledAt, provider: binding.providerId, artifactId: media.artifactId,
                        revision: { headerVersion: revision.headerVersion, bodyVersion: revision.bodyVersion } },
                    prepared: value => { handoff = value; },
                } } });
                if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
                if (!handoff) throw refusal('artifact_source_unavailable');
                handoffs[index] = handoff;
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    }));
    return handoffs;
}

function cancellationDuringSend(code: 'scheduled_post_active' | 'publish_in_progress', cause?: PluginError) {
    return new PluginError({ ...cause?.data, code, message: 'Sending has already started. This post can’t be cancelled.' },
        cause ? { cause } : undefined);
}

async function removeBrokerScheduleTarget(
    saved: SavedPost, siblings: readonly SavedPost[], schedule: NonNullable<Awaited<ReturnType<typeof readSchedule>>>,
    context: ScheduleAccountContext,
) {
    if (isPluginActionApprovalRequestCreated(schedule)) throw refusal('approval_required');
    const trigger = oneShotSchedule(schedule);
    if (!trigger || trigger.schedule.kind !== 'once' || !saved.value.siteId) throw refusal('scheduled_automation_required');
    const { revision, id: triggerId, schedule: { scheduledAt } } = trigger;
    const { automationId } = schedule;
    const { actions } = context.services;
    const broker = actions.cloudSocialSchedule;
    const current = activeScheduledPost(saved.value, revision);
    const pin = current.brokerPublication;
    if (!broker || !pin?.stop) throw refusal('broker_signer_unavailable');

    // The pending cancelled draft is committed only by the trigger update. It identifies
    // this specific stop when a receipt or the following update response was lost.
    const activated = saved.value.approvedDrafts?.some(draft => draft.triggerRevision === revision && asObject(draft.outcome).status === 'cancelled');
    const nextRevision = revision + 1;
    const pending = saved.value.approvedDrafts?.some(draft => draft.triggerRevision === nextRevision && asObject(draft.outcome).status === 'cancelled');
    const store = postStore(context, saved.value);
    const remaining = siblings.map(member => ({ member, draft: activeScheduledPost(member.value, revision) }));
    if (!activated && !pending) {
        if (remaining.some(({ draft }) => !pluginJsonValuesEqual(draft.brokerPublication?.permission, pin.permission))) {
            throw refusal('scheduled_occurrence_mismatch');
        }
        const { brokerId, permission, stop, entryDigests } = await broker.review({
            automationId, triggerId, triggerRevision: nextRevision, scheduledAt, replaces: pin.permission, predecessorStop: pin.stop,
            targets: remaining.map(({ draft }) => ({ account: draft.account, parts: draft.parts.map(describeBrokerSocialPart) })),
        });
        const stage = ({ value }: SavedPost, candidate: SavedPostValue, outcome?: { status: 'cancelled' }) => {
            const current = selectedScheduledDraft(value, revision);
            if (!current) throw refusal('scheduled_post_revision_conflict');
            const prior = value.approvedDrafts ?? [{
                triggerRevision: revision, ...current, outcome: selectedScheduledOutcome(value, revision),
            }];
            return { ...value, approvedDrafts: [...prior.filter(draft => draft.triggerRevision !== nextRevision), {
                triggerRevision: nextRevision, ...scheduledDraftContent(candidate), ...(outcome ? { outcome } : {}),
            }] };
        };
        for (const [index, { member, draft }] of remaining.entries()) {
            const entryDigest = entryDigests[index];
            if (!entryDigest) throw refusal('broker_signer_unavailable');
            await store.put(stage(member, { ...draft, brokerPublication: { brokerId, permission, stop, entryDigest } }), member.revision);
        }
        saved = await store.put(stage(saved, current, { status: 'cancelled' }), saved.revision);
    }

    await broker.withdraw({ brokerId: pin.brokerId, permission: pin.permission, stop: pin.stop });
    if (!activated) {
        const [scheduledPostId, ...additionalScheduledPostIds] = remaining.map(({ member }) => member.rowId);
        if (!scheduledPostId) throw refusal('scheduled_occurrence_mismatch');
        const mediaHandoffs = [];
        for (const { member, draft } of remaining) {
            mediaHandoffs.push(...await prepareCloudMediaHandoffs(draft.parts, {
                scheduledPostId: member.rowId, scheduledAt, teamId: saved.value.teamId ?? null,
                providerId: draft.account.service.localId,
            }, context));
        }
        const result = await actions.execute('workflow.trigger.update', {
            automationId, triggerId, expectedRevision: schedule.revision,
            patch: { enabled: true,
                trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt }, advanceRevision: true },
                cloudGrowth: { siteId: saved.value.siteId!, teamId: saved.value.teamId ?? null,
                    jobKind: 'social_publish', scheduledPostId, mediaHandoffs,
                    ...(additionalScheduledPostIds.length ? { additionalScheduledPostIds } : {}) },
            },
        }, { signal: context.signal });
        if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
        if (result.triggerRevision !== nextRevision) throw refusal('scheduled_post_revision_conflict');
    }
    return saved;
}

export async function cancelScheduled({ scheduledPostId }: { scheduledPostId: string }, context: ScheduleAccountContext) {
    let saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    const outcome = asObject(row.outcome);
    const schedule = row.automationId === null ? undefined : await readSchedule(row.automationId, context);
    if (isPluginActionApprovalRequestCreated(schedule)) throw refusal('approval_required');
    const rows = await scheduleRows(schedule?.context?.inputs?.targets, saved, context);
    if (row.automationId !== null && row.siteId === undefined && outcome.status !== 'cancelled') {
        const active = await context.services.actions.execute('workflow.run.list', {
            automationId: row.automationId, origin: 'automation', states: ['queued', 'claimed', 'running'],
            projection: 'membership', limit: 1,
        }, { signal: context.signal });
        if (isPluginActionApprovalRequestCreated(active)) throw refusal('approval_required');
        if (active.runs.length > 0) throw cancellationDuringSend('scheduled_post_active');
    }
    if (outcome.code === scheduledPublicationClaim.code) throw cancellationDuringSend('publish_in_progress');
    if (row.outcome !== null && outcome.status !== 'cancelled') throw refusal('already_settled');
    const receipt = { scheduledPostId, cancelled: true };
    const store = postStore(context, row);
    if (row.automationId === null) {
        await store.delete(saved.rowId, saved.revision);
    } else {
        const triggerRevision = oneShotSchedule(schedule)?.revision;
        const queuedSiblings = rows.filter(peer => peer.rowId !== saved.rowId
            && isQueuedScheduleTarget({ ...peer, value: activeScheduledPost(peer.value, triggerRevision) }));
        const disabling = schedule?.enabled && queuedSiblings.length === 0;
        if (row.siteId !== undefined) {
            if (row.outcome === null && row.brokerPublication) {
                const broker = context.services.actions.cloudSocialSchedule;
                const current = activeScheduledPost(row, oneShotSchedule(schedule)?.revision);
                const pin = current.brokerPublication;
                if (!broker || !pin?.stop) throw refusal('broker_signer_unavailable');
                if (queuedSiblings.length) {
                    if (!schedule) throw refusal('scheduled_automation_required');
                    saved = await removeBrokerScheduleTarget(saved, queuedSiblings, schedule, context);
                } else {
                    await broker.withdraw({ brokerId: pin.brokerId, permission: pin.permission, stop: pin.stop });
                }
            }
            // Home's revision-checked row makes the post unsendable before optional schedule cleanup.
            if (row.outcome === null) {
                try {
                    await store.put({ ...saved.value, outcome: { status: 'cancelled' } }, saved.revision);
                } catch (error) {
                    if (isPluginError(error) && error.code === 'scheduled_post_active') {
                        throw cancellationDuringSend(error.code, error);
                    }
                    throw error;
                }
            }
            if (disabling) {
                try {
                    if (await disableSchedule(schedule.automationId, schedule.revision, context)) throw refusal('approval_required');
                } catch (error) {
                    return { ...receipt, automationError: historyError(error) };
                }
            }
        } else {
            if (disabling && await disableSchedule(schedule.automationId, schedule.revision, context)) throw refusal('approval_required');
            const current = disabling ? await savedPost(saved.rowId, context) : saved;
            if (current.value.outcome === null) await store.put({ ...current.value, outcome: { status: 'cancelled' } }, current.revision);
        }
    }
    return receipt;
}
