import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { HostAgentNativeLaunchPreparation } from '@/plugins/runtime/invocation/services/exec';
import { validatePath } from '@/rpc/handlers/pathSecurity';
import { filesystemPathComparisonKey } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import type { AgentLaunchGitIdentity } from '@/scm/gitIdentity';
import type { MachineWorkspaceRefV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { hasSessionStartHomeWaits } from '@/api/client/silentHomeWait';
import type { ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import { configuration } from '@/configuration';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { projectBirthContextUnavailableMessage, resolveSessionBirthProjectPlacement, type SessionBirthProjectPlacement } from '@/workspaces/resolveSessionProjectKey';
import { prepareProjectSetup, readProjectSetupNamespaceRefusal, type ProjectSetupPreparationInput, type ProjectSetupPreparationOutcome, type ProjectSetupReviewPresentation } from './projectSetupPreparation';
import { resolveProjectSetupAcceptedWorkspace, type ProjectSetupAcceptedAssociation } from './projectSetupAcceptedWorkspace';
import { projectNativeSystemIo } from './projectNativeSystemIo';
import { readProjectEffectiveDefinition } from './projectEffectiveDefinition';
import { resolveProjectRequesterSecretBindings, selectProjectRequesterSecretBindings } from './projectSetupRequesterInputs';
import type { ProjectSecretReferenceEnvironmentInput } from '@/settings/secrets/secretReferenceOverlay';
import { SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { ProfileCatalogUnavailableError } from '@/settings/profiles/readProfilesFromAccountSettings';
import { performance } from 'node:perf_hooks';
import { logger } from '@/utils/logger';

export type ProjectAgentLaunchPreparationInput = Readonly<{
    /** Content-free observation for the containing native-launch diagnostic. */
    onPhase?(phase: 'association' | 'secret_inputs' | 'manifest' | 'setup_preparation'): void;
    cwd: string;
    machineId: string;
    serverId: string;
    serverHttpBaseUrl: string;
    account: ProjectAccountRowsInput;
    requesterIdentity?: ProjectSetupPreparationInput['requesterIdentity'];
    workspaceId?: string;
    readAdmittedProjectPlacement?(): SessionBirthProjectPlacement | undefined;
    nativeIo?: ProjectSetupPreparationInput['nativeIo'];
    plugins?: ProjectSetupPreparationInput['plugins'];
    secretEnvironment?: ProjectSetupPreparationInput['secretEnvironment'];
    /** Available exact Profile/launch refs; only declared Project secret names are consumed. */
    environmentBindings?: ProjectSetupPreparationInput['environmentBindings'];
    /** Bound Account/Profile owner, demanded only after an accepted Project is found. */
    resolveSecretInputs?: (projectBindings: ProjectSetupPreparationInput['environmentBindings'],
        requirements: ProjectSecretReferenceEnvironmentInput['requirements']) => Promise<Readonly<Pick<ProjectAgentLaunchPreparationInput, 'secretEnvironment' | 'environmentBindings'>>>;
    configEnvironment?: ProjectSetupPreparationInput['configEnvironment'];
    withProjectWorkspaceSource?: <T>(workspace: WorkspaceRefV1, read: () => Promise<T>) => Promise<T>;
    /** One native invocation shares its private selected file family across review and launch. */
    readDotenvPreparation?: (workspace: WorkspaceRefV1) => NonNullable<ProjectSetupPreparationInput['dotenvPreparation']>;
    originalEnvironment?: ProjectSetupPreparationInput['originalEnvironment'];
    /** Active native preparation supplies B's placed-worktree defaults before value validation. */
    readRuntimeEnvironment?: (workspace: MachineWorkspaceRefV1,
        manifest: import('@happier-dev/protocol/workspaces/projectSetup/projectManifestV1').ProjectManifestV1 | null) => Promise<Readonly<Record<string, string>>>;
    approvalContext?: ProjectSetupPreparationInput['approvalContext'];
    successHomeDir?: string;
    withoutSetup?: ProjectSetupPreparationInput['withoutSetup'];
    allowMissingProjectInputsForAgent?: true;
    platform?: ProjectSetupPreparationInput['platform'];
    signal?: AbortSignal;
    homeConnection?: HomeReadConnection;
}>;

export type ProjectAgentLaunchPreparation = Readonly<{ kind: 'notAssociated' }>
    | Readonly<{ kind: 'refused'; code: string; retryable?: true; failureCause?: ActionFailureCauseV1 }>
    | Readonly<{ kind: 'prepared'; preparation: ProjectSetupPreparationInput;
        outcome: Exclude<ProjectSetupPreparationOutcome, { kind: 'refused' }> }>;

type ProjectAgentLaunchPreflightInput = Pick<ProjectAgentLaunchPreparationInput,
    'cwd' | 'machineId' | 'serverId' | 'serverHttpBaseUrl' | 'account' | 'workspaceId' | 'signal'>;

function resolveProjectAgentLaunchPreflightAssociation(
    input: ProjectAgentLaunchPreflightInput,
    receiveWorkspaceRows?: (workspaceRefs: readonly WorkspaceRefV1[], homeServerId: string) => void,
) {
    return resolveProjectSetupAcceptedWorkspace({ ...input.account,
        serverId: input.serverId, serverHttpBaseUrl: input.serverHttpBaseUrl,
        address: { serverId: input.serverId, machineId: input.machineId, rootPath: input.cwd,
            ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}) },
        allowUnassociated: true, useInstalledWorkspaceFacts: true, receiveWorkspaceRows, ...(input.signal ? { signal: input.signal } : {}) });
}

function readProjectAgentLaunchPreflightRefusalCode(error: unknown, signal?: AbortSignal): string {
    return signal?.aborted ? 'cancelled'
        : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'project_workspace_unavailable';
}

export const sessionBirthProjectPlacementRefusal = { kind: 'refused', code: 'project_association_unavailable',
    message: "We couldn't check which Project this folder belongs to." } as const;

/** Namespace preflight intentionally needs no materialized child-process launch values. */
export async function preflightProjectAgentLaunch(input: ProjectAgentLaunchPreflightInput
    & Readonly<{ requireBirthPlacement?: true }>): Promise<
    Readonly<{ kind: 'notAssociated'; projectPlacement?: SessionBirthProjectPlacement }>
    | Readonly<{ kind: 'ready'; association: ProjectSetupAcceptedAssociation; projectPlacement?: SessionBirthProjectPlacement }>
    | Readonly<{ kind: 'refused'; code: string; message?: string }>> {
    const observation: { rows?: Readonly<{ workspaceRefs: readonly WorkspaceRefV1[]; homeId: string }> } = {};
    let projectKey: string | null | undefined;
    try {
        const association = await resolveProjectAgentLaunchPreflightAssociation(input, input.requireBirthPlacement
            ? (workspaceRefs, homeId) => { observation.rows = { workspaceRefs, homeId }; }
            : undefined);
        const projectPlacement = observation.rows ? await resolveSessionBirthProjectPlacement({
            ...observation.rows, directory: input.cwd, machineId: input.machineId, serverId: input.serverId, signal: input.signal,
        }) : undefined;
        if (input.requireBirthPlacement && !projectPlacement) return sessionBirthProjectPlacementRefusal;
        projectKey = projectPlacement?.projectKey ?? association?.project.projectId;
        const placement = projectPlacement ? { projectPlacement } : {};
        if (!association) return { kind: 'notAssociated', ...placement };
        const definition = await readProjectEffectiveDefinition({ root: association.workspace.rootPath,
            account: input.account, project: association.project, serverHttpBaseUrl: input.serverHttpBaseUrl, signal: input.signal });
        return await readProjectSetupNamespaceRefusal({ workspace: association.workspace,
            requester: { ...input.account, serverHttpBaseUrl: input.serverHttpBaseUrl }, signal: input.signal },
        definition.effectiveDefinition.effectiveManifest) ?? { kind: 'ready', association, ...placement };
    } catch (error) {
        const code = readProjectAgentLaunchPreflightRefusalCode(error, input.signal);
        if (input.requireBirthPlacement && code !== 'cancelled') {
            const { kind } = classifyServerEndpointError(error);
            if (kind === 'network' || kind === 'timeout') return projectKey
                ? { kind: 'refused', code: 'project_association_unavailable', message: projectBirthContextUnavailableMessage(projectKey) }
                : sessionBirthProjectPlacementRefusal;
            if (code === 'project_workspace_ambiguous') return sessionBirthProjectPlacementRefusal;
        }
        return { kind: 'refused', code };
    }
}

/** Passive cold admission: exact accepted Account association, then the one setup policy.
 * No filesystem containment, native evaluation or setup execution establishes a Project.
 */
export async function prepareProjectAgentLaunch(input: ProjectAgentLaunchPreparationInput,
    presentation?: Pick<ProjectSetupReviewPresentation, 'provenance'>): Promise<ProjectAgentLaunchPreparation> {
    try {
        input.signal?.throwIfAborted();
        input.onPhase?.('association');
        const associationStartedAt = performance.now();
        const association = await readAfterHomeReconnect(input.homeConnection, input.signal, () => resolveProjectSetupAcceptedWorkspace({
            ...input.account, serverId: input.serverId, serverHttpBaseUrl: input.serverHttpBaseUrl,
            address: { serverId: input.serverId, machineId: input.machineId, rootPath: input.cwd,
                ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}) },
            allowUnassociated: true, readAdmittedProjectPlacement: input.readAdmittedProjectPlacement,
            ...(input.signal ? { signal: input.signal } : {}),
        }));
        logger.debug('[ProjectSetup] launch phase', { phase: 'association', durationMs: Math.round(performance.now() - associationStartedAt) });
        if (!association) return { kind: 'notAssociated' };
        const prepare = async (): Promise<ProjectAgentLaunchPreparation> => {
            // A start typed in a terminal never waits here: its person sees the refusal and types it again.
            const homeConnection = hasSessionStartHomeWaits() ? undefined : input.homeConnection;
            input.onPhase?.('manifest');
            const definition = await readProjectEffectiveDefinition({ root: association.workspace.rootPath,
                account: input.account, project: association.project, serverHttpBaseUrl: input.serverHttpBaseUrl, signal: input.signal, homeConnection });
            const requirements = definition.effectiveDefinition.effectiveManifest?.environmentVariables ?? [];
            input.onPhase?.('secret_inputs');
            const secretsStartedAt = performance.now();
            const environmentBindings = await readAfterHomeReconnect(homeConnection, input.signal, () => resolveProjectRequesterSecretBindings(input.account, {
                project: association.project, requirements,
                environmentBindings: selectProjectRequesterSecretBindings(input.environmentBindings, requirements),
            }, input.signal));
            const secretInputs = input.resolveSecretInputs
                ? await readAfterHomeReconnect(homeConnection, input.signal, () => input.resolveSecretInputs!(environmentBindings, requirements)) : { ...input, environmentBindings };
            logger.debug('[ProjectSetup] launch phase', { phase: 'secret_inputs', durationMs: Math.round(performance.now() - secretsStartedAt) });
            const preparation: ProjectSetupPreparationInput = {
                acceptedSetup: definition.acceptedSetup,
                originalEnvironment: input.originalEnvironment ?? process.env,
                ...(input.readRuntimeEnvironment ? { runtimeEnvironment: await input.readRuntimeEnvironment(association.workspace,
                    definition.effectiveDefinition.effectiveManifest) } : {}),
                ...(input.readDotenvPreparation ? { dotenvPreparation: input.readDotenvPreparation(association.workspace) } : {}),
                workspace: association.workspace, projectAssociation: association,
                requesterIdentity: input.requesterIdentity,
                requester: { ...input.account, serverHttpBaseUrl: input.serverHttpBaseUrl },
                ...(homeConnection ? { homeConnection } : {}),
                purpose: 'setup', nativeIo: input.nativeIo ?? projectNativeSystemIo,
                platform: input.platform ?? { os: process.platform === 'win32' ? 'windows' : process.platform, arch: process.arch },
                successHomeDir: input.successHomeDir ?? configuration.happyHomeDir,
                ...(input.plugins ? { plugins: input.plugins } : {}),
                ...(secretInputs.secretEnvironment ? { secretEnvironment: secretInputs.secretEnvironment } : {}),
                ...(secretInputs.environmentBindings ? { environmentBindings: secretInputs.environmentBindings } : {}),
                ...(input.configEnvironment ? { configEnvironment: input.configEnvironment } : {}),
                ...(input.approvalContext ? { approvalContext: input.approvalContext } : {}),
                ...(input.withoutSetup ? { withoutSetup: true } : {}),
                ...(input.allowMissingProjectInputsForAgent ? { allowMissingProjectInputsForAgent: true } : {}),
                ...(input.signal ? { signal: input.signal } : {}),
            };
            input.onPhase?.('setup_preparation');
            const outcome = await prepareProjectSetup({ ...preparation, repositorySnapshot: definition.snapshot }, presentation);
            input.signal?.throwIfAborted();
            return outcome.kind === 'refused' ? outcome : { kind: 'prepared', preparation, outcome };
        };
        return await (input.withProjectWorkspaceSource?.(association.workspace, prepare) ?? prepare());
    } catch (error) {
        if (input.signal?.aborted) return { kind: 'refused', code: 'cancelled' };
        const failureCause = projectActionFailureCauseV1(error);
        if (error instanceof ProfileCatalogUnavailableError) return { kind: 'refused', code: error.code, retryable: true, failureCause };
        return { kind: 'refused', code: error instanceof SavedSecretOperationAdmissionError ? 'project_environment_binding_unavailable'
            : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'project_workspace_unavailable', failureCause };
    }
}

/** The foreground invocation already admitted this Account and an unassociated start directory. */
export function createUnassociatedProjectAgentNativeLaunch(
    input: ProjectAgentLaunchPreflightInput,
    gitIdentity: AgentLaunchGitIdentity,
): HostAgentNativeLaunchPreparation {
    const admittedRoot = filesystemPathComparisonKey(input.cwd);
    return async (launchSignal, cwd) => {
        const signal = input.signal ? AbortSignal.any([input.signal, launchSignal]) : launchSignal;
        signal.throwIfAborted();
        if (cwd && cwd !== input.cwd) {
            const validation = validatePath(cwd, input.cwd);
            if (!validation.valid) {
                throw new PluginError({ code: 'outside_root', message: 'Project native launch preparation failed' });
            }
            if (filesystemPathComparisonKey(validation.resolvedPath) !== admittedRoot) {
                const association = await resolveProjectAgentLaunchPreflightAssociation({ ...input, cwd: validation.resolvedPath, signal })
                    .catch((error: unknown) => {
                        signal.throwIfAborted();
                        throw new PluginError({ code: readProjectAgentLaunchPreflightRefusalCode(error),
                            message: 'Project native launch preparation failed' }, { cause: error });
                    });
                signal.throwIfAborted();
                if (association) {
                    throw new PluginError({ code: 'project_finite_execution_unavailable',
                        message: 'This folder belongs to a Project of its own. Start the Session from inside it to use that Project\'s setup.' });
                }
            }
        }
        return { gitIdentity };
    };
}
