import type { SessionListFilterFactsV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { readOpenedSessionFollowOriginalV1, captureSemanticSessionFollowRuleSourceEvidenceV1,
    type SessionFollowOriginalOccurrenceV1, type SessionFollowRuleSourceEvidenceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleOccurrenceV1';
import { SESSION_FOLLOW_PERSONAL_PROGRESS_ROUTE_V1, SessionFollowPersonalProgressRequestV1Schema, SessionFollowPersonalProgressResponseV1Schema,
    type SessionFollowPersonalProgressRequestV1, type SessionFollowPersonalProgressResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { SESSION_FOLLOW_ACCOUNT_ORIGINALS_MAX_BATCH_V1, SessionFollowObserveAccountSourceRoutesRequestV1Schema,
    SessionFollowObserveAccountSourceRoutesResponseV1Schema, SessionFollowObserveAccountSourceRoutesBatchResponseV1Schema,
    type SessionFollowObserveAccountSourceRoutesResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import type { SessionMessagePageRowV1, SessionMessagesPageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import { SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';
import { SessionFollowSourceRequestsV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceOccurrenceV1';
import { resolveRequestFollowEventV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { fetchSessionMessagesPage, resolveSessionStoredContentEnvelope, type SessionStoredContentContext } from '@happier-dev/sync-client';
import { readStoredSessionMessages, type Message } from '@happier-dev/session-core/messages';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { classifyInboxSessionCandidate } from '@/activity/presentation/buildInboxSessionPresentation';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { buildSessionListRowFilterFacts } from '@/sync/domains/session/listing/sessionListWorkFilter';
import { listPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readPendingNavigationDetailsForAuthority } from '@/sync/ops/sessionPendingNavigationDetails';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { readProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { createSessionProjectKeyResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { getStorage } from '@/sync/domains/state/storage';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { captureEncryptionGenerationCurrentness } from '@/sync/encryption/encryption';
import { resolveAccountStorageContext } from '@/sync/encryption/accountStorageContext';
import type { AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { readSessionBatchForAuthority, SessionPartsHttpError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority';
import { createScopedBatchResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { readSessionSnapshotsForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { assertSessionFollowRulesScope, type AcquiredSessionFollowRulesSnapshot } from './sessionFollowRulesApi';
import type { SessionFollowRuleWitnessV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';

export type SessionFollowPersonalReceiverOccurrence = Readonly<{
    sourceSessionId: string;
    production: 'source' | 'recovery';
    original: SessionFollowOriginalOccurrenceV1;
    evidence: SessionFollowRuleSourceEvidenceV1;
    currentFacts: SessionListFilterFactsV1;
    terminalSourceMessage?: Readonly<{ localId: string; seq: number }>;
    personalFollowSuppressed: boolean;
    originalCreatedAt?: number;
    isRepresentedInInbox(policies: readonly FollowPolicyV1[], rules?: readonly SessionFollowRuleWitnessV1[]): boolean;
}>;
type OriginalVisit = Readonly<{
    original: SessionFollowOriginalOccurrenceV1;
    evidence: SessionFollowRuleSourceEvidenceV1;
    terminalSourceMessage?: Readonly<{ localId: string; seq: number }>;
}>;
type ReceiverCapture = Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    snapshot: AcquiredSessionFollowRulesSnapshot;
    signal?: AbortSignal;
}>;

function unavailable(code = 'session_follow_receiver_unavailable'): never { throw Object.assign(new Error(code), { code }); }

/** Borrow the incumbent Account authority; private definitions were admitted by the census owner. */
async function withReceiverAuthority<T>(input: ReceiverCapture, usage: AccountEncryptionReadUsage,
    operation: (authority: ServerAccountRequestAuthority, check: () => void, signal: AbortSignal) => Promise<T>,
): Promise<T> {
    return runWithServerAccountScopeRequestGuard({ scope: input.lifetime.scope, signal: input.signal,
        isCurrent: input.lifetime.isCurrent, staleError: () => new Error('scope-retired'),
    }, guard => runWithServerRequestAuthorityForServerAccountScope({ scope: input.lifetime.scope,
        activeRequest: async () => unavailable(), signal: guard.signal,
    }, async authority => {
        const credentials = authority.context.credentials;
        if (!credentials || readCredentialAuthorityKind(credentials.token) !== 'account') unavailable('forbidden');
        const encryptionCurrentness = captureEncryptionGenerationCurrentness(authority.context.encryption, input.lifetime.scope);
        const check = () => { guard.check(); if (!encryptionCurrentness.isCurrent()) unavailable('scope-retired'); };
        check();
        const account = await resolveAccountStorageContext(credentials, {
            encryption: authority.context.encryption, request: authority.request,
            readTransport: authority.readTransport, signal: guard.signal, usage,
        });
        check();
        assertSessionFollowRulesScope(input.snapshot, { ...input.lifetime.scope, mode: account.mode,
            credentialScopeKey: resolveAuthCredentialsScopeKey(credentials) });
        return operation(authority, check, guard.signal);
    }));
}

/** Demand-driven original traversal, using only durable Follow-owned source frontiers. */
export async function visitSessionFollowPersonalReceiverOriginals(input: ReceiverCapture & Readonly<{
    sourceSessionIds: readonly string[];
    onOccurrence(occurrence: SessionFollowPersonalReceiverOccurrence): Promise<boolean>;
}>): Promise<void> {
    if (!input.sourceSessionIds.length || !input.snapshot.rules.some(rule => rule.receiver.kind === 'account' && rule.definition.enabled)) return;
    const { serverId, accountId } = input.lifetime.scope;
    const current = getStorage().getState();
    const rows = current.profileScope?.accountId === accountId
        && areServerProfileIdentifiersEquivalent(current.profileScope.serverId, serverId)
        ? readSessionListRowsForServerId(current.sessionListRowsByServerId, serverId)
        : null;
    // The source daemon evaluates this Account's own Sessions. A missing
    // ownership fact still needs the authoritative snapshot below.
    const sessionIds = [...new Set(input.sourceSessionIds)].filter(id => rows?.[id]?.ownerAccountId !== accountId);
    if (sessionIds.length === 0) return;

    await withReceiverAuthority(input, 'identity', async (authority, check, signal) => {
        const rules = input.snapshot.rules.filter(rule => rule.receiver.kind === 'account' && rule.definition.enabled);
        const earliestInception = rules.reduce((earliest, rule) => Math.min(earliest, rule.inception?.createdAt ?? Infinity), Infinity);
        const snapshots = await readSessionSnapshotsForAuthority({ authority, sessionIds, includeTurns: false,
            signal, isCurrent: () => { check(); return true; } });
        check();
        const state = getStorage().getState();
        if (!state.isDataReady || state.profileScope?.accountId !== input.lifetime.scope.accountId
            || !areServerProfileIdentifiersEquivalent(state.profileScope.serverId, input.lifetime.scope.serverId)) unavailable('scope-retired');
        const workspaceRefs = readProjectAccountWorkspaceRefs(state);
        const sessionProjectKeyResolver = createSessionProjectKeyResolverV1(workspaceRefs, workspaceRefResolutionContextV1());
        const frontiers = new Map<string, number>();
        const pageReads = createScopedBatchResolutionSingleFlight<SessionMessagesPageV1 | Error>();
        let scalarMessages = false;
        let scalarAdmissions = false;
        const readMessagePage = async (sourceSessionId: string, afterSeq: number) => {
            frontiers.set(sourceSessionId, afterSeq);
            const pages = await pageReads.run('receiver-transcript', [sourceSessionId], async (ids, batchSignal) => {
                check();
                if (!scalarMessages) {
                    try {
                        const parts = await readSessionBatchForAuthority({ authority, sessionIds: ids,
                            includeSnapshot: false, includeMessages: true,
                            messageAfterSeqBySessionId: new Map(ids.map(id => [id, frontiers.get(id)!])), signal: batchSignal,
                            assertCurrent: check });
                        return new Map<string, SessionMessagesPageV1 | Error>(ids.map(id => {
                            const page = parts.get(id)?.messages;
                            const code = page?.status === 401 || page?.status === 403 ? 'forbidden' : 'source_unavailable';
                            return [id, page?.status === 200 ? page.body : Object.assign(new Error(code), { code })];
                        }));
                    } catch (error) {
                        const body = error instanceof SessionPartsHttpError ? error.body : null;
                        // Older batch schemas reject this otherwise locally validated option as an unknown key.
                        if (!(error instanceof SessionPartsHttpError && error.httpStatus === 400 && body && typeof body === 'object'
                            && 'error' in body && body.error === 'invalid-params')) throw error;
                        scalarMessages = true;
                        console.warn('[session-follow] Home does not support batched transcript frontiers');
                    }
                }
                const results = await Promise.allSettled(ids.map(sessionId => fetchSessionMessagesPage({
                    sessionId, scope: 'all', afterSeq: frontiers.get(sessionId)!,
                    limit: SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1, signal: batchSignal,
                    requestJson: async (path, requestSignal) => {
                        const response = await authority.request(path, { signal: requestSignal });
                        check();
                        if (!response.ok) unavailable(response.status === 401 || response.status === 403 ? 'forbidden' : 'source_unavailable');
                        return response.json();
                    },
                })));
                return new Map(ids.map((id, index) => {
                    const result = results[index]!;
                    return [id, result.status === 'fulfilled' ? result.value : result.reason instanceof Error ? result.reason : new Error('source_unavailable')];
                }));
            }, { signal });
            const page = pages.get(sourceSessionId);
            if (page instanceof Error) throw page;
            if (!page) unavailable('source_unavailable');
            return page;
        };
        type PendingAdmission = Readonly<{
            sourceSessionId: string;
            observation: ReturnType<typeof SessionFollowObserveAccountSourceRoutesRequestV1Schema.parse>;
            apply(observation: SessionFollowObserveAccountSourceRoutesResponseV1 | undefined): Promise<boolean>;
        }>;
        const finalAdmissions: PendingAdmission[] = [];
        const settleAdmissions = async (applications: Promise<boolean>[]) => {
            const settled = await Promise.allSettled(applications);
            const failure = settled.find(result => result.status === 'rejected');
            if (failure?.status === 'rejected') throw failure.reason;
            return settled.map(result => result.status === 'fulfilled' && result.value);
        };
        const admit = async (pending: readonly PendingAdmission[]) => {
            check();
            if (!scalarAdmissions) {
                const response = await authority.request(SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1.accountOccurrenceRoutes, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
                    body: JSON.stringify({ sources: pending.map(({ sourceSessionId, observation }) => ({ sourceSessionId, observation })) }),
                });
                check();
                if (response.status !== 404) {
                    if (!response.ok) return pending.map(() => false);
                    const parsed = SessionFollowObserveAccountSourceRoutesBatchResponseV1Schema.safeParse(await response.json());
                    check();
                    if (!parsed.success) return pending.map(() => false);
                    const requested = new Set(pending.map(source => source.sourceSessionId));
                    if (!parsed.data.results.every(row => requested.delete(row.sourceSessionId)) || requested.size) return pending.map(() => false);
                    const observations = new Map(parsed.data.results.map(row => [row.sourceSessionId, row.observation]));
                    return settleAdmissions(pending.map(source => source.apply(observations.get(source.sourceSessionId))));
                }
                scalarAdmissions = true;
                console.warn('[session-follow] Home does not support batched original admission');
            }
            return settleAdmissions(pending.map(async source => {
                const path = SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1.occurrenceRoutes.replace(':sourceSessionId', encodeURIComponent(source.sourceSessionId));
                const response = await authority.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(source.observation), signal });
                check();
                if (!response.ok) return false;
                const parsed = SessionFollowObserveAccountSourceRoutesResponseV1Schema.safeParse(await response.json());
                check();
                return source.apply(parsed.success ? parsed.data : undefined);
            }));
        };
        // Sources are independent: the server observes and records progress per source. Each source
        // keeps its own ordered prefix (an original is visited only after the ones before it).
        const evaluateSource = async (sourceSessionId: string): Promise<void> => {
            const result = snapshots.get(sourceSessionId);
            if (!result?.ok) return;
            const { session } = result.snapshot;
            const ownerAccountId = session.ownerAccountId;
            const readState = session.viewer?.readState;
            const viewedThrough = readState?.state === 'tracking' ? readState.lastViewedSessionSeq : 0;
            // The source daemon owns this case. A missing publisher is not proof of recovery.
            if (!ownerAccountId || ownerAccountId === input.lifetime.scope.accountId || session.access?.capabilities.readTranscript !== true) return;
            const encryption = authority.context.encryption?.getSessionEncryption(sourceSessionId) ?? null;
            const contentContext: SessionStoredContentContext | null = session.encryptionMode === 'plain' ? { mode: 'plain' }
                : session.encryptionMode === 'e2ee' && encryption ? { mode: 'e2ee', encryption } : null;
            if (!contentContext) return;
            const sessionEncryptionCurrentness = contentContext.mode === 'e2ee'
                ? captureEncryptionGenerationCurrentness(authority.context.encryption, {
                    ...input.lifetime.scope,
                    sessionId: sourceSessionId,
                })
                : null;
            const organizationKey = buildSessionOrganizationSessionKey(input.lifetime.scope.serverId, sourceSessionId);
            const folder = state.sessionOrganizationFolderAssignmentsBySessionKey[organizationKey];
            let sourceMessages: readonly Message[] = readStoredSessionMessages(state, sourceSessionId) ?? [];
            const currentFacts = buildSessionListRowFilterFacts(session, input.lifetime.scope.serverId, {
                nowMs: Date.now(), viewerAccountId: input.lifetime.scope.accountId,
                workspaceRefs, workspaceRefsServerId: state.profileScope?.serverId, sessionProjectKeyResolver,
                tagIds: state.sessionOrganizationTagAssignmentsBySessionKey[organizationKey]?.tagIds,
                section: folder === undefined ? undefined : folder.folderId === null ? null
                    : { serverId: input.lifetime.scope.serverId, sectionId: folder.folderId },
                includeStatus: rules.some(rule => Boolean(rule.definition.filter.statuses?.include.length || rule.definition.filter.statuses?.exclude.length)),
                includeAgent: rules.some(rule => Boolean(rule.definition.filter.agents
                    && rule.definition.filter.agents.include.length + rule.definition.filter.agents.exclude.length)),
                includeSource: rules.some(rule => rule.definition.filter.source !== 'all'),
            });
            const queued: OriginalVisit[] = [];
            const visit = ({ original, evidence, terminalSourceMessage }: OriginalVisit, originalCreatedAt: number) => {
                check();
                return input.onOccurrence({ sourceSessionId, production: 'source', original, evidence,
                    currentFacts, personalFollowSuppressed: session.viewer?.follow?.follows === false && session.viewer.follow.notificationLevel === 'none',
                    isRepresentedInInbox: (policies, selectedRules = []) => {
                        check();
                        const selected = new Map(selectedRules.map(rule => [rule.ruleId, rule.ruleVersion]));
                        return classifyInboxSessionCandidate(buildSessionActivityAttention({ session, nowMs: Date.now(),
                            sessionMessages: sourceMessages, followRulePolicies: policies,
                            followRuleMatches: rules.filter(rule => selected.get(rule.ruleId) === rule.version)
                                .map(rule => ({ rule: { ruleId: rule.ruleId, ruleVersion: rule.version }, policy: rule.definition.policy })),
                            presentation: 'summary' })).section !== null;
                    },
                    ...(terminalSourceMessage ? { terminalSourceMessage } : {}),
                    originalCreatedAt,
                });
            };
            const prepareAdmission = (): PendingAdmission | undefined => {
                if (!queued.length) return undefined;
                check();
                const pending = queued.splice(0);
                const observation = SessionFollowObserveAccountSourceRoutesRequestV1Schema.parse({
                    v: 1, receiver: { kind: 'account' }, production: 'source',
                    originals: pending.map(({ original }) => 'sourceMessage' in original ? { sourceMessage: original.sourceMessage }
                        : 'sourceTurn' in original ? { sourceTurn: original.sourceTurn } : { sourceRequests: original.sourceRequests }),
                });
                return { sourceSessionId, observation, apply: async result => {
                    if (!result?.ok || result.sourceSessionId !== sourceSessionId
                        || result.receiverEvaluation.ownerAccountId !== ownerAccountId
                        || result.originals.length > pending.length) return false;
                    for (const [index, original] of result.originals.entries()) {
                        if (!await visit(pending[index]!, original.originalCreatedAt)) return false;
                    }
                    return result.originals.length === pending.length;
                } };
            };
            const retainReadablePrefix = () => {
                const admission = prepareAdmission();
                if (admission) finalAdmissions.push(admission);
            };
            const queue = async (original: OriginalVisit) => {
                queued.push(original);
                if (queued.length < SESSION_FOLLOW_ACCOUNT_ORIGINALS_MAX_BATCH_V1) return true;
                const admission = prepareAdmission()!;
                const [admitted] = await admit([admission]);
                return admitted === true;
            };
            const afterStateVersion = Math.min(...rules.map(rule => rule.sources?.find(source => source.sourceSessionId === sourceSessionId)?.delivered.agentStateVersion ?? 0));
            let sourceAvailable = true;
            if (session.agentStateVersion > afterStateVersion && session.agentStateVersion > 0) {
                let requests = listPendingSessionRequests(session, []);
                const projectedCount = (session.pendingPermissionRequestCount ?? 0) + (session.pendingUserActionRequestCount ?? 0);
                if (projectedCount > requests.length) {
                    // Recipient agentState is private. The incumbent pending owner reads its
                    // public originals and current completion facts, reusing this batched snapshot.
                    const details = await readPendingNavigationDetailsForAuthority(authority, session, {
                        signal, isCurrent: () => { check(); return true; },
                    });
                    check();
                    if (details.kind !== 'available' || details.requests.length < projectedCount) sourceAvailable = false;
                    else { requests = [...details.requests]; sourceMessages = details.messages; }
                }
                const originals: { requestId: string; createdAt: number; turnId?: string }[] = [];
                const requestEvidence: { requestId: string; evidence: SessionFollowRuleSourceEvidenceV1 }[] = [];
                for (const request of requests) {
                    if (readRunScopedExecutionPermissionRequestIdentity(request.id) || session.agentState?.requests?.[request.id]?.sidechainId) continue;
                    if (request.createdAt == null) { sourceAvailable = false; break; }
                    const event = resolveRequestFollowEventV1({ requestKind: resolvePendingRequestAttentionReasonV1({ kind: request.kind,
                        source: request.source }) === 'permission_required' ? 'permission' : 'user_action',
                        questionV1: request.questionV1, currentHandler: request.currentHandler });
                    const evidence = captureSemanticSessionFollowRuleSourceEvidenceV1({ serverId: input.lifetime.scope.serverId,
                        ownerAccountId, origin: session.origin ?? null, event });
                    if (!evidence) { sourceAvailable = false; break; }
                    originals.push({ requestId: request.id, createdAt: request.createdAt, ...(request.turnId ? { turnId: request.turnId } : {}) });
                    requestEvidence.push({ requestId: request.id, evidence });
                }
                if (sourceAvailable && originals.length) {
                    const sourceRequests = SessionFollowSourceRequestsV1Schema.safeParse({ agentStateVersion: session.agentStateVersion, requests: originals });
                    sourceAvailable = sourceRequests.success && await queue({
                        original: { sourceSessionId, sourceRequests: sourceRequests.data, requestEvidence },
                        evidence: requestEvidence[0]!.evidence,
                    });
                }
            }
            let afterSeq = Math.min(...rules.map(rule => {
                const delivered = rule.sources?.find(source => source.sourceSessionId === sourceSessionId)?.delivered;
                // Terminal originals settle only after this source's preceding original prefix.
                return Math.max(delivered?.transcriptSeq ?? 0, delivered?.readyEventSeq ?? 0);
            }));
            const terminal = new Map<string, OriginalVisit>();
            while (sourceAvailable && afterSeq < session.seq) {
                check();
                if (sessionEncryptionCurrentness && !sessionEncryptionCurrentness.isCurrent()) {
                    sourceAvailable = false;
                    break;
                }
                const page = await readMessagePage(sourceSessionId, afterSeq).catch((error: unknown) => {
                    // A failed later page must not discard the readable prefix.
                    retainReadablePrefix();
                    throw error;
                });
                check();
                if (sessionEncryptionCurrentness && !sessionEncryptionCurrentness.isCurrent()) {
                    sourceAvailable = false;
                    break;
                }
                let scannedThroughSeq = afterSeq;
                const eligibleRows: SessionMessagePageRowV1[] = [];
                let prefixSeq = afterSeq;
                let nonMonotonic = false;
                for (const row of page.messages) {
                    if (row.seq > session.seq) break;
                    if (row.seq <= prefixSeq) { nonMonotonic = true; break; }
                    eligibleRows.push(row);
                    prefixSeq = row.seq;
                }
                const openedValues: unknown[] = [];
                let openedPrefixComplete = true;
                if (contentContext.mode === 'plain') {
                    for (const row of eligibleRows) {
                        const resolved = resolveSessionStoredContentEnvelope(contentContext, row.content);
                        if (resolved.status !== 'ready' || resolved.content.t !== 'plain') {
                            openedPrefixComplete = false;
                            break;
                        }
                        openedValues.push(resolved.content.v);
                    }
                } else {
                    const encryptedRows: SessionMessagePageRowV1[] = [];
                    for (const row of eligibleRows) {
                        const resolved = resolveSessionStoredContentEnvelope(contentContext, row.content);
                        if (resolved.status !== 'ready' || resolved.content.t !== 'encrypted') {
                            openedPrefixComplete = false;
                            break;
                        }
                        encryptedRows.push(resolved.content === row.content ? row : { ...row, content: resolved.content });
                    }
                    if (encryptedRows.length > 0) {
                        check();
                        if (sessionEncryptionCurrentness && !sessionEncryptionCurrentness.isCurrent()) {
                            openedPrefixComplete = false;
                        } else {
                            let decrypted: Awaited<ReturnType<NonNullable<typeof encryption>['decryptMessages']>> | null;
                            try {
                                decrypted = await encryption!.decryptMessages(encryptedRows, { signal });
                            } catch {
                                decrypted = null;
                            }
                            check();
                            if (sessionEncryptionCurrentness && !sessionEncryptionCurrentness.isCurrent()) {
                                openedPrefixComplete = false;
                            } else {
                                for (let index = 0; index < encryptedRows.length; index += 1) {
                                    const value = decrypted?.[index]?.content;
                                    if (value === null || value === undefined) {
                                        openedPrefixComplete = false;
                                        break;
                                    }
                                    openedValues.push(value);
                                }
                            }
                        }
                    }
                }
                for (let index = 0; index < openedValues.length; index += 1) {
                    const row = eligibleRows[index]!;
                    const read = readOpenedSessionFollowOriginalV1({ sourceSessionId, serverId: input.lifetime.scope.serverId,
                        ownerAccountId, origin: session.origin ?? null, row, opened: openedValues[index] });
                    if (read.status === 'unavailable') { sourceAvailable = false; break; }
                    if (read.status === 'occurrence' && !('sourceRequests' in read.occurrence)) {
                        // Message admission uses the same stored createdAt as this row.
                        // Turn admission uses the Turn's own terminal timestamp.
                        if ('sourceTurn' in read.occurrence) {
                            if (!row.localId) { sourceAvailable = false; break; }
                            terminal.set(read.occurrence.sourceTurn.id, { original: read.occurrence,
                                evidence: read.occurrence.evidence, terminalSourceMessage: { localId: row.localId, seq: row.seq } });
                        } else if (row.seq > viewedThrough && row.createdAt >= earliestInception
                            && !await queue({ original: read.occurrence, evidence: read.occurrence.evidence })) {
                            sourceAvailable = false;
                            break;
                        }
                    }
                    scannedThroughSeq = row.seq;
                }
                if (sourceAvailable && (!openedPrefixComplete || nonMonotonic)) sourceAvailable = false;
                if (!sourceAvailable || page.hasMore === false) { afterSeq = scannedThroughSeq; break; }
                if (page.hasMore !== true || page.nextAfterSeq == null || page.nextAfterSeq <= afterSeq
                    || page.nextAfterSeq !== scannedThroughSeq) { sourceAvailable = false; break; }
                afterSeq = page.nextAfterSeq;
            }
            if (sourceAvailable && afterSeq >= session.seq) for (const value of terminal.values()) {
                if (!await queue(value)) break;
            }
            retainReadablePrefix();
        };
        // Every source settles before the traversal does; the first failure is still the caller's.
        const failure = (await Promise.allSettled(sessionIds.map(evaluateSource)))
            .find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
        let pending: PendingAdmission[] = [];
        let budget = createServerHttpRequestBodyItemBudgetV1({ sources: [] });
        for (const admission of finalAdmissions) {
            const item = { sourceSessionId: admission.sourceSessionId, observation: admission.observation };
            if (!budget.tryAdmit(item)) {
                if (pending.length) await admit(pending);
                pending = [];
                budget = createServerHttpRequestBodyItemBudgetV1({ sources: [] });
                if (!budget.tryAdmit(item)) unavailable('source_unavailable');
            }
            pending.push(admission);
        }
        if (pending.length) await admit(pending);
        if (failure) throw failure.reason;
    });
}

export async function submitSessionFollowPersonalReceiverProgress(input: ReceiverCapture & Readonly<{
    progress: Extract<SessionFollowPersonalProgressRequestV1, { evaluation: 'receiver' }>;
}>): Promise<SessionFollowPersonalProgressResponseV1> {
    return withReceiverAuthority(input, 'fresh-authority', async (authority, check, signal) => {
        const progress = SessionFollowPersonalProgressRequestV1Schema.parse(input.progress);
        if (!('evaluation' in progress) || progress.evaluation !== 'receiver') unavailable('forbidden');
        const response = await authority.request(SESSION_FOLLOW_PERSONAL_PROGRESS_ROUTE_V1, { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(progress), signal });
        check();
        if (!response.ok) unavailable(response.status === 401 || response.status === 403 ? 'forbidden' : 'personal_progress_unavailable');
        const value = SessionFollowPersonalProgressResponseV1Schema.parse(await response.json());
        check();
        return value;
    });
}
