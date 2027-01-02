import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createTargetActionApprovalDecision, publishTargetActionApprovalResult } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { resolveApprovalExecutor, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isTargetApproval } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { isSavedDataApprovalRefusal, projectTargetActionApprovalInvocationV1, readSavedDataAskSessionId, savedDataAskDigestV1, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { readRequestPluginWorkV1 } from '@happier-dev/protocol/plugins/data/requestPluginWorkV1';
import { projectCarriedAskV1 } from '@happier-dev/protocol/approvals/carriedAskV1';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { readScopedRunningSessionInstallation } from '@/sync/ops/sessions/tellSessionsElsewhere';
import { randomUUID } from '@/platform/randomUUID';
import type { LazyActionAccountContext } from './actionAccountContext';
import { resolveApprovalReplayRoute } from './approvalReplayRoute';
import { replayLiveCliApproval } from './liveCliApprovalReplay';

type DecisionDeps = Parameters<typeof createTargetActionApprovalDecision>[0];

function readErrorCode(error: unknown): string {
    const rawCode = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code.trim()
        ? error.code.trim()
        : null;
    return rawCode ?? 'approval_context_unavailable';
}

type AskedWork = Readonly<{ actionId: string; input: unknown }>;
/** The question that the person had on screen when they answered. It stays in this App. */
export type ShownApprovalRequest = Readonly<{ artifactId: string; request: ApprovalRequest | TargetActionApprovalRequestV1 }>;

/** What an answer stands for: the question they saw, else (voice, settings, another App flow) the one this answer read. */
export function readAnsweredWork(artifactId: string, read: ShownApprovalRequest['request'], shown?: ShownApprovalRequest): AskedWork | null {
    const request = shown?.artifactId === artifactId ? shown.request : read;
    const runs = isTargetApproval(request) ? projectTargetActionApprovalInvocationV1(request) : request;
    return runs && { actionId: runs.actionId, input: runs.actionArgs };
}

const digestAskedWork = (work: AskedWork | null) => computeActionInputApprovalDigestV1(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
    work && { actionId: work.actionId, input: work.input });

export const isSameAskedWork = (before: AskedWork | null, after: AskedWork | null): boolean =>
    digestAskedWork(before) === digestAskedWork(after);

/**
 * The one carried-Ask input for deciding an Ask on another person's Machine: today's input plus the Ask's own
 * key, or null when there is nothing of this Account's to carry. Own Machines never call it.
 * That other person's Machine wrote the Ask, so an approval only goes on for the Action and input in `answered`.
 */
export function carriedAskForeignCustodyInput(account: LazyActionAccountContext, artifactId: string,
    input: Readonly<{ decision: string }>, answered: AskedWork | null, expectedTargetAskDigest?: string) {
    return async (signal: AbortSignal | undefined) => {
        try {
            const opened = await account.openArtifactForCarriedAsk(artifactId, signal);
            const carried = opened && projectCarriedAskV1({ accountId: account.accountId, artifactId, decision: input.decision,
                opened: { ...opened, header: opened.artifact.header ?? {}, body: opened.artifact.body },
                ...(expectedTargetAskDigest ? { expectedTargetAskDigest } : {}) });
            if (!carried) return expectedTargetAskDigest ? { ok: false as const, errorCode: 'present_user_required',
                error: 'present_user_required', effectAttempted: false as const } : null;
            if (carried.approvedAction && !isSameAskedWork(carried.approvedAction, answered)) {
                return { ok: false as const, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false as const };
            }
            const { openedAsk, ...approved } = carried;
            return { input: { ...input, openedAsk }, ...approved };
        } catch (error) {
            const code = signal?.aborted ? 'cancelled' : readErrorCode(error);
            return { ok: false as const, errorCode: code, error: code };
        }
    };
}

/**
 * The App reads the Home's settings for whoever asked. A connection refusal settles the Ask; an allowed Action
 * can proceed. Ask first and unreadable settings leave the question with the person.
 */
async function readSettingsRefusal(account: LazyActionAccountContext, request: TargetActionApprovalRequestV1,
    artifactId: string, machineId: string, signal?: AbortSignal) {
    const refused = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode, effectAttempted: false as const });
    const origin = request.executionOriginV1;
    const runs = projectTargetActionApprovalInvocationV1(request);
    const work = runs && readRequestPluginWorkV1({ actionId: runs.actionId, input: runs.actionArgs });
    const sessionId = readSavedDataAskSessionId(request);
    const { scope } = account.accountOnlyLifetime;
    const installation = sessionId ? readScopedRunningSessionInstallation(scope, sessionId, machineId) : null;
    if (!work || !origin || origin.accountId !== account.accountId || !installation) return refused('present_user_required');
    try {
        const [{ readChoiceForCaller }, { resolveExecutorActionsSettingsV1 }, { settingsParse }, { raw }, sessionApprovalConsents] = await Promise.all([
            import('@/sync/api/plugins/data/requestPluginData'), import('@/sync/domains/settings/actionsSettings'),
            import('@/sync/domains/settings/settings'), account.readRawSettingsSnapshot(),
            // What they chose for this one Session. That computer can't open it either.
            sessionId ? import('@happier-dev/protocol/actions/sessionApprovalConsentsV1').then(({ loadSessionApprovalConsentsV1 }) =>
                loadSessionApprovalConsentsV1({ list: account.workflowArtifacts.list }, sessionId, signal)) : null]);
        const choice = await readChoiceForCaller({ accountLifetime: account.accountOnlyLifetime }, work, {
            surface: origin.surface, authority: origin.authority, actionCaller: origin.caller, serverId: account.serverId,
            actionsSettings: resolveExecutorActionsSettingsV1(settingsParse(raw)), sessionApprovalConsents, ...(signal ? { signal } : {}) });
        if (typeof choice !== 'string') return { connectionRefusal: choice };
        if (choice !== 'allowed') return refused(choice === 'off' ? 'action_disabled' : 'present_user_required');
        return { askDigest: savedDataAskDigestV1(artifactId, request), executorKeyPin: installation };
    } catch (error) { return refused(signal?.aborted ? 'cancelled' : readErrorCode(error)); }
}

/** Deliver a target decision to its canonical executor; only a retained local invocation spends local input. */
export function createUiTargetActionApprovalReplay(params: Readonly<{
    account: LazyActionAccountContext | null;
    read: DecisionDeps['read'];
    update: DecisionDeps['update'];
    hasLocalInvocation: (artifactId: string) => boolean;
    shownApprovalRequest?: ShownApprovalRequest;
}>): NonNullable<ActionExecutorDeps['targetActionApprovalReplay']> {
    const local = createTargetActionApprovalDecision({ read: params.read, update: params.update,
        hasLiveInvocation: params.hasLocalInvocation });
    return async args => {
        let request: Awaited<ReturnType<DecisionDeps['read']>>;
        try { request = await params.read(args.artifactId, args.initialRead); }
        catch (error) {
            if (args.context?.signal?.aborted) {
                return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            }
            const code = readErrorCode(error);
            return { ok: false, errorCode: code, error: code };
        }
        if (!request) return null;
        const executor = resolveApprovalExecutor(request);
        if (!args.bySettings && executor.kind === 'live_invocation'
            && (!executor.daemonMachineId || params.hasLocalInvocation(args.artifactId))) {
            if (args.narrowedInput !== undefined) return { ok: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
            if (!executor.daemonMachineId && (request.status === 'open' || request.status === 'approved')) {
                const live = await replayLiveCliApproval({
                    account: params.account, artifactId: args.artifactId, request,
                    decision: args.decision, context: args.context ?? {},
                    ...(args.triggerConsent ? { triggerConsent: args.triggerConsent } : {}),
                    ...(args.signal ? { signal: args.signal } : {}),
                });
                if (live) return live;
            }
            return local({ ...args, initialRead: { request } });
        }
        const machineId = executor.kind === 'daemon' ? executor.machineId
            : executor.kind === 'live_invocation' ? executor.daemonMachineId : null;
        const account = params.account;
        const context = args.context;
        if (!account || account.credentialAuthorityKind !== 'account'
            || !context || (context.surface !== 'ui' && context.surface !== 'voice') || context.authority !== 'present_user'
            || context.externalActionCredential || context.externalActionExecutionAuthorization || context.rpcSessionAuthorization
            || context.actionCaller && context.actionCaller.kind !== 'host') {
            return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
        }
        const route = resolveApprovalReplayRoute(request);
        if (args.decision === 'cancel' && request.status === 'open' && !route) {
            return local({ ...args, initialRead: { request } });
        }
        if (!machineId || !route || route.serverIdentityId !== account.serverIdentityId) {
            return { ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable' };
        }
        if (isSavedDataApprovalRefusal(request) || args.bySettings && request.status !== 'open') {
            account.assertCurrent();
            return local({ ...args, initialRead: { request } });
        }
        const settings = args.bySettings ? await readSettingsRefusal(account, request, args.artifactId, machineId, args.signal) : null;
        if (settings && 'ok' in settings) return settings;
        account.assertCurrent();
        if (settings && 'connectionRefusal' in settings && settings.connectionRefusal) {
            return local({ ...args, initialRead: { request } }, settings.connectionRefusal);
        }
        const input = { artifactId: args.artifactId, decision: args.decision,
            ...(args.narrowedInput === undefined ? {} : { narrowedInput: args.narrowedInput }),
            ...(args.triggerConsent ? { triggerConsent: args.triggerConsent } : {}),
            ...(args.bySettings ? { bySettings: args.bySettings } : {}),
            serverIdentityId: route.serverIdentityId, originServerId: route.originServerId };
        const result = await executeOriginalAccountMachineAction({ account, machineId,
            actionId: 'approval.request.decide', requestId: context.actionRequestId ?? randomUUID(), input,
            // Another person's Machine cannot open this Account's Ask; own Machines read it as before.
            foreignCustodyInput: carriedAskForeignCustodyInput(account, args.artifactId, input,
                readAnsweredWork(args.artifactId, request, params.shownApprovalRequest), settings?.askDigest),
            ...(settings ? { executorKeyPin: settings.executorKeyPin } : {}),
            ...(args.signal ? { signal: args.signal } : {}),
        });
        account.assertResultCurrent(getActionSpec('approval.request.decide').sideEffectClass);
        // The computer answers this Account; the finished request's result then goes to the Session that asked.
        if (result) return await publishTargetActionApprovalResult({ artifactId: args.artifactId, result,
            request: args.publishResult ? await params.read(args.artifactId).catch(() => null) : null,
            update: params.update, publishResult: args.publishResult });
        return { ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable' };
    };
}
