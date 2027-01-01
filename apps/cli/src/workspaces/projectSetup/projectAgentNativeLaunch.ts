import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { projectRuntimeAccountRowsInput } from '@/workspaces/projectAccountRows';
import type { HostAgentNativeLaunchPreparation, HostProjectNativeLaunchAdmission } from '@/plugins/runtime/invocation/services/exec';
import type { ProjectFiniteActionRuntime } from './projectFiniteAction';
import { prepareProjectAgentLaunch, type ProjectAgentLaunchPreparation, type ProjectAgentLaunchPreparationInput } from './projectAgentLaunch';
import { createProjectNativeInvocationCustody, createProjectNativeLaunchAdmission, executeProjectSetup,
    publishProjectFiniteAdmission, type ProjectSetupOperationContext, type ProjectSetupExecutionOutcome } from './projectSetupExecution';
import { admitReviewedProjectSetup, createHeldProjectSetupReview, type ProjectSetupPreparationInput, type ProjectSetupReviewPresentation } from './projectSetupPreparation';
import type { ActionOperationSetupDecision } from '@/daemon/actionOperations/actionOperationTypes';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ProjectSetupConsentFailureDetailsV1Schema } from '@happier-dev/protocol/actions/projectActionFamily';
import { readFiniteCommandFailureDetailsV1 } from '@happier-dev/protocol/actions/operations/finiteCommandFailureV1';
import { validatePath } from '@/rpc/handlers/pathSecurity';
import { confineWorkspaceTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { createProjectDotenvPreparation, type ProjectDotenvPreparation } from './projectDotenv';
import { createProjectRuntimeDotenvPreparation, withProjectMemberWorkspaceSource } from './projectMemberWorkspaceSource';
import { isProjectNativeProcessUncertain } from '@/plugins/runtime/lifecycle/contributions/targetProjectNativeAdapters';
import { ProjectNativeToolchainUncertainError } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import { startProjectSetupAutostartServices, type ProjectSetupAutostartContext } from './projectSetupAutostart';
import { prepareProjectWorktreeRuntime } from '@/workspaces/execution/projectWorktreeRuntime';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { projectAutomationInvocationCaller } from '@/daemon/workflows/workflowActionAdmission';
import { projectTerminalCustody } from '@/terminal/pty/custody';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

/** Setup each person chose to skip, by Session, Account and folder. A yes for "this time" is spent on the start it answers. */
export const PROJECT_SETUP_LEFT_OUT_NOTICE = "This Session started without the project's setup steps. You can run them in Scripts.";

export type ProjectSetupAnswers = Map<string, ActionOperationSetupDecision>;

/** An invocation's existing Project IO custody, activated only by an exact native launch. */
export function createProjectAgentNativeLaunchOwner(input: Readonly<{
    runtime: ProjectFiniteActionRuntime;
    ingress: RpcHandlerContext;
    cwd: string;
    sessionId?: string;
    allowMissingProjectInputsForAgent?: true;
    operation?: ProjectSetupOperationContext;
    setupAutostart?: ProjectSetupAutostartContext;
    /** Setup skipped once stays skipped for the same version: the Session and its Runs don't ask about it again. */
    setupAnswers?: ProjectSetupAnswers;
    /** Nobody can answer a question on this start: tools and setup steps its person hasn't agreed to stay out. */
    onlyAgreedSetup?: boolean;
    /** Whether an existing Session comes back, or one of its Runs starts, with nobody to ask. Setup that would still have to be agreed to or run then stays out. */
    nobodyToAsk?(): boolean;
    resolveSecretInputs?: NonNullable<ProjectAgentLaunchPreparationInput['resolveSecretInputs']>;
    homeConnection?: ProjectAgentLaunchPreparationInput['homeConnection'];
}>) {
    const { runtime, ingress } = input;
    const custody = createProjectNativeInvocationCustody(input.operation ?? { signal: ingress.signal });
    let pendingPhase: Parameters<NonNullable<ProjectAgentLaunchPreparationInput['onPhase']>>[0]
        | 'currentness' | 'worker_admission' | 'setup_review' | 'setup_execution' = 'currentness';
    let launchSignal: AbortSignal | undefined;
    let preparationSignal: AbortSignal | undefined;
    const fail = (code: string, details?: Readonly<Record<string, unknown>>, retryable?: true, failureCause?: ActionFailureCauseV1): never => {
        throw new PluginError({ code, message: 'Project Agent launch preparation was refused',
            ...(details ? { details: projectNativeJsonValueForTransport(details) } : {}), retryable, failureCause });
    };
    const refusePreparation = (outcome: Extract<ProjectAgentLaunchPreparation, { kind: 'refused' }>): never =>
        fail(outcome.code, undefined, outcome.retryable, outcome.failureCause);
    const assertCurrent = async (signal: AbortSignal) => {
        signal.throwIfAborted();
        pendingPhase = 'currentness';
        if (runtime.isCurrent && !await runtime.isCurrent()
            || ingress.requesterSessionBootstrap && !await ingress.requesterSessionBootstrap.isCurrent()) fail('project_requester_credentials_unavailable');
        signal.throwIfAborted();
    };
    return Object.freeze({
        readPreparationDiagnostic() {
            const abortSources = [
                ...(launchSignal?.aborted ? ['launch'] : []),
                ...(ingress.signal.aborted ? ['ingress'] : []),
                ...(input.operation?.signal.aborted ? ['operation'] : []),
            ];
            const reason: unknown = preparationSignal?.reason;
            return { pendingPhase, ...(preparationSignal?.aborted ? { abortSources,
                abortReason: reason instanceof Error ? reason.name === 'AbortError' ? 'abort'
                    : reason.name === 'TimeoutError' ? 'timeout' : 'error' : 'other' } : {}) };
        },
        async prepare(signal: AbortSignal, cwd?: string, environment?: Readonly<Record<string, string>>,
            prepareMemberProjectAccess?: Parameters<HostAgentNativeLaunchPreparation>[3],
            readAdmittedProjectPlacement?: ProjectAgentLaunchPreparationInput['readAdmittedProjectPlacement']) {
            const dotenvPreparations = new Map<string, ProjectDotenvPreparation>();
            const runtimeEnvironments = new Map<string, Readonly<Record<string, string>>>();
            const hostEnvironment = runtime.hostEnvironment ?? process.env;
            const originalEnvironment = Object.freeze({ ...(environment ?? hostEnvironment) });
            // The Agent also gets what its person exported on this computer. Only what the start itself chose goes before the Project's .env files.
            const chosenEnvironment = environment && Object.fromEntries(Object.entries(environment)
                .filter(([name, value]) => value !== hostEnvironment[name]));
            launchSignal = signal;
            signal = AbortSignal.any([signal, ingress.signal, ...(input.operation ? [input.operation.signal] : [])]);
            preparationSignal = signal;
            await assertCurrent(signal);
            let memberAccess: ReturnType<NonNullable<typeof prepareMemberProjectAccess>> | undefined;
            const member = prepareMemberProjectAccess ? () => memberAccess ??= prepareMemberProjectAccess(signal) : undefined;
            const withMemberWorkspace = member ? async <T>(workspace: WorkspaceRefV1, read: () => Promise<T>) =>
                await withProjectMemberWorkspaceSource({ runtime, ingress, workspace: workspaceAddressFromRefV1(workspace),
                    context: { signal }, accepted: workspace, native: await member(), read }) : undefined;
            // The host invocation selects the Project. A native child may use a
            // contained cwd, but cannot select another Project by changing cwd.
            if (cwd) {
                const validation = member
                    ? await confineWorkspaceTargetPath({ targetPath: cwd, rootPath: input.cwd, platform: process.platform,
                        resolvePaths: async (target, root) => (await member()).resolvePaths(target, root) })
                    : validatePath(cwd, input.cwd);
                signal.throwIfAborted();
                if (!validation.valid) {
                    fail('outside_root', undefined, undefined, {
                        phase: 'project.launch', errorClass: 'Error', errorCode: validation.errorCode,
                        nativeErrorReason: 'outside_root', httpStatus: null,
                    });
                }
            }
            let leavesSetupOut = false;
            let setupLeftOut = false;
            const read = (presentation?: Pick<ProjectSetupReviewPresentation, 'provenance'>) => prepareProjectAgentLaunch({
                onPhase: phase => { pendingPhase = phase; },
                homeConnection: input.homeConnection,
                cwd: input.cwd, machineId: runtime.machineId, serverId: runtime.serverId,
                requesterIdentity: runtime.requesterIdentity,
                serverHttpBaseUrl: runtime.serverHttpBaseUrl, account: projectRuntimeAccountRowsInput(runtime),
                readAdmittedProjectPlacement,
                nativeIo: runtime.nativeIo, plugins: runtime.plugins, successHomeDir: runtime.successHomeDir,
                originalEnvironment,
                withProjectWorkspaceSource: withMemberWorkspace,
                async readRuntimeEnvironment(workspace, manifest) {
                    let selected = runtimeEnvironments.get(workspace.rootPath);
                    if (!selected) {
                        const bindings = await prepareProjectWorktreeRuntime({ workspace, manifest, signal });
                        if (bindings.kind !== 'ready') return fail(bindings.code, { reason: bindings.reason });
                        selected = bindings.runtimeEnvironment;
                        runtimeEnvironments.set(workspace.rootPath, selected);
                    }
                    return selected;
                },
                readDotenvPreparation(workspace) {
                    let selected = dotenvPreparations.get(workspace.rootPath);
                    if (!selected) {
                        selected = withMemberWorkspace
                            ? createProjectDotenvPreparation(workspace.rootPath, originalEnvironment, read => withMemberWorkspace(workspace, read))
                            : createProjectRuntimeDotenvPreparation({ runtime, ingress, workspace, context: { signal }, originalEnvironment });
                        dotenvPreparations.set(workspace.rootPath, selected);
                    }
                    return selected;
                },
                platform: { os: (runtime.platform ?? process.platform) === 'win32' ? 'windows' : runtime.platform ?? process.platform,
                    arch: runtime.arch ?? process.arch },
                ...(chosenEnvironment ? { configEnvironment: chosenEnvironment } : runtime.configEnvironment ? { configEnvironment: runtime.configEnvironment } : {}),
                ...(runtime.secretEnvironment ? { secretEnvironment: runtime.secretEnvironment } : {}),
                ...(input.resolveSecretInputs ? { resolveSecretInputs: input.resolveSecretInputs } : {}),
                ...(leavesSetupOut ? { withoutSetup: true } : {}),
                ...(input.allowMissingProjectInputsForAgent ? { allowMissingProjectInputsForAgent: true } : {}),
                ...(ingress.localActionContext ? { approvalContext: ingress.localActionContext } : {}), signal,
            }, presentation);
            let prepared = await read();
            const needsSetup = (outcome: Extract<ProjectAgentLaunchPreparation, { kind: 'prepared' }>['outcome']) => outcome.kind === 'pendingApproval'
                || outcome.kind === 'prepared' && !outcome.previousSuccess && outcome.plan.commands.length > 0;
            if (prepared.kind === 'prepared' && input.onlyAgreedSetup && prepared.outcome.kind === 'pendingApproval') {
                setupLeftOut = prepared.outcome.plan.commands.length > 0;
                leavesSetupOut = true;
                prepared = await read();
            }
            await assertCurrent(signal);
            if (prepared.kind === 'notAssociated') return undefined;
            if (prepared.kind === 'refused') return refusePreparation(prepared);
            const pending = (outcome: Extract<Extract<ProjectAgentLaunchPreparation, { kind: 'prepared' }>['outcome'], { kind: 'pendingApproval' }>) => ProjectSetupConsentFailureDetailsV1Schema.parse({
                kind: 'pendingApproval', code: outcome.code, reviewedEffectDigest: outcome.plan.reviewedEffectDigest,
                reviewedEffect: outcome.plan.reviewedEffect });
            let baseline = prepared.outcome.plan;
            let decision: ActionOperationSetupDecision | undefined;
            const preparation = (): ProjectSetupPreparationInput & Readonly<{ expectedEffectDigest?: string; skipForInvocation?: boolean }> => {
                if (prepared.kind !== 'prepared') return fail('project_workspace_changed');
                return { ...prepared.preparation, signal, retainNativeInvocation: custody.retain,
                    ...(decision ? { expectedEffectDigest: decision.reviewedEffectDigest, skipForInvocation: decision.skipForInvocation,
                        ...(!decision.skipForInvocation ? { effectDecision: {
                            project: prepared.outcome.plan.project, reviewedEffectDigest: decision.reviewedEffectDigest } } : {}) } : {}) };
            };
            const refresh = async (presentation?: Pick<ProjectSetupReviewPresentation, 'provenance'>) => {
                const current = await read(presentation);
                await assertCurrent(signal);
                if (current.kind === 'refused') return refusePreparation(current);
                if (current.kind !== 'prepared' || current.outcome.plan.workspace.id !== baseline.workspace.id
                    || current.outcome.plan.project.serverId !== baseline.project.serverId
                    || current.outcome.plan.project.projectId !== baseline.project.projectId) return fail('project_workspace_changed');
                const effectChanged = decision && decision.reviewedEffectDigest !== current.outcome.plan.reviewedEffectDigest;
                if (effectChanged) decision = undefined;
                prepared = current;
                const outcome = decision ? await admitReviewedProjectSetup(preparation(), current.outcome.plan)
                    : effectChanged && current.outcome.kind === 'pendingApproval'
                        ? { ...current.outcome, code: 'project_setup_effect_changed' as const }
                        : current.outcome;
                if (outcome.kind === 'refused') return fail(outcome.code);
                prepared = { ...current, outcome };
                return outcome;
            };
            const answerKey = input.sessionId ? JSON.stringify([input.sessionId, runtime.accountId, baseline.workspace.id]) : undefined;
            const answered = answerKey && prepared.outcome.kind === 'pendingApproval' ? input.setupAnswers?.get(answerKey) : undefined;
            if (answered?.reviewedEffectDigest === baseline.reviewedEffectDigest) {
                decision = answered;
                await refresh();
            }
            const automation = projectAutomationInvocationCaller(input.operation?.actionCaller);
            // A due start can't be asked, but it runs the steps somebody agreed to earlier.
            const startsWhenDue = automation !== undefined && automation.cause.kind !== 'manual';
            // An answer from this Session still counts here. Without one, setup and the Project's tools stay out.
            if (startsWhenDue && prepared.outcome.kind === 'pendingApproval' || needsSetup(prepared.outcome) && input.nobodyToAsk?.()) {
                leavesSetupOut = true;
                setupLeftOut = prepared.outcome.plan.commands.length > 0;
                decision = undefined;
                const withoutSetup = await read();
                await assertCurrent(signal);
                if (withoutSetup.kind === 'notAssociated') return undefined;
                if (withoutSetup.kind === 'refused') return refusePreparation(withoutSetup);
                prepared = withoutSetup;
                baseline = prepared.outcome.plan;
            }
            const operation = input.operation;
            if (needsSetup(prepared.outcome)) {
                if (!operation || !(operation.operationAcceptance?.operationId ?? operation.actionRequestId)) {
                    return prepared.outcome.kind === 'pendingApproval'
                        ? fail(prepared.outcome.code, pending(prepared.outcome)) : fail('project_setup_operation_unavailable');
                }
                const operationId = operation.operationAcceptance?.operationId ?? operation.actionRequestId;
                const sourceWorkspace = workspaceAddressFromRefV1(baseline.workspace);
                const publish = () => publishProjectFiniteAdmission({ workspace: baseline.workspace, purpose: 'setup',
                    sourceWorkspace, requesterAccountId: runtime.accountId, operation });
                publish();
                pendingPhase = 'worker_admission';
                const setupState: { outcome?: ProjectSetupExecutionOutcome } = {};
                const result = await runtime.workerAdmission.execute({ operationId: operationId!, workspaceRefId: baseline.workspace.id,
                    requesterAccountId: runtime.accountId, signal, accept() {},
                    onQueue: queueAhead => operation.operationProgress.update({ phase: 'queued', queueAhead }),
                    onReserved: () => operation.operationProgress.update({ phase: 'setup' }),
                    onUnknown: () => operation.operationOwnerUpdate.update({ observation: { kind: 'outcome_uncertain', code: 'outcome_uncertain' } }),
                    run: reservation => (async () : Promise<ProjectSetupExecutionOutcome> => {
                        let kind: ProjectSetupExecutionOutcome['kind'] = 'no_launch';
                        try {
                            reservation.phase('setup');
                            let current = await refresh();
                            while (needsSetup(current)) {
                                if (current.kind === 'pendingApproval') {
                                    if (!operation.operationReview || startsWhenDue) return { kind, result: { ok: false, errorCode: current.code, error: current.code } };
                                    pendingPhase = 'setup_review';
                                    const reviewHeldSetup = createHeldProjectSetupReview(current.plan.reviewedEffectDigest);
                                    await operation.operationReview.waitForResume(pending(current), { review: async selected => {
                                        const reviewed = reviewHeldSetup(await refresh(), selected);
                                        if (reviewed.kind === 'refused') return fail(reviewed.code);
                                        if (reviewed.kind === 'pendingApproval') return pending(reviewed);
                                        if (reviewed.kind === 'confirmed') {
                                            decision = reviewed.decision;
                                            if (answerKey && decision.skipForInvocation) input.setupAnswers?.set(answerKey, decision);
                                        }
                                        return null;
                                    } });
                                    current = await refresh();
                                    continue;
                                }
                                pendingPhase = 'setup_execution';
                                const native = await member?.();
                                // The setup's terminal runs on this installation, for the person whose start this is.
                                const installationId = readInstallationIdentityIfExistsSync()?.installationId;
                                const execute = () => executeProjectSetup({ preparation: preparation(), requesterAccountId: runtime.accountId, sourceWorkspace,
                                    ...(installationId ? { terminalCustody: projectTerminalCustody(baseline.workspace, { serverId: runtime.serverId,
                                        requesterAccountId: runtime.accountId, machineId: runtime.machineId, installationId }) } : {}),
                                    operation, terminalSessions: runtime.terminalSessions, environmentIo: runtime.environmentIo,
                                    deferToolchainToLaunch: true, beforeNativeEffect: async () => {
                                        await (() => assertCurrent(signal))();
                                        pendingPhase = 'setup_execution';
                                    },
                                    ...(native ? { agentIsolation: native.agentIsolation, nativeExecutionIdentity: native.memberIdentity,
                                        requesterIdentity: runtime.requesterIdentity } : {}),
                                    ...(runtime.platform ? { platform: runtime.platform } : {}),
                                    hostEnvironment: originalEnvironment });
                                const executed = await (withMemberWorkspace?.(baseline.workspace, execute) ?? execute());
                                if (executed.setupSettlement) runtime.publishSetupSettlement?.(executed.setupSettlement);
                                kind = executed.kind;
                                if (!executed.result.ok && (kind === 'outcome_uncertain'
                                    || executed.result.errorCode !== 'project_setup_effect_changed'
                                        && executed.result.errorCode !== 'project_setup_consent_required')) return executed;
                                const executedDigest = current.plan.reviewedEffectDigest;
                                current = await refresh();
                                if (current.plan.reviewedEffectDigest === executedDigest) {
                                    setupState.outcome = executed;
                                    return executed;
                                }
                            }
                            return { kind, result: { ok: true, result: { kind: current.kind, reviewedEffectDigest: current.plan.reviewedEffectDigest } } };
                        } catch (error) {
                            const code = signal.aborted ? 'cancelled' : error && typeof error === 'object' && 'code' in error
                                && typeof error.code === 'string' ? error.code : 'project_setup_launch_refused';
                            // A failed passive remeasurement started no process. Only
                            // native custody's explicit uncertainty retains the slot.
                            return { kind: isProjectNativeProcessUncertain(error) || error instanceof ProjectNativeToolchainUncertainError
                                ? 'outcome_uncertain' : kind, result: { ok: false, errorCode: code, error: code } };
                        }
                    })() });
                await assertCurrent(signal);
                if (!result.ok) {
                    const outcome = prepared.outcome;
                    return fail(result.errorCode, outcome.kind === 'pendingApproval' && result.errorCode === outcome.code
                        ? pending(outcome) : readFiniteCommandFailureDetailsV1(result.errorCode, result.details));
                }
                if (result.result && typeof result.result === 'object' && 'kind' in result.result && result.result.kind === 'not_accepted') {
                    return fail('project_worker_not_accepted');
                }
                if (setupState.outcome?.setupSettlement?.outcome === 'finished') {
                    const autostart = input.setupAutostart ?? operation.setupAutostart;
                    if (autostart) {
                        const refusal = await startProjectSetupAutostartServices({ outcome: setupState.outcome, ...autostart,
                            callerInputAuthorization: autostart.callerInputAuthorization ?? ingress.callerInputAuthorization });
                        if (refusal) return fail(refusal.errorCode);
                    } else if (setupState.outcome.autostartServiceNames?.length) {
                        return fail('project_service_action_context_unavailable');
                    }
                }
            }
            const final = prepared.outcome;
            if (final.kind === 'pendingApproval') return fail(final.code, pending(final));
            const plan = final.plan;
            const verifyCurrent = () => (async () => {
                await assertCurrent(signal);
                const current = await refresh({ provenance: plan.reviewedEffect.presentation.provenance });
                await assertCurrent(signal);
                const currentPlan = current.plan;
                if (currentPlan.workspace.id !== plan.workspace.id || currentPlan.project.serverId !== plan.project.serverId
                    || currentPlan.project.projectId !== plan.project.projectId) return fail('project_workspace_changed');
                if (currentPlan.reviewedEffectDigest !== plan.reviewedEffectDigest) return fail('project_setup_effect_changed');
                if (current.kind === 'pendingApproval') fail(current.code);
            })();
            const native = await member?.();
            const admission = createProjectNativeLaunchAdmission({
                preparation: preparation(), environmentIo: runtime.environmentIo, hostEnvironment: originalEnvironment,
                platform: runtime.platform, requesterIdentity: runtime.requesterIdentity, operation: { signal },
                ...(native ? { agentIsolation: native.agentIsolation } : {}),
            }, plan);
            const projectLaunch = { ...admission, verifyCurrent,
                toolchain: native && plan.toolchain.kind === 'toolchain'
                    ? { ...admission.toolchain, configurationContent: plan.toolchainReviewInputs[0]?.content }
                    : admission.toolchain,
            } satisfies HostProjectNativeLaunchAdmission;
            return { projectLaunch,
                ...(setupLeftOut || plan.setupLeftOut ? { setupLeftOut: true as const } : {}),
                ...(plan.setupHold ? { setupHold: plan.setupHold } : {}),
                ...(projectLaunch.nativeAdapter
                ? { nativeExecutableOwner: projectLaunch.nativeAdapter.lease.exec } : {}) };
        },
        async dispose() { try { await custody.release(); } finally { custody.dispose(); } },
    });
}
