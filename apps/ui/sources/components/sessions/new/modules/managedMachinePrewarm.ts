import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1, type ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import { runManagedMachineCreation } from '@/components/settings/machines/managed/managedMachineCreation';
import { confirmManagedMachineDeleteReview } from '@/components/settings/machines/managed/managedMachineDeleteReview';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import type { ManagedAcquireResponseRecovery } from '@/sync/api/machines/managedMachineAccountHome';
import type { ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { t } from '@/text';

type CreationInput = Parameters<typeof runManagedMachineCreation>[0];

/** Process-local custody for a reviewed Sandbox selection until Send or dismissal. */
export function startManagedMachinePrewarm(
    input: Pick<CreationInput, 'draft' | 'scope' | 'executeAction' | 'onApprovalPending' | 'teamCredentialPresentation'>
        & Partial<Pick<CreationInput, 'onProgress'>> & { enabled: boolean },
) {
    const { draft, scope } = input;
    if (!input.enabled || draft.selection.kind === 'one-off' && draft.selection.attachWorkspace) return null;

    const execute = input.executeAction ?? createFrontDoorActionExecute();
    const controller = new AbortController();
    const seed = { requestId: randomUUID(), selection: draft.selection };
    let accepted: ManagedMachineAcquisitionDraft | null = null;
    let acquireUnacknowledged = false;
    let startedAt: number | undefined;
    let abandoned: Promise<void> | undefined;
    const withAccount: ManagedAcquireResponseRecovery['withAccount'] = async resume => {
        const account = await captureLazyActionAccountContext(scope.serverId, controller.signal, undefined, scope);
        try { return await resume(account, controller.signal); }
        finally { account.dispose(); }
    };
    const acquireRecovery: ManagedAcquireResponseRecovery = { withAccount };
    const settleApproval = async (result: ActionExecuteResult, actionId: Parameters<FrontDoorActionExecute['confirmed']>[0], requestId: string) => {
        const outcome = classifyHomeActionOutcome(result);
        if (outcome.kind !== 'approval_pending') return result;
        return withAccount(async (account, signal) => {
            let modalId: string | undefined;
            try {
                if (actionId === 'machines.managed.delete') {
                    modalId = showApprovalReview({ artifactId: outcome.artifactId, serverId: scope.serverId,
                        onDismissed: () => {} });
                } else if (!abandoned) {
                    input.onProgress?.({ kind: 'approval' });
                    input.onApprovalPending(outcome.artifactId);
                }
                return await waitForDeferredActionResult({ result, actionId, requestId,
                    lifetime: account.accountLifetime, signal,
                    fetchArtifact: (artifactId, signal) => account.fetchArtifact(artifactId, { signal, prepareRecipientKeys: false }) });
            } finally {
                if (modalId) Modal.hide(modalId);
            }
        });
    };
    const executeWithApproval: FrontDoorActionExecute = Object.assign(
        (...args: Parameters<FrontDoorActionExecute>) => execute(...args),
        {
            prepare: execute.prepare,
            confirmed: async (...args: Parameters<FrontDoorActionExecute['confirmed']>) => {
                const [actionId, actionInput, context] = args;
                const requestId = context?.actionRequestId ?? randomUUID();
                if (actionId === 'machines.managed.acquire') acquireUnacknowledged = true;
                const result = await execute.confirmed(actionId, actionInput, { ...context, actionRequestId: requestId,
                    ...(actionId === 'machines.managed.acquire' ? { managedAcquireResponseRecovery: acquireRecovery } : {}) });
                return settleApproval(result, actionId, requestId);
            },
        },
    );
    const acquisition = Promise.resolve().then(async () => {
        if (abandoned) return null;
        startedAt = Date.now();
        const result = await runManagedMachineCreation({
            draft, scope, acquisition: seed, acquireOnly: true, executeAction: executeWithApproval,
            signal: controller.signal, isCurrent: () => !controller.signal.aborted,
            teamCredentialPresentation: input.teamCredentialPresentation,
            onAcquisitionChange: value => { accepted = value; },
            onProgress: value => { if (!abandoned) input.onProgress?.(value); },
            onApprovalPending: input.onApprovalPending,
        });
        acquireUnacknowledged = result.kind === 'failed' && isActionOutcomeUnknownErrorCodeV1(result.code);
        return accepted;
    }).catch(() => accepted);

    const context = { surface: 'ui' as const, authority: 'present_user' as const,
        serverId: scope.serverId, expectedAccountId: scope.accountId,
        teamCredentialPresentation: input.teamCredentialPresentation };
    const read = async (target: ManagedMachineActionInputV1<'machines.managed.get'>) => {
        const outcome = classifyHomeActionOutcome(await execute('machines.managed.get', target, context));
        if (outcome.kind !== 'completed') {
            const code = outcome.kind === 'failed' ? homeDomainFailureCode(outcome.failure) : 'approval_required';
            if ('creationRequestId' in target && code === 'managed_not_found') return null;
            throw new Error(code);
        }
        const machine = unwrapManagedMachineReadV1(ManagedMachineActionOutputSchemasV1['machines.managed.get'].parse(outcome.result));
        if (machine.homeId !== target.homeId || ('managedId' in target && machine.id !== target.managedId)) {
            throw new Error('managed_response_invalid');
        }
        return machine;
    };
    // The creation request lookup joins only a retained row. It cannot allocate
    // a guest when the original request never reached Home.
    const recover = () => read({ homeId: seed.selection.homeId, creationRequestId: seed.requestId });
    const recoverForDismissal = async () => {
        const retained = await recover();
        if (retained || !acquireRecovery.resume) return retained;
        // A missing snapshot can precede the original commit. Join the exact
        // issued request before deciding whether there is a row to cancel.
        const replay = await settleApproval(await acquireRecovery.resume(), 'machines.managed.acquire', seed.requestId);
        const outcome = classifyHomeActionOutcome(replay);
        if (outcome.kind === 'completed') {
            const { managedId } = ManagedMachineActionOutputSchemasV1['machines.managed.acquire'].parse(outcome.result);
            return read({ homeId: seed.selection.homeId, managedId });
        }
        const machine = await recover();
        if (machine) return machine;
        throw new Error(outcome.kind === 'failed' ? homeDomainFailureCode(outcome.failure) : 'approval_required');
    };
    const resumeForSend = async () => {
        const result = await acquisition;
        if (result || !acquireUnacknowledged) return { kind: 'settled' as const, acquisition: result };
        const machine = await recover();
        return machine
            ? { kind: 'settled' as const, acquisition: { ...seed, managedId: machine.id } }
            : { kind: 'unresolved' as const };
    };

    const abandon = () => {
        if (abandoned) return abandoned;
        abandoned = acquisition.then(async known => {
            const dispatchedAt = startedAt;
            if (dispatchedAt === undefined) return;
            let guestMayExist = false;
            const report = () => console.info('[managed-sandbox-prewarm]', {
                abandonedPrewarms: 1,
                // Provider allocation time is unavailable here. This measures the
                // observed window from acquire dispatch, conditional on allocation.
                wastedGuestSeconds: guestMayExist ? Math.max(0, Date.now() - dispatchedAt) / 1000 : 0,
            });
            let result: ManagedMachineAcquisitionDraft | null;
            try {
                const recovered = !known && acquireUnacknowledged ? await recoverForDismissal() : null;
                result = known ?? (recovered && { ...seed, managedId: recovered.id });
                if (!result?.managedId) return;
                const target = { homeId: result.selection.homeId, managedId: result.managedId };
                const cancel = async (expectedIntentRevision: number) => {
                    const outcome = classifyHomeActionOutcome(await execute.confirmed('machines.managed.cancel', {
                        ...target, expectedIntentRevision,
                    }, context));
                    if (outcome.kind === 'completed') return null;
                    return outcome.kind === 'failed' ? homeDomainFailureCode(outcome.failure) : 'approval_required';
                };
                let machine = recovered ?? await read(target);
                if (!machine) return;
                guestMayExist = machine.allocation === 'may-exist' || machine.allocation === 'bound';
                if (machine.creationState !== 'active') return;
                if (!machine.enrolledMachineId) {
                    const revision = machine.intentRevision;
                    const code = await cancel(revision);
                    if (code === null) return;
                    if (code !== 'intent_changed') throw new Error(code);
                    machine = await read(target);
                    if (!machine || machine.creationState !== 'active') return;
                    if (!machine.enrolledMachineId) {
                        if (machine.intentRevision <= revision) throw new Error(code);
                        const conflict = await cancel(machine.intentRevision);
                        if (conflict !== null) throw new Error(conflict);
                        return;
                    }
                }
            } finally { report(); }
            if (!await Modal.confirm(t('managedMachines.prewarm.finished'), undefined, {
                cancelText: t('common.keep'), confirmText: t('common.delete'),
            })) return;

            let reviewed: boolean | undefined;
            const deletion = await runManagedMachineCreation({
                draft, scope, executeAction: executeWithApproval, acquisition: { ...result, operation: undefined },
                reviewEnrolledDelete: true, signal: controller.signal, isCurrent: () => true,
                teamCredentialPresentation: input.teamCredentialPresentation,
                onAcquisitionChange: () => {}, onProgress: () => {}, onApprovalPending: input.onApprovalPending,
                reviewDelete: async census => reviewed = await confirmManagedMachineDeleteReview(draft, scope, census),
            });
            if (deletion.kind === 'failed' && reviewed !== false) throw new Error(deletion.code);
        }).catch(() => {
            Modal.alert(t('common.error'), t('managedMachines.prewarm.cleanupFailed'));
        });
        return abandoned;
    };

    return { acquisition, resumeForSend, abandon };
}
