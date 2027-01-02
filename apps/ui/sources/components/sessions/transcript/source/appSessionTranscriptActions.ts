import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { SessionMemberStartConfirmationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewActionResultV1Schema, projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import type { SessionMemberStartResultV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import { sessionRespondToPermissionWithServerAccountScope } from '@/sync/ops/sessions';
import { sync } from '@/sync/sync';
import { serverFetch } from '@/sync/http/client';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readRetainedSessionAnswer } from '@/sync/ops/sessions';
import { readOwnGivenQuestion, tellHolderOwnAnswer } from '@/sync/ops/questions/questionHandover';
import { writeGiverAnswer } from '@/sync/domains/discussions/discussionAskedRequests';
import { describeGivenAnswer } from '@/components/questions/askSomebody/askedRequest';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { describeRecordedAnswers, matchesPendingRequestOccurrence, normalizeAskUserQuestionInput, pendingRequestOccurrenceFacts, readSharedMetadataActionConfirmationState,
    type PendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { readSessionPresentationCompletedRequests, readSessionPresentationRequestCompletion } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { buildSessionUserActionAnswerItems } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { SessionRequestReadOutcome, SessionTranscriptActions } from './types';

export { submitUiSessionMessage as submitAppSessionComposerMessage } from '@/sync/ops/actions/submitSessionMessage';

/**
 * One exact read of the Session on the Home these Actions answer on: the request is still waiting when the
 * Session lists it, settled when the Session lists it as completed. Anything else cannot be told, so it rejects.
 * The read is bound to the Home and Account authority captured when it started: if that Account is no longer
 * current when the response arrives, the read rejects rather than speaking for a retired Account. A settled
 * answer is only returned once the fresh Session is published through the sync owner, so the card that showed
 * the request as waiting leaves that state.
 */
async function readSessionRequestOutcome(
    sessionId: string, serverId: string | null, requestId: string, facts?: PendingRequestOccurrenceFacts, scope?: ServerAccountScope,
): Promise<SessionRequestReadOutcome> {
    const homeId = serverId ?? getActiveServerSnapshot().serverId;
    return await runWithServerRequestAuthorityForServerAccountScope(
        { ...(scope ? { scope } : { serverId: homeId }), activeRequest: serverFetch },
        (authority) => runWithServerAccountScopeRequestGuard(
            { scope: authority.scope, staleError: () => new Error('The Account changed while the request was being checked') },
            async (guard) => {
                guard.check();
                const { session } = await readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false, isCurrent: guard.isCurrent });
                guard.check();
                const pending = session.agentState?.requests?.[requestId]
                    ?? readSharedMetadataActionConfirmationState(session.metadata, session.metadataLayoutVersion)?.requests?.[requestId];
                const occurrence = { sessionId, requestId, ...facts };
                if (pending && (!facts || matchesPendingRequestOccurrence(occurrence,
                    { sessionId, requestId, ...pendingRequestOccurrenceFacts(pending) }))) {
                    return 'pending';
                }
                const completed = facts ? readSessionPresentationRequestCompletion(session, occurrence)
                    : readSessionPresentationCompletedRequests(session)?.[requestId];
                if (completed === 'canceled') throw Object.assign(new Error(), { code: 'permission_request_not_found' });
                if (!completed) {
                    if (pending) throw Object.assign(new Error(), { code: 'permission_request_not_found' });
                    throw new Error('The Session does not say whether the request is still waiting');
                }
                const published = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
                    serverId: authority.scope.serverId, forceRefresh: true, hydrateMessages: false,
                    authority, scopeCurrentness: guard.isCurrent,
                });
                guard.check();
                if (published.kind !== 'available') throw new Error('The settled Session could not be published');
                return 'settled';
            },
        ),
    );
}

async function readOpenMemberRequest(
    sessionId: string, scope: ServerAccountScope,
    facts: Readonly<{ requestId: string; turnId: string; requestCreatedAt: number }>,
) {
    return await runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch }, authority =>
        runWithServerAccountScopeRequestGuard({ scope, staleError: () => Object.assign(new Error('action_account_scope_changed'),
            { code: 'action_account_scope_changed' }) }, async guard => {
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false, isCurrent: guard.isCurrent });
            guard.check();
            if (session.access?.level !== 'owner') {
                throw Object.assign(new Error('permission_denied'), { code: 'permission_denied' });
            }
            const request = session.agentState?.requests?.[facts.requestId];
            const args = readRecord(request?.arguments);
            const preview = SessionMemberStartConfirmationV1Schema.safeParse(args.preview);
            if (!session.active || !request || !isSessionActionConfirmationRequest(request) || !preview.success
                || args.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || args.sessionId !== sessionId || args.turnId !== facts.turnId
                || !matchesPendingRequestOccurrence({ sessionId, ...facts }, {
                    sessionId, requestId: facts.requestId, ...pendingRequestOccurrenceFacts(request),
                })) {
                throw Object.assign(new Error('permission_request_not_found'), { code: 'permission_request_not_found' });
            }
            return { preview: preview.data, machineId: session.metadata?.machineId };
        }));
}

/** The app's Session actions, shared by transcript, Companion and linked plugin approvals. */
export function createAppSessionTranscriptActions(
    sessionId: string,
    serverId: string | null,
    options?: Readonly<{ expectedAccountId: string; onRetainedAnswer?: (localId: string) => void }>,
): SessionTranscriptActions {
    const execute = createFrontDoorActionExecute();
    const context = { surface: 'ui' as const, defaultSessionId: sessionId, ...(serverId ? { serverId } : {}),
        ...(options ? { expectedAccountId: options.expectedAccountId } : {}) };
    return Object.freeze({
        respondToPermission: async (params) => {
            const { id, approved, decision, ...fields } = params;
            const result = await execute('session.permission.respond', {
                ...fields, sessionId, requestId: id, decision: decision ?? (approved ? 'allow' : 'deny'),
            }, context);
            requireActionSuccess(result);
            if (readRetainedSessionAnswer(result.result)) return 'waiting';
        },
        respondToMemberStart: async ({ decision, ...facts }) => {
            const homeId = serverId ?? getActiveServerSnapshot().serverId;
            const scope = options ? { serverId: homeId, accountId: options.expectedAccountId }
                : await runWithServerRequestAuthorityForServerAccountScope({ serverId: homeId, activeRequest: serverFetch },
                    async authority => authority.scope);
            const open = await readOpenMemberRequest(sessionId, scope, facts);
            const account = await captureLazyActionAccountContext(homeId, undefined, undefined, scope);
            let off: boolean;
            try {
                const settings = resolveExecutorActionsSettingsV1(await account.readSettings());
                account.assertCurrent();
                off = !isActionEnabledByActionsSettings(SESSION_SPAWN_NEW_ACTION_ID_V1, settings, { surface: 'agent' });
            } finally {
                account.dispose();
            }
            if (decision === 'settings' && !off) return 'open';
            let result: SessionMemberStartResultV1 | undefined;
            if (off) {
                result = { status: 'refused', errorCode: 'action_disabled' };
            } else if (decision === 'approve') {
                const { input, workDepth } = open.preview;
                const executionTarget = input.executionTarget ?? (open.machineId ? { serverId: homeId, machineId: open.machineId } : undefined);
                if (!executionTarget) {
                    result = { status: 'refused', errorCode: 'target_unavailable' };
                } else {
                    const startContext: UiActionExecutorContext = {
                        ...context, serverId: homeId, expectedAccountId: scope.accountId, actionRequestId: facts.requestId,
                        memberStartConfirmation: { workDepth, assertOpen: async () => { await readOpenMemberRequest(sessionId, scope, facts); } },
                    };
                    const start = await execute.confirmed(SESSION_SPAWN_NEW_ACTION_ID_V1, {
                        ...input, executionTarget, manager: { sessionId }, observeSessionCommit: true,
                    }, startContext);
                    if (!start.ok) {
                        if (start.errorCode === 'permission_request_not_found') requireActionSuccess(start);
                        result = { status: 'refused', errorCode: start.errorCode };
                    } else {
                        const outcome = SessionSpawnNewActionResultV1Schema.safeParse(start.result).data;
                        if (!outcome) {
                            result = { status: 'refused', errorCode: 'invalid_action_output' };
                        } else if (outcome.type === 'error') {
                            result = { status: 'refused', errorCode: projectSessionSpawnNewRefusalFailureV1(outcome).errorCode };
                        } else {
                            result = outcome.sessionId ? { status: 'started', sessionId: outcome.sessionId }
                                : { status: 'refused', errorCode: 'outcome_unknown' };
                        }
                    }
                }
            }
            await sessionRespondToPermissionWithServerAccountScope(sessionId, {
                id: facts.requestId, turnId: facts.turnId, requestCreatedAt: facts.requestCreatedAt,
                ...(decision === 'approve' && !off ? { approved: true as const } : { approved: false as const }),
                ...(result ? { memberStartResult: result } : {}),
            }, { scope });
            return 'answered';
        },
        answerUserAction: async (params) => {
            const given = params.answers === undefined || params.decision === 'reject' ? null : readOwnGivenQuestion(serverId ?? getActiveServerSnapshot().serverId, {
                sessionId, requestId: params.id, turnId: params.turnId ?? undefined, requestCreatedAt: params.requestCreatedAt ?? undefined });
            const result = await execute('session.user_action.answer', { sessionId, requestId: params.id,
                ...(params.turnId ? { turnId: params.turnId } : {}),
                ...(params.requestCreatedAt === undefined ? {} : { requestCreatedAt: params.requestCreatedAt }),
                ...(params.handoverLocalId ? { handoverLocalId: params.handoverLocalId } : {}),
                ...(params.decision === 'reject'
                    ? { decision: 'reject' as const }
                    : params.answers === undefined ? { disposition: params.disposition }
                    : { answers: buildSessionUserActionAnswerItems(params.answers, params.answerDetails) }),
            }, params.answers !== undefined && params.liveQuestionAnswer ? { ...context, liveQuestionAnswer: true } : context);
            requireActionSuccess(result);
            const retained = readRetainedSessionAnswer(result.result);
            const questions = given && normalizeAskUserQuestionInput(given.input)?.questions;
            if (given && questions) {
                const words = describeRecordedAnswers(questions.filter(question => !question.isSecret), params) ?? {};
                const content = writeGiverAnswer(t('tools.askUserQuestion.answered'), describeGivenAnswer(questions, questions.map(question =>
                    question.isSecret ? t('tools.askUserQuestion.secretGiven') : words[question.answerKey] ?? '')));
                fireAndForget(tellHolderOwnAnswer(given, content, retained ? { ...retained, described: words } : undefined),
                    { tag: 'sessionTranscript.tellHolderOwnAnswer' });
            }
            if (retained) {
                options?.onRetainedAnswer?.(retained.pendingAnswerLocalId);
                return 'waiting';
            }
        },
        abort: async () => { requireActionSuccess(await execute('session.turn.cancel', { sessionId }, context)); },
        readRequestOutcome: (requestId, facts) => readSessionRequestOutcome(sessionId, serverId, requestId, facts,
            options && serverId ? { serverId, accountId: options.expectedAccountId } : undefined),
        submitMessage: async (text, options) => {
            await sync.submitMessage(sessionId, text, undefined,
                options?.permissionModeOverride ? { permissionMode: options.permissionModeOverride } : undefined,
                { ...options, ...(serverId ? { serverId } : {}) });
        },
    } satisfies SessionTranscriptActions);
}
