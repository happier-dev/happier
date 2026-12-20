import { createReconcileAuthorityHarness } from './reconcileAuthority.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { PresentUserApprovalRequiredError } from '@happier-dev/cli-common/homeEnrollment';
import { DoctorSnapshotDaemonStatusSchema } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { AuthStatusEnvelopeSchema, SessionControlEnvelopeErrorSchema } from '@happier-dev/protocol/sessions/control/contract';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedResourceV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { fixture as managedFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { configuration } from '@/configuration';
import { createEnrollmentJourneyProviderAuthority } from './enrollmentJourney.testkit';
import { runManagedMachineEnrollment } from './enrollment';
import { reconcileManagedMachine } from './reconcile';
import type { ManagedMachineControllerClient } from './acquire';

function autoApprovePromptUpdate(): NonNullable<ActionExecutorContext['operationOwnerUpdate']> {
    return {
        update(patch) {
            const ref = patch.domainRef;
            if (ref?.kind === 'managedMachine' && ref.bootstrapTask?.prompt?.kind === 'auth.approveRemoteProvisioning') {
                const promptTaskId = ref.bootstrapTask.id;
                queueMicrotask(() => {
                    void getLiveSystemTasksRunnerAdapter().respond({
                        taskId: promptTaskId,
                        answer: { approved: true },
                    });
                });
            }
        },
    };
}

async function expectPresentUserApprovalFailure(run: Promise<unknown>): Promise<void> {
    const error = await run.then(() => null, caught => caught);
    expect(error).toMatchObject({ code: 'system_task_failed' });
    expect((error as Error).message).toBe(new PresentUserApprovalRequiredError().message);
}

describe('reconcileManagedMachine same-Account invocationAuthority threading', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it.each(['present_user', 'account_automation'] as const)(
        'handles controller pairing approval for host-stamped %s authority',
        async authority => {
            const harness = await createReconcileAuthorityHarness({
                ...(authority === 'account_automation' ? { pairingApprovalRefusal: 'present_user_required' } : {}),
            });
            try {
                const run = reconcileManagedMachine({
                    input: harness.createInput(),
                    options: {
                        requestId: 'acquire-request-1',
                        context: {
                            surface: authority === 'present_user' ? 'ui' : 'agent',
                            authority,
                            externalActionExecutionAuthorization: harness.authorization,
                            operationAcceptance: {
                                operationId: 'op-same-account-1',
                                actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                                accept() {},
                            },
                            operationOwnerUpdate: autoApprovePromptUpdate(),
                        },
                    },
                    client: harness.createClient(),
                    machine: harness.baseMachine,
                    action: MANAGED_ACQUIRE_ACTION_ID_V1,
                });

                if (authority === 'present_user') {
                    await expect(run).resolves.toBeNull();
                    expect(harness.isAuthenticated()).toBe(true);
                } else {
                    await expectPresentUserApprovalFailure(run);
                    expect(harness.isAuthenticated()).toBe(false);
                }
                expect(harness.pairingApprovals).toHaveLength(1);
                expect(harness.authPosts).toEqual([]);
            } finally {
                await harness.dispose();
            }
        },
    );

    it('fails closed on controller present-user refusal when context omits authority', async () => {
        const harness = await createReconcileAuthorityHarness({ pairingApprovalRefusal: 'present_user_required' });
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId: 'op-missing-authority-1',
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: autoApprovePromptUpdate(),
                    },
                },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expectPresentUserApprovalFailure(run);
            expect(harness.pairingApprovals).toHaveLength(1);
            expect(harness.authPosts).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('fails closed when context is completely omitted on reconcileManagedMachine and when invocationAuthority is omitted on runManagedMachineEnrollment', async () => {
        const harness = await createReconcileAuthorityHarness();
        try {
            await expect(reconcileManagedMachine({
                input: harness.createInput(),
                options: { requestId: 'acquire-request-1' },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            })).rejects.toMatchObject({ code: 'admission_unavailable' });
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);

            const correlation = {
                homeId: harness.homeId,
                managedId: harness.baseMachine.id,
                requestId: 'acquire-request-1',
                expectedIntentRevision: harness.baseMachine.intentRevision,
                controller: harness.controller,
                resource: harness.resource,
            };
            let enrollmentTaskId: string | undefined;
            await expectPresentUserApprovalFailure(runManagedMachineEnrollment({
                correlation,
                homeCorrelation: {
                    homeId: harness.homeId,
                    managedId: harness.baseMachine.id,
                    requestId: 'acquire-request-1',
                    expectedIntentRevision: harness.baseMachine.intentRevision,
                    controller: harness.controller,
                },
                target: harness.target,
                carrier: {
                    kind: 'native',
                    transport: { contributionRef: harness.provider, schemaVersion: 1 },
                },
                accountCredentials: { token: harness.requesterToken, encryption: null },
                onTask: task => { enrollmentTaskId = task.taskId; },
                onPrompt: prompt => {
                    if (prompt?.kind === 'auth.approveRemoteProvisioning' && enrollmentTaskId) {
                        const taskId = enrollmentTaskId;
                        queueMicrotask(() => {
                            void getLiveSystemTasksRunnerAdapter().respond({
                                taskId,
                                answer: { approved: true },
                            });
                        });
                    }
                },
            }, {
                readCurrentManagedRow: async () => harness.readMachine(),
                native: {
                    exec: async request => ({
                        status: 0,
                        stdout: harness.execGuestCommand(request.command),
                        stderr: '',
                    }),
                    putFile: async () => {},
                },
            }));
            expect(harness.authPosts.map(post => post.ceiling)).toEqual(['account_automation']);
            expect(harness.pairingApprovals).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('fails closed on controller present-user refusal for an Agent Session requester', async () => {
        const harness = await createReconcileAuthorityHarness({
            sessionCaller: { sessionId: 'agent-session-1' },
            pairingApprovalRefusal: 'present_user_required',
        });
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'agent',
                        authority: 'account_automation',
                        actionCaller: harness.actionCaller,
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId: 'op-agent-session-1',
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: autoApprovePromptUpdate(),
                    },
                },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expectPresentUserApprovalFailure(run);
            expect(harness.pairingApprovals).toHaveLength(1);
            expect(harness.authPosts).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('routes requester differing from installed custodian Account through requester pairing delivery and never approves with custodian token', async () => {
        const harness = await createReconcileAuthorityHarness({
            custodianAccountId: 'custodian-account-1',
            requesterAccountId: 'requester-account-2',
            enrollmentAccountId: 'requester-account-2',
        });
        const operationId = 'op-separate-requester-1';
        let deliveredPairing: unknown;
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        authority: 'present_user',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId,
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: {
                            update(patch) {
                                const ref = patch.domainRef;
                                if (ref?.kind !== 'managedMachine' || ref.bootstrapTask?.prompt?.kind !== 'auth.approveRemoteProvisioning') return;
                                const promptTaskId = ref.bootstrapTask.id;
                                const basePurpose = {
                                    homeId: harness.homeId,
                                    managedId: harness.baseMachine.id,
                                    requestId: 'acquire-request-1',
                                    expectedIntentRevision: harness.baseMachine.intentRevision,
                                    controller: harness.controller,
                                    operationId,
                                    taskId: promptTaskId,
                                    expectedPromptKind: 'auth.approveRemoteProvisioning',
                                };
                                queueMicrotask(() => {
                                    void (async () => {
                                        deliveredPairing = await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: undefined,
                                            delivery: {
                                                request: { kind: 'terminalPairing' },
                                                authorization: {
                                                    kind: 'machine.managedInstallation.serverOrigin',
                                                    actorAccountId: 'requester-account-2',
                                                    custodianAccountId: 'custodian-account-1',
                                                    purpose: { ...basePurpose, phase: 'delivery' },
                                                },
                                            },
                                        });
                                        // The requester's own device approves pairing directly; custodian never calls /v1/auth/response.
                                        harness.setAuthenticated(true);
                                        await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: { approved: true },
                                            responseAuthorization: {
                                                kind: 'machine.managedInstallation.serverOrigin',
                                                actorAccountId: 'requester-account-2',
                                                custodianAccountId: 'custodian-account-1',
                                                purpose: { ...basePurpose, phase: 'answer' },
                                            },
                                        });
                                    })();
                                });
                            },
                        },
                    },
                },
                client: harness.createClient(path => {
                    if (path === '/v1/machines/managed/controller/report') return { observed: true };
                    throw new Error(`Unexpected controller post: ${path}`);
                }),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expect(run).resolves.toBeNull();
            expect(deliveredPairing).toMatchObject({
                homeServerIdentityId: harness.homeId,
                pairingRequirement: 'v3',
                enrollmentAccountId: 'requester-account-2',
            });
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);
        } finally {
            await harness.dispose();
        }
    });

    it('refuses custodian fallback when requester differs from installed Account and pairing delivery has no operationId', async () => {
        const harness = await createReconcileAuthorityHarness({
            custodianAccountId: 'custodian-account-1',
            requesterAccountId: 'requester-account-2',
            enrollmentAccountId: 'requester-account-2',
        });
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        authority: 'present_user',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationOwnerUpdate: autoApprovePromptUpdate(),
                    },
                },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expect(run).rejects.toMatchObject({ code: 'admission_unavailable' });
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('refuses cross-person approval and enrollment from an unauthorized foreign Account', async () => {
        const harness = await createReconcileAuthorityHarness({
            custodianAccountId: 'custodian-account-1',
            requesterAccountId: 'requester-account-2',
            enrollmentAccountId: 'requester-account-2',
        });
        const operationId = 'op-cross-person-1';
        const refusals: string[] = [];
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        authority: 'present_user',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId,
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: {
                            update(patch) {
                                const ref = patch.domainRef;
                                if (ref?.kind !== 'managedMachine' || ref.bootstrapTask?.prompt?.kind !== 'auth.approveRemoteProvisioning') return;
                                const promptTaskId = ref.bootstrapTask.id;
                                queueMicrotask(() => {
                                    void (async () => {
                                        // 1. Foreign Account attempting pairing delivery for another operation/machine is refused.
                                        await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: undefined,
                                            delivery: {
                                                request: { kind: 'terminalPairing' },
                                                authorization: {
                                                    kind: 'machine.managedInstallation.serverOrigin',
                                                    actorAccountId: 'foreign-account-9',
                                                    custodianAccountId: 'custodian-account-1',
                                                    purpose: {
                                                        homeId: harness.homeId,
                                                        managedId: 'other-managed-machine',
                                                        requestId: 'acquire-request-1',
                                                        expectedIntentRevision: harness.baseMachine.intentRevision,
                                                        controller: harness.controller,
                                                        operationId: 'foreign-operation',
                                                        taskId: promptTaskId,
                                                        expectedPromptKind: 'auth.approveRemoteProvisioning',
                                                        phase: 'delivery',
                                                    },
                                                },
                                            },
                                        }).catch(error => {
                                            refusals.push(`delivery:${(error as { code?: string }).code ?? 'unknown'}`);
                                        });
                                        // 2. Foreign Account attempting to approve without valid server-origin authorization is refused.
                                        await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: { approved: true },
                                        }).catch(error => {
                                            refusals.push(`answer:${(error as { code?: string }).code ?? 'unknown'}`);
                                        });
                                        // Cancel the task after proving both cross-person attempts were refused.
                                        await getLiveSystemTasksRunnerAdapter().cancel({ taskId: promptTaskId });
                                    })();
                                });
                            },
                        },
                    },
                },
                client: harness.createClient(path => {
                    if (path === '/v1/machines/managed/controller/report') return { ok: true };
                    throw new Error(`Unexpected controller post: ${path}`);
                }),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expect(run).rejects.toMatchObject({ code: 'cancelled' });
            expect(refusals).toEqual(['delivery:permission_denied', 'answer:permission_denied']);
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });
});
