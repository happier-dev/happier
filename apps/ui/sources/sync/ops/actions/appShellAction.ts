import { AppShellActionInputSchemas, mutateAccountNoticeArtifactV1,
    readNoticeInboxAccountIdV1 } from '@happier-dev/protocol/actions/appShellActionFamily';
import { buildBrowserCaptureComposerAttachment } from '@happier-dev/protocol/browser/context/composerAttachment';
import { isAccountNoticeMutationActionIdV1, isNewSessionDraftEditActionIdV1, SESSION_DRAFT_AGENT_SET_ACTION_ID_V1,
    SESSION_DRAFT_DIRECTORY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { executeSessionBulkAction } from '@/components/sessions/actions/sessionBulkActionExecution';
import { SESSION_BULK_ACTION_IDS } from '@/components/sessions/actions/sessionBulkActionTypes';
import { isNewSessionDraftDeletionBlocked } from '@/components/sessions/drafts/newSessionDraftDeletion';
import { readAllActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { sessionsMarkReadWithServerScope } from '@/sync/ops/sessionReadState';
import {
    deleteSessionDraft, deleteSessionDraftWithScopedRuntime, getSessionDraftSnapshot,
    materializeExactSessionDraftWithScopedRuntime,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { mutateInactiveSessionDraft, runWithSessionDraftRepositoryScopedRuntime } from '@/sync/ops/sessionDrafts/runWithSessionDraftRepositoryScopedRuntime';
import { artifactContentUnavailable, captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';
import { appendHostComposerAttachment, applyRegisteredNewSessionAgentIntent, applyRegisteredNewSessionDirectoryIntent, applyRegisteredNewSessionModelIntent } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { invokeMountedWorkRead } from './mountedWorkReadAction';
import { sync } from '@/sync/sync';
import { appendToSessionDraft } from '@/components/sessions/composer/appendToSessionDraft';
import { navigateToSavedNewSessionDraft } from '@/components/sessions/drafts/newSessionDraftNavigation';
import { resolveRuntimeFeatureDecisionOrThrow } from '@/sync/domains/features/featureDecisionInputs';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionComposerDocumentBinding } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { isSideChatActionId } from '@happier-dev/protocol/actions/sideChatActionIds';
import type { UiActionExecutorContext } from './defaultActionExecutor';
import { invokeSideChatAction } from '@/components/sessions/sideChat/sideChatActionOwner';

export async function openMaterializedNewSessionDraft(
    draftId: string, lifetime: ServerAccountScopeLifetime, signal?: AbortSignal,
) {
    if (!getSessionDraftSnapshot(lifetime.scope, { kind: 'newSession', draftId })) return { status: 'missing' as const };
    const opened = await navigateToSavedNewSessionDraft(draftId, lifetime.scope, () => lifetime.isCurrent() && !signal?.aborted);
    return opened ? { status: 'opened' as const, draftId } : { status: 'unavailable' as const };
}

type SessionDraftAppendActionInput = ReturnType<typeof AppShellActionInputSchemas['session.draft.append']['parse']>;

function appendActionInputToSessionDraft(
    input: SessionDraftAppendActionInput,
    scope: ServerAccountScope,
    sessionBinding?: SessionComposerDocumentBinding,
) {
    if ('browserContext' in input) {
        return appendHostComposerAttachment({ scope, ref: { kind: 'session', sessionId: input.sessionId },
            attachment: buildBrowserCaptureComposerAttachment(input.browserContext, randomUUID(), t('browserSurface.title')),
            sessionBinding });
    }
    return appendToSessionDraft({ sessionTarget: { ...scope, sessionId: input.sessionId },
        items: [{ kind: 'text', text: input.text }], sessionBinding, discussionSource: input.discussionSource });
}

export async function appendToActiveSessionDraft(
    input: SessionDraftAppendActionInput,
    lifetime: ServerAccountScopeLifetime, createdAtMs: number, signal?: AbortSignal, assertCurrent?: () => void,
) {
    const { sessionId } = input;
    await sync.materializeExistingSessionDraft(sessionId, lifetime);
    signal?.throwIfAborted();
    if (assertCurrent) assertCurrent();
    else if (!lifetime.isCurrent()) return { status: 'unavailable' as const };
    const appended = await appendActionInputToSessionDraft(input, lifetime.scope);
    return appended.status === 'applied' ? { status: 'appended' as const, sessionId, createdAtMs } : { status: 'unavailable' as const };
}

/** Thin projection of the incumbent bulk-acknowledgement and draft-repository owners. */
export function createAppShellAction(accountContext?: LazyActionAccountContext): NonNullable<ActionExecutorDeps['appShellAction']> {
    return async ({ actionId, input, context }) => {
        if (isSideChatActionId(actionId)) return invokeSideChatAction(actionId, input, context);
        if (isAccountNoticeMutationActionIdV1(actionId)) {
            const accountId = readNoticeInboxAccountIdV1(context);
            const serverId = accountContext?.serverId ?? context.serverId;
            if (!accountId || !serverId) return { ok: false, errorCode: 'forbidden', error: 'forbidden' };
            const account = accountContext ?? await captureLazyActionAccountContext(serverId, context.signal);
            try {
                const assertCurrent = () => {
                    context.signal?.throwIfAborted();
                    account.assertCurrent();
                    if (account.accountId !== accountId || context.serverId
                        && !areServerProfileIdentifiersEquivalent(account.serverId, context.serverId)) {
                        throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
                    }
                };
                let basis: DecryptedArtifact | null = null;
                return await mutateAccountNoticeArtifactV1(actionId, input, { accountId, assertCurrent,
                    read: async artifactId => {
                        basis = await account.readArtifact(artifactId, { fresh: true, signal: context.signal });
                        if (!basis?.isDecrypted || basis.draft === true || basis.bodyVersion === undefined) return null;
                        const header = basis.rawHeader ?? basis.header;
                        if (!header) return null;
                        return { ...basis, artifactId: basis.id, header, body: basis.body,
                            revision: { headerVersion: basis.headerVersion, bodyVersion: basis.bodyVersion } };
                    },
                    write: async request => {
                        assertCurrent();
                        if (!basis) throw new Error('usage_notice_unavailable');
                        const committed = await account.updateArtifact(request.artifactId, request.header, request.body, basis, assertCurrent);
                        if (!committed || committed.bodyVersion === undefined) throw artifactContentUnavailable(committed);
                        return { ok: true, revision: { headerVersion: committed.headerVersion, bodyVersion: committed.bodyVersion } };
                    },
                });
            } finally { if (!accountContext) account.dispose(); }
        }
        if (actionId === 'session.draft.append') {
            context.signal?.throwIfAborted();
            const serverId = accountContext?.serverId ?? context.serverId;
            if (!serverId) return { status: 'unavailable' };
            const account = accountContext ?? await captureLazyActionAccountContext(serverId, context.signal);
            try {
                account.assertCurrent();
                if ((context.serverId && !areServerProfileIdentifiersEquivalent(account.serverId, context.serverId))
                    || (context.runtimeAccountId && context.runtimeAccountId !== account.accountId)) return { status: 'unavailable' };
                const parsed = AppShellActionInputSchemas[actionId].parse(input);
                const { sessionId } = parsed;
                const discussionSource = 'discussionSource' in parsed ? parsed.discussionSource : undefined;
                if (discussionSource && !areServerProfileIdentifiersEquivalent(discussionSource.serverId, account.serverId)) {
                    return { status: 'unavailable' };
                }
                const createdAtMs = Date.now();
                const scope = account.accountOnlyLifetime.scope;
                if (!areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) {
                    const appended = await mutateInactiveSessionDraft({
                        binding: account.accountOnlyLifetime,
                        activeRequest: account.request,
                        sessionId,
                        apply: async binding => {
                            account.assertCurrent();
                            return await appendActionInputToSessionDraft(parsed, binding.scope, binding);
                        },
                    });
                    return appended?.status === 'applied'
                        ? { status: 'appended', sessionId, createdAtMs }
                        : { status: 'unavailable' };
                }
                return await appendToActiveSessionDraft(parsed,
                    account.accountOnlyLifetime, createdAtMs, context.signal, account.assertAccountCurrent);
            } finally { if (!accountContext) account.dispose(); }
        }
        if (actionId === 'session.work.get' || actionId === 'inbox.get') {
            if (!context.serverId || !context.runtimeAccountId) return { status: 'unavailable' };
            const account = accountContext ?? await captureLazyActionAccountContext(context.serverId, context.signal);
            try {
                account.assertCurrent();
                if (!areServerProfileIdentifiersEquivalent(account.serverId, context.serverId)
                    || account.accountId !== context.runtimeAccountId) return { status: 'unavailable' };
                if (actionId === 'inbox.get') {
                    const read = AppShellActionInputSchemas['inbox.get'].parse(input);
                    if ('projection' in read) {
                        const { listAutomationDefinitionRuns } = await import('@/sync/api/automations/apiAutomationRuns');
                        const page = await listAutomationDefinitionRuns({ attention: 'required', cursor: read.cursor,
                            signal: context.signal, credentials: account.credentials, requestContext: account });
                        account.assertCurrent();
                        return { status: 'automation_attention', ...page };
                    }
                }
                const result = await invokeMountedWorkRead({ actionId, input,
                    context: { ...context, serverId: account.serverId, runtimeAccountId: account.accountId } });
                account.assertCurrent();
                return result;
            } finally { if (!accountContext) account.dispose(); }
        }
        if (isNewSessionDraftEditActionIdV1(actionId)) {
            context.signal?.throwIfAborted();
            accountContext?.assertCurrent();
            const expectedServerId = accountContext?.serverId ?? context.serverId ?? undefined;
            const expectedAccountId = accountContext?.accountId ?? context.runtimeAccountId ?? context.expectedAccountId;
            if (context.runtimeAccountId && context.expectedAccountId
                && context.runtimeAccountId !== context.expectedAccountId) return { status: 'unavailable' };
            if (accountContext && context.serverId
                && !areServerProfileIdentifiersEquivalent(accountContext.serverId, context.serverId)) return { status: 'unavailable' };
            if (accountContext && context.runtimeAccountId && accountContext.accountId !== context.runtimeAccountId) return { status: 'unavailable' };
            const scope = {
                ...(expectedServerId ? { serverId: expectedServerId } : {}),
                ...(expectedAccountId ? { accountId: expectedAccountId } : {}),
            };
            if (actionId === SESSION_DRAFT_DIRECTORY_SET_ACTION_ID_V1) {
                const { ref, directory } = AppShellActionInputSchemas[actionId].parse(input);
                return { status: applyRegisteredNewSessionDirectoryIntent(ref, directory, scope) ? 'applied' : 'unavailable' };
            }
            if (actionId === SESSION_DRAFT_AGENT_SET_ACTION_ID_V1) {
                const { ref, agent } = AppShellActionInputSchemas[actionId].parse(input);
                return { status: await applyRegisteredNewSessionAgentIntent(ref, agent, scope) ? 'applied' : 'unavailable' };
            }
            const { ref, model } = AppShellActionInputSchemas[actionId].parse(input);
            return { status: await applyRegisteredNewSessionModelIntent(ref, model, scope) ? 'applied' : 'unavailable' };
        }
        if (actionId === 'inbox.mark_all_read') {
            const { targets } = AppShellActionInputSchemas[actionId].parse(input);
            // The Inbox button captures the focused Account for admission and can mark across Homes.
            const fromApp = context.surface === 'ui' && !context.expectedAccountId && isPresentUserHostInvocation(context);
            const accountScoped = !fromApp && (accountContext?.accountId ?? context.runtimeAccountId ?? context.expectedAccountId);
            const serverId = accountContext?.serverId ?? context.serverId;
            const result = await executeSessionBulkAction({
                action: { id: SESSION_BULK_ACTION_IDS.markRead },
                targets: targets.map((target) => ({
                    ...target,
                    key: sessionAddressKey(target),
                    readState: accountScoped && !areServerProfileIdentifiersEquivalent(target.serverId, serverId) ? undefined : 'unread',
                })),
                context: {
                    markSessionsRead: ({ serverId, targets: group }) =>
                        sessionsMarkReadWithServerScope(serverId ?? '', group, context.signal),
                    ...(context.signal ? { cancelSignal: { isCancelled: () => context.signal?.aborted === true } } : {}),
                },
            });
            return { results: result.results.map(({ target, status, reasonCode }) => ({
                serverId: target.serverId,
                sessionId: target.sessionId,
                status,
                ...(status === 'failed' && reasonCode ? { reasonCode } : {}),
            })) };
        }
        const { draftId } = AppShellActionInputSchemas[actionId].parse(input);
        const unavailable = () => actionId === 'session.draft.delete'
            ? { ok: false as const, errorCode: 'session_draft_unavailable', error: 'session_draft_unavailable' }
            : { status: 'unavailable' as const };
        const serverId = context.serverId ?? getActiveServerAccountScope()?.serverId;
        if (!serverId && !accountContext) return unavailable();
        const account = accountContext ?? await captureLazyActionAccountContext(serverId!, context.signal);
        try {
            account.assertCurrent();
            const scope = account.accountLifetime.scope;
            if ((context.serverId && !areServerProfileIdentifiersEquivalent(scope.serverId, context.serverId))
                || (context.runtimeAccountId && scope.accountId !== context.runtimeAccountId)) return unavailable();
            const address = { kind: 'newSession' as const, draftId };
            if (actionId === 'session.draft.open') {
                if (!getSessionDraftSnapshot(scope, address)) {
                    const materialized = await runWithSessionDraftRepositoryScopedRuntime({
                        binding: account.accountLifetime, activeRequest: account.request,
                        operation: async ({ scope, runtime, isCurrent }) => {
                            await materializeExactSessionDraftWithScopedRuntime({ scope, address, runtime, isCurrent });
                            return true;
                        },
                    });
                    if (materialized !== true) return { status: 'unavailable' };
                }
                account.assertCurrent();
                return await openMaterializedNewSessionDraft(draftId, account.accountLifetime, context.signal);
            }
            const captured = (context as UiActionExecutorContext).newSessionDraftDeletion;
            if (captured && (!areServerAccountScopesEqual(scope, captured.scope)
                || captured.snapshot.address.kind !== 'newSession' || captured.snapshot.address.draftId !== draftId)) {
                return unavailable();
            }
            const expectedSnapshot = captured?.snapshot;
            const disposition = () => {
                account.assertCurrent();
                const draft = getSessionDraftSnapshot(scope, address);
                if (!draft) return 'missing' as const;
                return isNewSessionDraftDeletionBlocked({ draft, accountId: scope.accountId, operations: readAllActionOperations() })
                    ? 'launch_custody' as const : 'deletable' as const;
            };
            const synchronization = await resolveRuntimeFeatureDecisionOrThrow({ featureId: 'sessions.drafts', serverId: scope.serverId });
            account.assertCurrent();
            // A Home without synchronized drafts retains its incumbent local-only deletion.
            // Otherwise even the focused app must read the exact Account draft before deciding it is missing.
            if (synchronization.state !== 'enabled' && areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) {
                const status = disposition();
                if (status !== 'deletable') return { status };
                const deleted = await deleteSessionDraft({ scope, address, expectedSnapshot });
                account.assertCurrent();
                return deleted ? { status: 'deleted' } : unavailable();
            }
            let deletionStarted = false;
            try {
                const result = await runWithSessionDraftRepositoryScopedRuntime({
                    binding: account.accountLifetime,
                    activeRequest: account.request,
                    operation: async ({ scope, runtime, isCurrent }) => {
                        await materializeExactSessionDraftWithScopedRuntime({ scope, address, runtime, isCurrent });
                        const status = disposition();
                        if (status !== 'deletable') return { status };
                        deletionStarted = true;
                        const deleted = await deleteSessionDraftWithScopedRuntime({ scope, address, runtime, isCurrent, expectedSnapshot });
                        account.assertCurrent();
                        return deleted ? { status: 'deleted' as const }
                            : { ok: false as const, errorCode: 'session_draft_conflict', error: 'session_draft_conflict' };
                    },
                });
                account.assertCurrent();
                return result ?? unavailable();
            } catch (error) {
                const transient = readTransientAvailabilityFailure(error && typeof error === 'object' && 'code' in error ? error.code : undefined);
                if (transient && !transient.effectMayHaveApplied) {
                    return { ok: false, errorCode: transient.code, error: transient.code };
                }
                // A transport/currentness/cleanup failure after starting deletion cannot prove no effect.
                if (deletionStarted) return { ok: false, errorCode: 'outcome_uncertain', error: 'outcome_uncertain',
                    failureCause: projectActionFailureCauseV1(error, actionId) };
                throw error;
            }
        } finally {
            if (!accountContext) account.dispose();
        }
    };
}
