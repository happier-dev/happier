import type { TriageSelectedWorkspaceScopeV1 } from '@happier-dev/triage-protocol/v1';
import { PluginError, type PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { TRIAGE_SAVE_ACTION_DEFAULTS_WORKSPACE_MODE_REASON_V1 } from '@happier-dev/triage-protocol/v1';
import type { QualifiedProjectKeyV1 } from '@happier-dev/plugin-sdk/actions';
import {
    PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1,
    SETTINGS_GET_ACTION_ID_V1,
    ProtocolProjectSessionDefaultsGetOutputV1Schema,
    ProtocolSessionDefaultWorktreeValueV1Schema,
    ProtocolSettingsGetOutputV1Schema,
    readAccountLocalCheckoutChoiceV1,
    readProjectLocalCheckoutChoiceV1,
    readSessionStartCheckoutChoiceV1,
    resolveLaunchProfilePlacementDirectoryIntentV1,
    type LaunchProfilePlacementPreferenceV1,
    type LaunchProfileCheckoutPreferenceV1,
    type SessionDirectoryIntentV1,
} from '@happier-dev/plugin-sdk/protocol';
import {
    resolveTriageLaunchPlacementV1,
    resolveTriageLaunchCandidatesV1,
    type TriageForgeIdentityV1,
    type TriageLaunchPlacementV1,
    type TriageProjectCandidateV1,
} from './launchPlacement.js';
import type { TriageWorkspaceModeV1 } from './entrySessionWorkspace.js';
import type { TriageProjectRegistryHostV1 } from './projectCandidates.js';

/**
 * The profile's own placement preference, in the canonical vocabulary
 * `LaunchProfileV2` publishes (`packages/protocol/src/profiles/v2/schema.ts`).
 * It is a PREFERENCE, never a stored resolution.
 */
export type TriageProfilePlacementPreferenceV1 = LaunchProfilePlacementPreferenceV1;
export type TriageProfileCheckoutPreferenceV1 = LaunchProfileCheckoutPreferenceV1;

/**
 * What the pressed action's Launch Profile contributes to the placement
 * decision. Every member is optional because a profile need not state one, and
 * an absent preference is "no preference", never "prefer nothing".
 */
export type TriageActionProfilePreferencesV1 = Readonly<{
    placement?: TriageProfilePlacementPreferenceV1;
    checkout?: TriageProfileCheckoutPreferenceV1;
}>;

/**
 * How the checkout question is answered for one press.
 *
 * `preparedReviewWorkspace` and `none` are REQUIREMENTS the action's mode
 * states, not preferences: the profile is not consulted for them, because there
 * is exactly one way to satisfy each. For `repository`, report the choice the
 * Session start resolver found. An unresolved checkout is left to New Session.
 */
export type TriageActionCheckoutResolutionV1 =
    /** `reference_only`: nothing is materialized, so there is no checkout to choose. */
    | 'none'
    /** `pull_request`: the source-prepared review workspace, and only that. */
    | 'preparedReviewWorkspace'
    | 'reuseWorkspace'
    | 'createWorktree'
    /** `repository` with a profile that asks: the reader picks at the surface. */
    | 'ask'
    | undefined;

const repositoryCheckoutByPreference = {
    create_worktree: 'createWorktree',
    reuse_workspace: 'reuseWorkspace',
    ask: 'ask',
} as const satisfies Record<TriageProfileCheckoutPreferenceV1, TriageActionCheckoutResolutionV1>;

export function resolveTriageActionCheckoutV1(
    workspaceMode: TriageWorkspaceModeV1,
    profile?: TriageActionProfilePreferencesV1,
): TriageActionCheckoutResolutionV1 {
    // The action's requirement is read FIRST and terminates the decision. A
    // profile that says `reuse_workspace` is stating a preference among ways to
    // obtain a checkout; a pull-request repair has exactly one, and a
    // reference-only action has none at all.
    if (workspaceMode === 'reference_only') return 'none';
    if (workspaceMode === 'pull_request') return 'preparedReviewWorkspace';
    const checkout = readSessionStartCheckoutChoiceV1({ preset: profile?.checkout });
    return checkout && repositoryCheckoutByPreference[checkout.value];
}

type CheckoutReadV1 = TriageProfileCheckoutPreferenceV1 | undefined | null;
const SESSION_DEFAULT_WORKTREE_ANCHOR = 'session.defaultWorktree';

async function readProjectCheckout(
    host: TriageProjectRegistryHostV1, projectRef: QualifiedProjectKeyV1, options?: PluginCancellationOptions,
): Promise<CheckoutReadV1> {
    try {
        const response = ProtocolProjectSessionDefaultsGetOutputV1Schema.safeParse(
            await host.executeAction(PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1, { projectRef }, options),
        );
        if (!response.success || response.data.context.readFailures?.['personal-project']) return null;
        return readProjectLocalCheckoutChoiceV1(response.data.personalDefaultsRow?.defaults?.preferredLocalCheckout);
    } catch {
        return null;
    }
}

async function readAccountCheckout(host: TriageProjectRegistryHostV1, options?: PluginCancellationOptions): Promise<CheckoutReadV1> {
    try {
        const response = ProtocolSettingsGetOutputV1Schema.safeParse(
            await host.executeAction(SETTINGS_GET_ACTION_ID_V1, { anchor: SESSION_DEFAULT_WORKTREE_ANCHOR }, options),
        );
        if (!response.success || response.data.anchor !== SESSION_DEFAULT_WORKTREE_ANCHOR || 'effective' in response.data) return null;
        if ('unset' in response.data) return undefined;
        const value = ProtocolSessionDefaultWorktreeValueV1Schema.safeParse(response.data.value);
        return value.success ? readAccountLocalCheckoutChoiceV1(value.data) : null;
    } catch {
        return null;
    }
}

/** Share only the reads belonging to this press, including refusal or absence. */
export function createTriageActionCheckoutReadsV1(host: TriageProjectRegistryHostV1, options?: PluginCancellationOptions) {
    const projects = new Map<string, Promise<CheckoutReadV1>>();
    let account: Promise<CheckoutReadV1> | undefined;
    return (projectRef?: QualifiedProjectKeyV1) => {
        account ??= readAccountCheckout(host, options);
        if (!projectRef) return Promise.all([undefined, account] as const);
        const key = JSON.stringify([projectRef.serverId, projectRef.projectKey]);
        let project = projects.get(key);
        if (!project) {
            project = readProjectCheckout(host, projectRef, options);
            projects.set(key, project);
        }
        return Promise.all([project, account] as const);
    };
}

export async function readTriageActionCheckoutV1(
    host: TriageProjectRegistryHostV1,
    workspaceMode: TriageWorkspaceModeV1,
    profile: TriageActionProfilePreferencesV1 | undefined,
    placement: TriageActionExecutionPlacementV1 | null,
    options?: PluginCancellationOptions,
    readSaved?: ReturnType<typeof createTriageActionCheckoutReadsV1>,
): Promise<TriageActionCheckoutResolutionV1> {
    const preset = resolveTriageActionCheckoutV1(workspaceMode, profile);
    const projectRef = placement?.project;
    if (preset !== undefined || projectRef === undefined || options?.signal?.aborted) return preset;
    const [project, account] = await (readSaved ?? createTriageActionCheckoutReadsV1(host, options))(projectRef);
    if (project === null || account === null || options?.signal?.aborted) return undefined;
    const choice = readSessionStartCheckoutChoiceV1({ project, account });
    return choice ? repositoryCheckoutByPreference[choice.value] : 'reuseWorkspace';
}

export type TriageActionPlacementV1 =
    /** One place stated by the person or a Launch Profile. */
    | Readonly<{
        kind: 'pinned';
        target: Readonly<{ serverId: string; machineId: string }>;
        directory?: string;
        directoryIntent?: SessionDirectoryIntentV1;
        candidates: Extract<TriageLaunchPlacementV1, { kind: 'prefill' }>['candidates'];
    }>
    /** The join resolved exactly one reachable checkout. */
    | Readonly<{
        kind: 'launch';
        candidate: Extract<TriageLaunchPlacementV1, { kind: 'launch' }>['candidate'];
        directoryIntent?: Extract<SessionDirectoryIntentV1, { kind: 'managed' }>;
    }>
    | Readonly<{
        kind: 'prefill';
        /**
         * `profileAsk` is deliberately its own reason: nothing failed, the
         * profile's author asked to be asked, and telling a reader "no checkout
         * matched" when their own profile requested the screen would be false.
         */
        reason: 'profileAsk' | Extract<TriageLaunchPlacementV1, { kind: 'prefill' }>['reason'];
        candidates: Extract<TriageLaunchPlacementV1, { kind: 'prefill' }>['candidates'];
    }>;

/** A required source checkout cannot be replaced by a private no-folder directory. */
export function readTriageActionDirectoryRefusalV1(
    workspaceMode: TriageWorkspaceModeV1,
    directoryIntent: SessionDirectoryIntentV1 | undefined,
): typeof TRIAGE_SAVE_ACTION_DEFAULTS_WORKSPACE_MODE_REASON_V1 | undefined {
    return directoryIntent?.kind === 'managed' && workspaceMode !== 'reference_only'
        ? TRIAGE_SAVE_ACTION_DEFAULTS_WORKSPACE_MODE_REASON_V1 : undefined;
}

export type TriageCheckingMachineV1 = Readonly<{
    target: Extract<TriageActionPlacementV1, { kind: 'pinned' }>['target'];
    directory?: string;
}>;

export function resolveTriageActionPlacementV1(input: Readonly<{
    /** The pressed action's declared mode. Read first, and never overridden. */
    workspaceMode: TriageWorkspaceModeV1;
    profile?: TriageActionProfilePreferencesV1;
    /** The entry's own repository, when its source declared one. */
    forge?: TriageForgeIdentityV1;
    /** Machine explicitly chosen in the current request. */
    selectedMachine?: Extract<TriageActionPlacementV1, { kind: 'pinned' }>['target'];
    /** The subject's Machine and any exact folder it supplied. */
    checkingMachine?: TriageCheckingMachineV1;
    /** The reachable Project saved when the Workflow created this Task. */
    defaultProject?: TriageProjectCandidateV1;
    /** Exact accepted Source workspace; its Project owns reachability. */
    workspace?: TriageSelectedWorkspaceScopeV1;
    projects: readonly TriageProjectCandidateV1[];
    /**
     * Whether `projects` is the whole registry, as its reader reported
     * (`sessions/projectCandidates.ts`). It is forwarded rather than
     * re-derived: the join owns what a partial registry may and may not
     * conclude, and a second opinion here would be a second exactness rule.
     */
    registryComplete?: boolean;
}>): TriageActionPlacementV1 {
    const preference = input.profile?.placement;
    if (input.defaultProject !== undefined && input.selectedMachine === undefined && input.workspace === undefined) {
        return { kind: 'launch', candidate: input.defaultProject };
    }
    const checkingMachine = preference === undefined ? input.checkingMachine : undefined;
    const machine = input.selectedMachine ?? checkingMachine?.target;
    if (machine && !input.workspace) {
        const directory = input.selectedMachine === undefined ? checkingMachine?.directory : undefined;
        return { kind: 'pinned', target: machine, candidates: [],
            ...(input.workspaceMode === 'reference_only' ? { directoryIntent: { kind: 'managed' } }
                : directory === undefined ? {} : { directory }) };
    }
    const directoryIntent = resolveLaunchProfilePlacementDirectoryIntentV1(preference);
    const refusal = readTriageActionDirectoryRefusalV1(input.workspaceMode, directoryIntent);
    if (refusal) throw new PluginError({ code: 'invalid_parameters',
        diagnostics: [{ code: refusal, severity: 'error' }] });

    if (preference && typeof preference === 'object' && 'fixed' in preference) {
        return {
            kind: 'pinned',
            target: preference.fixed,
            candidates: resolveTriageLaunchCandidatesV1(input),
            ...(directoryIntent?.kind === 'path' ? { directory: directoryIntent.path }
                : directoryIntent === undefined ? {} : { directoryIntent }),
        };
    }

    if (preference === 'ask') return { kind: 'prefill', reason: 'profileAsk', candidates: resolveTriageLaunchCandidatesV1(input) };

    const placement = resolveTriageLaunchPlacementV1({
        ...(input.forge === undefined ? {} : { forge: input.forge }),
        ...(input.workspace === undefined ? {} : { workspace: input.workspace }),
        projects: input.projects,
        ...(input.registryComplete === undefined ? {} : { registryComplete: input.registryComplete }),
    });
    return placement.kind === 'launch'
        ? { kind: 'launch', candidate: placement.candidate,
            ...(directoryIntent?.kind === 'managed' ? { directoryIntent } : {}) }
        : { kind: 'prefill', reason: placement.reason, candidates: placement.candidates };
}

/**
 * Where a settled placement says the Session runs — the WHOLE target, or
 * nothing at all.
 *
 * The predecessor projected a bare directory string, and that is the shape of
 * the defect it caused: a Session needs a machine and a path, and a path
 * carried without the machine it lives on gets paired with whatever machine the
 * next owner happens to hold. A checkout resolved on one machine combined with
 * an execution target on another is not a degraded start, it is a wrong one,
 * and nothing downstream can notice.
 *
 * A pinned placement wins because it is stated; a resolved single reachable
 * candidate is the join's exact answer; and every prefill arm — ambiguous,
 * unreachable, unmatched, or a registry that admitted it was partial — carries
 * nothing, because a place chosen between two clones would put an agent to work
 * where the reader never picked.
 *
 * A managed directory intent explicitly chooses no folder. When both directory
 * fields are absent, the pinned machine leaves that choice to the reader.
 */
export type TriageActionExecutionPlacementV1 = Readonly<{
    project?: QualifiedProjectKeyV1;
    executionTarget: Readonly<{ serverId: string; machineId: string }>;
    directory?: string;
    directoryIntent?: SessionDirectoryIntentV1;
}>;

export function readTriageActionExecutionPlacementV1(
    placement: TriageActionPlacementV1,
): TriageActionExecutionPlacementV1 | null {
    if (placement.kind === 'pinned') {
        return Object.freeze({
            executionTarget: placement.target,
            ...(placement.directory === undefined ? {} : { directory: placement.directory }),
            ...(placement.directoryIntent === undefined ? {} : { directoryIntent: placement.directoryIntent }),
        });
    }
    if (placement.kind === 'launch') {
        return Object.freeze({
            executionTarget: Object.freeze({
                serverId: placement.candidate.serverId,
                machineId: placement.candidate.machineId,
            }),
            ...(placement.candidate.project === undefined ? {} : { project: placement.candidate.project }),
            ...(placement.directoryIntent
                ? { directoryIntent: placement.directoryIntent }
                : { directory: placement.candidate.rootPath }),
        });
    }
    return null;
}

/** A complete launch answers the action's checkout requirement as well as its directory choice. */
export function readTriageActionLaunchDirectoryV1(
    placement: TriageActionExecutionPlacementV1 | null,
    checkout: TriageActionCheckoutResolutionV1,
    deferCheckoutToSessionStart = false,
): SessionDirectoryIntentV1 | undefined {
    if (placement === null) return undefined;
    const directory: SessionDirectoryIntentV1 | undefined = placement.directory === undefined
        ? placement.directoryIntent : { kind: 'path', path: placement.directory };
    if (directory === undefined) return undefined;
    if (checkout === 'none') return directory;
    if ((deferCheckoutToSessionStart || checkout === 'reuseWorkspace' || checkout === 'preparedReviewWorkspace') && directory.kind === 'path') return directory;
    return undefined;
}
