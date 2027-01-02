import { PROJECT_SETUP_LEFT_OUT_NOTICE } from '@/workspaces/projectSetup/projectAgentNativeLaunch';
import { readAfterHomeReconnect } from '@/api/client/retryHomeOperation';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { performance } from 'node:perf_hooks';
import { SecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { SecretReferenceOverlayV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { isRpcError } from '@happier-dev/protocol/rpcErrors';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';

import type { ProjectAgentLaunchPreparationInput } from '@/workspaces/projectSetup/projectAgentLaunch';
import type { ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { createProjectAgentNativeLaunchOwner, type ProjectSetupAnswers } from '@/workspaces/projectSetup/projectAgentNativeLaunch';
import type { HostAgentNativeLaunchPreparation } from '@/plugins/runtime/invocation/services/exec';
import { readSavedSecretMaterializerForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readAccountLaunchProfiles, readProfileSettingsFromAccountSnapshot } from '@/settings/profiles/readProfilesFromAccountSettings';
import { resolveEffectiveLaunchProfileSecretBindings } from './resolveForegroundProfileSavedSecretEnvironment';
import { readSavedSecretRevisionsFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { readRequesterAccountActionContext, readRunRequesterAuthorization } from "@/daemon/sessionEncryption/requesterAccountActionContext";
import type { ProjectSetupOperationContext } from '@/workspaces/projectSetup/projectSetupExecution';
import { createExecutionRunProjectSetupProjection, createExecutionRunProjectSetupProjectionOwner, projectExecutionRunSetupBase } from '@/agent/runtime/bridges/executionRun/executionRunProjectSetup';
import { logger } from '@/utils/logger';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { mergeProjectLaunchLayers } from '@/workspaces/projectSetup/projectLaunchEnvironment';
import { selectProjectRequesterSecretBindings } from '@/workspaces/projectSetup/projectSetupRequesterInputs';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { isUnapprovedWorkForAnotherPersonV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { AgentLaunchGitIdentity } from '@/scm/gitIdentity';
import type { ScmGitIdentity } from '@happier-dev/protocol/scm/gitIdentity';
import { readGitTurnIdentity } from '@/scm/gitTurnIdentity';
import { createScopedSessionProjectLaunchOwner, type ScopedSessionProject } from './scopedSessionProjectLaunch';

/** The retained producer owns review; its runner controller owns lifecycle and Stop. */
function retainRunSetup(input: Readonly<{
    runId: string;
    sessionId?: string;
    signal: AbortSignal;
    runtime: ProjectFiniteActionRuntime;
    control: RetainedExecutionRunControl;
}>) {
    const attach = input.runtime.operationRuntime.attachOwner;
    if (!attach) return undefined;
    let disposed = false;
    const listeners = new Set<(id: string) => void | Promise<void>>();
    let waits = () => false;
    const publish = () => {
        input.control.onSetupQuestion?.(!disposed && waits());
        for (const listener of listeners) listener(input.runId);
    };
    const scope = { accountId: input.runtime.accountId, machineId: input.runtime.machineId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}) };
    const setup = createExecutionRunProjectSetupProjection({ runId: input.runId, scope, signal: input.signal, publish,
        readBaseSnapshot: () => null });
    waits = setup.waitsForAnswer;
    const owner = createExecutionRunProjectSetupProjectionOwner({
        getSetup: id => !disposed && id === input.runId ? setup : undefined,
        async readSnapshot(projection) {
            const run = await input.control.read();
            if (disposed || run.runId !== input.runId) return null;
            const snapshot = projection.snapshot(projectExecutionRunSetupBase(run, scope));
            return snapshot?.domainRef ? snapshot : null;
        },
        stop: () => input.control.stop(),
        listIds: () => [input.runId],
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        async waitForChange(_id, signal) {
            signal?.throwIfAborted();
            await new Promise<void>((resolve, reject) => {
                const cleanup = () => { listeners.delete(changed); signal?.removeEventListener('abort', abort); };
                const changed = () => { cleanup(); resolve(); };
                const abort = () => { cleanup(); reject(signal?.reason); };
                listeners.add(changed);
                signal?.addEventListener('abort', abort, { once: true });
            });
        },
    });
    const detach = attach(owner);
    return { context: setup.context, dispose() {
        // The Run has ended. The App is told how before this owner leaves; the rest of the launch's cleanup doesn't wait for it.
        void Promise.allSettled([...listeners].map(listener => listener(input.runId)))
            .then(() => { disposed = true; publish(); detach(); listeners.clear(); });
    } };
}

export type RetainedExecutionRunControl = Readonly<{
    read(): Promise<Parameters<typeof projectExecutionRunSetupBase>[0]>;
    stop(): Promise<{ ok: boolean }>;
    /** Told when this Run starts and stops waiting for a person's answer about the setup steps. */
    onSetupQuestion?(open: boolean): void;
}>;

/** The ordinary retained-runner composition binds Project preparation to its captured Account.
 * Construction and generic Exec/probes are passive; only a qualified cold launch demands it.
 */
export function createRunnerAgentProjectLaunchInvocation(input: Readonly<{
    cwd: string;
    signal: AbortSignal;
    sessionId?: string;
    requester?: Pick<RequesterSessionRuntimeContext, 'bootstrap' | 'isCurrent'>;
    references?: Readonly<{ profileId?: string; secretReferenceOverlay?: SecretReferenceOverlayV1 }>;
    ingress?: RpcHandlerContext;
    readAdmittedProjectPlacement?(): ProjectAgentLaunchPreparationInput['readAdmittedProjectPlacement'];
    /** Original startup/Run occurrence, retained by its existing lifecycle owner. */
    operation?: ProjectSetupOperationContext;
    /** The daemon's record of what people answered about setup in its Sessions. */
    setupAnswers?: ProjectSetupAnswers;
    /** Whether this launch brings the Session back with nobody to ask. */
    reopensUnasked?(): boolean;
    /** Exact admitted root and existing executable child port, retained only for this launch. */
    setupAutostart?: import('@/workspaces/projectSetup/projectSetupAutostart').ProjectSetupAutostartContext;
    /** Host-authored identity and control of the existing Session-owned Run. */
    executionRun?: RetainedExecutionRunControl & Readonly<{ runId: string }>;
    /** The detached Run journal reports setup that this start skipped. */
    onSetupLeftOut?(message: string): void;
    /** A Session's own Agent, whose turns can belong to different people. */
    followsSessionTurns?: boolean;
    /** Who asked for a Run. It keeps that person's Git name, or none. */
    readRunRequest?: () => ActionRequestAttributionV1 | undefined | Promise<ActionRequestAttributionV1 | undefined>;
    prepareNativeOperation?: (cwd: string, signal: AbortSignal, correlationId: string) => Promise<import('./executionRunNativeOperation').ExecutionRunNativeOperation | undefined>;
    disposeNativeOperation?: () => Promise<void>;
    /** Another person's scoped Session. No Account here may prepare a Project for it: it has the one its start brought, or none. */
    scopedSession?: Readonly<{ accountId: string; /** The person's own Git name, when the start brought one. */ gitIdentity?: ScmGitIdentity;
        onlyAgreedSetup?: true; startNames?: readonly string[]; readProject?(signal: AbortSignal): Promise<ScopedSessionProject | null> }>;
    isCurrent(): boolean | Promise<boolean>;
    resolveRuntime(ingress: RpcHandlerContext): Promise<ProjectFiniteActionRuntime | null>;
    /** Local launch IO for an already admitted Project, with no Account readers. */
    resolveScopedProjectLaunchPorts?: (signal: AbortSignal) => Promise<import('@/workspaces/projectSetup/projectFiniteAction').ScopedProjectLaunchPorts | null>;
    /** The native invocation's already-qualified installed Account Agent.
     * This is not a substitute for unknown or unrecovered private birth. */
    resolveInstalledAccountRuntime?: (signal: AbortSignal) => Promise<ProjectFiniteActionRuntime | null>;
    /** The Home connection of this launch's Account reads. No Agent has started yet, so a read that was cut off repeats. */
    readHomeConnection?: () => Parameters<typeof createProjectAgentNativeLaunchOwner>[0]['homeConnection'];
}>) {
    let owner: ReturnType<typeof createProjectAgentNativeLaunchOwner> | undefined;
    let readGitIdentity: (() => Pick<AgentLaunchGitIdentity, 'person' | 'isCustodian'>) | undefined;
    let runSetup: ReturnType<typeof retainRunSetup>;
    let disposed = false;
    // Attribute the private authorization wait without recording paths, launch
    // values, Account data or exception contents. These are nested spans.
    const observe = async <T>(phase: 'requester_currentness' | 'runtime_resolution' | 'runtime_currentness' | 'project_preparation',
        work: () => Promise<T>): Promise<T> => {
        const startedAt = performance.now();
        let status: 'completed' | 'failed' = 'failed';
        try { const result = await work(); status = 'completed'; return result; }
        finally {
            logger.debug('[PluginExec] Native launch preparation phase', { phase, status,
                ...(phase === 'project_preparation' && status === 'failed' ? owner?.readPreparationDiagnostic() : {}),
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.executionRun ? { executionRunId: input.executionRun.runId } : {}),
                durationMs: Math.round(performance.now() - startedAt) });
        }
    };
    const unavailable = (code: string, reason?: 'invocation_retired' | 'runner_authority_unavailable' | 'requester_not_current'
        | 'ingress_missing' | 'settings_context_missing' | 'settings_scope_unavailable' | 'finite_runtime_unavailable'): never => {
        if (reason) logger.debug('[PluginExec] Native launch requester refusal', { reason, ...(input.sessionId ? { sessionId: input.sessionId } : {}) });
        throw new PluginError({ code, message: 'Project native launch context is unavailable',
            ...(reason ? { details: { cause: { code: reason, stage: 'dispatch' } } } : {}) });
    };
    const assertCurrent = async () => {
        input.signal.throwIfAborted();
        if (disposed) unavailable('project_requester_credentials_unavailable', 'invocation_retired');
        if (!await input.isCurrent()) unavailable('project_requester_credentials_unavailable', 'runner_authority_unavailable');
        if (input.requester && !await observe('requester_currentness', () => input.requester!.isCurrent())) unavailable('project_requester_credentials_unavailable', 'requester_not_current');
        input.signal.throwIfAborted();
    };
    const callerIngress: RpcHandlerContext = input.ingress ?? { signal: input.signal,
        ...(input.requester ? { requesterSessionBootstrap: input.requester.bootstrap } : {}) };
    // A token's model and permission limits bind the Run itself, which its start already checked. They name no other caller,
    // so opening the Run's own Project ignores them. A signed request keeps them with its own custody.
    const { callerInputConstraints: _runLimits, ...ownIngress } = callerIngress;
    const ingress: RpcHandlerContext = callerIngress.callerInputAuthorization ? callerIngress : ownIngress;
    const authorization = readRunRequesterAuthorization(ingress);
    const binding = authorization?.binding;
    const foreign = binding && binding.accountId !== binding.custodianAccountId;
    const ownAccountReaders = readRequesterAccountActionContext(authorization)?.accountSettingsContext;
    const requesterBootstrap = input.requester?.bootstrap;
    const requesterHasAccount = requesterBootstrap && !requesterBootstrap.settingsWithheld
        && requesterBootstrap.attribution.accountId === binding?.accountId;
    const withoutProject = input.scopedSession ?? (foreign && !ownAccountReaders && !requesterHasAccount ? binding
        : requesterBootstrap?.settingsWithheld && !ingress.callerInputAuthorization ? requesterBootstrap.attribution : undefined);
    let accountId = withoutProject?.accountId;
    const resolveLaunchGitIdentity = async (own?: Pick<AgentLaunchGitIdentity, 'person' | 'isCustodian'>): Promise<AgentLaunchGitIdentity | undefined> => {
        const request = await input.readRunRequest?.();
        if (isUnapprovedWorkForAnotherPersonV1({ runtimeAccountId: accountId, actionRequestAttributionV1: request })) {
            const requester = request?.requester?.accountId;
            return { person: input.sessionId && requester ? readGitTurnIdentity({ sessionId: input.sessionId, accountId: requester }) : null,
                isCustodian: false, anotherPerson: true };
        }
        return own && { ...own, ...(input.sessionId && input.followsSessionTurns ? { turnsOfSessionId: input.sessionId } : {}) };
    };
    const prepare: HostAgentNativeLaunchPreparation = async (signal, cwd, environment, prepareMemberProjectAccess) => {
        await assertCurrent();
        if (input.scopedSession?.readProject) {
            const { gitIdentity, onlyAgreedSetup, startNames = [], readProject } = input.scopedSession;
            if (!owner) {
                const scoped = await observe('runtime_resolution', () => readAfterHomeReconnect(input.readHomeConnection?.(), signal, () => readProject(signal)));
                if (scoped) owner = createScopedSessionProjectLaunchOwner({ ...scoped,
                    cwd: input.cwd, signal: input.signal, startNames, environment, assertCurrent,
                    ...(onlyAgreedSetup ? { onlyAgreedSetup } : {}),
                    ...(input.followsSessionTurns ? { allowMissingProjectInputsForAgent: true } : {}),
                    ...(input.operation ? { operation: input.operation } : {}),
                    ...(input.setupAnswers ? { setupAnswers: input.setupAnswers } : {}),
                    // A Run can't put its question to another person. It starts without the steps that wait for one.
                    ...(input.executionRun ? { nobodyToAsk: () => true } : input.reopensUnasked ? { nobodyToAsk: input.reopensUnasked } : {}),
                    ...(input.sessionId ? { sessionId: input.sessionId } : {}) });
            }
            if (owner) {
                const prepared = await observe('project_preparation', () => owner!.prepare(signal, cwd, environment, prepareMemberProjectAccess));
                return { ...prepared, gitIdentity: await resolveLaunchGitIdentity({ person: gitIdentity ?? null, isCustodian: false }) };
            }
        }
        // A guest's Git identity: the repository's own or the one their start brought, never the Machine owner's.
        if (withoutProject) return { gitIdentity: await resolveLaunchGitIdentity({ person: input.scopedSession?.gitIdentity ?? null, isCustodian: false }) };
        const installedAccount = !ingress.requesterSessionBootstrap && !authorization && !ingress.machineAdmission;
        const readAdmittedProjectPlacement = installedAccount ? input.readAdmittedProjectPlacement?.() : undefined;
        if (!owner) {
            const runtime = await observe('runtime_resolution', () => installedAccount
                ? input.resolveInstalledAccountRuntime?.(signal) ?? Promise.resolve(null) : input.resolveRuntime(ingress)).catch((error: unknown) => {
                // The runtime builder's custody refusal (a grantee without requester custody) keeps its own code.
                if (!isRpcError(error)) throw error;
                return unavailable(error.rpcErrorCode, 'finite_runtime_unavailable');
            });
            await assertCurrent();
            if (!runtime) return installedAccount
                ? unavailable('project_requester_credentials_unavailable', 'ingress_missing')
                : unavailable('project_finite_execution_unavailable', 'finite_runtime_unavailable');
            accountId = runtime.accountId;
            const session = ingress.requesterSessionBootstrap;
            const requesterAccount = runtime.accountAuthorization
                ? readRequesterAccountActionContext(runtime.accountAuthorization) : undefined;
            const admission = ingress.machineAdmission;
            const identity = runtime.requesterIdentity;
            const isCustodian = session || installedAccount
                ? identity?.kind === 'isolated' && !identity.separationRequired
                : admission !== undefined && isCustodianMachineAdmission(admission);
            const installedCredentials = installedAccount && isCustodian ? runtime.credentials : undefined;
            const installedScope = installedCredentials
                ? runWithServerHttpBaseUrl(runtime.serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(installedCredentials))
                : undefined;
            readGitIdentity = () => {
                const installed = installedScope ? getActiveAccountSettingsSnapshot() : undefined;
                const snapshot = session?.savedSecretOperationContext.readSnapshot()
                    ?? (requesterAccount?.accountSettingsContext ? requesterAccount.savedSecretOperationContext.readSnapshot() : undefined)
                    ?? (installed?.scopeKey === installedScope ? installed : undefined);
                return { person: snapshot?.settings.scmGitIdentity ?? null, isCustodian };
            };
            let installedSecretOperation: Promise<SavedSecretOperationContextV1> | undefined;
            if (!input.operation && input.executionRun) runSetup = retainRunSetup({ runId: input.executionRun.runId,
                control: input.executionRun, signal: input.signal, runtime, ...(input.sessionId ? { sessionId: input.sessionId } : {}) });
            const operation = input.operation ?? runSetup?.context;
            const homeConnection = input.readHomeConnection?.();
            owner = createProjectAgentNativeLaunchOwner({ runtime: { ...runtime, isCurrent: async () => {
                await assertCurrent();
                const current = !runtime.isCurrent || await observe('runtime_currentness', () => runtime.isCurrent!());
                await assertCurrent();
                return current;
            } }, ingress, cwd: input.cwd,
                homeConnection,
                ...(input.followsSessionTurns ? { allowMissingProjectInputsForAgent: true } : {}),
                ...(input.setupAutostart ? { setupAutostart: input.setupAutostart } : {}),
                ...(operation ? { operation } : {}),
                ...(input.setupAnswers ? { setupAnswers: input.setupAnswers } : {}),
                ...(input.reopensUnasked ? { nobodyToAsk: input.reopensUnasked } : {}),
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                async resolveSecretInputs(projectBindings, requirements) {
                    await assertCurrent();
                    const selected = input.references ?? {};
                    let operationContext = input.requester?.bootstrap.savedSecretOperationContext
                        ?? (runtime.accountAuthorization ? readRequesterAccountActionContext(runtime.accountAuthorization)?.savedSecretOperationContext : undefined);
                    const installedCredentials = runtime.credentials;
                    if (!operationContext && installedAccount && installedCredentials) {
                        // Association is already established by the canonical
                        // preparer before it demands secrets. Capture only this
                        // qualified runtime's Account; never publish or borrow an
                        // ambient settings source, or manufacture Session birth.
                        installedSecretOperation ??= runWithServerHttpBaseUrl(runtime.serverHttpBaseUrl, async () => {
                            const credentials = installedCredentials;
                            const snapshot = await bootstrapAccountSettingsContext({ credentials, signal, homeConnection,
                                mode: 'blocking', publication: 'invocation', honorAccountSettingsModeEnv: false });
                            await assertCurrent();
                            if (runtime.isCurrent && !await runtime.isCurrent()) return unavailable('project_requester_credentials_unavailable', 'requester_not_current');
                            return createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
                                secretSources: runtime.plugins?.secretSources,
                                serverHttpBaseUrl: runtime.serverHttpBaseUrl, isCurrent: async () => {
                                    await assertCurrent();
                                    return !runtime.isCurrent || await runtime.isCurrent();
                                } });
                        }).catch((error: unknown) => {
                            // Asked again after the Home was away: a failed read is not an answer to keep.
                            installedSecretOperation = undefined;
                            throw error;
                        });
                        operationContext = await installedSecretOperation;
                    }
                    if (!operationContext) return unavailable('project_requester_credentials_unavailable', 'settings_context_missing');
                    const credentials = operationContext.credentials;
                    const snapshot = operationContext.readSnapshot();
                    if (!credentials || !snapshot || snapshot.scopeKey !== runWithServerHttpBaseUrl(runtime.serverHttpBaseUrl,
                        () => resolveAccountSettingsScopeKey(credentials))) {
                        return unavailable('project_requester_credentials_unavailable', 'settings_scope_unavailable');
                    }
                    let inheritedBindings = selected.secretReferenceOverlay?.bindings;
                    if (selected.profileId) {
                        const profiles = await readAccountLaunchProfiles(readProfileSettingsFromAccountSnapshot(snapshot), credentials,
                            signal, snapshot.profileCatalog?.status === 'unavailable' ? undefined : snapshot.profileCatalog, operationContext);
                        await assertCurrent();
                        const profile = profiles.visibleProfiles.find(profile => profile.id === selected.profileId && profile.enabled !== false);
                        // A ready catalog can omit the retained Session's Preset. It then contributes no Project defaults.
                        if (profile) {
                            inheritedBindings = resolveEffectiveLaunchProfileSecretBindings({ profile,
                                accountSettings: readProfileSettingsFromAccountSnapshot(operationContext.readSnapshot() ?? snapshot) ?? {},
                                ...(selected.secretReferenceOverlay ? { secretReferenceOverlay: selected.secretReferenceOverlay } : {}) });
                        }
                    }
                    const bindings = selectProjectRequesterSecretBindings({ v: 1,
                        bindings: mergeProjectLaunchLayers(projectBindings?.bindings, inheritedBindings),
                    }, requirements)?.bindings ?? {};
                    const { snapshot: current, materializer } = await readSavedSecretMaterializerForOperation({ expectedScopeKey: snapshot.scopeKey,
                        secretSources: runtime.plugins?.secretSources,
                        references: Object.values(bindings), signal, operationContext });
                    await assertCurrent();
                    // Only Profile defaults may acquire their current shared revision.
                    // An explicitly selected revision is retained for stale-ref refusal.
                    const unversioned = Object.entries(bindings).filter(([name, binding]) => binding.revision === undefined
                        && !Object.hasOwn(selected.secretReferenceOverlay?.bindings ?? {}, name)
                        && parseSavedSecretRefV1(binding.ref).kind === 'shared_resource');
                    const revisions = readSavedSecretRevisionsFromSnapshotV1(current, unversioned.map(([, binding]) => binding.ref),
                        { operationContext });
                    if (unversioned.length && revisions.status !== 'ready') return unavailable('project_environment_binding_unavailable');
                    const exact = Object.fromEntries(Object.entries(bindings).map(([name, binding]) => {
                        const revision = revisions.status === 'ready' && unversioned.some(([defaultName]) => defaultName === name)
                            ? revisions.resourcesByRef.get(binding.ref)?.revision : undefined;
                        return [name, revision === undefined ? binding : { ...binding, revision }];
                    }));
                    return { secretEnvironment: { accountSettings: current.rawSettings ?? current.settings,
                        savedSecretMaterializer: materializer,
                        settingsSecretsReadKeys: current.settingsSecretsReadKeys,
                        ...(current.savedSecretResources ? { savedSecretResources: current.savedSecretResources } : {}) },
                        ...(Object.keys(exact).length ? { environmentBindings: SecretReferenceOverlayV1Schema.parse({ v: 1, bindings: exact }) } : {}) };
                },
            });
        }
        const prepared = await observe('project_preparation', () =>
            owner!.prepare(signal, cwd, environment, prepareMemberProjectAccess, readAdmittedProjectPlacement));
        return { ...prepared, gitIdentity: await resolveLaunchGitIdentity(readGitIdentity?.()) };
    };
    // One original occurrence owns one setup reservation and review producer.
    // Multiple qualified children keep their own tuples, but cannot overwrite
    // that occurrence's pending setup or race the lazy owner construction.
    let preparation = Promise.resolve();
    let onSetupLeftOut = input.onSetupLeftOut;
    const prepareAgentNativeLaunch: HostAgentNativeLaunchPreparation = (...args) => {
        const next = preparation.then(async () => {
            const result = await prepare(...args);
            if (result?.setupLeftOut) {
                onSetupLeftOut?.(PROJECT_SETUP_LEFT_OUT_NOTICE);
                onSetupLeftOut = undefined;
            }
            return result;
        });
        preparation = next.then(() => undefined, () => undefined);
        return next;
    };
    return Object.freeze({ prepareAgentNativeLaunch,
        async disposeProjectAgentLaunch() {
            disposed = true;
            try { await owner?.dispose(); } finally { runSetup?.dispose(); }
        },
    });
}
