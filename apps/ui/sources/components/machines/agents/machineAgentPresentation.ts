import type {
    MachineAgent,
    MachineAgentSignInSession,
} from '@/agents/machineAgents/machineAgentTypes';
import { presentAgentInstallJobFailure, type AgentInstallJobFailurePresentationInput } from '@/agents/machineAgents/installJobs/presentAgentInstallJobFailure';
import type { MachineAgentsSnapshot } from '@/agents/machineAgents/machineAgentInventoryStore';
import { isMachineAgentReady } from '@/agents/machineAgents/resolveMachineAgentState';

/** A reported installer failure or the presentation owner's uncertainty fallback. */
export type MachineAgentJobFailure = AgentInstallJobFailurePresentationInput;

const UNKNOWN_FAILURE: MachineAgentJobFailure = { kind: 'failed', code: 'unknown', stepId: null, message: null };

/**
 * How one agent on one machine reads on every surface (lab `agent-setup`): which phase of the setup
 * form it is in, the one status line of its row or card, and the one action next to it. Pure: it maps
 * the inventory model (`MachineAgent`, decided by its owner) plus the shared sign-in session to
 * presentation; it never decides installed / signed in itself.
 */

export type AgentSetupPhase =
    | 'install'
    | 'manualInstall'
    | 'installing'
    | 'installFailed'
    | 'unsupported'
    | 'signIn'
    | 'waitingForSignIn'
    | 'ready'
    | 'checking'
    | 'unknown';

export type MachineAgentRowAction =
    | Readonly<{ kind: 'install' }>
    | Readonly<{ kind: 'update' }>
    | Readonly<{ kind: 'signIn' }>
    | Readonly<{ kind: 'retry' }>
    | Readonly<{ kind: 'cancel' }>
    | Readonly<{ kind: 'showTerminal' }>
    | Readonly<{ kind: 'guide'; url: string }>
    /** Read this machine's agents again, once the person has recovered a failed job themselves. */
    | Readonly<{ kind: 'checkAgain' }>
    /** Uninstall a Happier-managed install from this machine (offered beside the row's own action). */
    | Readonly<{ kind: 'remove' }>;

/** Consume daemon-owned requester eligibility; legacy or machine-scoped mutations retain Manage access. */
export function canPerformMachineAgentAction(
    agent: MachineAgent,
    kind: MachineAgentRowAction['kind'] | 'uninstall',
    canManage: boolean,
): boolean {
    if (canManage) return true;
    switch (kind) {
        case 'install': return agent.install.executionScope === 'member' && agent.install.available;
        case 'update': return agent.install.executionScope === 'member' && agent.update?.supported === true;
        case 'cancel': return agent.job?.executionScope === 'member';
        case 'retry': return agent.job?.readFailure ? true
            : canPerformMachineAgentAction(agent, agent.job?.intent ?? 'install', canManage);
        case 'remove':
        case 'uninstall': return false;
        default: return true;
    }
}

/** The Machine runs an Agent's own sign-in for whoever manages it, and for a person who has their own system user there. */
export function offersMachineAgentNativeSignIn(agent: MachineAgent, canManage: boolean): boolean {
    return agent.signIn.nativeLogin === 'terminal' && (canManage || agent.install.executionScope === 'member');
}

export type MachineAgentStatusTone = 'quiet' | 'warn' | 'bad';

export type MachineAgentStatus =
    | Readonly<{ kind: 'ready'; tone: 'quiet'; via: 'connected' | 'native' | 'ownConnection'; label: string | null; updateTo: string | null }>
    | Readonly<{ kind: 'needsSignIn'; tone: 'warn' }>
    | Readonly<{ kind: 'waitingForSignIn'; tone: 'quiet' }>
    | Readonly<{ kind: 'notInstalled'; tone: 'quiet'; sizeBytes: number | null; manual: boolean }>
    | Readonly<{ kind: 'unsupported'; tone: 'warn'; reason: 'os' | 'arch' }>
    | Readonly<{ kind: 'installing'; tone: 'quiet'; stepLabel: string | null; bytesDone: number | null; bytesTotal: number | null }>
    | Readonly<{ kind: 'failed'; tone: 'bad'; failure: MachineAgentJobFailure }>
    | Readonly<{ kind: 'checking'; tone: 'quiet' }>
    | Readonly<{ kind: 'offline'; tone: 'quiet'; lastKnown: 'signedIn' | 'signedOut' | 'notInstalled' | 'installed' | 'unknown' }>
    | Readonly<{ kind: 'unavailable'; tone: 'quiet'; reason: NonNullable<MachineAgent['unavailableReason']> }>
    | Readonly<{ kind: 'signInUnknown'; tone: 'quiet' }>
    | Readonly<{ kind: 'unknown'; tone: 'quiet' }>;

function isJobRunning(agent: MachineAgent): boolean {
    return agent.job !== null && agent.job.outcome === null;
}

function jobFailure(agent: MachineAgent) {
    const outcome = agent.job?.outcome;
    return outcome && outcome.kind === 'failed' && outcome.code !== 'cancelled' ? outcome : null;
}

/** Use the settled job's recovery, with the install guide as its fallback. */
export function resolveMachineAgentInstallFailure(agent: MachineAgent) {
    const outcome = jobFailure(agent);
    if (!outcome) return null;
    const guideUrl = outcome.guideUrl ?? agent.install.guideUrl;
    const failure = presentAgentInstallJobFailure({ ...outcome, guideUrl: guideUrl ?? undefined });
    if (failure.recovery.kind === 'chooseAgent' && agent.installed) return { ...failure, recovery: null };
    return failure;
}

/** Trying again cannot help, but the person can do it themselves and then ask the machine again. */
export function canRecoverOutsideHappier(agent: MachineAgent): boolean {
    const failure = resolveMachineAgentInstallFailure(agent);
    return failure !== null && agent.job?.intent !== 'uninstall'
        && failure.recovery?.kind !== 'retry' && failure.code !== 'unsupported_platform';
}

/**
 * This Machine's install job put the agent here and settled: the setup flow carries on into sign-in
 * on the same steps (and the engine rail keeps the setup pane) while the Machine reads its sign-in.
 */
export function isMachineAgentInstalledBySetup(agent: MachineAgent): boolean {
    return agent.installed && agent.job?.intent === 'install' && agent.job.outcome?.kind === 'succeeded';
}

function isSignInOpen(session: MachineAgentSignInSession | null | undefined): boolean {
    return session?.phase === 'opening' || session?.phase === 'waiting';
}

/** An installed agent with its own sign-in command can open it while the Machine can't tell whether it is signed in. */
export function canOpenUnverifiedNativeSignIn(agent: MachineAgent): boolean {
    return canOfferUnverifiedSignIn(agent) && agent.signIn.nativeLogin === 'terminal';
}

/** Installed and answering, but nobody can say who is signed in. */
export function canOfferUnverifiedSignIn(agent: MachineAgent): boolean {
    return agent.installed && !agent.stale && !agent.unavailableReason && agent.signIn.native?.status !== 'signedIn';
}

export function resolveAgentSetupPhase(agent: MachineAgent, session?: MachineAgentSignInSession | null): AgentSetupPhase {
    if (agent.job?.readFailure && !agent.job.outcome) return 'unknown';
    if (isJobRunning(agent)) return 'installing';
    if (jobFailure(agent)) return 'installFailed';
    if (!agent.platform.supported || agent.state === 'unsupported') return 'unsupported';
    switch (agent.state) {
        case 'installing':
            return 'installing';
        case 'failed':
            return 'installFailed';
        case 'notInstalled':
            return agent.install.available ? 'install' : 'manualInstall';
        case 'needsSignIn':
            return isSignInOpen(session) ? 'waitingForSignIn' : 'signIn';
        case 'ready':
        case 'updateAvailable':
            return 'ready';
        case 'checking':
            return 'checking';
        case 'unknown':
            return canOpenUnverifiedNativeSignIn(agent) && isSignInOpen(session) ? 'waitingForSignIn' : 'unknown';
    }
}

/** The one action beside a row or card; null when there is nothing to do (healthy, offline, unsupported). */
export function resolveMachineAgentRowAction(
    agent: MachineAgent,
    session?: MachineAgentSignInSession | null,
): MachineAgentRowAction | null {
    if (agent.stale) return null;
    const phase = resolveAgentSetupPhase(agent, session);
    switch (phase) {
        case 'installing': return { kind: 'cancel' };
        case 'installFailed': {
            const failure = resolveMachineAgentInstallFailure(agent);
            if (!failure || failure.recovery?.kind === 'retry') return { kind: 'retry' };
            if (canRecoverOutsideHappier(agent)) return { kind: 'checkAgain' };
            const guideUrl = failure.recovery?.guideUrl;
            return guideUrl ? { kind: 'guide', url: guideUrl } : null;
        }
        case 'install': return { kind: 'install' };
        case 'manualInstall': return agent.install.guideUrl ? { kind: 'guide', url: agent.install.guideUrl } : null;
        case 'signIn': return { kind: 'signIn' };
        case 'waitingForSignIn': return { kind: 'showTerminal' };
        case 'ready':
            return agent.state === 'updateAvailable' && agent.update?.supported === true ? { kind: 'update' } : null;
        case 'unsupported':
        case 'checking':
            return null;
        case 'unknown':
            if (agent.job?.readFailure) return { kind: 'retry' };
            // A bundled agent may well be signed in: its open form offers the sign-in, its closed row doesn't ask for one.
            return agent.definitionId !== undefined && canOpenUnverifiedNativeSignIn(agent) ? { kind: 'signIn' } : null;
    }
}

/**
 * The row action its open setup form already offers (lab M2: an open row's head carries no action). Closed, the row
 * keeps it, so a sign-in terminal left open is one press away.
 */
export function isMachineAgentRowActionInOpenForm(action: MachineAgentRowAction): boolean {
    return action.kind === 'showTerminal';
}

function runningStep(agent: MachineAgent) {
    const steps = agent.job?.steps ?? [];
    return steps.find((step) => step.state === 'running') ?? steps.find((step) => step.state === 'pending') ?? null;
}

/**
 * Nothing has asked the machine about this agent yet (an embedded composer before anyone uses it): the
 * inventory is idle and holds no answer. That is neither a check in progress nor a failed one, so a status
 * line has nothing honest to say until the check is requested.
 */
export function isMachineAgentUnchecked(
    agent: MachineAgent | null,
    inventoryStatus?: MachineAgentsSnapshot['status'],
): boolean {
    return inventoryStatus === 'idle' && (!agent || agent.state === 'unknown');
}

/** The one status line of a row or card. Only trouble has a tone. */
export function resolveMachineAgentStatus(
    agent: MachineAgent | null,
    session?: MachineAgentSignInSession | null,
    inventoryStatus?: MachineAgentsSnapshot['status'],
    inventoryFailure?: MachineAgentsSnapshot['failure'],
): MachineAgentStatus {
    // A missing or unanswered row is not a failed check while its inventory is loading.
    // Retained installation/authentication facts still speak during a refresh.
    if (inventoryStatus === 'loading' && (!agent || agent.state === 'unknown' || agent.state === 'checking')) {
        return { kind: 'checking', tone: 'quiet' };
    }
    const failure = agent?.unavailableReason ?? inventoryFailure;
    if (failure && inventoryStatus !== 'offline' && agent?.staleReason !== 'offline') return { kind: 'unavailable', tone: 'quiet', reason: failure };
    if (!agent) return { kind: 'unknown', tone: 'quiet' };
    if (agent.stale) {
        if (agent.staleReason === 'error') return { kind: 'unknown', tone: 'quiet' };
        // Offline only on the inventory's current presence (or the row's own offline observation); an answering
        // Machine whose re-check of retained facts has not settled is being checked.
        if (agent.staleReason !== 'offline' && inventoryStatus !== 'offline') return { kind: 'checking', tone: 'quiet' };
        const lastKnown = !agent.installed
            ? 'notInstalled'
            : agent.signIn.status === 'signedIn' ? 'signedIn' : agent.signIn.status === 'signedOut' ? 'signedOut' : 'installed';
        return { kind: 'offline', tone: 'quiet', lastKnown };
    }
    const phase = resolveAgentSetupPhase(agent, session);
    switch (phase) {
        case 'installing': {
            const step = runningStep(agent);
            return { kind: 'installing', tone: 'quiet', stepLabel: step?.label ?? null, bytesDone: step?.bytesDone ?? null, bytesTotal: step?.bytesTotal ?? null };
        }
        case 'installFailed':
            return { kind: 'failed', tone: 'bad', failure: jobFailure(agent) ?? UNKNOWN_FAILURE };
        case 'unsupported':
            return { kind: 'unsupported', tone: 'warn', reason: agent.platform.supported ? 'os' : agent.platform.reason };
        case 'install':
        case 'manualInstall':
            return { kind: 'notInstalled', tone: 'quiet', sizeBytes: agent.install.sizeBytes, manual: phase === 'manualInstall' };
        case 'signIn':
            return { kind: 'needsSignIn', tone: 'warn' };
        case 'waitingForSignIn':
            return { kind: 'waitingForSignIn', tone: 'quiet' };
        case 'ready': {
            const via = agent.signIn.via;
            const updateTo = agent.state === 'updateAvailable' ? agent.latestVersion : null;
            if (agent.ownConnection?.startsAgent) return { kind: 'ready', tone: 'quiet', via: 'ownConnection', label: agent.ownConnection.label, updateTo };
            if (via?.kind === 'connected') return { kind: 'ready', tone: 'quiet', via: 'connected', label: via.profileLabel ?? via.title, updateTo };
            return { kind: 'ready', tone: 'quiet', via: 'native', label: via?.kind === 'native' ? via.accountLabel : null, updateTo };
        }
        case 'checking':
            return { kind: 'checking', tone: 'quiet' };
        case 'unknown':
            return agent.installed && agent.signIn.status === 'unknown'
                ? { kind: 'signInUnknown', tone: 'quiet' }
                : { kind: 'unknown', tone: 'quiet' };
    }
}

/**
 * Where an agent sits in the engine popover's rail for the composer's machine (user ruling 2026-09-30:
 * the real rail + pane popover): agents on the machine first, then "Not on <machine> yet" marked with a
 * download glyph, then the ones that can't run there. `opensSetup`: selecting the row shows the setup
 * form in the right pane instead of the models, and never makes it the session's agent. `pending`: nothing places this
 * row yet (no retained facts, no published installation) and its answer is still coming, so the rail holds its place
 * below the placed rows instead of drawing it where it may not stay.
 */
export type MachineAgentPickerPlacement = Readonly<{
    group: 'onMachine' | 'notOnMachine' | 'cantRun' | 'pending' | 'unplaced';
    marker: 'none' | 'needsSignIn' | 'download' | 'installing' | 'failed' | 'unsupported';
    opensSetup: boolean;
}>;

/** The inventory fact that decides whether a row's answer is still coming. */
export type MachineAgentPlacementInventory = Pick<MachineAgentsSnapshot, 'status'>;

export const MACHINE_AGENT_UNPLACED_SECTION = 'otherMachineAgents';

/** Retained requester inventory can describe the last observation without allowing setup from stale facts. */
export function wasMachineAgentLastSeenAbsent(agent: MachineAgent | null): boolean {
    // The inventory projection sets native only when there are actual probe facts.
    return !!agent && agent.state === 'unknown' && agent.stale && !agent.installed
        && agent.platform.supported && agent.signIn.native !== undefined;
}

function isMachineAgentPlacementPending(agent: MachineAgent | null, inventory: MachineAgentPlacementInventory | undefined): boolean {
    if (inventory?.status !== 'loading' && inventory?.status !== 'idle') return false;
    return !agent || (!agent.installed && (agent.unavailableReason?.reason === 'missing_result'
        || (!agent.stale && (agent.state === 'checking' || agent.state === 'unknown'))));
}

export function resolveMachineAgentPickerPlacement(
    agent: MachineAgent | null,
    session?: MachineAgentSignInSession | null,
    inventory?: MachineAgentPlacementInventory,
): MachineAgentPickerPlacement {
    if (wasMachineAgentLastSeenAbsent(agent)) return { group: 'notOnMachine', marker: 'none', opensSetup: false };
    if (isMachineAgentPlacementPending(agent, inventory)) return { group: 'pending', marker: 'none', opensSetup: false };
    if (!agent) return { group: inventory ? 'unplaced' : 'onMachine', marker: 'none', opensSetup: false };
    const opensSetup = !(agent.stale && agent.staleReason === 'offline');
    const phase = resolveAgentSetupPhase(agent, session);
    switch (phase) {
        case 'checking':
        case 'unknown':
            // Just installed: the pane stays on its steps while the Machine reads the sign-in.
            return isMachineAgentInstalledBySetup(agent) || agent.job?.readFailure
                ? { group: 'onMachine', marker: phase === 'checking' ? 'installing' : 'none', opensSetup }
                : { group: inventory && !agent.installed ? 'unplaced' : 'onMachine', marker: 'none', opensSetup: false };
        case 'ready':
            return { group: 'onMachine', marker: 'none', opensSetup: false };
        case 'signIn':
        case 'waitingForSignIn':
            return { group: 'onMachine', marker: 'needsSignIn', opensSetup };
        case 'install':
        case 'manualInstall':
            return { group: 'notOnMachine', marker: 'download', opensSetup };
        case 'installing':
            return { group: agent.installed ? 'onMachine' : 'notOnMachine', marker: 'installing', opensSetup: opensSetup && !isMachineAgentReady(agent) };
        case 'installFailed':
            return { group: agent.installed ? 'onMachine' : 'notOnMachine', marker: 'failed', opensSetup: opensSetup && !isMachineAgentReady(agent) };
        case 'unsupported':
            return { group: 'cantRun', marker: 'unsupported', opensSetup };
    }
}

/**
 * One inventory presentation for the Machines list and the connected-computer cards.
 * An installed agent counts wherever its row is placed. An open setup keeps its place
 * in Add while online, but an offline inventory only shows previously installed rows.
 */
export function resolveMachineAgentInventoryPresentation(
    { agents, status, lastCheckedAt }: Pick<MachineAgentsSnapshot, 'agents' | 'status' | 'lastCheckedAt'>,
    isInOpenSetup?: (agent: MachineAgent) => boolean,
): Readonly<{
    installed: MachineAgent[];
    available: MachineAgent[];
    installedCount: number | null;
    line: 'loading' | 'offline' | 'error' | 'empty' | null;
}> {
    const installed: MachineAgent[] = [];
    const available: MachineAgent[] = [];
    const offline = status === 'offline';
    let installedCount = 0;
    for (const agent of agents) {
        if (agent.installed) {
            installedCount += 1;
            if (offline || !isInOpenSetup?.(agent)) {
                installed.push(agent);
                continue;
            }
        }
        if (!offline && agent.platform.supported) available.push(agent);
    }
    if (installedCount > 0) return { installed, available, installedCount, line: null };

    // An unanswered check and descriptor-only rows carry no evidence of an empty inventory.
    const unresolved = (lastCheckedAt === null && (offline || status === 'idle'))
        || agents.some((agent) => agent.state === 'checking' || agent.state === 'unknown');
    const line = status === 'loading' && (unresolved || agents.length === 0) ? 'loading'
        : offline && unresolved ? 'offline'
        : status === 'error' || unresolved ? 'error'
        : 'empty';
    return { installed, available, installedCount: line === 'empty' ? 0 : null, line };
}

/**
 * Why the composer can't start a session with the chosen agent on the chosen machine, and the fix
 * (lab `agent-setup` ST "session start"): not on the machine yet → Set up; signed out → Sign in. Null
 * when the agent can start (or nothing is known yet: the spawn's typed failure still speaks then).
 * With `startInstallsAgent` the start puts a missing agent on the machine itself.
 */
export function resolveAgentSessionStartBlock(
    agent: MachineAgent | null,
    { startInstallsAgent = false, hasPresetCredential = false }: Readonly<{
        startInstallsAgent?: boolean;
        hasPresetCredential?: boolean;
    }> = {},
): 'notInstalled' | 'signedOut' | null {
    if (!agent || agent.stale || isMachineAgentReady(agent)) return null;
    switch (resolveAgentSetupPhase(agent)) {
        case 'install':
        case 'installing':
        case 'installFailed':
            return startInstallsAgent && !agent.installed && agent.install.available ? null : 'notInstalled';
        case 'manualInstall':
        case 'unsupported':
            return 'notInstalled';
        case 'signIn':
        case 'waitingForSignIn':
            return hasPresetCredential && !agent.signIn.connectedAccountFailure ? null : 'signedOut';
        default:
            return null;
    }
}

/** How many agents the block offers before "All agents" (lab H1: three). */
const FIRST_AGENT_CHOICES = 3;

/**
 * The agents Home offers first on a machine with none (lab H1): ones whose connected service is already
 * connected lead (they sign in with nothing more to do), then the rest in catalog order. Only agents that
 * can run on the machine and Happier can install.
 */
export function rankFirstAgentChoices(agents: readonly MachineAgent[]): Readonly<{ choices: MachineAgent[]; more: number }> {
    const candidates = agents.filter((agent) => !agent.installed && agent.platform.supported && agent.install.available);
    const connected = (agent: MachineAgent) => agent.signIn.connectedServices.some((service) => service.connected && service.healthy);
    const ranked = [...candidates.filter(connected), ...candidates.filter((agent) => !connected(agent))];
    return { choices: ranked.slice(0, FIRST_AGENT_CHOICES), more: Math.max(0, ranked.length - FIRST_AGENT_CHOICES) };
}

/**
 * Home offers "Set up your first agent" only while the composer's machine is known to have no agent at
 * all (lab H1): facts are in (fresh or last known), there are agents it could run, and none is installed.
 */
export function shouldOfferFirstAgentSetup(inventory: Pick<MachineAgentsSnapshot, 'status' | 'agents'>): boolean {
    return (inventory.status === 'ready' || inventory.status === 'offline')
        && inventory.agents.length > 0
        && !inventory.agents.some((agent) => agent.installed);
}
