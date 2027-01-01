import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import { SessionIdSchema, type ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { formatConversationPullRequestUrlV1, SessionPullRequestWatchInputV1Schema, SessionPullRequestWatchReadResultV1Schema,
    SessionPullRequestWatchListResultV1Schema, resolveSessionPullRequestLinksV1,
    type ConversationBindingV1, type SessionPullRequestWatchReadResultV1, type SessionPullRequestWatchResultV1,
} from '@happier-dev/channels-protocol/v1';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_INDEX_ID, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { isChannelStateJsonRecord, readConversationBindingUpdateRow, readConversationConnectionUpdateRow,
    updateConversationBindingPolicyInAccountCollection, type ChannelStateRow } from './accountLocalBindingPolicy.js';
import { readAccountSessionPullRequestRelation, readSessionPullRequestBindingRows, readSessionPullRequestMembership } from './sessionPullRequestBindings.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';
import { SESSION_PULL_REQUEST_OFF_POLICY, SESSION_PULL_REQUEST_WATCH_ARCHIVE_SETTING, continueSessionPullRequestFixProgress, isSessionPullRequestFixMode, isSessionPullRequestFixSequenceExhausted, readSessionPullRequestWatchPolicy } from './sessionPullRequestWatchPolicy.js';
import { readSessionPullRequestLatestUpdateForBinding } from './sessionPullRequestLatestUpdate.js';
import { observeConversationSessionCollections } from './sessionCollectionObservation.js';
import type { PluginAccountStorageConsumerContext } from '@happier-dev/plugin-sdk/storage';
import { deliverSessionPullRequestConfiguredFix } from './sessionPullRequestWatchConfiguredFix.js';
import { readSessionPullRequestProvider } from './providerContributions.js';
import type { SessionPullRequestProvider } from './sessionPullRequestProvider.js';
import { takeInMessagesOnMachine } from './workIntake.js';
import { readVisitorTextChoice, visitorTextApprovalProfileId } from './pullRequestVisitorText.js';

/** The authored declaration and its portable entry select one exact activation target. */
export const SESSION_PULL_REQUEST_WATCH_ACCOUNT_EXECUTION_V1 = { target: 'account', account: {
    artifactId: 'channels-account-runtime', exportName: 'activate',
} } as const;

export type SessionPullRequestWatchContext = PluginAccountStorageConsumerContext & Readonly<{
    services: Pick<PluginAccountActionContext['services'], 'actions' | 'settings' | 'targetedContributions'>;
    signal: AbortSignal; invokedAtMs: number;
}>;

async function readSessionAutomaticFixRounds(sessionId: string, context: SessionPullRequestWatchContext): Promise<number | null> {
    let rounds: number | null | undefined;
    const status = await context.services.actions.execute('session.status.get', { sessionId, live: false }, {
        signal: context.signal, refuseOnApprovalRequired: true,
        captureSessionAutomaticFixRounds: value => { rounds = value; },
    });
    if (rounds === undefined || isPluginActionApprovalRequestCreated(status) || !('session' in status)
        || status.session.id !== sessionId) {
        throw new PluginError({ code: 'channels_pr_watch_session_unavailable', message: 'The selected Session repair allowance is unavailable.' });
    }
    return rounds;
}

export function readSessionPullRequestFixAttemptLimit(binding: ConversationBindingV1, sessionId: string,
    context: SessionPullRequestWatchContext): Promise<number | null> {
    const override = readSessionPullRequestWatchPolicy(binding).fixAttemptLimit;
    return override === undefined ? readSessionAutomaticFixRounds(sessionId, context) : Promise.resolve(override);
}

async function readArchiveAfterMergeAtAdmission(context: SessionPullRequestWatchContext): Promise<boolean> {
    const result = await context.services.actions.execute('settings.get', {
        anchor: SESSION_PULL_REQUEST_WATCH_ARCHIVE_SETTING,
    }, { signal: context.signal, refuseOnApprovalRequired: true });
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'approval_required', details: { artifactId: result.artifactId } });
    }
    const effective = 'effective' in result ? result.effective : undefined;
    if (effective?.status === 'available' && typeof effective.value === 'boolean') return effective.value;
    const failure = effective?.failure;
    throw new PluginError({ code: failure?.errorCode ?? 'setting_value_unavailable', message: failure?.error,
        ...(failure?.requestId ? { details: { requestId: failure.requestId } } : {}) });
}

// Undefined is confirmed absence for this requester. Null means the read could not decide.
async function resolveSessionAddress(sessionId: string, context: SessionPullRequestWatchContext): Promise<ActionSessionAddressV1 | null | undefined> {
    const result = await context.services.actions.execute('session.targets.resolve', {
        target: sessionId, actionId: 'session.status.get',
    }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) return null;
    if (result.coverage === 'unavailable' && result.cause === 'session_not_found') return undefined;
    return result.coverage === 'complete' && result.addresses.length === 1 && result.addresses[0]?.sessionId === sessionId
        ? result.addresses[0] : null;
}
function bindingSession(binding: ConversationBindingV1): string | undefined {
    return binding.target.kind === 'session' ? binding.target.sessionId
        : binding.target.kind === 'automation' ? binding.target.scopedTrigger?.sessionId : undefined;
}
/** One assembler for exact Session reads, the paged Inbox index and the shared Resource. */
export function assembleSessionPullRequestWatchMetadata(input: Readonly<{
    sessionId: string;
    admitted: ReadonlyArray<Awaited<ReturnType<typeof readSessionPullRequestBindingRows>>[number]>;
    fixAttemptLimit: number | null; provider: SessionPullRequestProvider;
    watchingMachines?: ReadonlyMap<string, { serverId: string; machineId: string; label: string }>;
    connectionReasons?: ReadonlyMap<string, 'credentials' | 'paused'>;
}>): Extract<SessionPullRequestWatchReadResultV1, { kind: 'ready' }> {
    const bindings: Array<Extract<SessionPullRequestWatchReadResultV1, { kind: 'ready' }>['bindings'][number]> = [];
    for (const { row, binding } of input.admitted) {
        const link = resolveSessionPullRequestLinksV1([binding], input.provider).find(group => group.sessionId === input.sessionId)?.pullRequestLinks[0];
        if (!link) continue;
        const policy = readSessionPullRequestWatchPolicy(binding);
        const fixAttemptLimit = policy.fixAttemptLimit === undefined ? input.fixAttemptLimit : policy.fixAttemptLimit;
        const progress = binding.target.kind === 'session' ? binding.target.pullRequestWatch?.progress : undefined;
        const terminal = link.state === 'merged' || link.state === 'closed';
        const reason = terminal ? 'terminal' as const : policy.mode !== 'off' && !binding.enabled ? 'paused' as const
            : input.connectionReasons?.get(binding.connectionId) ?? (isSessionPullRequestFixMode(policy.mode) && isSessionPullRequestFixSequenceExhausted(progress, fixAttemptLimit)
                ? 'exhausted' as const : null);
        const visitorText = readVisitorTextChoice(binding.defaultApprovalProfileId);
        bindings.push({ bindingId: binding.id, revision: row.revision, link,
            watch: { policy, reason, fixAttemptLimit, ...(visitorText ? { visitorText } : {}),
                roundsStarted: progress?.roundsStarted ?? 0, watchingMachine: input.watchingMachines?.get(binding.connectionId) ?? null, ...(progress ? { progress } : {}) },
            latestUpdate: null });
    }
    return { kind: 'ready', sessionId: input.sessionId, bindings };
}

async function readSessionPullRequestWatchFacts(
    collection: Pick<PluginAccountCollectionForDefinition<typeof CHANNEL_STATE_COLLECTION>, 'get'>,
    connectionIds: ReadonlySet<string>, context: SessionPullRequestWatchContext,
) {
    const watchingMachines = new Map<string, { serverId: string; machineId: string; label: string }>();
    const connectionReasons = new Map<string, 'credentials' | 'paused'>();
    const [{ contribution }] = await Promise.all([
        readSessionPullRequestProvider({ targetedContributions: context.services.targetedContributions, signal: context.signal }),
        ...[...connectionIds].map(async connectionId => {
            const row = await collection.get(connectionId, { signal: context.signal });
            if (!row) return;
            const connection = readConversationConnectionUpdateRow({ row, connectionId });
            if (connection.lifecycle.deletionState !== 'none') return;
            const readiness = connection.lifecycle.providerReadiness?.code;
            if (readiness === 'providerCredentialInvalid' || readiness === 'providerPermissionMissing') connectionReasons.set(connectionId, 'credentials');
            else if (!connection.lifecycle.enabled || readiness !== undefined || connection.lifecycle.pollFailure !== null) connectionReasons.set(connectionId, 'paused');
            watchingMachines.set(connectionId, { serverId: connection.transportOrigin.serverIdentityId,
                machineId: connection.transportOrigin.machineId, label: connection.transportOrigin.machineId });
        }),
    ]);
    const provider = contribution.descriptor.pullRequests!;
    return { provider, watchingMachines, connectionReasons };
}

async function assembleSessionPullRequestWatchWithLatestUpdates(
    input: Parameters<typeof assembleSessionPullRequestWatchMetadata>[0], context: SessionPullRequestWatchContext,
) {
    const metadata = assembleSessionPullRequestWatchMetadata(input);
    const bindings = await Promise.all(metadata.bindings.map(async binding => ({
        ...binding,
        latestUpdate: await readSessionPullRequestLatestUpdateForBinding({ sessionId: input.sessionId, bindingId: binding.bindingId }, context),
    })));
    return { ...metadata, bindings };
}
export async function readSessionPullRequestWatchForSession(sessionId: string, context: SessionPullRequestWatchContext): Promise<SessionPullRequestWatchReadResultV1> {
    if (!await resolveSessionAddress(sessionId, context)) return { kind: 'unavailable', sessionId, reason: 'sessionUnavailable' };
    const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
    const { bindings: rows, accountRelations } = await readSessionPullRequestMembership({
        collection, sessionId, signal: context.signal, includeAccountRelations: true,
    });
    if (rows.length === 0 && accountRelations.length === 0) return { kind: 'ready', sessionId, bindings: [] };
    const [facts, currentLimit] = await Promise.all([
        readSessionPullRequestWatchFacts(collection, new Set(rows.map(({ binding }) => binding.connectionId)), context),
        rows.some(({ binding }) => {
            const policy = readSessionPullRequestWatchPolicy(binding);
            return isSessionPullRequestFixMode(policy.mode) && policy.fixAttemptLimit === undefined;
        })
            ? readSessionAutomaticFixRounds(sessionId, context) : 0,
    ]);
    const metadata = await assembleSessionPullRequestWatchWithLatestUpdates({ sessionId, admitted: rows, fixAttemptLimit: currentLimit, ...facts }, context);
    const nativeLinks = new Set(rows.flatMap(({ binding }) => binding.endpoint.kind === 'githubPullRequest'
        ? [JSON.stringify([binding.endpoint.parentId, binding.endpoint.pullRequest?.number])] : []));
    for (const { row, relation } of accountRelations) {
        if (nativeLinks.has(JSON.stringify([relation.repositoryId, relation.pullRequest.number]))) continue;
        metadata.bindings.push({
            bindingId: row.rowId, revision: row.revision,
            link: { provider: facts.provider.repositoryKind, ...relation.pullRequest,
                url: formatConversationPullRequestUrlV1(facts.provider, relation.pullRequest) },
            watch: { policy: SESSION_PULL_REQUEST_OFF_POLICY, reason: null, fixAttemptLimit: 0,
                roundsStarted: 0, watchingMachine: null },
            latestUpdate: null,
        });
    }
    return metadata;
}

export async function manageSessionPullRequestWatchForInvocation(input: JsonValue, context: SessionPullRequestWatchContext): Promise<SessionPullRequestWatchResultV1> {
    const request = SessionPullRequestWatchInputV1Schema.parse(input);
    const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
    if (request.kind === 'list') {
        const page = await collection.query({ index: CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1,
            prefix: [CHANNEL_STATE_RECORD_KIND.binding, true], order: 'asc', limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
            ...(request.cursor ? { cursor: request.cursor } : {}) }, { signal: context.signal });
        const groupedRows = new Map<string, Array<Readonly<{ row: ChannelStateRow; binding: ConversationBindingV1 }>>>();
        const pageIds = new Set<string>();
        let firstPageSessionId: string | undefined;
        let lastPageSessionId: string | undefined;
        for (const row of page.rows) {
            pageIds.add(row.rowId);
            if (!isChannelStateJsonRecord(row.value)
                || row.value['record-kind'] !== CHANNEL_STATE_RECORD_KIND.binding
                || row.value['pr-binding'] !== true) {
                throw new PluginError({ code: 'channels_binding_update_row_invalid', message: 'The retained binding selector returned an invalid row.' });
            }
            const channelRow: ChannelStateRow = { rowId: row.rowId, revision: row.revision, value: row.value };
            const { binding } = readConversationBindingUpdateRow({ row: channelRow, bindingId: row.rowId });
            const sessionId = bindingSession(binding);
            if (sessionId !== undefined) {
                if (firstPageSessionId === undefined) firstPageSessionId = sessionId;
                lastPageSessionId = sessionId;
            }
            const pullRequest = binding.target.kind === 'session' ? binding.target.pullRequestLink
                : binding.target.kind === 'automation' ? binding.target.scopedTrigger?.pullRequest : undefined;
            if (sessionId !== undefined && pullRequest !== undefined && binding.deletionState === 'none') {
                const list = groupedRows.get(sessionId);
                if (list) list.push({ row: channelRow, binding });
                else groupedRows.set(sessionId, [{ row: channelRow, binding }]);
            }
        }
        const selected = await Promise.all([...groupedRows.keys()].map(async sessionId => {
            // The index orders by (recordKind, prBinding, sessionId, bindingId):
            // only the first Session on a cursored page can have an earlier indexed binding.
            if (request.cursor !== undefined && sessionId === firstPageSessionId) {
                const first = await collection.query({ index: CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1,
                    prefix: [CHANNEL_STATE_RECORD_KIND.binding, true, sessionId], order: 'asc', limit: 1 }, { signal: context.signal });
                if (!first.rows[0] || !pageIds.has(first.rows[0].rowId)) return undefined;
            }
            const address = await resolveSessionAddress(sessionId, context);
            if (!address) return address;
            // Only the last Session on a non-terminal page can spill onto a later page;
            // all other Sessions already have their complete binding group on page.rows.
            const rows = page.nextCursor !== undefined && sessionId === lastPageSessionId
                ? await readSessionPullRequestBindingRows({ collection, sessionId, signal: context.signal })
                : groupedRows.get(sessionId) ?? [];
            return rows.length > 0 ? { address, rows } : undefined;
        }));
        if (selected.some(session => session === null)) return { kind: 'unavailable', reason: 'sessionUnavailable' };
        const admitted = selected.filter(session => session != null);
        const nextCursor = page.nextCursor ?? null;
        if (admitted.length === 0) return { kind: 'ready', sessions: [], nextCursor };
        const connectionIds = new Set(admitted.flatMap(({ rows }) => rows.map(({ binding }) => binding.connectionId)));
        const facts = await readSessionPullRequestWatchFacts(collection, connectionIds, context);
        const sessions = await Promise.all(admitted.map(async ({ address, rows }) => {
            const fixAttemptLimit = rows.some(({ binding }) => {
                    const policy = readSessionPullRequestWatchPolicy(binding);
                    return isSessionPullRequestFixMode(policy.mode) && policy.fixAttemptLimit === undefined;
                })
                ? await readSessionAutomaticFixRounds(address.sessionId, context) : 0;
            const { bindings } = await assembleSessionPullRequestWatchWithLatestUpdates({
                sessionId: address.sessionId, admitted: rows, fixAttemptLimit, ...facts,
            }, context);
            return { session: address, bindings };
        }));
        return SessionPullRequestWatchListResultV1Schema.parse({ kind: 'ready',
            sessions: sessions.filter(({ bindings }) => bindings.length > 0), nextCursor });
    }
    const sessionId = SessionIdSchema.parse(request.sessionId);
    if (request.kind === 'get') return SessionPullRequestWatchReadResultV1Schema.parse(await readSessionPullRequestWatchForSession(sessionId, context));
    if (!await resolveSessionAddress(sessionId, context)) throw new PluginError({ code: 'channels_pr_watch_session_unavailable', message: 'The selected Session is unavailable.' });
    if (request.kind === 'deliverConfiguredFix') return deliverSessionPullRequestConfiguredFix({ ...request, sessionId }, context);
    const row = await collection.get(request.bindingId, { signal: context.signal });
    if (!row || row.revision !== request.expectedRevision) throw new PluginError({ code: 'channels_pr_watch_conflict', message: 'The PR watch binding changed. Refresh before changing it.', retryable: true });
    if (isChannelStateJsonRecord(row.value) && row.value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.pullRequestRelation) {
        const relation = readAccountSessionPullRequestRelation(row);
        if (relation.sessionId !== sessionId || row.value[CHANNEL_STATE_FIELD.prBinding] !== true) {
            throw new PluginError({ code: 'channels_pr_watch_scope_mismatch', message: 'The binding does not own this Session pull request.' });
        }
        if (request.kind === 'configure' && request.policy.mode === 'off') {
            return { kind: 'updated', bindingId: request.bindingId, revision: row.revision };
        }
        throw new PluginError({ code: 'plugin_action_machine_required', message: 'This Action requires a selected online Machine', retryable: false });
    }
    const { binding } = readConversationBindingUpdateRow({ row, bindingId: row.rowId });
    if (binding.target.kind !== 'session' || binding.target.sessionId !== sessionId || !binding.target.pullRequestLink || binding.deletionState !== 'none') {
        throw new PluginError({ code: 'channels_pr_watch_scope_mismatch', message: 'The binding does not own this Session pull request.' });
    }
    // What a person approved by name must be what this binding changes.
    const linked = binding.target.pullRequestLink;
    if (request.pullRequest && (request.pullRequest.repository !== linked.repository || request.pullRequest.number !== linked.number)) {
        throw new PluginError({ code: 'channels_pr_watch_scope_mismatch', message: 'The binding does not own the named pull request.' });
    }
    const terminal = binding.endpoint.kind === 'githubPullRequest' && (binding.endpoint.pullRequestState?.state === 'merged' || binding.endpoint.pullRequestState?.state === 'closed');
    if (request.kind === 'retryFix') {
        const policy = readSessionPullRequestWatchPolicy(binding);
        if (terminal || !binding.enabled || (policy.mode !== 'address' && policy.mode !== 'autoFix')) {
            throw new PluginError({ code: 'channels_pr_watch_not_fixing', message: 'Only an active fixing watch can continue.' });
        }
        const fixAttemptLimit = await readSessionPullRequestFixAttemptLimit(binding, sessionId, context);
        const previous = binding.target.pullRequestWatch?.progress ?? { roundsStarted: 0, continuationRounds: 0 };
        const progress = continueSessionPullRequestFixProgress(previous, { fixAttemptLimit });
        if (progress === previous) throw new PluginError({ code: 'channels_pr_watch_not_exhausted', message: 'The current fixing allowance is not exhausted.' });
        const result = await updateConversationBindingPolicyInAccountCollection({ collection, bindingId: binding.id,
            expectedRevision: request.expectedRevision, target: { ...binding.target, pullRequestWatch: { policy, progress } },
            signal: context.signal, now: () => context.invokedAtMs });
        return { kind: 'updated', bindingId: binding.id, revision: result.revision };
    }
    const { mode, fixAttemptLimit: requestedLimit } = request.policy;
    const enabled = mode !== 'off' && !terminal;
    const previous = readSessionPullRequestWatchPolicy(binding);
    const admitting = enabled && (!binding.enabled || previous.mode === 'off');
    const archiveAfterMerge = request.policy.archiveAfterMerge
        ?? (admitting ? await readArchiveAfterMergeAtAdmission(context) : previous.archiveAfterMerge);
    const fixAttemptLimit = request.inheritFixAttemptLimit ? undefined
        : requestedLimit === undefined ? previous.fixAttemptLimit : requestedLimit;
    const result = await updateConversationBindingPolicyInAccountCollection({ collection, bindingId: binding.id,
        expectedRevision: request.expectedRevision, target: { ...binding.target, pullRequestWatch: {
            ...binding.target.pullRequestWatch, policy: { mode, archiveAfterMerge, ...(fixAttemptLimit === undefined ? {} : { fixAttemptLimit }) },
        }, policy: { ...binding.target.policy, permissionCeiling: mode === 'analyse' ? 'read-only' : 'safe-yolo', approvals: { kind: 'off' } } },
        ...(request.visitorText ? { defaultApprovalProfileId: visitorTextApprovalProfileId(request.visitorText) } : {}),
        enabled, signal: context.signal, now: () => context.invokedAtMs });
    if (enabled && !binding.enabled) {
        const connection = await collection.get(binding.connectionId, { signal: context.signal });
        if (connection) await takeInMessagesOnMachine(readConversationConnectionUpdateRow({
            row: connection, connectionId: binding.connectionId }).transportOrigin.machineId, context);
    }
    return { kind: 'updated', bindingId: binding.id, revision: result.revision };
}

export async function observeSessionPullRequestWatchAction(input: JsonValue, invalidate: () => void, context: SessionPullRequestWatchContext) {
    const request = SessionPullRequestWatchInputV1Schema.parse(input);
    const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
    if (request.kind !== 'get' && request.kind !== 'list') throw new PluginError({ code: 'channels_pr_watch_read_required', message: 'Only PR watch reads can be observed.' });
    const bindings = request.kind === 'get' ? await observeConversationSessionCollections(invalidate, {
        accountStorage: requireChannelsAccountStorage(context), sessionId: SessionIdSchema.parse(request.sessionId),
        signal: context.signal, scope: 'pullRequestWatch',
    }) : collection.watch({ index: CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1,
        prefix: [CHANNEL_STATE_RECORD_KIND.binding, true], order: 'asc' }, invalidate);
    const updates = collection.watch(request.kind === 'get'
        ? { index: CHANNEL_STATE_INDEX_ID.bySessionKindBindingUpdateV1,
            prefix: [SessionIdSchema.parse(request.sessionId), CHANNEL_STATE_RECORD_KIND.ingressObligation], order: 'asc' }
        : { index: CHANNEL_STATE_INDEX_ID.byKind, prefix: [CHANNEL_STATE_RECORD_KIND.ingressObligation], order: 'asc' }, invalidate);
    const connections = request.kind === 'list' ? collection.watch({ index: CHANNEL_STATE_INDEX_ID.byKind,
        prefix: [CHANNEL_STATE_RECORD_KIND.connection], order: 'asc' }, invalidate) : undefined;
    const dispose = () => { bindings.dispose(); updates.dispose(); connections?.dispose(); context.signal.removeEventListener('abort', dispose); };
    context.signal.addEventListener('abort', dispose, { once: true });
    if (context.signal.aborted) dispose();
    return { dispose };
}
