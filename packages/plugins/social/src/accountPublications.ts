import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionContract, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError } from '@happier-dev/plugin-sdk/errors';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from './actionIds.js';
import { brokerPublicationReceipt, describeBrokerSocialPart } from './brokerSchedule.js';
import { readSocialBinding, selectedTeamId } from './accountSelection.js';
import { exactComposeAccount, publishComposeResult } from './composePublication.js';
import { draftInput } from './postDraft.js';
import { hashContent } from './postHash.js';
import {
    brokerTextPublicationOutcome, collection, historyError, jsonValue, mimeType, recordPublication, savedPost, sha256, timestamp,
    type SavedPost, type SavedPostValue, type StoredAttachment, type StoredPart,
} from './postRecords.js';
import { activateSchedule, discardPreparedSchedules, readPublicationPress, runCloudPublication, updateScheduleDraft, withSecondaryFailure } from './scheduleAuthoring.js';
import type { ComposeScheduleInput, ComposeScheduleResult, publishInput, ScheduleResult, SingleScheduleInput, updateInput } from './scheduleInputs.js';
import { cloudStore, prepareCloudMediaHandoffs, readSchedule, disableSchedule } from './scheduleState.js';
import { nativeProvider } from './providerRegistry.js';
import { asObject, refusal } from './providers/contract.js';
import type { prepareMedia } from './media.js';
import type { PreparedComputerSchedule, publish as publishOnComputer, updateScheduled as updateOnComputer } from './scheduled.js';

type Context = PluginAccountActionContext;
type PublishInput = ReturnType<typeof publishInput.parse>;
type UpdateInput = ReturnType<typeof updateInput.parse>;
// The host receives qualified identities. ActionContract carries input and result types only.
const child = {
    schedule: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.scheduleOnComputer },
    update: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.scheduledUpdateOnComputer },
    publish: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publishOnComputer },
    capture: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.mediaPrepare },
} as {
    schedule: ActionContract<SingleScheduleInput | ComposeScheduleInput, PreparedComputerSchedule>;
    update: ActionContract<UpdateInput, Awaited<ReturnType<typeof updateOnComputer>>>;
    publish: ActionContract<PublishInput, Awaited<ReturnType<typeof publishOnComputer>>>;
    capture: ActionContract<Parameters<typeof prepareMedia>[0], Awaited<ReturnType<typeof prepareMedia>>>;
};

function publicationId(key: string) {
    const hex = computeSha256HexDigest('happier.social/broker-publication/v1\0' + key);
    const variant = (parseInt(hex[16]!, 16) & 3 | 8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function pressId(context: Context, purpose: string) {
    return context.invocationId === undefined ? globalThis.crypto.randomUUID() : publicationId(`${context.invocationId}:${purpose}`);
}

async function brokerTarget(context: Context, expectedAccount?: QualifiedConnectedAccountRef) {
    if (expectedAccount && expectedAccount.service.pluginId !== SOCIAL_PLUGIN_ID) return null;
    const binding = await readSocialBinding(context, expectedAccount);
    if (binding?.secretLocation !== 'broker' || binding.account.service.pluginId !== SOCIAL_PLUGIN_ID
        || expectedAccount && !sameQualifiedConnectedAccountRef(expectedAccount, binding.account)) return null;
    if (!context.services.actions.cloudSocialSchedule) throw refusal('broker_signer_unavailable');
    return binding.account;
}

async function brokerAttachment(attachment: StoredAttachment, project: SingleScheduleInput['project'] | undefined, context: Context,
    openedBodies?: Map<StoredAttachment, Uint8Array>,
) {
    const { actions } = context.services;
    const { signal } = context;
    let prepared: StoredAttachment;
    if (attachment.artifactId) {
        if (openedBodies && !attachment.artifactRevision) throw refusal('artifact_source_unavailable');
        let bytes: Uint8Array | undefined;
        const opened = await actions.execute('artifact.get', { artifactId: attachment.artifactId,
            ...(attachment.artifactRevision ? { revision: attachment.artifactRevision } : {}) }, {
            signal,
            ...(openedBodies ? { artifactBinaryTransfer: { opened(id, data) {
                if (id === attachment.artifactId) bytes = data;
            } } } : {}),
        });
        if (isPluginActionApprovalRequestCreated(opened)) throw refusal('approval_required');
        if (!opened.artifact) throw refusal('artifact_source_unavailable');
        const { body, revision } = opened.artifact;
        const record = body && typeof body === 'object' && !Array.isArray(body) ? body : undefined;
        const digest = sha256.safeParse(record?.sha256);
        const mediaType = mimeType.safeParse(record?.mime);
        const size = timestamp.safeParse(record?.sizeBytes);
        if (!digest.success || !mediaType.success || !size.success) throw refusal('media_invalid', { path: attachment.path });
        prepared = { ...attachment, artifactRevision: revision, sha256: digest.data, size: size.data, mimeType: mediaType.data };
        if (openedBodies) {
            if (!bytes) throw refusal('artifact_source_unavailable');
            if (bytes.byteLength !== size.data) throw refusal('media_changed', { path: attachment.path });
            openedBodies.set(prepared, bytes);
        }
    } else {
        if (!project) throw refusal('artifact_source_unavailable');
        const captured = await actions.execute(child.capture, { path: attachment.path, project,
            ...(attachment.altText === undefined ? {} : { altText: attachment.altText }) }, { signal, machineId: project.machineId });
        if (isPluginActionApprovalRequestCreated(captured)) throw refusal('approval_required');
        prepared = { ...attachment, ...captured };
    }
    if (!prepared.artifactId || !prepared.artifactRevision) throw refusal('artifact_source_unavailable');
    if (attachment.sha256 !== undefined && attachment.sha256 !== prepared.sha256 ||
        attachment.mimeType !== undefined && attachment.mimeType !== prepared.mimeType ||
        attachment.size !== undefined && attachment.size !== prepared.size) throw refusal('media_changed', { path: attachment.path });
    return prepared;
}

async function brokerParts(draft: readonly StoredPart[], project: SingleScheduleInput['project'] | undefined,
    expectedHash: string | undefined, context: Context, openedBodies?: Map<StoredAttachment, Uint8Array>,
) {
    const parts = await Promise.all(draft.map(async part => ({
        ...part, ...(part.media && { media: await Promise.all(part.media.map(media => brokerAttachment(media, project, context, openedBodies))) }),
    })));
    const contentHash = hashContent(parts);
    if (expectedHash !== undefined && expectedHash !== contentHash) throw refusal('content_hash_mismatch');
    return { parts, contentHash };
}

async function prepareImmediateParts(draft: readonly StoredPart[], expectedHash: string | undefined, context: Context) {
    const openedBodies = new Map<StoredAttachment, Uint8Array>();
    const prepared = await brokerParts(draft, undefined, expectedHash, context, openedBodies);
    const mediaBodies = prepared.parts.flatMap(part => (part.media ?? []).map(media => openedBodies.get(media)!));
    return { ...prepared, mediaBodies };
}

async function brokerDraft(request: Pick<SingleScheduleInput,
    'project' | 'siteId' | 'scheduledAt' | 'parts' | 'contentHash' | 'campaign' | 'keywordListIds' | 'publicToken' | 'attributionSiteId'>,
    account: QualifiedConnectedAccountRef, teamId: string | null, id: string, context: Context,
) {
    const { project, siteId, scheduledAt, campaign, keywordListIds, publicToken, attributionSiteId } = request;
    if (!siteId) throw refusal('cloud_credential_missing');
    if (!nativeProvider(account.service.localId)?.cloudEligible) throw refusal('unsupported_by_provider');
    const { parts, contentHash } = await brokerParts(request.parts, project, request.contentHash, context);
    const value: SavedPostValue = {
        id, account, parts, contentHash, scheduledAt, automationId: null, outcome: null, siteId,
        ...(teamId === null ? {} : { teamId }),
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(publicToken === undefined ? {} : { publicToken }), ...(attributionSiteId === undefined ? {} : { attributionSiteId }),
    };
    const mediaHandoffs = await prepareCloudMediaHandoffs(parts, {
        scheduledPostId: id, scheduledAt, teamId, providerId: account.service.localId,
    }, context);
    return { value, mediaHandoffs };
}

async function rollbackSchedule(result: ComposeScheduleResult, context: Context) {
    const automationId = result.targets[0]?.outcome.automationId;
    if (!automationId) return;
    const automation = await readSchedule(automationId, context);
    if (isPluginActionApprovalRequestCreated(automation)) throw refusal('approval_required');
    if (automation?.enabled && isPluginActionApprovalRequestCreated(await disableSchedule(automationId, automation.revision, context))) {
        throw refusal('approval_required');
    }
    const store = cloudStore(context);
    const cleaned = await Promise.allSettled(result.targets.map(async ({ outcome }) => {
        const row = await savedPost(outcome.scheduledPostId, context);
        await store.delete(row.rowId, row.revision);
    }));
    const failed = cleaned.find(row => row.status === 'rejected');
    if (failed) throw failed.reason;
}

async function activateComputerSchedule(request: SingleScheduleInput | ComposeScheduleInput, context: Context) {
    const { project, scheduledAt, siteId } = request;
    const { signal, services: { actions } } = context;
    const prepared = await actions.execute(child.schedule, request, { signal, machineId: project.machineId });
    if (isPluginActionApprovalRequestCreated(prepared)) throw refusal('approval_required');
    let saved: SavedPost[];
    try {
        signal.throwIfAborted();
        saved = await Promise.all(prepared.rows.map(({ rowId }) => savedPost(rowId, context)));
        signal.throwIfAborted();
    } catch (error) {
        try {
            await discardPreparedSchedules(prepared.rows, siteId, context);
        } catch (cleanup) {
            throw withSecondaryFailure(error, 'social_draft_cleanup_failed', historyError(cleanup));
        }
        throw error;
    }
    const grouped = 'targets' in request;
    const automationId = await activateSchedule({ saved, mediaHandoffs: prepared.mediaHandoffs,
        project, scheduledAt, siteId, teamId: grouped ? request.teamId ?? null : selectedTeamId(request), grouped }, context);
    return saved.map(({ value, rowId }) => ({
        account: value.account, outcome: { status: 'scheduled' as const, scheduledPostId: rowId, automationId },
    }));
}

export function scheduleFromAccount(request: SingleScheduleInput, context: Context): Promise<ScheduleResult>;
export function scheduleFromAccount(request: SingleScheduleInput | ComposeScheduleInput, context: Context): Promise<ScheduleResult | ComposeScheduleResult>;
export async function scheduleFromAccount(request: SingleScheduleInput | ComposeScheduleInput, context: Context) {
    const { project, scheduledAt, siteId } = request;
    if (!('targets' in request)) {
        const account = request.contributedAccount ? null : await brokerTarget(context);
        if (!account) {
            const [scheduled] = await activateComputerSchedule(request, context);
            if (!scheduled) throw refusal('action_failed');
            const { scheduledPostId, automationId } = scheduled.outcome;
            return { scheduledPostId, automationId };
        }
        if (!siteId) throw refusal('cloud_credential_missing');
        if (scheduledAt <= context.invokedAtMs) throw refusal('invalid_input');
        const teamId = selectedTeamId(request);
        const prepared = await brokerDraft(request, account, teamId, pressId(context, 'schedule'), context);
        const automationId = await activateSchedule({ saved: [], pending: [prepared],
            mediaHandoffs: prepared.mediaHandoffs, project, scheduledAt, siteId, teamId, grouped: false }, context);
        return { scheduledPostId: prepared.value.id, automationId };
    }
    const { targets, ...shared } = request;
    const accounts = targets.map(exactComposeAccount);
    if (accounts.some((account, index) => accounts.slice(0, index).some(previous => sameQualifiedConnectedAccountRef(previous, account)))) {
        throw refusal('invalid_input');
    }
    const placements = await Promise.all(accounts.map(account => brokerTarget(context, account)));
    if (!placements.some(Boolean)) return { targets: await activateComputerSchedule(request, context) };
    if (!siteId) throw refusal('cloud_credential_missing');
    if (scheduledAt <= context.invokedAtMs) throw refusal('invalid_input');
    const teamId = request.teamId ?? null;
    const pending = await Promise.all(targets.flatMap((target, index) => placements[index] ?
        [brokerDraft({ ...shared, ...target }, accounts[index]!, teamId, pressId(context, `schedule:${index}`), context)] : []));
    const ordinaryTargets = targets.filter((_, index) => !placements[index]);
    const ordinary = ordinaryTargets.length ? await activateComputerSchedule({ ...shared, targets: ordinaryTargets }, context) : [];
    const saved: SavedPost[] = [];
    let automationId: string;
    try {
        automationId = await activateSchedule({ saved, pending, mediaHandoffs: pending.flatMap(row => row.mediaHandoffs),
            project, scheduledAt, siteId, teamId, grouped: true }, context);
    } catch (error) {
        if (!ordinary.length || !isPluginError(error) || isActionOutcomeUnknownErrorCodeV1(error.code) || context.signal.aborted) throw error;
        try {
            await rollbackSchedule({ targets: ordinary }, context);
        } catch (cleanup) {
            throw withSecondaryFailure(error, 'social_schedule_rollback_failed', historyError(cleanup));
        }
        throw error;
    }
    const brokerResults = saved.map(({ value, rowId }) => ({
        account: value.account, outcome: { status: 'scheduled' as const, scheduledPostId: rowId, automationId },
    }));
    let brokerIndex = 0;
    let ordinaryIndex = 0;
    return { targets: placements.map(broker => broker ? brokerResults[brokerIndex++]! : ordinary[ordinaryIndex++]!) };
}

export async function updateFromAccount(request: UpdateInput, context: Context) {
    const saved = await savedPost(request.scheduledPostId, context);
    if (!saved.value.brokerPublication) return context.services.actions.execute(child.update, request, { signal: context.signal });
    if (!context.services.actions.cloudSocialSchedule) throw refusal('broker_signer_unavailable');
    return updateScheduleDraft(request, context, (draft, options) => brokerParts(draft, options.project, options.contentHash, context), saved);
}

type ComposeTarget = Extract<PublishInput, { targets: unknown }>['targets'][number];

function publishFailure(error: unknown) {
    const code = isPluginError(error) ? error.code : 'action_failed';
    if (isActionOutcomeUnknownErrorCodeV1(code)) return { status: 'outcome_unknown' as const };
    return { status: 'failed' as const, cause: { code,
        ...(isPluginError(error) && error.details !== undefined ? { details: error.details } : {}) },
    };
}

function immediatePublicationSigner(context: Context) {
    const publish = context.services.actions.cloudSocialSchedule?.publish;
    if (!publish) throw refusal('broker_signer_unavailable');
    return publish;
}

async function pressImmediatePublication(
    publish: ReturnType<typeof immediatePublicationSigner>, operationId: string,
    targets: readonly { account: QualifiedConnectedAccountRef; parts: readonly StoredPart[] }[], mediaBodies?: readonly Uint8Array[],
) {
    const receipt = brokerPublicationReceipt.safeParse(await publish({
        operationId,
        targets: targets.map(({ account, parts }) => ({ account, parts: parts.map(describeBrokerSocialPart) })),
        ...(mediaBodies?.length ? { mediaBodies } : {}),
    }));
    if (!receipt.success || receipt.data.operationId !== operationId || receipt.data.targets.length > targets.length) {
        throw refusal('outcome_unknown');
    }
    return receipt.data.targets;
}

function saveImmediatePublication(
    row: Pick<SavedPostValue, 'id' | 'account' | 'parts' | 'contentHash' | 'campaign' | 'keywordListIds' | 'publicToken' | 'attributionSiteId'>,
    outcome: SavedPostValue['outcome'], operationId: string, context: Context,
) {
    const result = asObject(outcome);
    return collection(context).put({
        ...row, parts: draftInput(row.parts), scheduledAt: context.invokedAtMs, automationId: null,
        outcome: result.status === 'failed' || result.status === 'partial' || result.status === 'outcome_unknown'
            ? jsonValue.parse({ ...result, brokerOperationId: operationId }) : outcome,
    }, { expectedRevision: 'absent', signal: context.signal });
}

async function publishGroup(targets: readonly { target: ComposeTarget; index: number }[],
    accounts: readonly QualifiedConnectedAccountRef[], metadata: Omit<Extract<PublishInput, { targets: unknown }>, 'targets'>,
    context: Context,
) {
    const publish = immediatePublicationSigner(context);
    const operationId = pressId(context, 'publish-group');
    const prepared = await Promise.all(targets.map(async ({ target, index }) => ({
        account: accounts[index]!, target,
        ...await prepareImmediateParts(target.parts, target.contentHash, context),
    })));
    const mediaBodies = prepared.flatMap(({ mediaBodies }) => mediaBodies);
    const outcomes = await pressImmediatePublication(publish, operationId, prepared, mediaBodies).then(
        receipts => receipts.map(({ outcome }) => outcome),
        error => {
            const { status } = publishFailure(error);
            if (status !== 'outcome_unknown') throw error;
            return prepared.map(() => ({ status }));
        },
    );
    return Promise.all(prepared.map(async ({ account, parts, target, contentHash }, index) => {
        if (index >= outcomes.length) return { status: 'failed' as const, cause: { code: 'verified_unsent' } };
        const raw = outcomes[index]!;
        const result = asObject(raw);
        const outcome = result.status === 'failed' ? { status: 'failed', cause: { code: result.code } } : result;
        const checked = publishComposeResult.safeParse({ targets: [{ account, outcome }] });
        if (!checked.success) return { status: 'outcome_unknown' as const };
        const targetOutcome = checked.data.targets[0]!.outcome;
        const { campaign, keywordListIds, attributionSiteId } = metadata;
        const { publicToken } = target;
        try {
            await saveImmediatePublication({
                id: publicationId(`${operationId}:${index}`), account, parts, contentHash,
                ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
                ...(publicToken === undefined ? {} : { publicToken }), ...(attributionSiteId === undefined ? {} : { attributionSiteId }),
            }, raw, operationId, context);
            return targetOutcome;
        } catch (error) {
            return { ...targetOutcome, historyError: historyError(error) };
        }
    }));
}

type Immediate = Omit<Extract<PublishInput, { parts: unknown }>, 'scheduledPostId'> & { attributionSiteId?: string };

function readImmediatePublicationOutcome(raw: unknown) {
    const { publishedAt, ...recorded } = asObject(raw);
    if (recorded.status === 'failed' && typeof recorded.code === 'string') throw refusal(recorded.code);
    const outcome = brokerTextPublicationOutcome.safeParse(recorded);
    const time = timestamp.optional().safeParse(publishedAt);
    if (!outcome.success || !time.success || (time.data === undefined && outcome.data.posts.length > 0)) {
        throw refusal('outcome_unknown');
    }
    return { outcome: { ...outcome.data, posts: [...outcome.data.posts] }, publishedAt: time.data };
}

async function continueImmediatePublication(
    request: Extract<PublishInput, { parts: unknown }>, saved: SavedPost, continuationOperationId: string, context: Context,
) {
    const { row } = await readPublicationPress(request, context, saved);
    const continuePublication = context.services.actions.cloudSocialSchedule?.continuePublication;
    if (!continuePublication) throw refusal('broker_signer_unavailable');
    const operationId = publicationId(`${continuationOperationId}:${saved.rowId}:continue`);
    const { parts, mediaBodies } = await prepareImmediateParts(row.parts, row.contentHash, context);
    const [receipt] = await pressImmediatePublication(
        input => continuePublication({ ...input, continuationOperationId }),
        operationId, [{ account: row.account, parts }], mediaBodies,
    );
    if (!receipt) throw refusal('outcome_unknown');
    const { outcome, publishedAt } = readImmediatePublicationOutcome(receipt.outcome);
    return recordPublication(outcome, publishedAt,
        value => collection(context).put({
            ...row,
            outcome: { ...value, brokerOperationId: operationId },
        }, { expectedRevision: saved.revision, signal: context.signal }), row.outcome);
}

async function publishText(request: Immediate, account: QualifiedConnectedAccountRef, context: Context) {
    const provider = nativeProvider(account.service.localId);
    if (request.startIndex) throw refusal('invalid_input');
    if (!provider?.cloudEligible || provider.requiresMedia || provider.requiresArticleTitle
        || request.parts.some(part => part.article || part.media?.length)) throw refusal('unsupported_by_provider');
    const publish = immediatePublicationSigner(context);
    const { parts, contentHash } = await brokerParts(request.parts, undefined, request.contentHash, context);
    const { invocationId } = context;
    const operationId = invocationId === undefined ? pressId(context, 'publish') : publicationId(invocationId);
    const [receipt] = await pressImmediatePublication(publish, operationId, [{ account, parts }]);
    if (!receipt) throw refusal('verified_unsent');
    const { outcome, publishedAt } = readImmediatePublicationOutcome(receipt.outcome);
    const { campaign, keywordListIds, publicToken, attributionSiteId } = request;
    return recordPublication(outcome, publishedAt, value =>
        saveImmediatePublication({
            id: operationId, account, parts,
            ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
            ...(publicToken === undefined ? {} : { publicToken }), ...(attributionSiteId === undefined ? {} : { attributionSiteId }),
            ...(request.contentHash === undefined ? {} : { contentHash }),
        }, value, operationId, context));
}

export async function publishFromAccount(request: PublishInput, context: Context): Promise<JsonValue> {
    const { actions } = context.services;
    const options = { signal: context.signal };
    if ('targets' in request) {
        const { targets, ...metadata } = request;
        const accounts = targets.map(exactComposeAccount);
        const placements = await Promise.all(accounts.map(account => brokerTarget(context, account)));
        const brokerTargets = targets.flatMap((target, index) => placements[index] ? [{ target, index }] : []);
        if (!brokerTargets.length) return actions.execute(child.publish, request, options);
        const ordinary = targets.filter((_, index) => !placements[index]);
        const ordinaryPublish = ordinary.length ? actions.execute(child.publish, { ...metadata, targets: ordinary }, options)
            .then(result => publishComposeResult.parse(result).targets)
            .catch(error => accounts.flatMap((account, index) => placements[index] ? [] : [{ account, outcome: publishFailure(error) }])) : [];
        const [broker, inComputer] = await Promise.all([
            publishGroup(brokerTargets, accounts, metadata, context).catch(error => brokerTargets.map(() => publishFailure(error))),
            ordinaryPublish,
        ]);
        let brokerIndex = 0;
        let ordinaryIndex = 0;
        return jsonValue.parse({ targets: placements.map((isBroker, index) => isBroker
            ? { account: accounts[index]!, outcome: broker[brokerIndex++]! }
            : inComputer[ordinaryIndex++]!) });
    }
    if (!request.scheduledPostId) {
        const account = request.contributedAccount ? null : await brokerTarget(context);
        return account ? publishText(request, account, context)
            : actions.execute(child.publish, request, options);
    }
    const saved = await savedPost(request.scheduledPostId, context);
    if (!saved.value.brokerPublication) {
        const { brokerOperationId } = asObject(saved.value.outcome);
        return saved.value.automationId === null && typeof brokerOperationId === 'string'
            ? continueImmediatePublication(request, saved, brokerOperationId, context)
            : actions.execute(child.publish, request, options);
    }
    if (!actions.cloudSocialSchedule?.preparePress) throw refusal('broker_signer_unavailable');
    return runCloudPublication(await readPublicationPress(request, context, saved), context, pressId(context, 'publish-now'));
}
