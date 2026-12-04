import { randomUUID } from 'node:crypto';
import type { PluginInvocationContext, PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { input } from '@happier-dev/plugin-sdk/automations';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, socialActionId } from './actionIds.js';
import { closed, collection, historyError, jsonValue, parts, recordPublication, selection, text, timestamp } from './postRecords.js';
import { localParts, provider, selectedAccount } from './posting.js';
import { publishThread, validateParts } from './providers.js';
import { asObject, refusal } from './providers/contract.js';

export const scheduleInput = defineProtocolObject({
    account: selection, parts, scheduledAt: timestamp,
    project: defineProtocolObject({ machineId: text, directory: text, workspaceRefId: text.optional() }, closed),
}, closed);
export const fireInput = defineProtocolObject({ scheduledPostId: text, account: selection }, closed);

export const PUBLISH_SCHEDULED = 'publish-scheduled';
export const publishScheduled: Omit<PluginWorkflowContributionV1, 'id'> = {
    title: 'Publish scheduled social post',
    definition: {
        version: 1, defaults: {},
        inputs: [
            { name: 'scheduledPostId', valueType: 'string', required: true },
            { name: 'account', valueType: 'json', required: true },
        ],
        blocks: [{
            kind: 'action', id: 'publish', name: 'Publish scheduled social post',
            actionId: socialActionId(SOCIAL_ACTIONS.scheduledPublish),
            input: { scheduledPostId: input('scheduledPostId'), account: input('account') },
        }],
    },
};

async function savedPost(id: string, context: PluginInvocationContext) {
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
    const { scheduledAt, project, parts: draft } = request;
    const { signal, invokedAtMs, services } = context;
    if (scheduledAt <= invokedAtMs) throw refusal('invalid_input');
    if (context.chosenMachine?.machineId !== project.machineId) throw refusal('scheduled_project_mismatch');
    const account = await selectedAccount(context);
    const adapter = await provider(context, account);
    validateParts(adapter, await localParts(draft, context));
    const scheduledPostId = randomUUID();
    const store = collection(context);
    const saved = await store.put({
        id: scheduledPostId, account, parts: draft, scheduledAt, automationId: null, outcome: null,
    }, { expectedRevision: 'absent', signal });
    const result = await services.actions.execute('workflow.trigger.add', {
        // A catalog target shares its input across triggers. Each post freezes its own copy of this definition.
        target: { kind: 'inline', definition: publishScheduled.definition },
        display: { name: publishScheduled.title, description: 'Publish an approved post from the Social queue.' },
        project, inputs: { scheduledPostId, account },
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

export const scheduledPublicationClaim = { status: 'outcome_unknown', code: 'publish_in_progress' } as const;

export async function fire({ scheduledPostId }: ReturnType<typeof fireInput.parse>, context: PluginInvocationContext) {
    const { signal, caller, invokedAtMs } = context;
    if (caller?.kind !== 'automationRun' || caller.cause.kind !== 'trigger' || caller.cause.triggerKind !== 'schedule') {
        throw refusal('scheduled_automation_required');
    }
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    if (caller.automationId !== row.automationId) throw refusal('scheduled_automation_required');
    if (invokedAtMs < row.scheduledAt) throw refusal('not_due');
    if (row.outcome !== null) throw refusal('already_settled');
    const account = await selectedAccount(context);
    if (!sameQualifiedConnectedAccountRef(account, row.account)) throw refusal('connected_account_not_authorized');
    const store = collection(context);
    const claimed = await store.put({ ...row, outcome: scheduledPublicationClaim }, {
        expectedRevision: saved.revision, signal,
    }).catch(error => {
        if (isPluginError(error) && error.code === 'plugin_collection_conflict') throw refusal('already_settled');
        throw error;
    });
    try {
        const draft = await localParts(row.parts, context, true);
        const outcome = await publishThread(() => provider(context, account), draft);
        return recordPublication(outcome, invokedAtMs, receipt =>
            store.put({ ...row, outcome: receipt }, { expectedRevision: claimed.revision, signal }));
    } catch (error) {
        if (!isPluginError(error) || signal.aborted) throw error;
        const { path } = asObject(error.details);
        const outcome = { status: 'failed', code: error.code, ...(typeof path === 'string' ? { mediaPath: path } : {}) };
        try {
            await store.put({ ...row, outcome }, { expectedRevision: claimed.revision, signal });
        } catch (writeError) {
            throw withSecondaryFailure(error, 'social_history_write_failed', historyError(writeError));
        }
        throw error;
    }
}

export async function listScheduled({ cursor }: { cursor?: string }, context: PluginInvocationContext) {
    const { signal, services } = context;
    const { rows, nextCursor } = await collection(context)
        .query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor }, { signal });
    const projection = rows.some(({ value }) => value.automationId !== null)
        ? await services.actions.execute('workflow.trigger.list', { scope: 'account_inline' }, { signal }) : { sets: [] };
    if (!('sets' in projection)) return projection;
    const automations = new Map(projection.sets.map(set => [set.automationId, set]));
    const items = rows.map(({ value }) => ({
        ...value, automation: value.automationId === null ? null : automations.get(value.automationId) ?? null,
    }));
    return jsonValue.parse({ items, nextCursor: nextCursor ?? null });
}

export async function cancelScheduled({ scheduledPostId }: { scheduledPostId: string }, context: PluginInvocationContext) {
    const { signal, services } = context;
    const { value: row } = await savedPost(scheduledPostId, context);
    if (row.outcome !== null) throw refusal('already_settled');
    if (!row.automationId) throw refusal('scheduled_automation_unavailable');
    const result = await services.actions.execute('workflow.trigger.list', { automationId: row.automationId }, { signal });
    if (!('sets' in result)) return result;
    const current = result.sets.find(set => set.automationId === row.automationId);
    if (!current) throw refusal('scheduled_automation_unavailable');
    if (!current.enabled) return { scheduledPostId, cancelled: true };
    const updated = await services.actions.execute('workflow.trigger.update', {
        automationId: current.automationId, expectedRevision: current.revision, patch: { enabled: false },
    }, { signal });
    return 'set' in updated ? { scheduledPostId, cancelled: true } : updated;
}
