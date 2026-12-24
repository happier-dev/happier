import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createTargetActionApprovalDecision, publishTargetActionApprovalResult } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { computeOpenedTargetActionAskBodyDigestV1, type OpenedTargetActionAskV1 } from '@happier-dev/protocol/approvals/openedTargetActionAskV1';
import { encodeBase64 } from '@/encryption/base64';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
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

/**
 * An encrypted Account's own Ask (built-in or plugin Action), opened exactly as stored, so the Machine that
 * runs it can open this one Ask without the Account's root material. Only an Ask
 * this Account requested is carried; anything else is sent without a key.
 */
async function openCarriedAsk(account: LazyActionAccountContext, artifactId: string, signal: AbortSignal | undefined) {
    const opened = await account.openArtifactForCarriedAsk(artifactId, signal);
    if (!opened) return null;
    const parsed = approvalArtifactBodyMatchesHeaderV1(opened.artifact.header ?? {}, opened.artifact.body);
    // A built-in Action's Ask (v2) and a plugin's target Action Ask both record who requested them.
    const origin = parsed?.family === 'target_action' ? parsed.request.executionOriginV1
        : parsed?.family === 'built_in' && parsed.request.v === 2 ? parsed.request.executionOriginV1 : undefined;
    if (origin?.accountId !== account.accountId) return null;
    const openedAsk: OpenedTargetActionAskV1 = { dataKey: encodeBase64(opened.dataKey, 'base64'), dataEncryptionKey: opened.dataEncryptionKey,
        headerVersion: opened.headerVersion, bodyVersion: opened.bodyVersion,
        bodySha256: computeOpenedTargetActionAskBodyDigestV1(opened.storedBody) };
    return { openedAsk, ...(parsed?.family === 'built_in' ? { approvedAsk: { artifactId, actionId: parsed.request.actionId,
        // The approved Action runs again as whoever asked, so that surface's setting decides.
        surface: origin.caller.kind === 'session' ? 'agent' as const : origin.surface } } : {}) };
}

/**
 * The one carried-Ask input for deciding an Ask on another person's Machine: today's input plus the Ask's own
 * key, or null when there is nothing of this Account's to carry. An approval also names the Ask's Action, so the
 * decision from this person's Settings goes along. Own Machines never call it.
 */
export function carriedAskForeignCustodyInput(account: LazyActionAccountContext, artifactId: string,
    input: Readonly<{ decision: string }>) {
    return async (signal: AbortSignal | undefined) => {
        try {
            const carried = await openCarriedAsk(account, artifactId, signal);
            if (!carried) return null;
            return { input: { ...input, openedAsk: carried.openedAsk },
                ...(input.decision === 'approve' && carried.approvedAsk ? { approvedAsk: carried.approvedAsk } : {}) };
        } catch (error) {
            const code = signal?.aborted ? 'cancelled' : readErrorCode(error);
            return { ok: false as const, errorCode: code, error: code };
        }
    };
}

/** Deliver a target decision to its canonical executor; only a retained local invocation spends local input. */
export function createUiTargetActionApprovalReplay(params: Readonly<{
    account: LazyActionAccountContext | null;
    read: DecisionDeps['read'];
    update: DecisionDeps['update'];
    hasLocalInvocation: (artifactId: string) => boolean;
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
        if (executor.kind === 'live_invocation'
            && (!executor.daemonMachineId || params.hasLocalInvocation(args.artifactId))) {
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
        if (!machineId || !route || route.serverIdentityId !== account.serverIdentityId) {
            return { ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable' };
        }
        account.assertCurrent();
        const input = { artifactId: args.artifactId, decision: args.decision,
            ...(args.triggerConsent ? { triggerConsent: args.triggerConsent } : {}),
            serverIdentityId: route.serverIdentityId, originServerId: route.originServerId };
        const result = await executeOriginalAccountMachineAction({ account, machineId,
            actionId: 'approval.request.decide', requestId: context.actionRequestId ?? randomUUID(), input,
            // Another person's Machine cannot open this Account's Ask; own Machines read it as before.
            foreignCustodyInput: carriedAskForeignCustodyInput(account, args.artifactId, input),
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
