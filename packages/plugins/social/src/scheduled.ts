import { randomUUID } from 'node:crypto';
import type { JsonValue, PluginInvocationContext, PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1, isPluginActionApprovalRequestCreated,
    SOCIAL_SCHEDULED_POST_ACTION_V1, type ActionExecutionOptions, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { input } from '@happier-dev/plugin-sdk/automations';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolUnion, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, socialActionId } from './actionIds.js';
import { draftInput } from './postDraft.js';
import { hashContent } from './postHash.js';
import {
    campaignFields, cloudCredential, closed, collection, historyError, isReconciledFailure, isSocialQueuePost, jsonValue, parts, postRefs, publicationFields, readScheduledPostHistoryPage, recordedPosts, recordedPublicationTime,
    recordPublication, retainedScheduledPublication, savedPost, scheduledDraftContent, scheduledPosts, scheduledProject, scheduledPublicationClaim,
    selectedScheduledDraft, selectedScheduledOutcome, providerOperand, selection, sha256, text, timestamp, validatedCalendarDayFilter, withScheduledDraft, withScheduledOutcome, type ScheduledCalendarRange,
} from './postRecords.js';
import type { ProviderOperand } from './posting.js';
import { socialCalendarDate } from './postDates.js';
import { provider, publish as publishImmediate, publishCompose, selectedAccount } from './posting.js';
import { composeAccount, composeTarget, exactComposeAccount, publishComposeInput } from './composePublication.js';
import { hashParts, localParts, requireMediaDigest, snapshotParts } from './media.js';
import { publishThread, resumeRetainedPublication, validateParts, type PublishOutcome } from './providers.js';
import { asObject, refusal, type Adapter, type Part, type Post } from './providers/contract.js';
import type { SavedPost, SavedPostValue, StoredPart } from './postRecords.js';
import { nativeProvider } from './providerRegistry.js';
type ScheduledMediaHandoff = Parameters<NonNullable<NonNullable<NonNullable<ActionExecutionOptions['artifactBinaryTransfer']>['scheduledMediaHandoff']>['prepared']>>[0];

const scheduleFields = {
    scheduledAt: timestamp, ...publicationFields,
    project: scheduledProject, siteId: text.optional(),
};
const singleScheduleInput = defineProtocolObject({
    ...scheduleFields, ...providerOperand, parts, contentHash: sha256.optional(),
    cloudCredential: cloudCredential.optional(),
}, closed);
const composeScheduleInput = defineProtocolObject({
    ...scheduleFields, teamId: text.optional(),
    targets: defineProtocolArray(composeTarget({ parts, contentHash: sha256.optional(), publicToken: text.optional(),
        cloudCredential: cloudCredential.optional() }), { minItems: 1 }),
}, closed);
export const scheduleInput = defineProtocolUnion([singleScheduleInput, composeScheduleInput]);

const singleFireInput = defineProtocolObject({ scheduledPostId: text, ...providerOperand }, closed);
const scheduledTargetsSchema = defineProtocolArray(composeTarget({ scheduledPostId: text }), { minItems: 1 });
type ScheduledTargets = ReturnType<typeof scheduledTargetsSchema.parse>;
const composeFireInput = defineProtocolObject({ targets: scheduledTargetsSchema }, closed);
export const fireInput = defineProtocolUnion([singleFireInput, composeFireInput]);

export const nextSlotInput = defineProtocolObject({
    targets: defineProtocolArray(composeAccount, { minItems: 1 }), timeZone: text,
    preferredTimes: defineProtocolArray(text, { minItems: 1 }), excludeScheduledPostId: text.optional(),
    /** The start of the day the person chose; absent, the search starts now. */
    notBefore: timestamp.optional(),
}, closed);
export const updateInput = defineProtocolObject({
    scheduledPostId: text, ...providerOperand, parts: parts.optional(),
    expectedRevision: timestamp.optional(),
    ...campaignFields, scheduledAt: timestamp.optional(), contentHash: sha256.optional(), cloudCredential: cloudCredential.optional(),
}, closed);
const publishSingleInput = defineProtocolObject({
    ...providerOperand, parts, ...campaignFields, contentHash: sha256.optional(), scheduledPostId: text.optional(), startIndex: timestamp.optional(),
}, closed);
export const publishInput = defineProtocolUnion([publishSingleInput, publishComposeInput]);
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
const publishScheduledTitle = 'Publish scheduled social post';
export const publishScheduled = { title: { key: 'plugin.social.workflows.publishScheduled.title', fallback: publishScheduledTitle }, definition: scheduledWorkflow('account') };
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

type SingleScheduleInput = ReturnType<typeof singleScheduleInput.parse>;
type ComposeScheduleInput = ReturnType<typeof composeScheduleInput.parse>;
type ScheduleResult = { scheduledPostId: string; automationId: string };
type ScheduleTargetOutcome = { status: 'scheduled' } & ScheduleResult;
type TargetFailure =
    | { status: 'failed'; cause: { code: string; details?: JsonValue } }
    | { status: 'outcome_unknown' };
type ComposeScheduleResult = { targets: { account: QualifiedConnectedAccountRef; outcome: ScheduleTargetOutcome }[] };

function cloudStore(context: PluginInvocationContext) {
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

function postStore(context: PluginInvocationContext, value: SavedPostValue) {
    if (value.siteId !== undefined) return cloudStore(context);
    const store = collection(context);
    return {
        put: (next: SavedPostValue, expectedRevision: number) => store.put(next, { expectedRevision, signal: context.signal }),
        delete: (id: string, expectedRevision: number) => store.delete(id, { expectedRevision, signal: context.signal }),
    };
}

function withSecondaryFailure(error: unknown, code: string, details: { code: string }) {
    const original = isPluginError(error) ? error.data : undefined;
    return new PluginError({
        code: 'action_failed', ...original,
        diagnostics: [...(original?.diagnostics ?? []), { code, severity: 'warning', details }],
    }, { cause: error });
}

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

async function savePreparedSchedule({ value }: Awaited<ReturnType<typeof prepareScheduleTarget>>,
    teamId: string | null, context: PluginInvocationContext) {
    return value.siteId === undefined
        ? collection(context).put(value, { expectedRevision: 'absent', signal: context.signal })
        : cloudStore(context).create(value, teamId);
}

function scheduledTarget({ value }: SavedPost): ScheduledTargets[number] {
    return value.account.service.pluginId === SOCIAL_PLUGIN_ID
        ? { scheduledPostId: value.id, account: value.account }
        : { scheduledPostId: value.id, contributedAccount: value.account };
}

async function activateSchedule({ saved, mediaHandoffs, scheduledAt, project, siteId, teamId, grouped }: Readonly<{
    saved: readonly [SavedPost, ...SavedPost[]];
    mediaHandoffs: ScheduledMediaHandoff[];
    scheduledAt: number;
    project: SingleScheduleInput['project'];
    siteId?: string;
    teamId: string | null;
    grouped: boolean;
}>, context: PluginInvocationContext) {
    const { signal, services } = context;
    const { id: scheduledPostId, account } = saved[0].value;
    const inputName = account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    const scheduledTargets = saved.map(scheduledTarget);
    const additionalScheduledPostIds = scheduledTargets.slice(1).map(target => target.scheduledPostId);
    const result = await services.actions.execute('workflow.trigger.add', {
        // A catalog target shares its input across triggers. Each post freezes its own copy of this definition.
        target: { kind: 'inline', definition: grouped ? scheduledComposeWorkflow() : scheduledWorkflow(inputName) },
        display: { name: publishScheduledTitle, description: 'Publish an approved post from the Social queue.' },
        project, inputs: grouped ? { targets: scheduledTargets } : { scheduledPostId, [inputName]: account },
        ...(siteId === undefined ? {} : { cloudGrowth: { siteId, teamId, jobKind: 'social_publish' as const, scheduledPostId, mediaHandoffs,
            ...(additionalScheduledPostIds.length ? { additionalScheduledPostIds } : {}) } }),
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
    }, { signal }).then(result => {
        if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
        return result;
    }).catch(async error => {
        // An indeterminate trigger creation may still own this row.
        if (!isPluginError(error) || isActionOutcomeUnknownErrorCodeV1(error.code) || signal.aborted) throw error;
        const cleaned = await Promise.allSettled(saved.map(row => postStore(context, row.value).delete(row.rowId, row.revision)));
        const failed = cleaned.find(row => row.status === 'rejected');
        throw failed ? withSecondaryFailure(error, 'social_draft_cleanup_failed', historyError(failed.reason)) : error;
    });
    const { automationId, revision } = result.set;
    try {
        for (const row of saved) {
            await postStore(context, row.value).put({ ...row.value, automationId }, row.revision);
        }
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
    return automationId;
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

export function schedule(request: SingleScheduleInput, context: PluginInvocationContext): Promise<ScheduleResult>;
export function schedule(request: SingleScheduleInput | ComposeScheduleInput, context: PluginInvocationContext): Promise<ScheduleResult | ComposeScheduleResult>;
export async function schedule(request: SingleScheduleInput | ComposeScheduleInput, context: PluginInvocationContext) {
    assertScheduleRequest(request, context);
    const { project, scheduledAt, siteId } = request;
    if (!('targets' in request)) {
        const teamId = selectedTeamId(request);
        const account = await selectedAccount(context, request);
        const prepared = await prepareScheduleTarget(request, account, teamId, context);
        const saved = await savePreparedSchedule(prepared, teamId, context);
        const automationId = await activateSchedule({ saved: [saved], mediaHandoffs: prepared.mediaHandoffs,
            project, scheduledAt, siteId, teamId, grouped: false }, context);
        return { scheduledPostId: saved.rowId, automationId };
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
    const [first, ...others] = saved;
    if (!first) throw refusal('invalid_input');
    const automationId = await activateSchedule({ saved: [first, ...others],
        mediaHandoffs: preparedRows.flatMap(row => row.mediaHandoffs), project, scheduledAt, siteId, teamId, grouped: true }, context);
    return { targets: saved.map(({ value, rowId }) => ({
        account: value.account, outcome: { status: 'scheduled', scheduledPostId: rowId, automationId },
    })) } satisfies ComposeScheduleResult;
}

const MAX_CLOUD_MEDIA_HANDOFF_CONCURRENCY = 6;

async function prepareCloudMediaHandoffs(
    parts: readonly StoredPart[], binding: { scheduledPostId: string; scheduledAt: number; teamId: string | null; providerId: string },
    context: PluginInvocationContext,
): Promise<ScheduledMediaHandoff[]> {
    const attachments = parts.flatMap(part => part.media ?? []);
    if (attachments.length === 0) return [];
    const requesterAccountId = context.requesterAccount?.accountId;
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

export function assertScheduledProject(
    project: ReturnType<typeof scheduledProject.parse>, context: PluginInvocationContext,
) {
    if (context.chosenMachine?.machineId !== project.machineId) throw refusal('scheduled_project_mismatch');
}

function selectedTeamId(request: ProviderOperand): string | null {
    if (request.account === undefined) return null;
    const selected = selection.parse(request.account);
    return 'teamId' in selected && typeof selected.teamId === 'string' ? selected.teamId : null;
}

async function selectedRowAccount(row: Awaited<ReturnType<typeof savedPost>>['value'], context: PluginInvocationContext, request: ProviderOperand) {
    const account = await selectedAccount(context, request);
    if (!sameQualifiedConnectedAccountRef(account, row.account)) throw refusal('connected_account_not_authorized');
    if (row.siteId !== undefined && selectedTeamId(request) !== (row.teamId ?? null)) {
        throw refusal('connected_account_not_authorized');
    }
    return account;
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
    const progress: Record<string, JsonValue> = {
        ...(previous.length ? { posts: previous, failedIndex: previous.length } : {}),
        ...(resume ? { container: resume } : {}),
    };
    await writeOutcome({ ...scheduledPublicationClaim, ...progress }).catch(error => {
        if (isPluginError(error) && error.code === 'plugin_collection_conflict') throw refusal('already_settled');
        throw error;
    });
    activeSends.add(row.id);
    try {
        if (resume) {
            const adapter = await execution.acquireProvider(row.account, signal, publication).catch(async error => {
                if (!isPluginError(error) || error.code !== 'reconnect_required' || signal.aborted) throw error;
                const prior = initialOutcome !== null && typeof initialOutcome === 'object' && !Array.isArray(initialOutcome)
                    ? initialOutcome : {};
                try {
                    await writeOutcome({ ...prior, status: 'outcome_unknown', code: error.code, ...progress });
                } catch (writeError) {
                    throw withSecondaryFailure(error, 'social_history_write_failed', historyError(writeError));
                }
                throw error;
            });
            let retained = resume;
            const lookup = await resumeRetainedPublication(adapter, resume, signal, async container => {
                await writeOutcome({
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
            return await recordPublication(recovered, invokedAtMs, writeOutcome);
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
                await writeOutcome({
                    ...scheduledPublicationClaim, ...(posts.length ? { posts, failedIndex: posts.length } : {}), container,
                });
            },
        });
        return await recordPublication(outcome, invokedAtMs, writeOutcome);
    } catch (error) {
        if (!isPluginError(error) || signal.aborted || (resume && error.code !== 'verified_unsent')) throw error;
        const { path } = asObject(error.details);
        const outcome = { status: 'failed', code: error.code, ...progress, ...(typeof path === 'string' ? { mediaPath: path } : {}) };
        try {
            await writeOutcome(outcome);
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
    const outcome = asObject(value);
    if (outcome.status === 'published') return { status: 'published' as const, posts: recordedPosts(outcome) };
    if (outcome.status === 'failed') throw refusal(typeof outcome.code === 'string' ? outcome.code : 'action_failed');
    if (outcome.status === 'partial') throw refusal('social_partial');
    if (outcome.status === 'outcome_unknown' && !retainedScheduledPublication(value)) throw refusal('cloud_effect_outcome_unknown');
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
        if (settled) return settled;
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

async function fireTarget(request: ReturnType<typeof singleFireInput.parse>, context: PluginInvocationContext,
    admittedAccount?: QualifiedConnectedAccountRef) {
    const { scheduledPostId } = request;
    const { caller, invokedAtMs } = context;
    if (caller?.kind !== 'automationRun' || caller.cause.kind !== 'trigger' || caller.cause.triggerKind !== 'schedule') {
        throw refusal('scheduled_automation_required');
    }
    const saved = await savedPost(scheduledPostId, context);
    const row = saved.value;
    if (row.siteId !== undefined) throw refusal('scheduled_automation_required');
    if (caller.automationId !== row.automationId) throw refusal('scheduled_automation_required');
    if (admittedAccount) {
        if (!sameQualifiedConnectedAccountRef(admittedAccount, row.account)) throw refusal('connected_account_not_authorized');
        if (asObject(row.outcome).status === 'cancelled') return { status: 'cancelled' as const };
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
    if (!('targets' in request)) return fireTarget(request, context);
    context.signal.throwIfAborted();
    const accounts = request.targets.map(exactComposeAccount);
    // Each target owns an independent saved row, CAS claim, and per-row idempotency key.
    const settled = await Promise.allSettled(request.targets.map(async (target, index) => {
        context.signal.throwIfAborted();
        const account = accounts[index]!;
        const outcome = await fireTarget(target, context, account);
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
    if (row.siteId !== undefined) {
        if (row.automationId === null) throw refusal('scheduled_automation_required');
        const receipt = await context.services.actions.execute('workflow.trigger.run_now', {
            automationId: row.automationId, idempotencyKey: randomUUID(), scheduledSocialPostId: scheduledPostId,
            scheduledSocialDraftRevision: reviewedRevision,
        }, { signal: context.signal });
        if (isPluginActionApprovalRequestCreated(receipt)) return receipt;
        return jsonValue.parse({ scheduledPostId, runId: receipt.run.id });
    }
    return sendSaved({ ...saved, value: row }, localExecution(context, row), previous, contentHash, true, undefined, undefined, draftRevision);
}

export function canReconcileScheduledPostOutcome(outcome: JsonValue | null): boolean {
    if (outcome === null) return false;
    const current = asObject(outcome);
    return current.status === 'outcome_unknown' || isReconciledFailure(current);
}

/** A failed send with no provider effect can be edited and scheduled again. */
export function canEditFailedScheduledPost(outcome: JsonValue | null): boolean {
    const failure = asObject(outcome);
    return failure.status === 'failed' && recordedPosts(failure).length === 0 &&
        (failure.code === 'media_file_missing' || failure.code === 'media_changed' || failure.code === 'media_digest_required');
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
    await postStore(context, row).put(withScheduledOutcome(row, outcome, draftRevision), saved.revision);
    return outcome;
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

function oneShotSchedule(set: PluginActionResultById['workflow.trigger.list']['sets'][number] | undefined) {
    return set?.triggers.filter(trigger => trigger.kind === 'schedule').find(trigger => trigger.schedule.kind === 'once');
}

function activeScheduledPost(value: SavedPostValue, triggerRevision: number | undefined): SavedPostValue {
    if (triggerRevision === undefined || !value.approvedDrafts || asObject(value.outcome).status === 'cancelled') return value;
    const draft = selectedScheduledDraft(value, triggerRevision);
    return draft ? { ...withScheduledDraft(value, draft), outcome: selectedScheduledOutcome(value, triggerRevision) } : value;
}

/** The copy and result the post's schedule would use, so sending or settling by hand and the schedule agree on one result. */
async function currentPublication(value: SavedPostValue, context: PluginInvocationContext, cloudRunNowPostId?: string) {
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

async function readSchedule(automationId: string, context: PluginInvocationContext) {
    const result = await context.services.actions.execute('workflow.trigger.list', { automationId }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    return result.sets.find(set => set.automationId === automationId);
}

async function scheduleRows(targets: unknown, selected: SavedPost, context: PluginInvocationContext) {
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

function isQueuedScheduleTarget({ value }: SavedPost) {
    return value.outcome === null;
}

function participatesInScheduleMove(row: SavedPost, selected: SavedPost) {
    const { outcome } = row.value;
    return asObject(outcome).status !== 'cancelled'
        && (selected.value.siteId === undefined || row.rowId === selected.rowId || isQueuedScheduleTarget(row)
            || asObject(outcome).code === scheduledPublicationClaim.code);
}

async function disableSchedule(automationId: string, revision: number, context: PluginInvocationContext) {
    const updated = await context.services.actions.execute('workflow.trigger.update', {
        automationId, expectedRevision: revision, patch: { enabled: false },
    }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(updated)) return updated;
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
    const { scheduledPostId, scheduledAt, contentHash, campaign, keywordListIds, publicToken, cloudCredential: selectedCredential } = request;
    const { invokedAtMs, signal, services } = context;
    const editsCopy = request.parts !== undefined;
    if ((!editsCopy && scheduledAt === undefined && campaign === undefined && keywordListIds === undefined && publicToken === undefined && selectedCredential === undefined) ||
        (scheduledAt !== undefined && scheduledAt <= invokedAtMs)) throw refusal('invalid_input');
    const saved = await savedPost(scheduledPostId, context);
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
    if (row.outcome !== null && !(editsCopy && canEditFailedScheduledPost(row.outcome))) throw refusal('already_settled');
    const account = await selectedRowAccount(row, context, request);
    if (row.publicToken !== undefined && publicToken !== undefined && row.publicToken !== publicToken) {
        throw refusal('invalid_input');
    }
    if (!automation?.enabled || (!row.siteId && !automation.project) || !trigger) throw refusal('scheduled_automation_required');

    let updatedParts = row.parts;
    let updatedHash = row.contentHash;
    if (request.parts !== undefined) {
        const adapter = await provider(context, account);
        const attachments = row.parts.flatMap(part => part.media ?? []);
        const draft = request.parts.map(part => ({ ...part, ...(part.media ? { media: part.media.map(media => {
            const retained = attachments.find(saved => saved.path === media.path);
            if (!retained || (media.sha256 !== undefined && media.sha256 !== retained.sha256)) return media;
            const { altText: _previousAltText, ...retainedReceipt } = retained;
            const { altText, ...updatedMedia } = media;
            return { ...retainedReceipt, ...updatedMedia, ...(altText === undefined ? {} : { altText }) };
        }) } : {}) }));
        if (row.siteId !== undefined && draft.some(part => part.media?.some(media => !media.artifactId || !media.artifactRevision))) {
            throw refusal('artifact_source_unavailable');
        }
        requireMediaDigest(draft, contentHash);
        const project = automation.project?.machineId === undefined ? undefined : automation.project;
        const prepared = await localParts(draft, context, true, project);
        validateParts(adapter, prepared);
        const hashed = await hashParts(draft, prepared);
        updatedHash = hashContent(hashed);
        if (contentHash !== undefined && contentHash !== updatedHash) throw refusal('content_hash_mismatch');
        updatedParts = await snapshotParts(hashed, prepared, project, context);
        if (row.siteId !== undefined && updatedParts.some(part => part.media?.some(media => !media.artifactId || !media.artifactRevision))) {
            throw refusal('artifact_source_unavailable');
        }
    } else if (contentHash !== undefined && contentHash !== updatedHash) throw refusal('content_hash_mismatch');
    const store = postStore(context, row);
    const next = { ...row, parts: updatedParts,
        ...(updatedHash === undefined ? {} : { contentHash: updatedHash }),
        scheduledAt: scheduledAt ?? (trigger.schedule.kind === 'once' ? trigger.schedule.scheduledAt : row.scheduledAt), outcome: null,
        ...(selectedCredential === undefined ? {} : { cloudCredential: selectedCredential }),
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(publicToken === undefined ? {} : { publicToken }),
    };
    let updated: SavedPost = saved;
    if (activatesDraft) {
        const nextTriggerRevision = trigger.revision + 1;
        const rows = await scheduleRows(boundTargets, saved, context);
        // Pin the edited member first so an interruption leaves the intended copy available to compare on retry.
        // Leave the trigger's target order intact. Home still retains settled siblings as they are.
        const drafts = [saved, ...rows.filter(peer => peer.rowId !== saved.rowId)]
            .filter(member => participatesInScheduleMove(member, saved)).map(previous => {
            const value = previous.value;
            const currentDraft = selectedScheduledDraft(value, trigger.revision);
            if (!currentDraft) throw refusal('scheduled_post_revision_conflict');
            const currentOutcome = selectedScheduledOutcome(value, trigger.revision);
            if (asObject(currentOutcome).code === scheduledPublicationClaim.code) throw refusal('publish_in_progress');
            const isEdited = previous.rowId === saved.rowId;
            const pending = isEdited ? pendingEdit : boundTargets === undefined ? undefined
                : value.approvedDrafts?.find(draft => draft.triggerRevision === nextTriggerRevision);
            const nextDraft = isEdited ? next : {
                ...withScheduledDraft(value, currentDraft), scheduledAt: next.scheduledAt, outcome: currentOutcome,
            };
            const nextRevisionDraft = {
                triggerRevision: nextTriggerRevision, ...scheduledDraftContent(nextDraft),
                ...(nextDraft.outcome === null ? {} : { outcome: nextDraft.outcome }),
            };
            if (pending && !pluginJsonValuesEqual(pending, nextRevisionDraft)) throw refusal('scheduled_post_revision_conflict');
            const approvedDrafts = [...(value.approvedDrafts?.map(draft =>
                draft.triggerRevision === trigger.revision ? { ...draft, outcome: currentOutcome } : draft) ?? [{
                triggerRevision: trigger.revision, ...currentDraft, outcome: currentOutcome,
            }]).filter(draft => draft.triggerRevision !== nextTriggerRevision), nextRevisionDraft];
            return { previous, nextDraft, approvedDrafts, pending };
        });
        // A pending peer can confirm the time of a move, but cannot approve new copy for this member.
        if (!pendingEdit && drafts.some(draft => draft.pending)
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
            const [anchor, ...additional] = rows.map(({ rowId }) => rowId);
            const result = await services.actions.execute('workflow.trigger.update', {
                automationId: automation.automationId, triggerId: trigger.id, expectedRevision: automation.revision,
                patch: { enabled: true,
                    trigger: { kind: 'schedule' as const, schedule: { kind: 'once' as const, scheduledAt: nextScheduledAt }, advanceRevision: true as const },
                    ...(row.siteId === undefined ? {} : { cloudGrowth: { siteId: row.siteId, teamId: row.teamId ?? null,
                        jobKind: 'social_publish' as const, scheduledPostId: anchor!, mediaHandoffs,
                        ...(additional.length ? { additionalScheduledPostIds: additional } : {}) } }),
                },
            }, { signal });
            if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
            activatedTriggerRevision = result.triggerRevision;
        } catch (error) {
            if (signal.aborted || !isPluginError(error) || isActionOutcomeUnknownErrorCodeV1(error.code)) throw error;
            const results = await Promise.allSettled(staged.filter(stage => stage.written).map(({ previous, updated }) =>
                store.put(previous.value, updated.revision)));
            const failed = results.find(result => result.status === 'rejected');
            throw failed ? withSecondaryFailure(error, 'social_schedule_rollback_failed', historyError(failed.reason)) : error;
        }
        if (activatedTriggerRevision !== nextTriggerRevision) throw refusal('scheduled_post_revision_conflict');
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
        ...(request.expectedRevision !== undefined && request.parts !== undefined
            ? { revision: updated.revision, inverseParts: draftInput(row.parts) } : {}),
    };
}

function cancellationDuringSend(code: 'scheduled_post_active' | 'publish_in_progress', cause?: PluginError) {
    return new PluginError({ ...cause?.data, code, message: 'Sending has already started. This post can’t be cancelled.' },
        cause ? { cause } : undefined);
}

export async function cancelScheduled({ scheduledPostId }: { scheduledPostId: string }, context: PluginInvocationContext) {
    const saved = await savedPost(scheduledPostId, context);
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
        const hasQueuedSibling = rows.some(row => row.rowId !== saved.rowId && isQueuedScheduleTarget(row));
        const disabling = schedule?.enabled && !hasQueuedSibling;
        if (row.siteId !== undefined) {
            // Home's revision-checked row makes the post unsendable before optional schedule cleanup.
            if (row.outcome === null) {
                try {
                    await store.put({ ...row, outcome: { status: 'cancelled' } }, saved.revision);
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
