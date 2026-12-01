import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import { runManagedMachineCreation } from '@/components/settings/machines/managed/managedMachineCreation';
import { confirmManagedMachineDeleteReview } from '@/components/settings/machines/managed/managedMachineDeleteReview';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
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
    let startedAt: number | undefined;
    let abandoned: Promise<void> | undefined;
    const executeWithApproval: FrontDoorActionExecute = Object.assign(
        (...args: Parameters<FrontDoorActionExecute>) => execute(...args),
        {
            prepare: execute.prepare,
            confirmed: async (...args: Parameters<FrontDoorActionExecute['confirmed']>) => {
                const [actionId, actionInput, context] = args;
                const requestId = context?.actionRequestId ?? randomUUID();
                const result = await execute.confirmed(actionId, actionInput, { ...context, actionRequestId: requestId });
                const outcome = classifyHomeActionOutcome(result);
                if (outcome.kind !== 'approval_pending') return result;
                const account = await captureLazyActionAccountContext(scope.serverId, controller.signal, undefined, scope);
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
                        lifetime: account.accountLifetime, signal: controller.signal,
                        fetchArtifact: (artifactId, signal) => account.fetchArtifact(artifactId, { signal, prepareRecipientKeys: false }) });
                } finally {
                    if (modalId) Modal.hide(modalId);
                    account.dispose();
                }
            },
        },
    );
    const acquisition = Promise.resolve().then(async () => {
        if (abandoned) return null;
        startedAt = Date.now();
        await runManagedMachineCreation({
            draft, scope, acquisition: seed, acquireOnly: true, executeAction: executeWithApproval,
            signal: controller.signal, isCurrent: () => !controller.signal.aborted,
            teamCredentialPresentation: input.teamCredentialPresentation,
            onAcquisitionChange: value => { accepted = value; },
            onProgress: value => { if (!abandoned) input.onProgress?.(value); },
            onApprovalPending: input.onApprovalPending,
        });
        return accepted;
    }).catch(() => accepted);

    const abandon = () => {
        if (abandoned) return abandoned;
        abandoned = acquisition.then(async result => {
            const dispatchedAt = startedAt;
            if (dispatchedAt === undefined) return;
            let guestMayExist = false;
            const report = () => console.info('[managed-sandbox-prewarm]', {
                abandonedPrewarms: 1,
                // Provider allocation time is unavailable here. This measures the
                // observed window from acquire dispatch, conditional on allocation.
                wastedGuestSeconds: guestMayExist ? Math.max(0, Date.now() - dispatchedAt) / 1000 : 0,
            });
            if (!result?.managedId) { report(); return; }
            const target = { homeId: result.selection.homeId, managedId: result.managedId };
            const context = { surface: 'ui' as const, authority: 'present_user' as const,
                serverId: scope.serverId, expectedAccountId: scope.accountId,
                teamCredentialPresentation: input.teamCredentialPresentation };
            const read = async () => {
                const outcome = classifyHomeActionOutcome(await execute('machines.managed.get', target, context));
                if (outcome.kind !== 'completed') throw new Error(outcome.kind === 'failed' ? homeDomainFailureCode(outcome.failure) : 'approval_required');
                const machine = unwrapManagedMachineReadV1(ManagedMachineActionOutputSchemasV1['machines.managed.get'].parse(outcome.result));
                if (machine.id !== target.managedId || machine.homeId !== target.homeId) throw new Error('managed_response_invalid');
                return machine;
            };
            let enrolled = false;
            try {
                let machine = await read();
                guestMayExist = machine.allocation === 'may-exist' || machine.allocation === 'bound';
                if (machine.creationState !== 'active') return;
                if (!machine.enrolledMachineId) {
                    const outcome = classifyHomeActionOutcome(await execute.confirmed('machines.managed.cancel', {
                        ...target, expectedIntentRevision: machine.intentRevision,
                    }, context));
                    if (outcome.kind === 'completed') return;
                    const code = outcome.kind === 'failed' ? homeDomainFailureCode(outcome.failure) : 'approval_required';
                    if (code !== 'intent_changed') throw new Error(code);
                    // Enrollment may win the Home transaction. Read its outcome once.
                    machine = await read();
                    if (!machine.enrolledMachineId) throw new Error(code);
                }
                enrolled = true;
            } finally { report(); }
            if (!enrolled || !await Modal.confirm(t('managedMachines.prewarm.finished'), undefined, {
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

    return { acquisition, abandon };
}
