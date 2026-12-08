import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { PendingActivationAuthorizationV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';

import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary, renderHook, standardCleanup } from '@/dev/testkit';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { deriveManagedWakeProjection } from '@/sync/domains/pending/managedWakeProjection';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { t } from '@/text';
import { useManagedWakeRecovery } from './useManagedWakeRecovery';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const scope = { serverId: 'home-a', accountId: 'requester' };
const inspectInput = { homeId: 'home-a', managedId: 'guest' };
const authorization = PendingActivationAuthorizationV1Schema.parse({ status: 'failed', requestId: 'pending', requestedAt: 200,
    failureCode: 'runtime_start_failed', managedWakeTargetV1: { ...inspectInput, enrolledMachineId: 'enrolled-guest', expectedIntentRevision: 1,
        controller: { machineId: 'controller', installationId: 'installation' }, reason: 'admitted-work',
        origin: { kind: 'session-input', session: { homeId: 'home-a', sessionId: 'session' }, pendingRequestId: 'pending', requestedAt: 200 } } });
const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'permission_denied', error: 'permission_denied',
    requestId: 'inspect-request', failureCause: { phase: 'machines.managed.inspect', errorClass: 'RpcError', errorCode: 'permission_denied', httpStatus: null } });
let disposeScope: (() => void) | undefined;
afterEach(() => { disposeScope?.(); disposeScope = undefined; standardCleanup(); });

describe('shared managed wake Inspect failures', () => {
    it.each(['direct', 'approval replay', 'unclassified'] as const)('presents the %s refusal with its available cause and request references', async mode => {
        disposeScope = (await activateStorageAccountScope(scope)).dispose;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Account lifetime');
        const projection = deriveManagedWakeProjection({ managed: null, pending: null,
            activation: authorization, machineReachable: false, runtimeResuming: false });
        if (!projection) throw new Error('Expected the managed wake projection');
        const registrations: ActionApprovalRegistration[] = [];
        let recorded: ApprovalRequest | undefined;
        const reportedFailure = mode === 'unclassified' ? ActionExecuteFailureSchema.parse({
            ok: false, errorCode: 'action_failed', error: 'Unclassified fixture transport failure',
        }) : failure;
        let pending: ReturnType<typeof ActionApprovalRequestCreatedResultSchema.parse> | null = null;
        // Only the remote Action effect and approval Artifact write are replaced.
        const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            managedMachineAction: async () => pending ?? reportedFailure,
            approvalsCreate: async ({ request }) => { recorded = request; return { artifactId: 'inspect-approval' }; },
        }), scope.accountId);
        const created = mode === 'approval replay' ? await executor.execute('approval.request.create', {
            actionId: 'machines.managed.inspect', actionArgs: inspectInput, summary: 'Inspect the computer', createdBy: { surface: 'system' },
        }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, runtimeAccountId: scope.accountId,
            actionRequestId: 'inspect-admission' }) : null;
        if (created) expect(created).toMatchObject({ ok: true, result: { artifactId: 'inspect-approval' } });
        // The controller returns this canonical deferred receipt for the approval the producer wrote.
        if (created?.ok) pending = ActionApprovalRequestCreatedResultSchema.parse({
            kind: 'approval_request_created', actionId: 'machines.managed.inspect', artifactId: 'inspect-approval',
        });
        const hook = await renderHook(() => useManagedWakeRecovery({ accountLifetime: lifetime, authorization,
            presentation: { kind: 'failed', row: null, primaryAction: null, secondaryAction: null, settingsAction: 'settings',
                managedWakeProjection: projection }, actionExecutor: executor, busy: false, setBusy: () => {},
            requestApproval: registration => registrations.push(registration), onResume: async () => {}, onWithdraw: async () => {} }));
        await act(async () => { await hook.getCurrent()('inspect'); });
        if (mode === 'approval replay') {
            expect(registrations).toHaveLength(1);
            if (!recorded) throw new Error('Expected the producer to write an approval');
            const execution = { ...failure, executedAtMs: 300 };
            const settled = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs({ ...recorded,
                decision: { kind: 'approve', decidedAtMs: 250 } }, execution), status: 'failed',
                updatedAtMs: 300, execution });
            const registration = registrations[0];
            if (!registration || typeof registration === 'string') throw new Error('Expected the bound continuation');
            await act(async () => { registration.onTerminal?.('failed', { id: 'inspect-approval', isDecrypted: true,
                header: buildApprovalRequestArtifactHeaderV1(settled), body: JSON.stringify(settled), title: null,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 200, updatedAt: 300 }); });
        }
        const { Modal } = await import('@/modal');
        if (mode === 'unclassified') {
            expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toBe(t('managedMachines.detail.loadFailed'));
            return;
        }
        expect(Modal.alert).toHaveBeenLastCalledWith(t('common.error'), t('errors.permissionDenied'), expect.any(Array));
        const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
        buttons?.find(button => button.text === t('approvals.technicalDetails'))?.onPress?.();
        expect(readActionFailureDetails(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1])).toMatchObject({
            code: 'permission_denied', requestId: 'inspect-request', phase: 'machines.managed.inspect', causeCode: 'permission_denied',
        });
    });
});
