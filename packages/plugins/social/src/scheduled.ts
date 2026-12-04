import { randomUUID } from 'node:crypto';
import type { JsonValue, PluginInvocationContext, PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { input } from '@happier-dev/plugin-sdk/automations';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, socialActionId } from './actionIds.js';
import { draftInput, draftOverrideFields, resolveDraft } from './postDraft.js';
import {
    campaignFields, closed, collection, hashContent, historyError, jsonValue, parts, postRefs, recordedPosts,
    recordPublication, scheduledPublicationClaim, providerOperand, sha256, text, timestamp,
} from './postRecords.js';
import type { ProviderOperand } from './posting.js';
import { provider, publish as publishImmediate, selectedAccount } from './posting.js';
import { hashParts, localParts, requireMediaDigest, snapshotParts } from './media.js';
import { publishThread, validateParts } from './providers.js';
import { asObject, refusal, type Post } from './providers/contract.js';

export const scheduledProject = defineProtocolObject({ machineId: text, directory: text, workspaceRefId: text.optional() }, closed);
export const scheduleInput = defineProtocolObject({
    ...providerOperand, parts, ...draftOverrideFields, scheduledAt: timestamp, ...campaignFields, contentHash: sha256.optional(),
    project: scheduledProject,
}, closed);
export const fireInput = defineProtocolObject({ scheduledPostId: text, ...providerOperand }, closed);
export const updateInput = defineProtocolObject({
    scheduledPostId: text, ...providerOperand, parts: parts.optional(), ...draftOverrideFields,
    ...campaignFields, scheduledAt: timestamp.optional(), contentHash: sha256.optional(),
}, closed);
export const publishInput = defineProtocolObject({
    ...providerOperand, parts, ...draftOverrideFields, ...campaignFields, contentHash: sha256.optional(), scheduledPostId: text.optional(), startIndex: timestamp.optional(),
}, closed);
export const reconcileInput = defineProtocolObject({
    scheduledPostId: text, ...providerOperand,
    resolution: defineProtocolUnion([
        defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown') }, closed),
        defineProtocolObject({ status: defineProtocolLiteral('published'), posts: postRefs }, closed),
        defineProtocolObject({ status: defineProtocolLiteral('failed') }, closed),
    ]),
}, closed);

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
export const publishScheduled = { title: 'Publish scheduled social post', definition: scheduledWorkflow('account') };

export async function savedPost(id: string, context: PluginInvocationContext) {
    const row = await collection(context).get(id, { signal: context.signal });
    if (!row) throw refusal('scheduled_post_not_found');
    return row;
}

function withSecondaryFailure(error: unknown, code: string, details: { code: string }) {
    const original = isPluginError(error) ? error.data : undefined;
    return new PluginError({
        code: 'action_failed', ...original,
        diagnostics: [...(original?.diagnostics ?? []), { code, severity: 'warning', details }],
    }, { cause: error });
}

export async function schedule(request: ReturnType<typeof scheduleInput.parse>, context: PluginInvocationContext) {
    const { scheduledAt, project, campaign, keywordListIds, publicToken } = request;
    const { signal, invokedAtMs, services } = context;
    if (scheduledAt <= invokedAtMs) throw refusal('invalid_input');
    assertScheduledProject(project, context);
    const account = await selectedAccount(context, request);
    const draft = resolveDraft(request.parts, request, account);
    requireMediaDigest(draft, request.contentHash);
    const adapter = await provider(context, account);
    const prepared = await localParts(draft, context, false, project);
    validateParts(adapter, prepared);
    const hashed = await hashParts(draft, prepared);
    const contentHash = hashContent(hashed);
    if (request.contentHash !== undefined && request.contentHash !== contentHash) throw refusal('content_hash_mismatch');
    const frozen = await snapshotParts(hashed, prepared, project, context);
    const scheduledPostId = randomUUID();
    const store = collection(context);
    const saved = await store.put({
        id: scheduledPostId, account, parts: frozen, contentHash, scheduledAt, automationId: null, outcome: null,
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(publicToken === undefined ? {} : { publicToken }),
    }, { expectedRevision: 'absent', signal });
    const inputName = account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    const result = await services.actions.execute('workflow.trigger.add', {
        // A catalog target shares its input across triggers. Each post freezes its own copy of this definition.
        target: { kind: 'inline', definition: scheduledWorkflow(inputName) },
        display: { name: publishScheduled.title, description: 'Publish an approved post from the Social queue.' },
        project, inputs: { scheduledPostId, [inputName]: account },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
    }, { signal }).then(result => {
        if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
        return result;
    }).catch(async error => {
        // An indeterminate trigger creation may still own this row.
        if (!isPluginError(error) || isActionOutcomeUnknownErrorCodeV1(error.code) || signal.aborted) throw error;
        try {
            await store.delete(saved.rowId, { expectedRevision: saved.revision, signal });
        } catch (cleanupError) {
            throw withSecondaryFailure(error, 'social_draft_cleanup_failed', historyError(cleanupError));
        }
        throw error;
    });
    const { automationId, revision } = result.set;
    try {
        await store.put({ ...saved.value, automationId }, { expectedRevision: saved.revision, signal });
    } catch (error) {
        try {
            const disabled = await services.actions.execute('workflow.trigger.update', {
                automationId, expectedRevision: revision, patch: { enabled: false },
            }, { signal });
            if (isPluginActionApprovalRequestCreated(disabled)) throw refusal('approval_required');
        } catch (cleanupError) {
            throw withSecondaryFailure(error, 'social_automation_cleanup_failed', {
                code: isPluginError(cleanupError) ? cleanupError.code : 'action_failed',
            });
        }
        throw error;
    }
    return { scheduledPostId, automationId };
}

export function assertScheduledProject(
    project: ReturnType<typeof scheduledProject.parse>, context: PluginInvocationContext,
) {
    if (context.chosenMachine?.machineId !== project.machineId) throw refusal('scheduled_project_mismatch');
}

async function selectedRowAccount(row: Awaited<ReturnType<typeof savedPost>>['value'], context: PluginInvocationContext, request: ProviderOperand) {
    const account = await selectedAccount(context, request);
    if (!sameQualifiedConnectedAccountRef(account, row.account)) throw refusal('connected_account_not_authorized');
    return account;
}

// Account storage arbitrates dispatch across Machines. This only prevents a local recovery from replacing an active receipt.
const activeSends = new Set<string>();

async function sendSaved(
    saved: Awaited<ReturnType<typeof savedPost>>, context: PluginInvocationContext,
    account: Awaited<ReturnType<typeof selectedAccount>>, previous: readonly Post[] = [], expectedHash?: string,
    manual = false,
) {
    const row = saved.value;
    const { signal, invokedAtMs } = context;
    const store = collection(context);
    const progress: Record<string, JsonValue> = previous.length ? { posts: previous, failedIndex: previous.length } : {};
    const claimed = await store.put({ ...row, outcome: { ...scheduledPublicationClaim, ...progress } }, {
        expectedRevision: saved.revision, signal,
    }).catch(error => {
        if (isPluginError(error) && error.code === 'plugin_collection_conflict') throw refusal('already_settled');
        throw error;
    });
    activeSends.add(row.id);
    let revision = claimed.revision;
    try {
        const remaining = row.parts.slice(previous.length);
        requireMediaDigest(remaining, row.contentHash ?? expectedHash);
        const draft = await localParts(remaining, context, true);
        const hashed = await hashParts(remaining, draft);
        if ((row.contentHash !== undefined && row.contentHash !== hashContent([...row.parts.slice(0, previous.length), ...hashed])) ||
            (expectedHash !== undefined && expectedHash !== row.contentHash && expectedHash !== hashContent(hashed))) {
            throw refusal('content_hash_mismatch');
        }
        if (manual && row.automationId !== null && await disableAutomation(row.automationId, context)) throw refusal('approval_required');
        const outcome = await publishThread(() => provider(context, account), draft, previous, {
            key: row.id,
            async checkpoint(container, posts) {
                const checkpoint = await store.put({ ...row, outcome: {
                    ...scheduledPublicationClaim, ...(posts.length ? { posts, failedIndex: posts.length } : {}), container,
                } }, {
                    expectedRevision: revision, signal,
                });
                revision = checkpoint.revision;
            },
        });
        return await recordPublication(outcome, invokedAtMs, receipt =>
            store.put({ ...row, outcome: receipt }, { expectedRevision: revision, signal }));
    } catch (error) {
        if (!isPluginError(error) || signal.aborted) throw error;
        const { path } = asObject(error.details);
        const outcome = { status: 'failed', code: error.code, ...progress, ...(typeof path === 'string' ? { mediaPath: path } : {}) };
        try {
            await store.put({ ...row, outcome }, { expectedRevision: revision, signal });
        } catch (writeError) {
            throw withSecondaryFailure(error, 'social_history_write_failed', historyError(writeError));
        }
        throw error;
    } finally {
        activeSends.delete(row.id);
    }
}

export async function fire(request: ReturnType<typeof fireInput.parse>, context: PluginInvocationContext) {
    const { scheduledPostId } = request;
    const { caller, invokedAtMs } = context;
    if (caller?.kind !== 'automationRun' || caller.cause.kind !== 'trigger' || caller.cause.triggerKind !== 'schedule') {
        throw refusal('scheduled_automation_required');
    }
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    if (caller.automationId !== row.automationId) throw refusal('scheduled_automation_required');
    if (invokedAtMs < row.scheduledAt) throw refusal('not_due');
    if (row.outcome !== null) throw refusal('already_settled');
    if (caller.cause.evidence.scheduledFor !== row.scheduledAt) throw refusal('scheduled_occurrence_mismatch');
    return sendSaved(saved, context, await selectedRowAccount(row, context, request));
}

export async function publish(request: ReturnType<typeof publishInput.parse>, context: PluginInvocationContext) {
    const { scheduledPostId, startIndex = 0, contentHash } = request;
    if (!scheduledPostId) {
        if (startIndex !== 0) throw refusal('invalid_input');
        return publishImmediate(request, context);
    }
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    const outcome = asObject(row.outcome);
    if (row.outcome !== null && (outcome.status !== 'partial' && outcome.status !== 'failed' || isReconciledFailure(outcome))) {
        throw refusal('already_settled');
    }
    const previous = recordedPosts(outcome);
    const remaining = row.parts.slice(startIndex);
    const requestedDraft = resolveDraft(request.parts, request, row.account);
    if (startIndex !== previous.length || (!pluginJsonValuesEqual(requestedDraft, draftInput(remaining, { includeDelivery: true })) &&
        !pluginJsonValuesEqual(requestedDraft, draftInput(remaining)) &&
        !pluginJsonValuesEqual(requestedDraft, draftInput(remaining, { includeMediaIdentity: false })))) {
        throw refusal('scheduled_parts_mismatch');
    }
    if (contentHash !== undefined && row.contentHash !== undefined && contentHash !== row.contentHash &&
        (startIndex === 0 || contentHash !== hashContent(row.parts.slice(startIndex)))) throw refusal('content_hash_mismatch');
    const account = await selectedRowAccount(row, context, request);
    return sendSaved(saved, context, account, previous, contentHash, true);
}

function isReconciledFailure(outcome: Record<string, unknown>) {
    return outcome.code === 'verified_unsent' || asObject(outcome.cause).code === 'verified_unsent';
}

export async function reconcile(request: ReturnType<typeof reconcileInput.parse>, context: PluginInvocationContext) {
    const { scheduledPostId, resolution } = request;
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    const current = asObject(row.outcome);
    if (activeSends.has(row.id)) throw refusal('publish_in_progress');
    if (current.status !== 'outcome_unknown' && !isReconciledFailure(current) && !(row.outcome === null && row.automationId === null)) {
        throw refusal('already_settled');
    }
    const account = await selectedRowAccount(row, context, request);
    const previous = recordedPosts(current);
    let outcome: JsonValue;
    if (resolution.status === 'published') {
        if (resolution.posts.length !== row.parts.length || previous.some((post, index) => post.id !== resolution.posts[index]?.id)) {
            throw refusal('scheduled_parts_mismatch');
        }
        outcome = { ...resolution, publishedAt: context.invokedAtMs };
    } else if (resolution.status === 'failed') {
        // A provider can confirm late. Keep the known prefix and close the retry path for this row.
        outcome = { status: 'failed', code: 'verified_unsent', posts: previous, failedIndex: previous.length };
    } else {
        const profileUrl = typeof current.profileUrl === 'string' ? current.profileUrl : (await provider(context, account)).info.profileUrl;
        outcome = { status: 'outcome_unknown' as const, posts: previous, failedIndex: previous.length, profileUrl };
    }
    await collection(context).put({ ...row, outcome }, { expectedRevision: saved.revision, signal: context.signal });
    return outcome;
}

export async function listScheduled({ cursor, campaign }: { cursor?: string; campaign?: string }, context: PluginInvocationContext) {
    const { signal, services } = context;
    const { rows: page, nextCursor } = await collection(context)
        .query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor }, { signal });
    const rows = campaign === undefined ? page : page.filter(({ value }) => value.campaign === campaign);
    const projection = rows.some(({ value }) => value.automationId !== null)
        ? await services.actions.execute('workflow.trigger.list', { scope: 'account_inline' }, { signal }) : { sets: [] };
    if (!('sets' in projection)) return projection;
    const automations = new Map(projection.sets.map(set => [set.automationId, set]));
    const items = rows.map(({ value }) => ({
        ...value, parts: draftInput(value.parts), automation: value.automationId === null ? null : automations.get(value.automationId) ?? null,
    }));
    return jsonValue.parse({ items, nextCursor: nextCursor ?? null });
}

async function disableAutomation(automationId: string, context: PluginInvocationContext) {
    const { signal, services } = context;
    const result = await services.actions.execute('workflow.trigger.list', { automationId }, { signal });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    const current = result.sets.find(set => set.automationId === automationId);
    if (!current?.enabled) return;
    const updated = await services.actions.execute('workflow.trigger.update', {
        automationId, expectedRevision: current.revision, patch: { enabled: false },
    }, { signal });
    if (isPluginActionApprovalRequestCreated(updated)) return updated;
}

export async function updateScheduled(request: ReturnType<typeof updateInput.parse>, context: PluginInvocationContext) {
    const { scheduledPostId, scheduledAt, contentHash, campaign, keywordListIds, publicToken } = request;
    const { invokedAtMs, signal, services } = context;
    const editsCopy = request.parts !== undefined || request.overridesByAccount !== undefined || request.overridesByNetwork !== undefined;
    if ((!editsCopy && scheduledAt === undefined && campaign === undefined && keywordListIds === undefined && publicToken === undefined) ||
        (scheduledAt !== undefined && scheduledAt <= invokedAtMs)) throw refusal('invalid_input');
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    const failure = asObject(row.outcome);
    if (failure.code === scheduledPublicationClaim.code) throw refusal('publish_in_progress');
    if (row.outcome !== null && !(editsCopy && failure.status === 'failed' && recordedPosts(failure).length === 0 &&
        (failure.code === 'media_file_missing' || failure.code === 'media_changed' || failure.code === 'media_digest_required'))) throw refusal('already_settled');
    const account = await selectedRowAccount(row, context, request);
    if (!row.automationId) throw refusal('scheduled_automation_required');
    const listed = await services.actions.execute('workflow.trigger.list', { automationId: row.automationId }, { signal });
    if (isPluginActionApprovalRequestCreated(listed)) return listed;
    const automation = listed.sets.find(set => set.automationId === row.automationId);
    const trigger = automation?.triggers.find(trigger => trigger.kind === 'schedule' && trigger.schedule.kind === 'once');
    if (!automation?.enabled || !automation.project || !trigger) throw refusal('scheduled_automation_required');

    let updatedParts = row.parts;
    let updatedHash = row.contentHash;
    if (editsCopy) {
        const adapter = await provider(context, account);
        const attachments = row.parts.flatMap(part => part.media ?? []);
        const edited = resolveDraft(request.parts ?? row.parts, request, account);
        const draft = edited.map(part => ({ ...part, ...(part.media ? { media: part.media.map(media => {
            const retained = attachments.find(saved => saved.path === media.path);
            return retained && (media.sha256 === undefined || media.sha256 === retained.sha256)
                ? { ...retained, ...media, altText: media.altText } : media;
        }) } : {}) }));
        requireMediaDigest(draft, contentHash);
        const prepared = await localParts(draft, context, true, automation.project);
        validateParts(adapter, prepared);
        const hashed = await hashParts(draft, prepared);
        updatedHash = hashContent(hashed);
        if (contentHash !== undefined && contentHash !== updatedHash) throw refusal('content_hash_mismatch');
        updatedParts = await snapshotParts(hashed, prepared, automation.project, context);
    } else if (contentHash !== undefined && contentHash !== updatedHash) throw refusal('content_hash_mismatch');
    const store = collection(context);
    const updated = await store.put({ ...row, parts: updatedParts, contentHash: updatedHash,
        scheduledAt: scheduledAt ?? row.scheduledAt, outcome: null,
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(publicToken === undefined ? {} : { publicToken }),
    }, { expectedRevision: saved.revision, signal });
    if (scheduledAt !== undefined) {
        try {
            const result = await services.actions.execute('workflow.trigger.update', {
                automationId: automation.automationId, triggerId: trigger.id, expectedRevision: automation.revision,
                patch: { enabled: true, trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt } } },
            }, { signal });
            if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
        } catch (error) {
            if (signal.aborted || !isPluginError(error) || isActionOutcomeUnknownErrorCodeV1(error.code)) throw error;
            try {
                await store.put(row, { expectedRevision: updated.revision, signal });
            } catch (rollbackError) {
                throw withSecondaryFailure(error, 'social_schedule_rollback_failed', historyError(rollbackError));
            }
            throw error;
        }
    }
    return { scheduledPostId, scheduledAt: updated.value.scheduledAt, contentHash: updatedHash ?? null };
}

export async function cancelScheduled({ scheduledPostId }: { scheduledPostId: string }, context: PluginInvocationContext) {
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    const outcome = asObject(row.outcome);
    if (outcome.code === scheduledPublicationClaim.code) throw refusal('publish_in_progress');
    if (row.outcome !== null && outcome.status !== 'cancelled') throw refusal('already_settled');
    if (row.automationId === null) {
        await collection(context).delete(saved.rowId, { expectedRevision: saved.revision, signal: context.signal });
    } else {
        if (row.outcome === null) await collection(context).put({ ...row, outcome: { status: 'cancelled' } }, {
            expectedRevision: saved.revision, signal: context.signal,
        });
        try {
            if (await disableAutomation(row.automationId, context)) throw refusal('approval_required');
        } catch (error) {
            return jsonValue.parse({ scheduledPostId, cancelled: true, automationError: historyError(error) });
        }
    }
    return { scheduledPostId, cancelled: true };
}
