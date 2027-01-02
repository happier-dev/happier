import type { MachineRepairNativeInputV1, MachineRepairNativeResultV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import type { InteractiveSystemTaskContext } from '@happier-dev/cli-common/systemTasks/interactiveTaskKinds';
import { SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { MachineAdminAccessV1Schema, type MachineAdminAccessV1, type MachineAdminAccessObservationV1, type MachineElevatedResultV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineFirewallRecoveryV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineElevatedEffectV1, MachineSetupEffectPlanV1, MachineRecipeStepV1, MachineRecipeCheckV1,
    MachineFirewallTransitionIntentV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { findMachineSetupBlockingObservationV1, MachineSetupEffectError, readMachineSetupObservationFailureV1, readMachineSetupStepExecutionUserV1,
    type MachineSetupApplyResultV1, type MachineSetupStageDecisionV1 } from '@happier-dev/cli-common/machineSetup';
import { buildManagedAskSudoersConsoleCommand, buildManagedSudoersSteps } from './managedSudoers';
import { resolveNativePreauthorization } from './nativePreauthorization';
import { createSudoPasswordResponder, passwordFrame } from './sudoPasswordResponder';
import { MachineEffectInternalRecordSchema, type MachineEffectInternalRequest } from '../setup/effectInternalProtocol';
import type { MachineConnectorSecretMaterializationRequest } from '@/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost';
import { nativeTailscaledProfile } from '@/daemon/local/services/launch/installedInfrastructureObservation';
import { notifyInstalledInfrastructureDeclarationChanged } from '@/daemon/local/services/launch/installedInfrastructureDeclarationChanges';
import { logger } from '@/ui/logger';
import { MachineSetupObservationReasonV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import type { MachineEffectCliInvocation } from './machineEffectCli';
export { resolveInstalledMachineEffectCli } from './machineEffectCli';

export type MachineElevationProcess = Readonly<{
    stdin: Writable; stdout: Readable; stderr: Readable;
    settled: Promise<Readonly<{ code: number | null; signal: string | null }>>;
    terminate: () => Promise<void>;
}>;
export type MachineElevationSpawn = (input: Readonly<{
    executable: string; args: readonly string[]; installedCli?: string;
}>) => MachineElevationProcess;

class ManagedMachineCliUnavailableError extends Error {
    constructor(readonly executablePath: string) {
        super('Install or repair the managed Happier CLI on this Machine, then retry the operation.');
        this.name = 'ManagedMachineCliUnavailableError';
    }
}

/** The native process boundary owns executable availability, before sudo or stdin. */
const spawnElevation: MachineElevationSpawn = input => {
    if (input.installedCli) {
        try { accessSync(input.installedCli, constants.X_OK); }
        catch { throw new ManagedMachineCliUnavailableError(input.installedCli); }
    }
    const child = spawn(input.executable, [...input.args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const settled = new Promise<{ code: number | null; signal: string | null }>(resolve => {
        child.once('error', () => resolve({ code: null, signal: null }));
        child.once('close', (code, signal) => resolve({ code, signal }));
    });
    return { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, settled,
        async terminate() { child.kill('SIGTERM'); await settled; } };
};

export type RunElevatedEffectInput = Readonly<{
    machineId: string; operationId: string; signal?: AbortSignal;
    effect: MachineElevatedEffectV1;
    /** Notification before the single irreversible frame may reach the child. */
    onRebootDispatch?: () => void | Promise<void>;
    /** Successful root settlement, including an already-satisfied no-op. Host-only. */
    onSetupApplied?: (result: MachineSetupApplyResultV1) => void;
    onSetupFailed?: (result: MachineSetupApplyResultV1) => void;
    /** Retain the receiving transport lifetime at dispatch for an admitted tailnet effect. */
    onTailnetMembershipDispatch?: () => Promise<void>;
}>;
export type MachineElevationDependencies = MachineEffectCliInvocation & Readonly<{
    installationId: string;
    readPolicy: () => Promise<MachineAdminAccessV1>;
    observe: () => Promise<MachineAdminAccessObservationV1>;
    verifyCurrent: (boundary?: 'reboot_dispatch') => Promise<boolean>;
    prompt?: InteractiveSystemTaskContext['prompt'];
    emit?: InteractiveSystemTaskContext['emit'];
    spawn?: MachineElevationSpawn;
    /** Exact P21/P42 admitted invocation; keys and material remain inside the elevated child. */
    connectorSecretGrant?: MachineConnectorSecretMaterializationRequest;
}>;

function classifyMachineElevation(policy: MachineAdminAccessV1, observation: MachineAdminAccessObservationV1) {
    if (observation.reasonCode === 'platformUnsupported') return { kind: 'platform_unsupported' as const };
    if (policy.mode === 'ask') return { kind: 'ask' as const };
    return resolveNativePreauthorization(observation);
}

/** Read the same Machine policy and native authority used by elevation, without preparing an effect. */
export async function readMachineElevationReadiness(deps: Pick<MachineElevationDependencies, 'readPolicy' | 'observe'>) {
    const policy = await deps.readPolicy();
    if (policy.mode === 'none') return 'mode_none' as const;
    return classifyMachineElevation(policy, await deps.observe()).kind;
}

/** Retention consumes the same daemon policy/native privilege decision as ordinary elevation.
 * Preparation has no OS effect; None/Ask or missing native permission keeps provider API Stop available. */
export async function prepareMachinePoweroff(dependencies: Pick<MachineElevationDependencies, 'readPolicy' | 'observe' | 'spawn'>,
    signal?: AbortSignal): Promise<(() => Promise<void>) | null> {
    signal?.throwIfAborted();
    const policy = await dependencies.readPolicy();
    if (policy.mode !== 'preauthorized') return null;
    const observation = await dependencies.observe();
    const readiness = resolveNativePreauthorization(observation);
    if (readiness.kind !== 'authorized') return null;
    return async () => {
        signal?.throwIfAborted();
        const child = (dependencies.spawn ?? spawnElevation)(readiness.elevation === 'root'
            ? { executable: '/sbin/poweroff', args: [] }
            : { executable: 'sudo', args: ['-n', '-u', 'root', '--', '/sbin/poweroff'] });
        child.stdin.end();
        child.stdout.resume();
        child.stderr.resume();
        const cancel = () => { void child.terminate(); };
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
        try {
            const result = await child.settled;
            if (result.code !== 0 || signal?.aborted) throw Object.assign(new Error('native_intent_unconfirmed'), { code: 'native_intent_unconfirmed' });
        } finally { signal?.removeEventListener('abort', cancel); }
    };
}

async function writeFrame(stream: Writable, frame: Buffer | string, end = false): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const done = (error?: Error | null) => error ? reject(error) : resolve();
        if (end) stream.end(frame, done); else stream.write(frame, done);
    });
}

export type RunElevatedAdminAccessTransitionInput = Readonly<{
    machineId: string; operationId: string; previousPolicy: MachineAdminAccessV1; policy: MachineAdminAccessV1;
    signal?: AbortSignal; verifyCurrent: () => Promise<boolean>;
}>;

type ElevatedRequest =
    | Readonly<{ kind: 'checkSecurity' }>
    | Readonly<{ kind: 'repairAccess'; input: MachineRepairNativeInputV1; receive(result: MachineRepairNativeResultV1): void }>
    | Readonly<{ kind: 'apply'; effect: MachineElevatedEffectV1; firewall?: MachineFirewallStageCallbacks }>
    | Readonly<{ kind: 'nativeApply'; basis: Extract<MachineSetupEffectPlanV1['basis'], { kind: 'adminAccess' | 'reboot' }>; steps: MachineRecipeStepV1[] }>
    | Readonly<{ kind: 'check'; basis: MachineSetupEffectPlanV1['basis']; steps: MachineRecipeStepV1[]; checks?: MachineRecipeCheckV1[] }>
    | Readonly<{ kind: 'checkApply'; basis: Extract<MachineSetupEffectPlanV1['basis'], { kind: 'setup' }>;
        firewallIntent: MachineFirewallTransitionIntentV1; firewall: MachineFirewallStageCallbacks }>
    | Readonly<{ kind: 'checkApply'; basis: MachineSetupEffectPlanV1['basis']; steps: MachineRecipeStepV1[]; checks?: MachineRecipeCheckV1[];
        acceptPlan?: (plan: MachineSetupEffectPlanV1) => Promise<boolean> }>;
export type MachineRebootElevatedResultV1 = Exclude<MachineElevatedResultV1, { outcome: 'applied' }>
    | Readonly<{ outcome: 'dispatched' }>;
type CheckedPlan = Readonly<{ outcome: 'checked'; plan: MachineSetupEffectPlanV1 }>;
type CheckedSecurity = Readonly<{ outcome: 'checked';
    security: import('@happier-dev/cli-common/machineSetup/effectInternalProtocol').NativeMachineSecurityObservation }>;
/** Happier's firewall is off, so an address or a share leaves it alone. */
type CheckedFirewallOff = Readonly<{ outcome: 'checked'; firewall: 'off' }>;
type ElevatedProcessResult = MachineElevatedResultV1 | CheckedPlan | CheckedSecurity | CheckedFirewallOff;

export type MachineFirewallStageCallbacks = Readonly<{
    onStage(input: Readonly<{ planIndex: number; planDigest: string; recovery: MachineFirewallRecoveryV1;
        verifyNative(): Promise<boolean>;
    }>): Promise<MachineSetupStageDecisionV1>;
}>;

/** One P10 invocation binds the complete reviewed list before Stage A. The
 * original undo remains held until FINAL verification and the caller's CAS. */
export type RunElevatedMachineFirewallPlansInput = Pick<RunElevatedEffectInput, 'machineId' | 'operationId' | 'signal' | 'onSetupApplied'>
    & MachineFirewallStageCallbacks & (Readonly<{
        plans: Extract<MachineElevatedEffectV1, { kind: 'setupOperation' }>['plans'];
    }> | Readonly<{
        basis: Extract<MachineSetupEffectPlanV1['basis'], { kind: 'setup' }>;
        firewallIntent: MachineFirewallTransitionIntentV1;
    }>);
export async function runElevatedMachineFirewallPlans(input: RunElevatedMachineFirewallPlansInput,
    dependencies: MachineElevationDependencies): Promise<MachineElevatedResultV1 | Readonly<{ outcome: 'unchanged' }>> {
    if ('firewallIntent' in input) {
        const result = await runElevatedProcess(input, dependencies, { kind: 'checkApply',
            basis: input.basis, firewallIntent: input.firewallIntent, firewall: input });
        if (result.outcome !== 'checked') return result;
        return 'firewall' in result ? { outcome: 'unchanged' } : { outcome: 'outcome_unknown' };
    }
    if (!input.plans.length || input.plans.some(entry => entry.plan.steps.length !== 1 || entry.plan.steps[0]?.kind !== 'firewall')) {
        return { outcome: 'not_applied', reasonCode: 'denied' };
    }
    const result = await runElevatedProcess(input, dependencies, { kind: 'apply',
        effect: { kind: 'setupOperation', plans: input.plans }, firewall: input });
    return result.outcome === 'checked' ? { outcome: 'outcome_unknown' } : result;
}

/** Ordinary effects always use current desired policy, including None refusal. */
export async function runElevatedEffect(input: RunElevatedEffectInput, dependencies: MachineElevationDependencies): Promise<MachineElevatedResultV1> {
    const result = await runElevatedProcess(input, dependencies, { kind: 'apply', effect: input.effect });
    return result.outcome === 'checked' ? { outcome: 'outcome_unknown' } : result;
}

/** Host-built setup intent already admitted by its existing operation owner.
 * Ask uses the same transient task prompt and one root CHECK -> APPLY dialogue;
 * it does not require a passwordless preview or invent another approval route.
 */
export async function runElevatedMachineSetupIntent(input: Pick<RunElevatedEffectInput, 'machineId' | 'operationId' | 'signal' | 'onSetupApplied'> & Readonly<{
    basis: MachineSetupEffectPlanV1['basis']; steps: MachineRecipeStepV1[];
    /** Host-only retained-identity guard over root CHECK, before any APPLY. */
    acceptPlan?: (plan: MachineSetupEffectPlanV1) => Promise<boolean>;
}>, dependencies: MachineElevationDependencies): Promise<MachineElevatedResultV1> {
    const result = await runElevatedProcess(input, dependencies, { kind: 'checkApply', basis: input.basis, steps: input.steps,
        ...(input.acceptPlan ? { acceptPlan: input.acceptPlan } : {}) });
    return result.outcome === 'checked' ? { outcome: 'outcome_unknown' } : result;
}

/** P30 retains reboot admission and recovery. Its admitted native operation
 * reaches the root interpreter in one APPLY frame. */
export async function runElevatedMachineReboot(input: Pick<RunElevatedEffectInput,
    'machineId' | 'operationId' | 'signal' | 'onRebootDispatch'>,
    dependencies: MachineElevationDependencies): Promise<MachineRebootElevatedResultV1> {
    const result = await runElevatedProcess(input, dependencies, { kind: 'nativeApply',
        basis: { kind: 'reboot', machineId: input.machineId, operationId: input.operationId },
        steps: [{ id: 'reboot', kind: 'reboot' }] });
    return result.outcome === 'applied' ? { outcome: 'dispatched' }
        : result.outcome === 'checked' ? { outcome: 'outcome_unknown' } : result;
}

export async function runElevatedMachineRepairAccess(
    input: Pick<RunElevatedEffectInput, 'machineId' | 'operationId' | 'signal'> & { repair: MachineRepairNativeInputV1 },
    dependencies: MachineElevationDependencies,
) {
    let repairAccess: MachineRepairNativeResultV1 | undefined;
    const result = await runElevatedProcess(input, dependencies, {
        kind: 'repairAccess', input: input.repair, receive: value => { repairAccess = value; },
    });
    if (repairAccess) return { outcome: 'repair_access' as const, repairAccess };
    return result;
}

/** Protected review uses the same elevation policy and password prompt as APPLY, without mutation. */
export async function checkElevatedMachineSetupPlan(input: Pick<RunElevatedEffectInput, 'machineId' | 'operationId' | 'signal'> & Readonly<{
    basis: MachineSetupEffectPlanV1['basis']; steps: MachineRecipeStepV1[]; checks?: MachineRecipeCheckV1[];
    /** Finite read RPCs cannot wait for an administrator's attendance. */
    allowPrompt?: false;
}>, dependencies: MachineElevationDependencies): Promise<MachineSetupEffectPlanV1 | null> {
    const result = await checkElevatedMachineSetupPlanResult(input, dependencies);
    return result.outcome === 'checked' ? result.plan : null;
}

/** Inspect retains the existing elevation owner's typed refusal and recovery. */
export async function checkElevatedMachineSetupPlanResult(input: Parameters<typeof checkElevatedMachineSetupPlan>[0],
    dependencies: MachineElevationDependencies): Promise<Exclude<MachineElevatedResultV1, { outcome: 'applied' }> | CheckedPlan> {
    const result = await runElevatedProcess(input, input.allowPrompt === false ? { ...dependencies, prompt: undefined } : dependencies,
        { kind: 'check', basis: input.basis, steps: input.steps,
        ...(input.checks !== undefined ? { checks: input.checks } : {}) });
    if (result.outcome === 'applied' || (result.outcome === 'checked' && !('plan' in result))) {
        return { outcome: 'not_applied', reasonCode: 'native_protocol_invalid' };
    }
    return input.allowPrompt === false && result.outcome === 'needs_attendance'
        ? { outcome: 'not_applied', reasonCode: 'not_preauthorized',
            recovery: { kind: 'configure_admin_access', mode: 'preauthorized' } }
        : result;
}

export async function checkElevatedMachineSecurity(
    input: Pick<RunElevatedEffectInput, 'machineId' | 'operationId' | 'signal'>,
    dependencies: MachineElevationDependencies,
): Promise<MachineElevatedResultV1 | CheckedSecurity> {
    const result = await runElevatedProcess(input, dependencies, { kind: 'checkSecurity' });
    return result.outcome === 'checked' && !('security' in result) ? { outcome: 'not_applied', reasonCode: 'native_protocol_invalid' } : result;
}

function managedPolicyRefusal(error: unknown): Extract<MachineElevatedResultV1, { outcome: 'not_applied' }> | undefined {
    if (error instanceof MachineSetupEffectError && error.failure) {
        return { outcome: 'not_applied', reasonCode: error.failure.kind, failure: error.failure };
    }
    return undefined;
}

/** The sudoers owner decides which administrators an Ask rule can name. */
function askPolicyRefusal(daemonUsername: string, policy: MachineAdminAccessV1): Extract<MachineElevatedResultV1, { outcome: 'not_applied' }> | undefined {
    try {
        buildManagedSudoersSteps({ daemonUsername, previousPolicy: { version: 1, mode: 'none' }, policy });
        return undefined;
    } catch (error) { return managedPolicyRefusal(error) ?? { outcome: 'not_applied', reasonCode: 'denied' }; }
}

/** Only this exact admitted policy transition may use its previous authority. */
export async function runElevatedAdminAccessTransition(input: RunElevatedAdminAccessTransitionInput,
    dependencies: Omit<MachineElevationDependencies, 'verifyCurrent'>): Promise<MachineElevatedResultV1> {
    try {
        let previousPolicy = MachineAdminAccessV1Schema.parse(input.previousPolicy);
        const policy = MachineAdminAccessV1Schema.parse(input.policy);
        if (input.signal?.aborted) return { outcome: 'not_applied', reasonCode: 'cancelled' };
        const verifyCurrent = input.verifyCurrent;
        const observation = await dependencies.observe();
        // Native observation may outlast the desired policy. Admit authentication only after it settles.
        const current = await verifyCurrent();
        if (input.signal?.aborted) return { outcome: 'not_applied', reasonCode: 'cancelled' };
        if (!current) return { outcome: 'not_applied', reasonCode: 'plan_stale' };
        if (observation.reasonCode === 'platformUnsupported') return { outcome: 'not_applied', reasonCode: 'platform_unsupported' };
        if (policy.mode === 'none' && observation.managedDropIn === 'absent') return { outcome: 'applied', observation };
        // A saved Ask choice the sudoers owner refuses was never installed. What is installed is what came before it.
        if (previousPolicy.mode === 'ask' && observation.daemonUsername
            && askPolicyRefusal(observation.daemonUsername, previousPolicy)) {
            previousPolicy = { version: 1, mode: resolveNativePreauthorization(observation).kind === 'authorized' ? 'preauthorized' : 'none' };
        }
        if (previousPolicy.mode === 'none' && policy.mode === 'none') {
            // None was saved before its grant was removed, and the removal didn't finish. The only grant that
            // still works unattended is Happier's Preauthorized file; the file owner removes exactly those bytes.
            if (resolveNativePreauthorization(observation).kind !== 'authorized') return { outcome: 'not_applied', reasonCode: 'denied' };
            previousPolicy = { version: 1, mode: 'preauthorized' };
        }
        if (!observation.daemonUsername) return { outcome: 'not_applied', reasonCode: 'denied' };
        const steps = buildManagedSudoersSteps({ daemonUsername: observation.daemonUsername, previousPolicy, policy });
        const result = await runElevatedProcess(input, { ...dependencies, verifyCurrent }, {
            kind: 'nativeApply', steps,
            basis: { kind: 'adminAccess', machineId: input.machineId, operationId: input.operationId, previousPolicy, policy },
        }, previousPolicy.mode === 'ask' ? previousPolicy : { version: 1, mode: 'preauthorized' }, observation);
        if (policy.mode === 'ask' && steps[0] && result.outcome === 'not_applied'
            && ((result.reasonCode === 'not_preauthorized' && result.preauthorizationIssue?.cause === 'sudo_denied')
                || result.failure?.requiredFact === 'administratorSudoFromDaemon')) {
            return { outcome: 'not_applied', reasonCode: 'native_check_unavailable',
                failure: { kind: 'native_check_unavailable', reason: 'needs_admin_to_check',
                    requiredFact: 'managedAskSudoersInstallation', remedy: buildManagedAskSudoersConsoleCommand(steps[0]) } };
        }
        return result.outcome === 'checked' ? { outcome: 'outcome_unknown' } : result;
    } catch (error) {
        return input.signal?.aborted ? { outcome: 'not_applied', reasonCode: 'cancelled' }
            : managedPolicyRefusal(error) ?? { outcome: 'not_applied', reasonCode: 'denied' };
    }
}

/** One target-daemon operation, using the existing task's transient prompt custody. */
async function runElevatedProcess(input: Omit<RunElevatedEffectInput, 'effect'>,
    dependencies: MachineElevationDependencies, request: ElevatedRequest,
    transitionAuthentication?: MachineAdminAccessV1, transitionObservation?: MachineAdminAccessObservationV1): Promise<ElevatedProcessResult> {
    const result = await runElevatedProcessInternal(input, dependencies, request, transitionAuthentication, transitionObservation);
    if (result.outcome !== 'applied' && result.outcome !== 'checked') {
        // One retained daemon diagnostic; never retain private stdout/stderr,
        // native facts, credentials, or executable/recovery paths.
        logger.warnLocalFile('[machine-elevation] settled', { operationId: input.operationId, outcome: result.outcome,
            ...('reasonCode' in result ? { reasonCode: result.reasonCode } : {}),
            ...('failure' in result && result.failure ? { failure: result.failure } : {}) });
    }
    return result;
}

async function runElevatedProcessInternal(input: Omit<RunElevatedEffectInput, 'effect'>,
    dependencies: MachineElevationDependencies, request: ElevatedRequest,
    transitionAuthentication?: MachineAdminAccessV1, transitionObservation?: MachineAdminAccessObservationV1): Promise<ElevatedProcessResult> {
    type Refusal = Extract<MachineElevatedResultV1, { outcome: 'not_applied' }>;
    const refused = (reasonCode: Refusal['reasonCode']): MachineElevatedResultV1 => ({ outcome: 'not_applied', reasonCode });
    let nativeFailure: Refusal['failure'];
    type NativeFailure = NonNullable<Refusal['failure']>;
    const retainNativeFailure = ({ requiredFact, remedy, ...failure }: NativeFailure) => {
        const missingFact = requiredFact ?? (failure.reason === 'needs_admin_to_check' ? 'administrator'
            : failure.reason === 'required_fact_unavailable' ? 'nativeSetupObservation' : undefined);
        nativeFailure ??= { ...failure, ...(missingFact ? {
            requiredFact: missingFact,
            remedy: `Required native fact ${missingFact} is unavailable. Check this Machine's administrator access and the named prerequisite, then retry the operation.`,
        } : {}), ...(remedy ? { remedy } : {}) };
        return nativeFailure.kind;
    };
    const rememberNativeFailure = (kind: NativeFailure['kind'], nativeReason?: string, requiredFact?: string, remedy?: string,
        context?: Pick<NativeFailure, 'stepId' | 'phase'>) => {
        const reason = MachineSetupObservationReasonV1Schema.safeParse(nativeReason);
        const retained = retainNativeFailure({ kind, ...(reason.success ? { reason: reason.data } : {}), requiredFact, remedy, ...context });
        // The person needs to hear that this system can't do it; the kept failure has no reason for it.
        return nativeReason === 'platform_unsupported' ? nativeReason : retained;
    };
    const rememberCheckedFailure = (blocked: NonNullable<ReturnType<typeof findMachineSetupBlockingObservationV1>>) => {
        const failure = readMachineSetupObservationFailureV1(blocked);
        return failure ? retainNativeFailure(failure) : rememberNativeFailure(
            blocked.status === 'unsupported' ? 'native_check_unsupported' : 'native_check_unavailable', blocked.reason,
            typeof blocked.facts.requiredFact === 'string' ? blocked.facts.requiredFact : blocked.stepId,
            typeof blocked.facts.remedy === 'string' ? blocked.facts.remedy : undefined);
    };
    const nativeRefused = (reasonCode: Refusal['reasonCode']): MachineElevatedResultV1 => ({
        outcome: 'not_applied', reasonCode, ...(nativeFailure ? { failure: nativeFailure } : {}),
    });
    if (input.signal?.aborted) return refused('cancelled');
    let grantModule: typeof import('../setup/effectInternalSecretGrant') | undefined;
    let connectorSession: ReturnType<typeof import('../setup/effectInternalSecretGrant').createMachineConnectorSecretGrantSession>;
    const firewall = 'firewall' in request ? request.firewall : undefined;
    const reboot = request.kind === 'apply' ? request.effect.plans.some(entry => entry.plan.basis.kind === 'reboot')
        : 'basis' in request && request.basis.kind === 'reboot';
    const steps = request.kind === 'apply' ? request.effect.plans.flatMap(entry => entry.plan.steps)
        : 'steps' in request ? request.steps : [];
    const adminTransitionStepId = request.kind === 'nativeApply' && request.basis.kind === 'adminAccess' && request.steps.length === 1
        ? request.steps[0]?.id : undefined;
    const checks = request.kind === 'apply' ? request.effect.plans.flatMap(entry => entry.plan.checks ?? [])
        : 'checks' in request ? request.checks ?? [] : [];
    const needsDaemonContext = [...steps, ...checks].some(step => readMachineSetupStepExecutionUserV1(step) === 'daemon');
    const daemonExecutionContext = needsDaemonContext && typeof process.env.HOME === 'string' && typeof process.env.PATH === 'string'
        ? { home: process.env.HOME, path: process.env.PATH } : undefined;
    if (dependencies.connectorSecretGrant && steps.some(step => step.kind === 'file' && step.content?.kind === 'secretGrant')) {
        try {
            grantModule = await import('../setup/effectInternalSecretGrant');
            connectorSession = grantModule.createMachineConnectorSecretGrantSession({ machineId: input.machineId,
                installationId: dependencies.installationId, operationId: input.operationId, steps,
                verifyCurrent: dependencies.verifyCurrent }, dependencies.connectorSecretGrant);
        } catch { return refused('denied'); }
    }
    const currentRefusal = async (finalRebootDispatch = false) => {
        try {
            if (input.signal?.aborted || connectorSession?.signal.aborted) return 'cancelled' as const;
            if (connectorSession) return undefined;
            const current = finalRebootDispatch
                ? await dependencies.verifyCurrent('reboot_dispatch') : await dependencies.verifyCurrent();
            return current ? undefined : 'plan_stale' as const;
        } catch { return input.signal?.aborted || connectorSession?.signal.aborted ? 'cancelled' as const : 'denied' as const; }
    };
    // Policy transitions were admitted before their native observation above.
    // One connector invocation is admitted here. Its later private header
    // exchange signs the exact new request and keeps only local cancel checks.
    if (connectorSession) {
        try { await connectorSession.assertCurrent(); }
        catch { return refused(input.signal?.aborted || connectorSession.signal.aborted ? 'cancelled' : 'denied'); }
    }
    const initialRefusal = transitionAuthentication ? undefined : await currentRefusal();
    if (initialRefusal) return refused(initialRefusal);
    const policy = transitionAuthentication ?? await dependencies.readPolicy();
    if (policy.mode === 'none') return request.kind === 'check' || request.kind === 'checkSecurity'
        // Off cannot read protected facts; retain its existing configuration recovery.
        ? { outcome: 'not_applied', reasonCode: 'mode_none',
            recovery: { kind: 'configure_admin_access', mode: 'preauthorized' } }
        : refused('mode_none');
    const observation = transitionObservation ?? await dependencies.observe();
    const readiness = classifyMachineElevation(policy, observation);
    if (readiness.kind === 'platform_unsupported') return refused(readiness.kind);
    if (request.kind === 'repairAccess' && readiness.kind === 'ask' && observation.passwordlessSudoToRoot === 'unavailable') {
        return { outcome: 'not_applied', reasonCode: 'not_preauthorized', preauthorizationIssue: { cause: 'sudo_unavailable' } };
    }
    if (readiness.kind === 'not_preauthorized') return { outcome: 'not_applied', reasonCode: readiness.kind,
        preauthorizationIssue: readiness.preauthorizationIssue };
    const elevation = readiness.kind === 'authorized' ? readiness.elevation : null;
    const ask = policy.mode === 'ask';
    if (ask) {
        if (!observation.daemonUsername) return nativeRefused(rememberNativeFailure('native_check_unavailable',
            'required_fact_unavailable', 'daemonUsername'));
        // The policy producer owns the same native identity constraint at
        // creation, transition and invocation of an already-saved policy.
        const refusal = askPolicyRefusal(observation.daemonUsername, policy);
        if (refusal) return refusal;
    }
    if (ask && !dependencies.prompt) return { outcome: 'needs_attendance', operationId: input.operationId,
        prompt: { kind: 'sudo.password', adminUsername: policy.administratorUsername } };
    if (input.signal?.aborted) return refused('cancelled');
    let child: MachineElevationProcess;
    try {
        const args = [...(dependencies.installedCliArgs ?? []), 'machine', 'effect-internal', `--operation-id=${input.operationId}`,
            `--installation-id=${dependencies.installationId}`];
        child = (dependencies.spawn ?? spawnElevation)(elevation === 'root'
            ? { executable: dependencies.installedCli, installedCli: dependencies.installedCli, args }
            : { executable: 'sudo', installedCli: dependencies.installedCli, args: [
            ...(ask ? ['-k', '-S', '-p', '[happier-sudo-password:%p]\n', '-u', policy.administratorUsername, '--',
                'sudo', '-k', '-S', '-p', '[happier-sudo-root-password:%p]\n', '-u', 'root', '--'] : ['-n', '-u', 'root', '--']),
            dependencies.installedCli, ...args,
        ] });
    } catch (error) {
        return error instanceof ManagedMachineCliUnavailableError
            ? { outcome: 'not_applied', reasonCode: 'managed_cli_unavailable',
                recovery: { kind: 'install_managed_cli', executablePath: error.executablePath } }
            : refused('denied');
    }
    // Diagnostics and password authentication remain private OS streams. Only
    // the closed interpreter records below may enter retained task events.
    child.stdin.on('error', () => {});
    const administratorSudoRefusal = () => rememberNativeFailure('native_check_unavailable', 'required_fact_unavailable',
        'administratorSudoToRoot', "The selected administrator could not obtain root using its password. Check the password and this account's own sudo permission to run the Happier CLI as root, then retry or choose another administrator.");
    const daemonSudoRefusal = () => rememberNativeFailure('native_check_unavailable', 'required_fact_unavailable',
        'administratorSudoFromDaemon', "Sudo could not start the selected administrator from the Machine daemon. Use the Machine's console to check sudo and restore its Ask sudoers rule, then retry.");
    let requestSent = false;
    let planSent = false;
    let effectStarted = false;
    let adminTransitionVerified = false;
    let protocolFailed = false;
    let stopReason: Refusal['reasonCode'] | undefined;
    let termination: Promise<void> | undefined;
    let terminal: Extract<ReturnType<typeof MachineEffectInternalRecordSchema.parse>, { type: 'result' }> | undefined;
    let checkedFirewallPlans: readonly Readonly<{ plan: MachineSetupEffectPlanV1 }>[] | undefined;
    let stageIndex = -1;
    let stageTask: Promise<void> | undefined;
    let verifyReply: ((ok: boolean) => void) | undefined;
    let verifyPending: Promise<boolean> | undefined;
    const stop = (reason: typeof stopReason) => {
        stopReason ??= reason;
        termination ??= child.terminate().catch(() => { protocolFailed = true; });
        return termination;
    };
    const requestPassword = !ask ? undefined : async () => {
        const prompt = dependencies.prompt!;
        const childExited = Symbol();
        let frame: Buffer | null = null;
        let attendanceRefusal: typeof stopReason;
        try {
            // A child that exits while awaiting attendance retires the question.
            const answer = await Promise.race([
                prompt({ kind: 'sudo.password', message: `Sudo password for ${policy.administratorUsername}`,
                    data: { machineId: input.machineId, installationId: dependencies.installationId,
                        operationId: input.operationId, administratorUsername: policy.administratorUsername } }),
                child.settled.then(() => childExited),
            ]);
            if (answer === childExited) attendanceRefusal = 'denied';
            else if (answer === undefined || answer === null) attendanceRefusal = 'cancelled';
            else frame = passwordFrame(answer);
        } catch (error) {
            if (error instanceof SystemTaskExecutionError && error.code === 'cancelled') attendanceRefusal = 'cancelled';
        }
        const refusal = stopReason ?? (input.signal?.aborted ? 'cancelled'
            : attendanceRefusal ?? (!frame ? 'denied' : firewall ? undefined : await currentRefusal()));
        if (refusal || stopReason) {
            frame?.fill(0);
            void stop(stopReason ?? refusal);
            return null;
        }
        return frame;
    };
    const passwordResponder = ask && requestPassword
        ? createSudoPasswordResponder(requestPassword, policy.administratorUsername) : undefined;
    const abort = () => { void stop('cancelled'); };
    input.signal?.addEventListener('abort', abort, { once: true });
    connectorSession?.signal.addEventListener('abort', abort, { once: true });
    if (input.signal?.aborted) abort();
    if (connectorSession?.signal.aborted) abort();
    const stderr = createInterface({ input: child.stderr, terminal: false, crlfDelay: Infinity });
    const stdout = createInterface({ input: child.stdout, terminal: false, crlfDelay: Infinity });
    try {
        const auth = (async () => {
            for await (const line of stderr) {
                if (!passwordResponder || stopReason) continue;
                const refusal = await passwordResponder.answer(line, frame => writeFrame(child.stdin, frame));
                if (refusal) await stop(refusal === 'administratorSudoToRoot' ? administratorSudoRefusal()
                    : refusal === 'administratorSudoFromDaemon' ? daemonSudoRefusal()
                        : refusal === 'administratorPasswordRejected'
                            ? rememberNativeFailure('native_check_unavailable', 'required_fact_unavailable', refusal,
                                'The administrator password was not accepted. Review and retry Setup with the correct password.')
                            : refusal);
            }
        })();
        const records = (async () => {
            for await (const line of stdout) {
                let value: unknown;
                try { value = JSON.parse(line); } catch { protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue; }
                // These child requests never enter the retained operation/event channel.
                if (value && typeof value === 'object' && 'type' in value && value.type === 'connector.secretGrant.control') {
                    const control = grantModule?.MachineConnectorSecretGrantControlSchema.safeParse(value);
                    if (!connectorSession || !control?.success || !requestSent || terminal || stopReason) {
                        protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue;
                    }
                    // A pending live authority/header callback cannot hold a
                    // cancelled or exited child operation open.
                    const reply = await Promise.race([connectorSession.reply(control.data), child.settled.then(() => undefined)]);
                    if (reply) await writeFrame(child.stdin, JSON.stringify(reply) + '\n');
                    continue;
                }
                const parsed = MachineEffectInternalRecordSchema.safeParse(value);
                if (!parsed.success || terminal) { protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue; }
                const record = parsed.data;
                // Cancellation can precede the root owner's stop refusal.
                // Retain that physical uncertainty even while draining stopped IO.
                if (requestSent && record.type === 'result' && record.result.status === 'outcome_unknown'
                    && record.result.reason === 'plugin_exec_termination_incomplete') { terminal = record; continue; }
                if (record.type === 'ready') {
                    // Sudo may already permit root (for example an incumbent NOPASSWD grant).
                    if (requestSent || stopReason) { protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue; }
                    // Ask still requires attendance before the interpreter gets
                    // an effect. A root-ready child never receives the password.
                    if (requestPassword && !passwordResponder?.submitted) {
                        const attendance = await requestPassword();
                        if (!attendance) continue;
                        attendance.fill(0);
                    }
                    passwordResponder?.clear();
                    // Admitted operations stop on their local cancel signal; only reboot retains its pre-dispatch check.
                    const requestRefusal = reboot ? await currentRefusal() : undefined;
                    if (input.signal?.aborted || requestRefusal) { await stop(input.signal?.aborted ? 'cancelled' : requestRefusal); continue; }
                    requestSent = true;
                    const frame = request.kind === 'apply'
                        ? request.firewall ? { v: 1, mode: 'check', machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId, daemonUsername: observation.daemonUsername,
                            ...(daemonExecutionContext ? { daemonExecutionContext } : {}),
                            firewallStages: true, continueWithApply: true, plans: request.effect.plans } satisfies MachineEffectInternalRequest
                        : { v: 1, mode: 'apply', machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId, daemonUsername: observation.daemonUsername,
                            ...(daemonExecutionContext ? { daemonExecutionContext } : {}),
                            ...(connectorSession ? { connectorSecretGrant: true as const } : {}),
                            plans: request.effect.plans } satisfies MachineEffectInternalRequest
                        : request.kind === 'repairAccess' ? { v: 1, mode: 'apply', machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId,
                            repairAccess: request.input } satisfies MachineEffectInternalRequest
                        : request.kind === 'nativeApply' ? { v: 1, mode: 'apply', machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId, daemonUsername: observation.daemonUsername,
                            ...(daemonExecutionContext ? { daemonExecutionContext } : {}), intent: { basis: request.basis, steps: request.steps } } satisfies MachineEffectInternalRequest
                        : request.kind === 'checkSecurity' ? { v: 1, mode: 'check', security: true, machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId } satisfies MachineEffectInternalRequest
                        : 'firewallIntent' in request ? { v: 1, mode: 'check', machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId, daemonUsername: observation.daemonUsername,
                            firewallStages: true, continueWithApply: true, basis: request.basis,
                            firewallIntent: request.firewallIntent } satisfies MachineEffectInternalRequest
                        : { v: 1, mode: 'check', machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId, daemonUsername: observation.daemonUsername,
                            ...(daemonExecutionContext ? { daemonExecutionContext } : {}),
                            ...(connectorSession ? { connectorSecretGrant: true as const } : {}),
                            basis: request.basis, steps: request.steps,
                            ...(request.checks !== undefined ? { checks: request.checks } : {}),
                            ...(request.kind === 'checkApply' ? { continueWithApply: true } : {}) } satisfies MachineEffectInternalRequest;
                    if (reboot && (request.kind === 'apply' || request.kind === 'nativeApply')) {
                        await input.onRebootDispatch?.();
                        const finalRefusal = await currentRefusal(true);
                        if (finalRefusal) { await stop(finalRefusal); continue; }
                    }
                    const dispatchesPlan = request.kind === 'apply' && !request.firewall || request.kind === 'nativeApply' || request.kind === 'repairAccess';
                    if (dispatchesPlan && input.onTailnetMembershipDispatch) {
                        await input.onTailnetMembershipDispatch();
                        if (input.signal?.aborted) { await stop('cancelled'); continue; }
                    }
                    planSent = dispatchesPlan;
                    try {
                        await writeFrame(child.stdin, JSON.stringify(frame) + '\n', !connectorSession && !firewall && (planSent || request.kind === 'check' || request.kind === 'checkSecurity'));
                        if (connectorSession) {
                            try { await writeFrame(child.stdin, JSON.stringify(connectorSession.frame) + '\n'); }
                            finally { connectorSession.frame.token = ''; }
                        }
                    }
                    catch {
                        // Child exit can close stdin after accepting the full
                        // request. Keep draining its authoritative records.
                    }
                } else if (!requestSent || stopReason && !(firewall && stopReason === 'cancelled')) { protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); }
                else if (record.type === 'firewall.verified') {
                    if (!firewall || !verifyReply || record.planIndex !== stageIndex
                        || record.planDigest !== checkedFirewallPlans?.[stageIndex]?.plan.planDigest) {
                        protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue;
                    }
                    verifyReply(stopReason ? false : record.ok); verifyReply = undefined; verifyPending = undefined;
                }
                else if (record.type === 'firewall.staged') {
                    if (!firewall || record.planIndex !== stageIndex + 1 || record.planDigest !== checkedFirewallPlans?.[record.planIndex]?.plan.planDigest) {
                        protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue;
                    }
                    stageIndex = record.planIndex;
                    if (stopReason) continue;
                    const callbacks = firewall;
                    let open = true;
                    const verifyNative = async () => {
                        if (!open || stopReason || input.signal?.aborted) return false;
                        let pending = verifyPending;
                        if (!verifyPending) {
                            verifyPending = new Promise<boolean>(resolve => { verifyReply = resolve; });
                            pending = verifyPending;
                            await writeFrame(child.stdin, JSON.stringify({ type: 'firewall.verify', planIndex: record.planIndex, planDigest: record.planDigest }) + '\n');
                        }
                        return await Promise.race([pending!, child.settled.then(() => false)]);
                    };
                    stageTask = (async () => {
                        let decision: MachineSetupStageDecisionV1 = 'undo';
                        try {
                            if (!stopReason && !input.signal?.aborted) decision = await Promise.race([
                                callbacks.onStage({ planIndex: record.planIndex, planDigest: record.planDigest, recovery: record.recovery, verifyNative }),
                                child.settled.then(() => 'undo' as const),
                            ]);
                            if (stopReason || input.signal?.aborted) decision = 'undo';
                        } catch { decision = 'undo'; }
                        finally { open = false; }
                        await writeFrame(child.stdin, JSON.stringify({ type: 'firewall.settle', machineId: input.machineId,
                            installationId: dependencies.installationId, operationId: input.operationId,
                            planIndex: record.planIndex, planDigest: record.planDigest, decision }) + '\n');
                    })().catch(async () => { await stop('denied'); });
                }
                else if (record.type === 'result' && record.result.status === 'checked' && 'plans' in record.result) {
                    if (!firewall || planSent) { protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue; }
                    const plans = record.result.plans;
                    if (!plans.length && 'firewallIntent' in request && request.firewallIntent.kind === 'preserveSsh') {
                        terminal = record;
                        child.stdin.end();
                        continue;
                    }
                    const matches = request.kind === 'apply'
                        ? plans.length === request.effect.plans.length && plans.every(({ plan }, index) => {
                            const admitted = request.effect.plans[index]!.plan;
                            return sameStrictJsonValue(plan.basis, admitted.basis)
                                && sameStrictJsonValue(plan.steps, admitted.steps) && sameStrictJsonValue(plan.checks, admitted.checks)
                                && sameStrictJsonValue(plan.selectedCheckIds, admitted.selectedCheckIds);
                        })
                        : 'firewallIntent' in request && plans.length === 2 && plans.every(({ plan }) =>
                            sameStrictJsonValue(plan.basis, request.basis) && plan.steps.length === 1 && plan.steps[0]?.kind === 'firewall');
                    if (!matches) { await stop('plan_stale'); continue; }
                    if (stopReason) continue;
                    const blocked = plans.map(({ plan }) => findMachineSetupBlockingObservationV1(plan)).find(fact => fact !== undefined);
                    if (blocked) { await stop(rememberCheckedFailure(blocked)); continue; }
                    dependencies.emit?.({ type: 'machine.setup.checked', data: { plans } });
                    if (input.signal?.aborted || stopReason) { await stop(input.signal?.aborted ? 'cancelled' : stopReason); continue; }
                    checkedFirewallPlans = plans;
                    planSent = true;
                    const frame = { v: 1, mode: 'apply', machineId: input.machineId,
                        installationId: dependencies.installationId, operationId: input.operationId, daemonUsername: observation.daemonUsername,
                        ...(daemonExecutionContext ? { daemonExecutionContext } : {}),
                        firewallStages: true, plans } satisfies MachineEffectInternalRequest;
                    try { await writeFrame(child.stdin, JSON.stringify(frame) + '\n'); } catch { /* Drain the authoritative result. */ }
                }
                else if (record.type === 'result' && record.result.status === 'checked' && 'security' in record.result) {
                    if (request.kind !== 'checkSecurity') { protocolFailed = true; await stop(rememberNativeFailure('native_protocol_invalid')); continue; }
                    terminal = record;
                }
                else if (record.type === 'result' && record.result.status === 'checked' && 'plan' in record.result) {
                    if (request.kind === 'checkSecurity' || request.kind === 'apply' || request.kind === 'nativeApply' || request.kind === 'repairAccess' || 'firewallIntent' in request || planSent) { protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); continue; }
                    const plan = record.result.plan;
                    if (!sameStrictJsonValue(plan.basis, request.basis) || !sameStrictJsonValue(plan.steps, request.steps)
                        || !sameStrictJsonValue(plan.checks, request.checks)) {
                        await stop('plan_stale'); continue;
                    }
                    if (request.kind === 'check') { terminal = record; if (connectorSession) child.stdin.end(); continue; }
                    const blocked = findMachineSetupBlockingObservationV1(plan);
                    if (blocked) { await stop(rememberCheckedFailure(blocked)); continue; }
                    if (request.acceptPlan && !await request.acceptPlan(plan)) { await stop('denied'); continue; }
                    dependencies.emit?.({ type: 'machine.setup.checked', data: { plan } });
                    if (input.signal?.aborted) { await stop('cancelled'); continue; }
                    if (reboot) {
                        await input.onRebootDispatch?.();
                        // Publication may await network facts. Recheck at the
                        // actual APPLY edge after that awaited boundary.
                        const finalRefusal = await currentRefusal(true);
                        if (finalRefusal) { await stop(finalRefusal); continue; }
                    }
                    const frame = { v: 1, mode: 'apply', machineId: input.machineId,
                        installationId: dependencies.installationId, operationId: input.operationId, daemonUsername: observation.daemonUsername,
                        ...(daemonExecutionContext ? { daemonExecutionContext } : {}),
                        ...(connectorSession ? { connectorSecretGrant: true as const } : {}),
                        plans: [{ plan }] } satisfies MachineEffectInternalRequest;
                    planSent = true;
                    try { await writeFrame(child.stdin, JSON.stringify(frame) + '\n', !connectorSession); } catch { /* Drain the authoritative result. */ }
                }
                else if (!planSent) {
                    if (record.type === 'result' && record.result.status !== 'checked' && record.result.status !== 'applied'
                        && record.result.completedStepIds.length === 0) terminal = record;
                    else { protocolFailed = true; await stop(stopReason ?? rememberNativeFailure('native_protocol_invalid')); }
                }
                else if (record.type === 'progress') {
                    if (stopReason) continue;
                    if (record.phase === 'apply' && record.status === 'started') effectStarted = true;
                    if (record.planIndex === 0 && record.stepId === adminTransitionStepId
                        && record.phase === 'verify' && record.status === 'satisfied') adminTransitionVerified = true;
                    dependencies.emit?.({ type: 'machine.setup.progress', stepId: record.stepId,
                        data: { phase: record.phase, status: record.status,
                            ...(record.planIndex !== undefined ? { planIndex: record.planIndex } : {}),
                            ...(record.reason ? { reason: record.reason } : {}) } });
                }
                else {
                    terminal = record;
                    if (connectorSession || firewall) child.stdin.end();
                    if (request.kind !== 'repairAccess') dependencies.emit?.({ type: 'machine.setup.result', data: record.result });
                }
            }
        })();
        const settled = await child.settled;
        const readers = await Promise.allSettled([auth, records]);
        verifyReply?.(false);
        await stageTask;
        if (readers.some(reader => reader.status === 'rejected')) protocolFailed = true;
        await termination;
        if (terminal?.result.status === 'outcome_unknown' && terminal.result.reason === 'plugin_exec_termination_incomplete') {
            throw Object.assign(new Error('Native process termination could not be verified'), { code: terminal.result.reason });
        }
        const exitedCleanly = settled.code === 0 && settled.signal === null;
        const observeApplied = async (): Promise<MachineElevatedResultV1> => {
            try { return { outcome: 'applied', observation: await dependencies.observe() }; }
            catch (error) {
                nativeFailure ??= error instanceof MachineSetupEffectError ? error.failure : undefined;
                rememberNativeFailure('native_check_unavailable', 'required_fact_unavailable', 'nativeSetupObservation',
                    'Restore this Machine’s native Setup observation and inspect its state before retrying Apply.', { phase: 'apply' });
                return { outcome: 'outcome_unknown', failure: nativeFailure };
            }
        };
        // The interpreter verifies the exact administrator effect before it
        // emits success. A clean exit completes this single-step native plan.
        if (!terminal && !protocolFailed && !stopReason && adminTransitionVerified && exitedCleanly) {
            return await observeApplied();
        }
        if (protocolFailed || !terminal) {
            if (!stopReason && ask && !requestSent && !protocolFailed) return passwordResponder?.submitted
                ? nativeRefused(administratorSudoRefusal()) : nativeRefused(daemonSudoRefusal());
            if (!stopReason) rememberNativeFailure('native_protocol_invalid');
            return planSent ? { outcome: 'outcome_unknown', ...(nativeFailure ? { failure: nativeFailure } : {}) }
                : nativeRefused(stopReason ?? 'native_protocol_invalid');
        }
        const result = terminal.result;
        if (request.kind === 'repairAccess' && result.status !== 'checked' && result.repairAccess && !stopReason
            && settled.signal === null && settled.code === (result.repairAccess.status === 'refused' ? 1 : 0)) {
            request.receive(result.repairAccess);
            return result.repairAccess.status === 'refused' ? nativeRefused('denied') : { outcome: 'applied', observation };
        }
        if (reboot && result.status === 'unsupported' && result.reason === 'platform_unsupported') return refused('platform_unsupported');
        if (result.status === 'checked') {
            if (request.kind === 'checkSecurity' && exitedCleanly && 'security' in result) return { outcome: 'checked', security: result.security };
            if (request.kind === 'check' && exitedCleanly && 'plan' in result) return { outcome: 'checked', plan: result.plan };
            if ('firewallIntent' in request && exitedCleanly && 'plans' in result && !result.plans.length) return { outcome: 'checked', firewall: 'off' };
            return nativeRefused(rememberNativeFailure('native_protocol_invalid', undefined, undefined,
                'Update or repair the elevated Machine helper, then retry the native Setup check.', { phase: 'check' }));
        }
        // A later Setup failure can leave the native unit installed. The
        // daemon's infrastructure observer reads its actual state at settlement.
        if (effectStarted && request.kind === 'apply' && request.effect.kind === 'setupOperation'
            && request.effect.plans.some(({ plan }) => plan.steps.some(step => step.kind === 'serviceUnit' && step.unit === nativeTailscaledProfile.unit))) {
            notifyInstalledInfrastructureDeclarationChanged(input.machineId);
        }
        if (result.comparison && (result.comparison.fields.length || result.comparison.targetChanged))
            logger.warnLocalFile('[machine-elevation] native CHECK/APPLY comparison', {
                operationId: input.operationId, status: result.status, ...result.comparison,
            });
        const failureContext = 'stepId' in result && result.stepId
            ? { stepId: result.stepId, phase: effectStarted ? 'apply' as const : 'check' as const } : undefined;
        if (!nativeFailure && result.failure) retainNativeFailure({ ...failureContext, ...result.failure });
        if (result.status === 'applied') {
            if (!exitedCleanly) {
                rememberNativeFailure('native_protocol_invalid', undefined, undefined,
                    'Inspect the Machine’s setup state before retrying. The elevated helper did not exit cleanly after reporting Apply.',
                    { phase: 'apply' });
                return { outcome: 'outcome_unknown', failure: nativeFailure };
            }
            input.onSetupApplied?.(result);
            const setup = request.kind === 'apply' ? request.effect.plans.every(({ plan }) => plan.basis.kind === 'setup')
                : 'basis' in request && request.basis.kind === 'setup';
            // Setup settles on the helper's verified result and retains its admission observation.
            if (reboot || setup) return { outcome: 'applied', observation };
            return await observeApplied();
        }
        const requiredFact = result.requiredFact ?? (result.reason === 'required_fact_unavailable' || result.reason === 'needs_admin_to_check'
            ? result.stepId : undefined);
        if (result.status === 'plan_changed') return refused('plan_stale');
        if (result.status === 'unavailable' && !effectStarted && result.completedStepIds.length === 0) {
            return nativeRefused(rememberNativeFailure('native_check_unavailable', result.reason, requiredFact, undefined, failureContext));
        }
        if (result.status === 'cancelled' && (result.completedStepIds.length === 0 || result.restoration)) {
            return { outcome: 'not_applied', reasonCode: 'cancelled', ...(result.restoration ? { restoration: result.restoration } : {}) };
        }
        // A confirmed failure stays actionable even when earlier steps applied.
        const missingPrerequisite = (result.status === 'unavailable' || result.status === 'unsupported') && result.failure !== undefined;
        if (result.status === 'failed' || missingPrerequisite) {
            if (result.status === 'failed') input.onSetupFailed?.(result);
            return { ...nativeRefused(rememberNativeFailure('native_effect_failed', result.reason, requiredFact, undefined, failureContext)),
                ...(result.restoration ? { restoration: result.restoration } : {}) };
        }
        if (result.status === 'outcome_unknown' || effectStarted || result.completedStepIds.length > 0) {
            rememberNativeFailure('native_effect_failed', result.reason, requiredFact, undefined, failureContext);
            return { outcome: 'outcome_unknown', failure: nativeFailure, ...(result.restoration ? { restoration: result.restoration } : {}) };
        }
        return nativeRefused(rememberNativeFailure(result.reason === 'invalid_request' ? 'native_protocol_invalid' : 'native_effect_failed',
            result.reason, requiredFact, undefined, failureContext));
    } catch (error) {
        if (error !== null && typeof error === 'object' && 'code' in error
            && error.code === 'plugin_exec_termination_incomplete') throw error;
        await stop(rememberNativeFailure('native_protocol_invalid'));
        return planSent ? { outcome: 'outcome_unknown', failure: nativeFailure } : nativeRefused(stopReason ?? 'native_protocol_invalid');
    }
    finally {
        passwordResponder?.clear();
        if (connectorSession) connectorSession.frame.token = '';
        input.signal?.removeEventListener('abort', abort);
        connectorSession?.signal.removeEventListener('abort', abort);
        stdout.close(); stderr.close();
    }
}
