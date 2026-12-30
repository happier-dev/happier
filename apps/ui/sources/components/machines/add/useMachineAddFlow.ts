import * as React from 'react';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { storage } from '@/sync/domains/state/storageStore';
import { areServerProfileIdentifiersEquivalent, getServerProfileById, getServerProfilesGeneration, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import { useRemoteHostCatalogSnapshot } from '@/sync/store/settings/remoteHostCatalogSnapshot';
import { getRemoteHostLocalOverridesStore } from '@/sync/domains/remoteHosts/remoteHostLocalOverrides';
import type { RemoteHost } from '@/sync/domains/remoteHosts/remoteHostModel';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { z } from 'zod/mini';
import type { MachineAddSshAnswerSchema } from '@happier-dev/protocol/actions/specs/machineConnection';
import { buildSshCredentialsDraftFromRemoteHostConfig } from '@/components/settings/remoteHosts/remoteHostOutcomeActions';
import { resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { useHomeClientCertificate } from '@/hooks/home/useHomeClientCertificate';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { useThisComputerSetupPreflight } from '@/components/onboarding/checklists/setupThisComputer/useThisComputerSetupPreflight';
import { buildRemoteSshChecklistItems } from '@/components/onboarding/checklists/remoteSsh/buildRemoteSshChecklistItems';
import { mapRemoteSshTaskToChecklistExecution } from '@/components/onboarding/checklists/remoteSsh/mapRemoteSshTaskToChecklistExecution';
import { useAwaitedMachineArrival, type AwaitedMachineArrivalBaseline } from '@/components/onboarding/detection/useAwaitedMachineArrival';
import type { SshCredentialsDraft } from '@/components/ssh/SshCredentialsFields';
import { applyConfiguredSshHostSuggestionToDraft, createDefaultSshCredentialsDraft, isSshCredentialsDraftReady } from '@/components/ssh/sshCredentialsDraft';
import { useConfiguredSshHostSuggestions } from '@/components/ssh/useConfiguredSshHostSuggestions';
import { filterConfiguredSshHostSuggestions } from '@/components/ssh/filterConfiguredSshHostSuggestions';
import { getSystemTasksRunner } from '@/components/systemTasks/systemTasksRuntime';
import { useSystemTaskSnapshot } from '@/components/systemTasks/useSystemTaskSnapshot';
import { useThisComputerSetupTask } from '@/components/systemTasks/useThisComputerSetupTask';
import { resolveRemoteSshBootstrapPrompt } from '@/components/systemTasks/remoteSshBootstrap/useRemoteSshBootstrapTask';
import { buildThisComputerSetupStageModel } from '@/components/systemTasks/thisComputerSetup/buildThisComputerSetupStageModel';
import { mapThisComputerSetupExecutionToStages } from '@/components/systemTasks/thisComputerSetup/mapThisComputerSetupExecutionToStages';
import { resolveThisComputerSetupPrompt } from '@/components/systemTasks/thisComputerSetup/resolveThisComputerSetupPrompt';
import { readLatestSystemTaskPrompt } from '@/components/systemTasks/prompts/readLatestSystemTaskPrompt';
import { isMachineLimitRefusal, resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import { resolveSystemTaskStepLabel } from '@/components/systemTasks/resolveSystemTaskStepLabel';
import type { SystemTaskRunState, SystemTaskRunner } from '@/components/systemTasks/types';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { formatOSPlatform } from '@/utils/sessions/sessionUtils';
import { resolveLocalDeviceLabel } from '@/utils/platform/resolveLocalDeviceLabel';
import { resolveMachineAddInitialPath, type MachineAddPathId } from './machineAddPaths';
import { useMachineAddPaths } from './useMachineAddPaths';
import { buildMachineAddCommand, describeMachineAddCommandUnavailable, detectClientCommandOs, installsCliFromHome, MACHINE_ADD_COMMAND_OS, resolveWebDesktopSetupHandoffTarget, type MachineAddCommandOs } from './machineAddCommand';
import { useMachineAddHomeTarget } from './machineAddHomeTarget';
import { discardMachineAddFlowDraft, readMachineAddFlowDraft, updateMachineAddFlowDraft, useMachineAddFlowDraft, useMachineAddFlowDraftSelector, type MachineAddTaskHandle, type MachineAddSshDraft } from './machineAddFlowStore';
import { beginMachineAddWatch, hasRunningMachineAddTask as hasRunningTask } from './machineAddTaskLifetime';
import { getMachineAddSshSupportedAuthModes, readMachineAddSshResultMachineId } from './machineAddSshTask';

export type MachineAddDraftRow = Readonly<{ title: string; entityTitle: string | null; status: string | null; tone: 'draft' | 'waiting' | 'running' | 'failed' | 'arrived' }>;
export type MachineAddStep = Readonly<{ id: string; label: string; state: 'done' | 'running' | 'pending' | 'failed'; elapsedMs: number | null }>;
export type MachineAddThisComputer =
    | Readonly<{ kind: 'checking' }>
    | Readonly<{ kind: 'ready'; machineName: string; platformLabel: string }>
    | Readonly<{ kind: 'onAnotherHome'; otherHomeName: string | null }>
    | Readonly<{ kind: 'needsAuth' | 'pairingRequired' }>;

type TaskKind = 'thisComputer' | 'ssh';
const EMPTY_REMOTE_HOSTS: readonly RemoteHost[] = [];
const taskKey = (kind: TaskKind) => kind === 'ssh' ? 'sshTask' as const : 'thisComputerTask' as const;

function replaceTaskId(kind: TaskKind, expectedId: string | null, nextId: string | null): void {
    // Initial starts are adopted by their exact promise; only a continuation replaces an id.
    if (expectedId === null) return;
    const key = taskKey(kind);
    const handle = readMachineAddFlowDraft()[key];
    if (!handle || handle.startPromise || handle.taskId !== expectedId || expectedId === nextId) return;
    handle.unsubscribeCompletion?.();
    const unsubscribeCompletion = nextId ? handle.observeCompletion?.(nextId) : undefined;
    updateMachineAddFlowDraft((current) => ({ ...current, [key]: { ...handle, taskId: nextId, unsubscribeCompletion } }));
}

function useHomeProfile(serverId: string) {
    const generation = React.useSyncExternalStore(subscribeServerProfiles, getServerProfilesGeneration, getServerProfilesGeneration);
    return React.useMemo(() => getServerProfileById(serverId), [generation, serverId]);
}

function makeDraftRow(path: MachineAddPathId | null, creating: boolean, host: string, handle: MachineAddTaskHandle | null, snapshot: SystemTaskRunState | null, arrived: boolean, watching: boolean): MachineAddDraftRow | null {
    if (path === null && !creating) return null;
    const entityTitle = !creating && path === 'ssh' ? host.trim() || null : null;
    const title = entityTitle ?? t('machineAdd.newMachine');
    if (arrived) return { title, entityTitle, status: t('machineAdd.connected'), tone: 'arrived' };
    if (handle?.startError || (snapshot?.result && !snapshot.result.ok)) return { title, entityTitle, status: snapshot?.status === 'canceled' ? t('machineAdd.cancelled') : t('machineAdd.failed'), tone: 'failed' };
    if (handle?.starting || (snapshot && !snapshot.result)) return { title, entityTitle, status: snapshot?.currentStepId ? resolveSystemTaskStepLabel(snapshot.currentStepId) : t('machineAdd.waiting'), tone: 'running' };
    // The chooser has no machine draft. Running enrollment remains visible above,
    // but browsing Create must not leave a phantom machine after its presenter closes.
    if (creating) return null;
    return watching ? { title, entityTitle, status: t('machineAdd.waiting'), tone: 'waiting' }
        : { title, entityTitle, status: t('common.draft'), tone: 'draft' };
}

/** Rail/title projections never mount preflight, task starters, discovery or prompt modals. */
function useMachineAddProgress() {
    const selected = useMachineAddFlowDraftSelector(useShallow((current) => ({
        serverId: current.serverId, path: current.path, creating: current.creating, host: current.path === 'ssh' ? current.sshDraft.host : '',
        handle: current.path === 'ssh' ? current.sshTask : current.thisComputerTask, baseline: current.baseline, startedAtMs: current.startedAtMs,
    })));
    const profile = useHomeProfile(selected.serverId ?? '');
    const snapshot = useSystemTaskSnapshot(selected.handle?.runner ?? null, selected.handle?.taskId ?? null);
    const setBaseline = React.useCallback((baseline: AwaitedMachineArrivalBaseline) => {
        updateMachineAddFlowDraft((current) => current.serverId === selected.serverId && current.startedAtMs === selected.startedAtMs
            && current.startedAtMs !== null && current.baseline !== baseline ? { ...current, baseline } : current);
    }, [selected.serverId, selected.startedAtMs]);
    const watching = selected.startedAtMs !== null;
    const taskSsh = selected.path === 'ssh' && selected.handle !== null;
    const machineId = taskSsh ? readMachineAddSshResultMachineId(snapshot?.result) : null;
    const arrival = useAwaitedMachineArrival({
        enabled: watching && selected.serverId !== null && (!taskSsh || machineId !== null),
        machineId: machineId ?? undefined,
        serverId: selected.serverId, serverUrl: profile?.serverUrl, baseline: selected.baseline, onBaselineCaptured: setBaseline,
    });
    const machine = arrival.status === 'arrived' ? arrival.machine : null;
    const row = React.useMemo(() => makeDraftRow(selected.path, selected.creating, selected.host, selected.handle, snapshot, machine !== null, watching), [selected.path, selected.creating, selected.host, selected.handle, snapshot, machine, watching]);
    return { selected, profile, snapshot, machine, row };
}

export function useMachineAddDraftRow(): MachineAddDraftRow | null { return useMachineAddProgress().row; }
/** Lifecycle teardown; user operations must use the admitted discard below. */
export function discardMachineAdd(): void { discardMachineAddFlowDraft(); }

type MachineAddActionExecute = ReturnType<typeof useMountedActionExecution>['execute'];

async function cancelMachineAddThroughActions(execute: MachineAddActionExecute, kind: TaskKind): Promise<boolean> {
    const key = taskKey(kind);
    const handle = readMachineAddFlowDraft()[key];
    if (!handle) return true;
    const snapshot = handle.taskId ? handle.runner.getSnapshot(handle.taskId) : null;
    // A terminal task or an owner-issued cancellation needs only local view disposal.
    if (!handle.starting && (snapshot?.result || snapshot?.cancelRequested)) return true;
    let message: string;
    try {
        const result = await execute(kind === 'ssh' ? 'machines.add.ssh.cancel' : 'machines.add.local.cancel', handle.starting ? {} : { taskId: handle.taskId });
        if (result.ok) {
            const current = readMachineAddFlowDraft()[key];
            return current === null || current === handle;
        }
        message = resolveActionExecutionErrorMessage(result, t('common.requestFailed'));
    } catch (error) { message = resolveActionExecutionErrorMessage(error, t('common.requestFailed')); }
    updateMachineAddFlowDraft(draft => draft[key] !== handle ? draft : { ...draft, [key]: { ...handle, startError: message } });
    return false;
}

/** Header Discard, flow Discard and Add another all consume the same cancellation admission. */
async function discardMachineAddThroughActions(execute: MachineAddActionExecute): Promise<boolean> {
    if (!await cancelMachineAddThroughActions(execute, 'ssh') || !await cancelMachineAddThroughActions(execute, 'thisComputer')) return false;
    discardMachineAddFlowDraft();
    return true;
}

export function useMachineAddFlowServerId(requestedServerId?: string, preferRequestedHome = false): string {
    const draftServerId = useMachineAddFlowDraftSelector(draft => (
        preferRequestedHome && requestedServerId && draft.startedAtMs === null && !draft.sshTask && !draft.thisComputerTask
            && !areServerProfileIdentifiersEquivalent(draft.serverId, requestedServerId)
            ? requestedServerId : draft.serverId
    ));
    const active = useActiveServerSnapshot();
    return draftServerId ?? requestedServerId ?? active.serverId;
}

/**
 * Where an arrived Machine takes the person (UI refinements ruling 2026-11-13 08:07Z): back to the picker that started
 * the flow with it selected, or to its own page when the flow began on Machines, Services or Settings. A host that is
 * neither keeps its own next step (Start a session).
 */
export type MachineAddArrivalNext = 'picker' | 'machine' | 'session';

export function useMachineAddFlow(options: Readonly<{ serverId?: string; initialPath?: MachineAddPathId; initialCreating?: boolean | null; connectionPathVisible?: boolean; runner?: SystemTaskRunner;
    /** Where the person started adding: a picker (New Session, Add agent, a form's Machine field) or the Machines pages. */
    startedFrom?: 'picker' | 'machines' }> = {}): {
    serverId: string;
    homeName: string;
    paths: ReturnType<typeof useMachineAddPaths>;
    path: MachineAddPathId | null;
    choosePath: (id: MachineAddPathId) => void;
    os: MachineAddCommandOs;
    detectedOs: MachineAddCommandOs | null;
    setOs: (os: MachineAddCommandOs) => void;
    commands: Record<MachineAddCommandOs, string | null> | null;
    remoteHomeUnavailable: boolean;
    /** The chosen system's command installs the CLI this Home serves, not a published release. */
    commandInstallsFromHome: boolean;
    commandUnavailableMessage: string | null;
    commandUnavailableDetails: readonly string[] | undefined;
    /** The refusal is fixed by giving this Home an address new machines can reach (its reach setting). */
    commandUnavailableNeedsHomeAddress: boolean;
    /** Only the Home's install archive is out of reach, so a Home link still joins the machine. */
    commandUnavailableLinkJoins: boolean;
    ssh: {
        draft: ReturnType<typeof readMachineAddFlowDraft>['sshDraft'];
        setDraft: (draft: MachineAddSshDraft) => void;
        ready: boolean;
        draftReady: boolean;
        hostError: string | null;
        suggestions: { id: string; title: string; subtitle: string; apply: () => void }[];
        supportedAuthModes: ReturnType<typeof getMachineAddSshSupportedAuthModes>;
        privateKeyMaterial: string;
        setPrivateKeyMaterial: (value: string) => void;
    };
    thisComputer: MachineAddThisComputer;
    run: {
        kind: 'ssh' | 'thisComputer';
        running: boolean;
        steps: readonly MachineAddStep[];
        failure: { title: string; body: string; details: null; onFreePlace: (() => void) | null } | null;
        prompt: ReturnType<typeof resolveRemoteSshBootstrapPrompt> | ReturnType<typeof resolveThisComputerSetupPrompt>;
    } | null;
    approval: ReturnType<typeof useMountedActionExecution>['approval'];
    watch: { status: 'arrived' | 'idle' | 'watching'; startedAtMs: number | null; notSeeing: boolean };
    arrived: {
        machineId: string;
        name: string;
        facts: string;
        next: MachineAddArrivalNext;
        remoteHostSaveFailure?: MachineAddTaskHandle['remoteHostSaveFailure'];
    } | null;
    draftRow: MachineAddDraftRow | null;
    /**
     * The Home may ask a joining computer for a certificate: this device keeps one for it, or the Home offers
     * certificate sign-in. Its CLI then needs its own certificate files.
     */
    certificateFilesNeeded: boolean;
    startThisComputer: () => void;
    resolveOnAnotherHome: (choice: 'move' | 'keep') => void;
    startSsh: () => void;
    startWatching: (manualSsh?: boolean) => void;
    retry: () => void;
    cancel: () => Promise<boolean>;
    discard: () => Promise<boolean>;
    addAnother: () => Promise<void>;
    continueSshPrompt: () => void;
    declineSshPrompt: () => void;
} {
    const { draft, update, notSeeing } = useMachineAddFlowDraft();
    const active = useActiveServerSnapshot();
    const serverId = useMachineAddFlowServerId(options.serverId, options.startedFrom === 'picker');
    const isActiveHome = areServerProfileIdentifiersEquivalent(active.serverId, serverId);
    const profile = useHomeProfile(serverId);
    const runner = draft.thisComputerTask?.runner ?? draft.sshTask?.runner ?? options.runner ?? getSystemTasksRunner();
    const paths = useMachineAddPaths(serverId, runner);
    const progress = useMachineAddProgress();
    const arrivedName = useServerScopedMachineLabel(serverId, progress.machine?.id);
    const connectionPathVisible = options.connectionPathVisible !== false;
    const localDemand = connectionPathVisible && !draft.creating && draft.path === 'thisComputer';
    const sshDemand = connectionPathVisible && !draft.creating && draft.path === 'ssh';
    const preflight = useThisComputerSetupPreflight({ runner, enabled: localDemand });
    const detectedOs = detectClientCommandOs();
    const initialized = React.useRef(false);
    React.useEffect(() => {
        // The page's Account setting may still be deciding Create versus Connect.
        // Publish that initial choice together, rather than briefly admitting a connection draft.
        if (initialized.current || !serverId || options.initialCreating === null || (paths.length === 0 && !options.initialCreating)) return;
        initialized.current = true;
        update((current) => {
            const creating = current.creating || (options.initialCreating === true && !current.sshTask && !current.thisComputerTask);
            const path = current.serverId === null || current.serverId === serverId ? current.path : null;
            if (path !== null && creating === current.creating) return current;
            return { ...current, serverId, creating,
                path: path ?? resolveMachineAddInitialPath(paths, options.initialPath), os: detectedOs ?? current.os,
                sshDraft: runner.mode === 'native' && !current.sshDraft.host ? createDefaultSshCredentialsDraft('password') : current.sshDraft,
            };
        });
    }, [detectedOs, options.initialPath, options.initialCreating, paths, runner.mode, serverId, update]);
    const homeTarget = useMachineAddHomeTarget(profile, {
        enabled: connectionPathVisible && draft.creating === false && draft.path !== null,
    });
    const homeCertificate = useHomeClientCertificate({
        address: profile ? resolveHomeConnectionAddress(profile) : '',
        mode: 'saved',
        enabled: profile !== null && (draft.path === 'ssh' || draft.path === 'anotherComputer'),
    });
    const commandTargets = React.useMemo(() => Object.fromEntries(MACHINE_ADD_COMMAND_OS.map(os => [os,
        resolveWebDesktopSetupHandoffTarget({ ...homeTarget, os, remote: draft.path !== 'thisComputer' }),
    ])) as Record<MachineAddCommandOs, ReturnType<typeof resolveWebDesktopSetupHandoffTarget>>, [homeTarget, draft.path]);
    const commandTarget = commandTargets[draft.os];
    const commandInstallsFromHome = installsCliFromHome(commandTarget);
    const noAvailableCommand = MACHINE_ADD_COMMAND_OS.every(os => commandTargets[os].kind === 'unavailable');
    const remoteHomeUnavailable = noAvailableCommand && commandTarget.kind === 'unavailable'
        && (commandTarget.code === 'home_not_guest_reachable' || paths.find(path => path.id === draft.path)?.runs === 'command');
    const commandUnavailableDetails = React.useMemo(() => commandTarget.kind === 'unavailable'
        ? [commandTarget.code] : undefined, [commandTarget]);
    const commandUnavailableMessage = commandTarget.kind === 'unavailable' ? describeMachineAddCommandUnavailable(commandTarget, draft.path === 'ssh') : null;
    const commandUnavailableLinkJoins = commandTarget.kind === 'unavailable' && commandTarget.code === 'guest_payload_missing';
    const commandUnavailableNeedsHomeAddress = commandTarget.kind === 'unavailable'
        && (commandTarget.code === 'home_not_guest_reachable' || ('reason' in commandTarget && commandTarget.reason === 'payload_needs_https'));
    const localTask = useThisComputerSetupTask({ runner, taskId: draft.thisComputerTask?.taskId ?? null,
        onTaskIdChange: (id) => replaceTaskId('thisComputer', draft.thisComputerTask?.taskId ?? null, id),
        ...(profile ? { authRequestApproval: { expectedRelayUrl: profile.serverUrl, serverId } } : {}),
    });
    const sshSnapshot = useSystemTaskSnapshot(draft.sshTask?.runner ?? runner, draft.sshTask?.taskId ?? null);
    const sshPrompt = resolveRemoteSshBootstrapPrompt(sshSnapshot);
    const hostScope = useActiveServerAccountScope(serverId);
    const sshActions = useMountedActionExecution(hostScope ?? serverId, { runner });
    const managementEnabled = useFeatureEnabled('remoteHosts.management');
    const hostCatalog = useRemoteHostCatalogSnapshot(sshDemand && managementEnabled && isActiveHome ? hostScope : null);
    const savedHosts = managementEnabled && isActiveHome ? hostCatalog?.data ?? EMPTY_REMOTE_HOSTS : EMPTY_REMOTE_HOSTS;
    const configured = useConfiguredSshHostSuggestions({ runner, enabled: sshDemand });
    const configuredHosts = React.useMemo(() => filterConfiguredSshHostSuggestions({ suggestions: configured.suggestions, remoteHosts: savedHosts }), [configured.suggestions, savedHosts]);
    const recordSshError = React.useCallback((error: unknown) => update((current) => current.serverId !== serverId || current.path !== 'ssh' ? current : ({ ...current, sshTask: {
        ...(current.sshTask ?? { runner, taskId: null, starting: false }),
        startError: resolveActionExecutionErrorMessage(error, error instanceof Error ? error.message : t('settings.systemTaskStartFailed')),
    } })), [runner, serverId, update]);
    const setDraft = React.useCallback((next: MachineAddSshDraft) => update((current) => ({ ...current, sshDraft: { ...next,
        privateKeyMaterial: next.authMode === 'keyfile' ? current.sshDraft.privateKeyMaterial : undefined,
        savedHostId: ['host', 'username', 'port', 'authMode', 'identityFilePath'].every((key) => next[key as keyof SshCredentialsDraft] === current.sshDraft[key as keyof SshCredentialsDraft]) ? current.sshDraft.savedHostId : null,
        savedHostExpectedRevision: ['host', 'username', 'port', 'authMode', 'identityFilePath'].every((key) => next[key as keyof SshCredentialsDraft] === current.sshDraft[key as keyof SshCredentialsDraft]) ? current.sshDraft.savedHostExpectedRevision : undefined,
    } })), [update]);
    const suggestions = React.useMemo(() => [
        ...savedHosts.map((host) => ({ id: host.id, title: host.name, subtitle: host.ssh.target, apply: () => {
            const overrides = getRemoteHostLocalOverridesStore().get(host.id);
            update((current) => current.serverId !== serverId ? current : { ...current, sshDraft: {
                ...buildSshCredentialsDraftFromRemoteHostConfig({ sshTarget: host.ssh.target, sshPort: host.ssh.port ?? null,
                    sshAuth: host.ssh.authMode, identityFilePath: overrides?.identityFilePath ?? '',
                    sshConfigFilePath: overrides?.sshConfigFilePath ?? '', identityPrivateKey: '', password: '' }), savedHostId: host.id,
                enrollmentIdentity: current.sshDraft.enrollmentIdentity,
                savedHostExpectedRevision: hostCatalog && !hostCatalog.stale && hostCatalog.catalog.status === 'ready' && hostCatalog.catalog.cleanup !== 'pending'
                    ? hostCatalog.catalog.revision : undefined,
            } });
        } })),
        ...configuredHosts.map((host) => ({ id: host.id, title: host.alias, subtitle: host.hostname, apply: () => update((current) => ({
            ...current, sshDraft: { ...applyConfiguredSshHostSuggestionToDraft(current.sshDraft, host), savedHostId: null },
        })) })),
    ], [configuredHosts, hostCatalog, savedHosts, serverId, update]);
    const chosen = paths.find((candidate) => candidate.id === draft.path) ?? null;
    const choosePath = React.useCallback((id: MachineAddPathId) => {
        if (!paths.some((candidate) => candidate.id === id) || hasRunningTask()) return;
        const current = readMachineAddFlowDraft();
        if (current.path === id) return;
        discardMachineAddFlowDraft();
        update({ ...readMachineAddFlowDraft(), serverId, path: id, os: current.os, sshDraft: current.sshDraft });
    }, [paths, serverId, update]);
    const startWatching = React.useCallback((manualSsh = false) => {
        const current = readMachineAddFlowDraft();
        if (remoteHomeUnavailable && (current.path !== 'anotherComputer' || !commandUnavailableLinkJoins)) return;
        if (current.path && current.serverId && paths.some((candidate) => candidate.id === current.path
            && (candidate.runs === 'command' || (manualSsh && candidate.id === 'ssh' && !current.sshTask)))) {
            beginMachineAddWatch(current.serverId, current.path);
        }
    }, [paths, draft.path, draft.serverId, remoteHomeUnavailable, commandUnavailableLinkJoins]);
    const startThisComputer = React.useCallback(() => {
        if (chosen?.id !== 'thisComputer' || chosen.runs !== 'task' || chosen.connectedMachineId || !profile || !isActiveHome
            || !sshActions.ready || hasRunningTask() || sshActions.approval.approvalPending) return;
        const originHandle = readMachineAddFlowDraft().thisComputerTask;
        const recordError = (error: unknown) => update(current => current.serverId !== serverId || current.path !== 'thisComputer'
            || current.thisComputerTask !== originHandle ? current : { ...current, thisComputerTask: {
                ...(current.thisComputerTask ?? { runner, taskId: null, starting: false }),
                startError: resolveActionExecutionErrorMessage(error, error instanceof Error ? error.message : t('settings.systemTaskStartFailed')),
            } });
        void sshActions.execute('machines.add.local.start', { serverId }).then(result => {
            if (!result.ok && result.errorCode !== 'cancelled') recordError(result);
        }).catch(recordError);
    }, [isActiveHome, chosen, profile, runner, serverId, sshActions.execute, sshActions.ready, sshActions.approval.approvalPending, update]);
    const sshDraftReady = isSshCredentialsDraftReady(draft.sshDraft);
    const sshReady = sshDraftReady && sshActions.ready;
    const startSsh = React.useCallback(() => {
        if (chosen?.id !== 'ssh' || chosen.runs !== 'task' || !profile || !isActiveHome || !sshReady
            || hasRunningTask() || sshActions.approval.approvalPending) return;
        const submitted = draft.sshDraft;
        const expectedHostRevision = submitted.savedHostExpectedRevision ?? null;
        if (submitted.savedHostId && expectedHostRevision === null) { recordSshError(new Error('remote_host_catalog_unavailable')); return; }
        const targetInput = submitted.savedHostId ? { serverId, savedHostId: submitted.savedHostId, expectedHostRevision }
            : { serverId, host: submitted.host, username: submitted.username,
                ...(submitted.port.trim() ? { port: Number(submitted.port) } : {}), authMode: submitted.authMode, identityFilePath: submitted.identityFilePath };
        const input = { ...targetInput, ...(submitted.enrollmentIdentity ? { enrollmentIdentity: submitted.enrollmentIdentity } : {}) };
        const originHandle = readMachineAddFlowDraft().sshTask;
        void sshActions.execute('machines.add.ssh.start', input).then(result => {
            // Admission failures belong to their originating draft, not a task accepted meanwhile.
            if (!result.ok && result.errorCode !== 'cancelled' && readMachineAddFlowDraft().sshTask === originHandle
                && readMachineAddFlowDraft().sshDraft === submitted) recordSshError(result);
        }).catch(recordSshError);
    }, [isActiveHome, chosen, draft.sshDraft, profile, recordSshError, serverId, sshActions.execute, sshReady, sshActions.approval.approvalPending]);

    const thisComputer: MachineAddThisComputer = !isActiveHome ? { kind: 'needsAuth' }
        : preflight.checking ? { kind: 'checking' }
        : preflight.serverMismatch ? { kind: 'onAnotherHome', otherHomeName: preflight.thisComputerConnection?.daemonHomeLabel ?? null }
        : preflight.needsAuth || preflight.accountMismatch ? { kind: 'needsAuth' }
        : preflight.pairingRequired ? { kind: 'pairingRequired' }
        : { kind: 'ready', machineName: resolveLocalDeviceLabel({ deviceName: Device.deviceName, platform: Platform.OS }) ?? t('machineAdd.newMachine'), platformLabel: formatOSPlatform(Device.osName ?? detectedOs ?? Platform.OS) };
    const snapshot = draft.path === 'ssh' ? sshSnapshot : localTask.activeTaskSnapshot;
    const handle = draft.path === 'ssh' ? draft.sshTask : draft.thisComputerTask;
    const localPrompt = resolveThisComputerSetupPrompt(readLatestSystemTaskPrompt(localTask.activeTaskSnapshot));
    const steps: readonly MachineAddStep[] = React.useMemo(() => {
        if (draft.path === 'ssh') {
            const items = buildRemoteSshChecklistItems({ mode: 'remoteMachine' });
            const execution = mapRemoteSshTaskToChecklistExecution({ snapshot, items, selectedIds: items.map((item) => item.id), errorTitle: t('machineAdd.failed') });
            return items.map((item): MachineAddStep => ({ id: item.id, label: item.title, elapsedMs: null, state: execution[item.id]?.status === 'error' ? 'failed' : execution[item.id]?.status === 'running' ? 'running' : execution[item.id]?.status === 'done' ? 'done' : 'pending' }));
        }
        const items = buildThisComputerSetupStageModel({ preflight, prompt: localPrompt });
        const execution = mapThisComputerSetupExecutionToStages(snapshot, items.flatMap((item) => item.children?.map((child) => child.id) ?? []));
        return items.map((item): MachineAddStep => ({ id: item.id, label: item.title, elapsedMs: null, state: execution[item.id]?.status === 'error' ? 'failed' : execution[item.id]?.status === 'running' ? 'running' : execution[item.id]?.status === 'done' ? 'done' : 'pending' }));
    }, [draft.path, localPrompt, preflight, snapshot]);
    const taskError = snapshot?.result && !snapshot.result.ok ? snapshot.result.error : null;
    const failure = taskError || handle?.startError ? { title: t('machineAdd.failed'),
        body: taskError ? resolveSystemTaskFailureMessage(taskError) ?? t('settings.systemTaskStartFailed') : handle?.startError ?? t('settings.systemTaskStartFailed'), details: null,
        onFreePlace: taskError && isMachineLimitRefusal(taskError) ? () => {
            fireAndForget(import('@/components/plans/limits/MachinesLimitSheet').then(sheet => sheet.showMachinesLimitSheet(serverId)), { tag: 'MachineAdd.freePlace' });
        } : null,
    } : null;
    const run = handle ? { kind: draft.path === 'ssh' ? 'ssh' as const : 'thisComputer' as const, running: handle.starting || Boolean(snapshot && !snapshot.result), steps, failure, prompt: draft.path === 'ssh' ? sshPrompt : localPrompt } : null;
    // Over SSH the command is also the app's "Run it yourself" fallback beside Connect and install.
    const commands = React.useMemo(() => !noAvailableCommand && (chosen?.runs === 'command' || chosen?.id === 'ssh') && profile ? Object.fromEntries(
        MACHINE_ADD_COMMAND_OS.map(os => {
            const target = commandTargets[os];
            return [os, target.kind === 'unavailable' ? null : buildMachineAddCommand({ ...homeTarget, os,
                ...(chosen.id === 'ssh' ? { kind: 'sshMachine', sshDraft: draft.sshDraft } : { kind: 'joinHome' }),
            }, target)];
        }),
    ) as Record<MachineAddCommandOs, string | null> : null, [chosen, commandTargets, homeTarget, draft.sshDraft, profile, noAvailableCommand]);
    const arrived = progress.machine ? { machineId: progress.machine.id, name: arrivedName ?? getMachineDisplayName(progress.machine, []),
        facts: [formatOSPlatform(progress.machine.metadata?.platform), progress.machine.metadata?.arch].filter(Boolean).join(' · '),
        remoteHostSaveFailure: draft.path === 'ssh' ? draft.sshTask?.remoteHostSaveFailure : undefined,
        next: options.startedFrom === 'picker' ? 'picker' as const : options.startedFrom === 'machines' ? 'machine' as const : 'session' as const,
    } : null;
    const respondSsh = React.useCallback((answer: z.infer<typeof MachineAddSshAnswerSchema>) => {
        if (!isActiveHome) return;
        const handle = readMachineAddFlowDraft().sshTask;
        if (!handle?.taskId || sshActions.approval.approvalPending) return;
        void sshActions.execute('machines.add.ssh.respond', { taskId: handle.taskId, answer }).then(result => {
            if (!result.ok) recordSshError(result);
        }).catch(recordSshError);
    }, [isActiveHome, recordSshError, sshActions.execute, sshActions.approval.approvalPending]);
    const cancel = React.useCallback(async () => {
        if (sshActions.approval.approvalPending) return false;
        if (!await cancelMachineAddThroughActions(sshActions.execute, readMachineAddFlowDraft().path === 'ssh' ? 'ssh' : 'thisComputer')) return false;
        updateMachineAddFlowDraft(draft => ({ ...draft, startedAtMs: null, baseline: null }));
        return true;
    }, [sshActions.execute, sshActions.approval.approvalPending]);
    const discard = React.useCallback(() => sshActions.approval.approvalPending ? Promise.resolve(false)
        : discardMachineAddThroughActions(sshActions.execute), [sshActions.execute, sshActions.approval.approvalPending]);
    const continueSshPrompt = React.useCallback(() => {
        if (!sshPrompt) return;
        switch (sshPrompt.kind) {
            case 'administrator.establish': respondSsh({ kind: sshPrompt.kind, promptId: sshPrompt.promptId }); break;
            case 'ssh.password': respondSsh({ kind: sshPrompt.kind }); break;
            case 'ssh.trustHost': case 'ssh.replaceHostKey': respondSsh({ kind: sshPrompt.kind, trusted: true }); break;
            case 'auth.approveRemoteProvisioning': respondSsh({ kind: sshPrompt.kind, approved: true }); break;
            case 'daemon.replaceRemoteBackgroundServices': respondSsh({ kind: sshPrompt.kind, replaceExistingServices: true }); break;
            case 'releaseChannel.switchDefaultForSetup': respondSsh({ kind: sshPrompt.kind, switchDefaultReleaseChannel: true }); break;
        }
    }, [respondSsh, sshPrompt]);
    return {
        serverId, homeName: resolveHomeDisplayName(profile) ?? t('settingsAccount.thisHome'), paths, path: draft.path,
        choosePath, os: draft.os, detectedOs, setOs: (os: MachineAddCommandOs) => update((current) => ({ ...current, os })), commands, commandInstallsFromHome, remoteHomeUnavailable, commandUnavailableMessage, commandUnavailableDetails, commandUnavailableNeedsHomeAddress, commandUnavailableLinkJoins,
        ssh: { draft: draft.sshDraft, setDraft, ready: sshReady, draftReady: sshDraftReady,
            hostError: taskError && ['connection-failed', 'network-captive-portal'].includes(taskError.code) ? t('machineAdd.cannotReachHost') : null,
            suggestions, supportedAuthModes: getMachineAddSshSupportedAuthModes(runner),
            privateKeyMaterial: draft.sshDraft.privateKeyMaterial ?? '', setPrivateKeyMaterial: (value: string) => update((current) => ({ ...current, sshDraft: { ...current.sshDraft, privateKeyMaterial: value, savedHostId: null } })),
        },
        thisComputer, run, approval: sshActions.approval,
        watch: { status: draft.startedAtMs === null ? 'idle' as const : arrived ? 'arrived' as const : 'watching' as const, startedAtMs: draft.startedAtMs, notSeeing: draft.startedAtMs !== null && !arrived && notSeeing },
        arrived, draftRow: progress.row, certificateFilesNeeded: homeCertificate.binding !== null || homeTarget.certificateSignIn === true, startThisComputer,
        resolveOnAnotherHome: (choice: 'move' | 'keep') => choice === 'move' ? startThisComputer() : choosePath('anotherComputer'),
        startSsh, startWatching, retry: () => {
            if (hasRunningTask()) return;
            update((current) => ({ ...current, baseline: null, startedAtMs: null }));
            if (chosen?.runs === 'command') startWatching(); else if (draft.path === 'ssh') startSsh(); else startThisComputer();
        },
        cancel, discard,
        addAnother: async () => {
            if (!await discard()) return;
            update((current) => ({ ...current, serverId, os: detectedOs ?? current.os, path: resolveMachineAddInitialPath(paths, undefined, true),
                sshDraft: createDefaultSshCredentialsDraft(runner.mode === 'native' ? 'password' : 'agent'),
            }));
        },
        continueSshPrompt, declineSshPrompt: () => {
            if (sshPrompt?.kind === 'daemon.replaceRemoteBackgroundServices') respondSsh({ kind: sshPrompt.kind, replaceExistingServices: false });
            else if (sshPrompt?.kind === 'releaseChannel.switchDefaultForSetup') respondSsh({ kind: sshPrompt.kind, switchDefaultReleaseChannel: false });
            else cancel();
        },
    };
}
