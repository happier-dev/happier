import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { DaemonTerminalCloseResponseSchema, DaemonTerminalEnsureResponseSchema, DaemonTerminalListResponseV1Schema, type DaemonTerminalEnsureRequest, type DaemonTerminalEnsureResponse } from '@happier-dev/protocol/daemon/terminal';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { createActionApprovalContinuation, awaitActionApprovalResult } from '@/components/approvals/actionApprovalContinuation';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { randomUUID } from '@/platform/randomUUID';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';
import { Modal } from '@/modal';
import { t } from '@/text';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { dispatchSessionTerminalWorkspaceCommand, readSessionTerminalWorkspaceForScope, setSessionTerminalPendingActionApproval } from '@/components/sessions/terminal/sessionTerminalWorkspaceRuntime';
import { readSessionTerminalWorkspace } from '@/components/sessions/terminal/sessionTerminalWorkspace';
import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { inspectMachineTerminalMemberApproval } from '@/components/sessions/terminal/machineTerminalApproval';
import { buildProjectTerminalKey, resolveProjectTerminalScope } from '@/components/projects/detail/projectTerminalScope';
import { resolveSessionTerminalIdentity } from '@/components/sessions/terminal/sessionTerminalMode';
import { readSessionTerminalRequestSessionId } from '@/components/sessions/terminal/sessionTerminalRequest';
import { findTabTerminal } from '@/components/sessions/terminal/listedMachineTerminals';
import { awaitPendingMachineTerminalCreation, serializeMachineTerminalAdmission } from '@/sync/ops/machineTerminal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { demoUnavailableError } from '@/sync/runtime/demoUnavailable';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

type TerminalAccount = Pick<LazyActionAccountContext, 'serverId' | 'accountId' | 'accountLifetime' | 'assertAccountCurrent' | 'fetchArtifact' | 'dispose'>;

/** The Demo holds no credentials: its terminal runs in this window, under the Demo Account that is open. */
async function captureTerminalAccount(serverId: string): Promise<TerminalAccount> {
    const accountLifetime = isDemoRuntimeInstalled() ? captureActiveServerAccountScopeLifetime() : null;
    if (!accountLifetime) return captureLazyActionAccountContext(serverId);
    return { ...accountLifetime.scope, accountLifetime, dispose: () => {},
        assertAccountCurrent: () => { if (!accountLifetime.isCurrent()) throw demoUnavailableError('Account context'); },
        fetchArtifact: async () => { throw demoUnavailableError('Artifact read'); } };
}

/** The mounted controller consumes the original Action result, never replays an approved open. */
export type MachineTerminalAdmissionResult = Extract<DaemonTerminalEnsureResponse, { ok: true }>
    | Readonly<{ ok: false; errorCode: string; error: string; cancelled?: true;
        /** The Action's own failure, so the pane can say why it was refused. */
        failure?: ActionExecuteFailure }>;
export function useMachineTerminalActionAdmission(input: Readonly<{ terminalKey: string; workspace?: WorkspaceAddressV2;
    serverId?: string | null; machineId?: string | null; scopeId?: string; memberId?: string }>) {
    const router = useRouter();
    const managed = input.workspace && isManagedWorkspaceRefV2(input.workspace) ? input.workspace : undefined;
    const machineId = input.workspace ? resolveWorkspaceSyncExecutionMachineIdV1(input.workspace) : input.machineId;
    const workspace = React.useMemo(() => input.workspace, [input.workspace?.serverId, machineId,
        input.workspace?.workspaceId, input.workspace?.rootPath, managed?.managedId, managed?.controller.installationId]);
    const lifetime = React.useMemo(() => workspace ? captureActiveServerAccountScopeLifetime() : null,
        [input.terminalKey, workspace]);
    const serverId = React.useMemo(() => workspace?.serverId ?? input.serverId ?? getActiveServerSnapshot().serverId,
        [input.terminalKey, input.serverId, workspace?.serverId]);
    const accountContext = React.useRef<TerminalAccount | null>(null);
    React.useEffect(() => () => {
        const captured = accountContext.current;
        accountContext.current = null;
        if (!captured) return;
        // The existing in-flight creation owner, not the mounted view, keeps
        // credential retirement observed until issued receipt custody settles.
        if (machineId) void awaitPendingMachineTerminalCreation(machineId, input.terminalKey, {
            serverId: captured.serverId, accountId: captured.accountId,
        }).then(() => captured.dispose(), () => captured.dispose());
        else captured.dispose();
    }, [input.terminalKey, machineId, serverId, workspace]);
    const execute = React.useMemo(() => createFrontDoorActionExecute(), []);
    const approval = useActionApprovalContinuation({ scopeKey: input.terminalKey,
        serverId, onExecuted: () => {} });
    const capture = React.useCallback(async (signal: AbortSignal) => {
        signal.throwIfAborted();
        const authority = accountContext.current ?? await captureTerminalAccount(serverId);
        if (signal.aborted) {
            if (accountContext.current !== authority) authority.dispose();
            signal.throwIfAborted();
        }
        if (accountContext.current && accountContext.current !== authority) authority.dispose();
        const captured = accountContext.current ?? authority;
        accountContext.current = captured;
        captured.assertAccountCurrent();
        if (workspace && (!lifetime?.isCurrent()
            || !areServerProfileIdentifiersEquivalent(captured.serverId, workspace.serverId)
            || captured.accountId !== lifetime.scope.accountId)) {
            throw Object.assign(new Error('terminal_access_denied'), { code: 'terminal_access_denied' });
        }
        return captured.accountLifetime;
    }, [serverId, workspace, lifetime]);
    const readMember = React.useCallback(() => input.scopeId ? readSessionTerminalWorkspaceForScope(input.scopeId,
        parseSessionPaneScopeId(input.scopeId) ? readSessionTerminalWorkspace(undefined) : undefined)?.tabs
        .flatMap(tab => tab.terminals).find(member => member.id === input.memberId) : undefined, [input.scopeId, input.memberId]);
    const admit = React.useCallback(async (request: DaemonTerminalEnsureRequest, restart: boolean, signal: AbortSignal,
        context?: ActionExecutorContext,
        onIssuedReceipt?: (receipt: Extract<DaemonTerminalEnsureResponse, { ok: true }>, scope: ServerAccountScope) => void | Promise<void>,
        openIntent: 'passive' | 'explicit' | 'wake' = 'passive',
    ): Promise<MachineTerminalAdmissionResult> => {
        if (workspace && (!lifetime?.isCurrent()
            || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, workspace.serverId))) {
            return { ok: false, errorCode: 'terminal_access_denied', error: 'terminal_access_denied' };
        }
        const script = request.launch?.kind === 'package_script';
        const waitForExplicitOpen = (authority: TerminalAccount | null) => {
            if (input.scopeId && input.memberId && authority?.accountLifetime.isCurrent()) {
                dispatchSessionTerminalWorkspaceCommand(input.scopeId, { type: 'openCancelled', terminalId: input.memberId, cancelled: true });
            }
        };
        const fail = (code: string, failure?: ActionExecuteFailure): MachineTerminalAdmissionResult => {
            const cancelled = isActionApprovalDeclinedErrorCode(code);
            // Declining a restart does not mean its existing PTY was never opened.
            if (cancelled && !restart) waitForExplicitOpen(accountContext.current);
            return { ok: false, errorCode: code, error: failure?.error ?? code,
                ...(failure ? { failure } : {}), ...(cancelled ? { cancelled: true as const } : {}) };
        };
        await capture(signal);
        const capturedAuthority = accountContext.current!;
        if (context?.signal?.aborted) return fail('action_cancelled');
        if (context?.runtimeAccountId && context.runtimeAccountId !== capturedAuthority.accountId) return fail('terminal_access_denied');
        if (context?.serverId && !areServerProfileIdentifiersEquivalent(context.serverId, capturedAuthority.serverId)) return fail('terminal_access_denied');
        if (!capturedAuthority.accountLifetime.isCurrent()) return fail('terminal_access_denied');
        if (!machineId) return fail('terminal_missing_machine_target');
        // Starting a process gives this destination durable member/approval
        // custody. A later preview must not replace its pane and terminal key.
        router.retainCurrent();
        const actionId = restart ? 'machines.terminal.restart' as const : 'machines.terminal.open' as const;
        const payload = { ...request, ...(workspace ? { workspace } : {}), serverId: capturedAuthority.serverId, machineId };
        const requestId = randomUUID();
        // A script has effects and an end: drawing its tab again must never run it again, even when the view left before the answer.
        const opened = <T extends MachineTerminalAdmissionResult>(result: T): T => {
            if (script && result.ok) waitForExplicitOpen(capturedAuthority);
            return result;
        };
        let member = readMember();
        // A new mounted leaf is not a new open intent. Keep the person's decline
        // with the existing member, rather than a renderer cache or local status.
        // A script's tab first looks for the run it already started; only Open starts another.
        if (member?.openCancelled && (openIntent !== 'passive' || !script)) {
            if (openIntent === 'passive' && !restart) return fail('approval_canceled');
            dispatchSessionTerminalWorkspaceCommand(input.scopeId!, { type: 'openCancelled', terminalId: member.id, cancelled: false });
            member = readMember();
        }
        if (member && !member.pendingActionApproval) {
            // Preserve physical-creation custody from non-leaf Action callers too.
            await awaitPendingMachineTerminalCreation(machineId, request.terminalKey, {
                serverId: capturedAuthority.serverId, accountId: capturedAuthority.accountId,
                signal,
                shouldStopWaiting: () => signal.aborted || !capturedAuthority.accountLifetime.isCurrent()
                    || Boolean(readMember()?.pendingActionApproval),
            });
            if (signal.aborted || !capturedAuthority.accountLifetime.isCurrent()) return fail('terminal_access_denied');
            member = readMember();
        }
        if (input.scopeId && input.memberId && !member) return fail('terminal_not_found');
        // A view returning to an existing member discovers its actual process
        // through the requester's current daemon census, not a cached PTY id.
        const readExistingTerminal = async (): Promise<MachineTerminalAdmissionResult | null> => {
            if (!member || !input.scopeId) return null;
            const session = parseSessionPaneScopeId(input.scopeId)?.address;
            const project = workspace ? resolveProjectTerminalScope(input.scopeId, workspace) : null;
            const memberKey = project ? buildProjectTerminalKey(project.scope, project.workspace, member.id)
                : session ? resolveSessionTerminalIdentity({ sessionId: session.sessionId, scopeId: input.scopeId, terminal: member }).terminalKey : null;
            if (memberKey === request.terminalKey && (project || (session
                && readSessionTerminalRequestSessionId(session.sessionId, member.target.kind, member.target) === request.sessionId
                && areServerProfileIdentifiersEquivalent(session.serverId, capturedAuthority.serverId)))) {
                const census = await execute('machines.terminal.list', { serverId: capturedAuthority.serverId, machineId,
                    ...(project ? { workspace: project.workspace } : {}) }, {
                    surface: 'ui', authority: 'present_user', serverId: capturedAuthority.serverId,
                    expectedAccountId: capturedAuthority.accountId, signal,
                    defaultSessionId: !workspace && !request.launch ? request.sessionId : undefined,
                });
                if (!capturedAuthority.accountLifetime.isCurrent() || signal.aborted) return fail('terminal_access_denied');
                if (!census.ok) {
                    // Reading never wakes a sleeping computer. Nothing runs there, so the person's own Open goes on and wakes it.
                    const reason = openIntent === 'explicit' ? MachineAvailabilityDiagnosticV1Schema.safeParse(census.details).data?.reason : null;
                    if (reason === 'machine_stopped' || reason === 'machine_suspended') return null;
                    return fail(census.errorCode ?? census.error, census);
                }
                // Released own-Session daemons may lack census support. They
                // retain the approved create path; a new Project requires its
                // admitted requester/Workspace-aware backend.
                if (census.result === null) {
                    if (project) return fail('terminal_unavailable');
                } else {
                    const listed = DaemonTerminalListResponseV1Schema.safeParse(census.result);
                    if (!listed.success) return fail('terminal_invalid_response');
                    if (!listed.data.ok) return fail(listed.data.errorCode, listed.data);
                    const cwd = request.cwd ?? project?.workspace.rootPath;
                    const existing = findTabTerminal(listed.data.terminals, { ...request, cwd });
                    if (existing) return { ok: true, terminalId: existing.terminalId, reused: true };
                }
            }
            return null;
        };
        const settleAssociation = (artifactId: string) => {
            if (input.scopeId && input.memberId) setSessionTerminalPendingActionApproval(input.scopeId, input.memberId, null, artifactId);
        };
        return awaitActionApprovalResult<unknown, MachineTerminalAdmissionResult>({ signal,
            succeeded: value => {
                if (!capturedAuthority.accountLifetime.isCurrent()) return fail('terminal_access_denied');
                const parsed = DaemonTerminalEnsureResponseSchema.safeParse(value);
                return parsed.success ? opened(parsed.data) : fail('terminal_invalid_response');
            }, failed: fail, aborted: () => fail('terminal_access_denied'),
            execute: async callbacks => serializeMachineTerminalAdmission(machineId, request.terminalKey, async () => {
                if (signal.aborted || context?.signal?.aborted || !capturedAuthority.accountLifetime.isCurrent()) return fail('terminal_access_denied');
                // Re-read the member after the preceding issuance settles.
                // Explicit Open cleared the old decline before joining this stage;
                // a decline recorded while waiting belongs to that current intent.
                member = readMember();
                if (input.scopeId && input.memberId && !member) return fail('terminal_not_found');
                if (member?.openCancelled && !restart && !script) return fail('approval_canceled');
                const retained = member?.pendingActionApproval;
                // A sleeping host cannot answer a census. The Wake Action owns
                // readiness and the daemon's terminal key handles process reuse.
                if (member && !retained && !restart && openIntent !== 'wake') {
                    const existing = await readExistingTerminal();
                    if (existing) return opened(existing);
                    if (member.openCancelled) return fail('approval_canceled');
                }
                if (retained) {
                    if (retained.scope.accountId !== capturedAuthority.accountId
                        || !areServerProfileIdentifiersEquivalent(retained.scope.serverId, capturedAuthority.serverId)) return fail('approval_binding_mismatch');
                    const artifact = await capturedAuthority.fetchArtifact(retained.artifactId);
                    if (signal.aborted) return fail('terminal_access_denied');
                    const original = artifact && inspectMachineTerminalMemberApproval({ artifact, pending: retained, machineId, request });
                    if (!original || !artifact) return fail('approval_binding_mismatch');
                    const continuation = createActionApprovalContinuation<unknown, typeof actionId>({ artifactId: retained.artifactId,
                        actionId: retained.actionId, scope: capturedAuthority.accountLifetime.scope, signal,
                        // Settling drops the input; the member digest just checked is what binds this terminal.
                        expectedRequestId: original.executionOriginV1.requestId, expectedExecutionOrigin: original.executionOriginV1,
                        onSucceeded: async value => {
                            settleAssociation(retained.artifactId);
                            // A settled retained Artifact proves the original effect,
                            // not that its PTY is still present when a view returns.
                            const receipt = DaemonTerminalEnsureResponseSchema.safeParse(value);
                            const result = original.status === 'executed' && !restart && receipt.success && receipt.data.ok
                                ? await readExistingTerminal() ?? fail('terminal_not_found') : value;
                            callbacks.onApprovalSucceeded(result);
                        },
                        onFailed: (code, failure) => { settleAssociation(retained.artifactId); callbacks.onApprovalFailed(code, failure); } });
                    if (original.status === 'executed') await continuation.onExecuted(artifact);
                    else if (original.status === 'canceled' || original.status === 'failed' || original.status === 'outcome_unknown' || original.status === 'rejected') continuation.onTerminal?.(original.status, artifact);
                    else approval.requestApproval(continuation);
                    return { approvalPending: true as const };
                }
                const originContext: ActionExecutorContext = context ?? { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } };
                // A member survives view hide. Its in-flight Action keeps the
                // original caller/Account lifetime, while `signal` releases only
                // this mounted view's receipt interest. Temporary view-owned
                // terminals retain their incumbent cancellation signal.
                const executionSignal = context?.signal ?? (member ? undefined : signal);
                const result = await execute(actionId, payload, { ...originContext,
                    bypassApprovals: false, serverId: capturedAuthority.serverId, expectedAccountId: capturedAuthority.accountId,
                    actionRequestId: requestId, signal: executionSignal });
                if (!result.ok) return fail(result.errorCode ?? result.error, result);
                const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
                if (!pending.success) {
                    const parsed = DaemonTerminalEnsureResponseSchema.safeParse(result.result);
                    // Aborting a view releases its interest, not an already
                    // issued effect. Temporary terminal owners still receive
                    // the actual receipt for their existing late cleanup.
                    if (parsed.success) opened(parsed.data);
                    if (parsed.success && parsed.data.ok) await onIssuedReceipt?.(parsed.data, capturedAuthority.accountLifetime.scope);
                    if (!capturedAuthority.accountLifetime.isCurrent()) return fail('terminal_access_denied');
                    return parsed.success ? parsed.data : fail('terminal_invalid_response');
                }
                if (!capturedAuthority.accountLifetime.isCurrent()) return fail('terminal_access_denied');
                if (input.scopeId && input.memberId) {
                    const associated = setSessionTerminalPendingActionApproval(input.scopeId, input.memberId, {
                        scope: capturedAuthority.accountLifetime.scope, artifactId: pending.data.artifactId, actionId,
                    });
                    // A receipt may arrive after the explicit member-removal Action.
                    // A hidden/unmounted pane still has its member and retains the same Artifact.
                    const current = readSessionTerminalWorkspaceForScope(input.scopeId);
                    if (!associated && current && !current.tabs.some(tab => tab.terminals.some(member => member.id === input.memberId))) {
                        const canceled = await execute('approval.request.decide', { artifactId: pending.data.artifactId, decision: 'cancel' }, {
                            ...originContext, bypassApprovals: false,
                            serverId: capturedAuthority.serverId, expectedAccountId: capturedAuthority.accountId,
                        });
                        if (!canceled.ok) return fail(canceled.errorCode ?? 'outcome_unknown', canceled);
                        const receipt = canceled.result;
                        return fail(receipt && typeof receipt === 'object' && 'status' in receipt && receipt.status === 'canceled'
                            ? 'approval_canceled' : 'terminal_approval_cancellation_pending');
                    }
                }
                const originalArtifact = await capturedAuthority.fetchArtifact(pending.data.artifactId);
                const original = originalArtifact && inspectMachineTerminalMemberApproval({ artifact: originalArtifact,
                    pending: { scope: capturedAuthority.accountLifetime.scope, artifactId: pending.data.artifactId, actionId }, machineId, request });
                if (!original || original.executionOriginV1.requestId !== requestId) return fail('approval_binding_mismatch');
                approval.requestApproval(createActionApprovalContinuation<unknown, typeof actionId>({ artifactId: pending.data.artifactId,
                    actionId, scope: capturedAuthority.accountLifetime.scope, signal, expectedInput: payload, expectedRequestId: requestId,
                    expectedExecutionOrigin: original.executionOriginV1,
                    onSucceeded: value => { settleAssociation(pending.data.artifactId); callbacks.onApprovalSucceeded(value); },
                    onFailed: (code, failure) => { settleAssociation(pending.data.artifactId); callbacks.onApprovalFailed(code, failure); } }));
                return { approvalPending: true as const };
            }, { serverId: capturedAuthority.serverId, accountId: capturedAuthority.accountId }),
        });
    }, [approval.requestApproval, capture, execute, workspace, lifetime, machineId, input.scopeId, input.memberId, readMember, router]);
    const close = React.useCallback(async (terminalId: string, scope: ServerAccountScope, sessionId?: string): Promise<boolean> => {
        if (!machineId) return false;
        const { serverId, accountId } = scope;
        const result = await execute('machines.terminal.close', { serverId, machineId, terminalId }, {
            surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId, defaultSessionId: sessionId,
        });
        if (result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
            Modal.alert(t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description'));
            return false;
        }
        const parsed = result.ok ? DaemonTerminalCloseResponseSchema.safeParse(result.result) : null;
        if (parsed?.success && parsed.data.ok) return true;
        const failure = !result.ok ? result : parsed?.success && !parsed.data.ok ? parsed.data
            : { ok: false as const, errorCode: 'terminal_invalid_response', error: 'terminal_invalid_response' };
        if (isActionApprovalDeclinedErrorCode(failure.errorCode)) return false;
        alertActionFailure({
            reason: presentActionExecutionFailure(failure).reason,
            code: failure.errorCode,
            ...(!result.ok ? {
                requestId: result.requestId, failureCause: result.failureCause,
                context: { ...readSafeFailureDetails(result.details),
                    ...(result.effectAttempted === undefined ? {} : { effectAttempted: result.effectAttempted }) },
            } : {}),
        });
        return false;
    }, [execute, machineId]);
    return { admit, close, capture, workspace, approvalId: approval.approvalId, approvalPending: approval.approvalPending, approvalServerId: serverId,
        get openCancelled() { return readMember()?.openCancelled === true; },
        get lifetime() { return lifetime ?? accountContext.current?.accountLifetime ?? null; } };
}
