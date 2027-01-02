import * as React from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui/text/Text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { Modal } from '@/modal';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import type { SshCredentialsDraft } from '@/components/ssh/SshCredentialsFields';
import { useRemoteSshBootstrapTask, type RemoteSshBootstrapFormState } from '@/components/systemTasks/remoteSshBootstrap/useRemoteSshBootstrapTask';
import type { input as SchemaInput } from 'zod';
import type { PersonalHomeCreateInputSchema } from '@happier-dev/protocol/actions/specs/machineConnection';
import type { PersonalHomeSshDraftSecrets } from '@/components/personalHome/bootstrap/personalHomeCreateAction';
import type { SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import type { SystemTaskRunState, SystemTaskRunner } from '@/components/systemTasks/types';
import type { PlanChecklistItem } from '@/components/systemTasks/planChecklist';
import { usePlanChecklistController } from '@/components/systemTasks/planChecklist/usePlanChecklistController';
import type { ValueFieldSelectItem } from '@/components/ui/forms/ValueFieldSelect';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useRemoteHostCatalogSnapshot } from '@/sync/store/settings/remoteHostCatalogSnapshot';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { withRemoteHostSshConfig } from '@/sync/ops/remoteHosts/remoteHostOperations';
import { startAdmittedRemoteHostSystemTask } from '@/components/settings/remoteHosts/remoteHostTaskOperations';
import { getSystemTasksRunner } from '@/components/systemTasks/systemTasksRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { parseSshTarget } from '@happier-dev/protocol/ssh/sshTarget';
import type { RelayAccessTaskTarget } from '@happier-dev/cli-common/systemTasks';
import type { RelayAccessControlOptions } from '@/components/settings/server/relayAccess/useRelayAccessControl';
import type { RemoteHost } from '@/sync/domains/remoteHosts/remoteHostModel';
import { getRemoteHostLocalOverridesStore } from '@/sync/domains/remoteHosts/remoteHostLocalOverrides';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { applyConfiguredSshHostSuggestionToDraft, createDefaultSshCredentialsDraft, isSshCredentialsDraftReady, parseSshPortNumber } from '@/components/ssh/sshCredentialsDraft';
import { filterConfiguredSshHostSuggestions, type SshConfiguredHostSuggestion } from '@/components/ssh/filterConfiguredSshHostSuggestions';
import { useConfiguredSshHostSuggestions } from '@/components/ssh/useConfiguredSshHostSuggestions';
import { SshConfiguredHostPicker, SshHostChip } from '@/components/ssh/SshConfiguredHostPicker';
import { useWideStepColumn } from '@/components/onboarding/unauthShell/stepBack';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { adoptCreatedPersonalHome } from '@/components/systemTasks/remoteSshBootstrap/remoteSshBootstrapTask';

import { buildRemoteSshChecklistItems, reportsRemoteHomeSteps } from './buildRemoteSshChecklistItems';
import { mapRemoteSshTaskToChecklistExecution } from './mapRemoteSshTaskToChecklistExecution';
import { getRemoteSshChecklistCopy } from './copy';
import type { RemoteSshChecklistMode, RemoteSshChecklistPhase } from './types';
import { remoteSshChecklistStyles } from './styles';
import { RemoteSshChecklistPromptCard } from './RemoteSshChecklistPromptCard';
import { useSshHostKeyTrustSheet } from '@/components/ssh/SshHostKeyTrustSheet';
import { RemoteSshChecklistCredentialsPhase } from './RemoteSshChecklistCredentialsPhase';
import { RemoteSshChecklistPlanPhase } from './RemoteSshChecklistPlanPhase';
import { RemoteSshHomeAppSignIn, type RemoteSshAppSignInProgress } from './RemoteSshHomeAppSignIn';
import { RemoteSshChecklistExecutionPhase } from './RemoteSshChecklistExecutionPhase';
import { RemoteSshChecklistCompletePhase } from './RemoteSshChecklistCompletePhase';
import { resolveRemoteSshBootstrapFormState, buildRemoteSshBootstrapFormStateFromSshConfig } from './resolveRemoteSshBootstrapFormState';
import { persistRemoteHostAfterRemoteSshCompletion } from './persistRemoteHostAfterRemoteSshCompletion';

type PersonalHomeSshInput = Extract<SchemaInput<typeof PersonalHomeCreateInputSchema>, { method: 'ssh' }>;

const SAVED_REMOTE_HOST_NEW_ID = '__new__';
const EMPTY_REMOTE_HOSTS: readonly RemoteHost[] = [];

function buildRemoteHostDraftFromHost(remoteHost: RemoteHost): SshCredentialsDraft {
    const parsed = parseSshTarget(remoteHost.ssh.target);
    const username = String(parsed.username ?? '').trim();
    const host = String(parsed.host ?? '').trim();
    const port = typeof remoteHost.ssh.port === 'number' && Number.isFinite(remoteHost.ssh.port) ? String(remoteHost.ssh.port) : '';
    const authMode = remoteHost.ssh.authMode;

    const identityFilePath = (() => {
        try {
            const overrides = getRemoteHostLocalOverridesStore().get(remoteHost.id);
            const value = overrides?.identityFilePath;
            return typeof value === 'string' ? value : '';
        } catch {
            return '';
        }
    })();

    return {
        username,
        host,
        port,
        authMode,
        identityFilePath,
        password: '',
    };
}

function toPlanChecklistItem(
    item: Readonly<{
        id: string;
        title: string;
        subtitle: string;
        satisfied?: boolean;
        selected: boolean;
        disabled: boolean;
        optional: boolean;
        details: string;
    }>,
    params: Readonly<{ defaultSelected?: boolean }> = {},
): PlanChecklistItem {
    return {
        id: item.id,
        title: item.title,
        subtitle: item.subtitle,
        satisfied: item.satisfied ?? false,
        disabled: item.disabled,
        defaultSelected: params.defaultSelected ?? item.selected,
        badge: item.optional ? t('common.optional') : undefined,
        details: item.details,
    };
}

function buildRelayAccessTargetFromResolvedFormState(params: Readonly<{
    sshUsername: string;
    sshHost: string;
    sshPort: string;
    sshAuth: 'agent' | 'keyfile' | 'password';
    sshPassword: string;
    identityFilePath: string;
    addressOnly?: boolean;
}>): RelayAccessTaskTarget | null {
    const username = params.sshUsername.trim();
    const host = params.sshHost.trim();
    if (!host) {
        return null;
    }

    const target = username ? `${username}@${host}` : host;
    const portText = params.sshPort.trim();
    const port = parseSshPortNumber(portText);
    const password = params.sshPassword;
    const identityFile = params.identityFilePath.trim();

    if (params.sshAuth === 'keyfile' && !identityFile) {
        return null;
    }
    if (params.sshAuth === 'password' && !password && !params.addressOnly) {
        return null;
    }

    return {
        kind: 'ssh',
        ssh: {
            target,
            auth: params.sshAuth,
            ...(port !== null ? { port } : {}),
            ...(params.sshAuth === 'keyfile' ? { identityFile } : {}),
            ...(params.sshAuth === 'password' && !params.addressOnly ? { password } : {}),
        },
    };
}

/** What a finished set-up over SSH hands on: the machine or Home it made, and how to act on it further. */
export type RemoteSshCompletion = Readonly<{
    machineId: string | null;
    /** The Home it made, saved on this device. */
    home: ServerProfile | null;
    /** Why its saved SSH host is not as asked for, when it is not: the host that shows the result says it there. */
    savedHostNotice: string | null;
    relayAccessTarget: RelayAccessTaskTarget | null;
    relayAccessRemoteHost?: RelayAccessControlOptions['remoteHost'];
    runWithRelayAccessTarget?: <T>(run: (target: RelayAccessTaskTarget, startSpec?: (spec: SystemTaskSpec) => Promise<string>, admittedUpstreamUrl?: string | null) => Promise<T>) => Promise<T>;
    mode: RemoteSshChecklistMode;
}>;

/** The chosen rows, and those a run adds by itself: they are never offered as a choice. */
function withReportedRows(items: readonly PlanChecklistItem[], selectedIds: readonly string[]): readonly string[] {
    return items.filter((item) => selectedIds.includes(item.id) || item.id === 'start_home' || item.id === 'connect_home').map((item) => item.id);
}

export const RemoteSshChecklistStep = React.memo(function RemoteSshChecklistStep(props: Readonly<{
    testID?: string;
    mode: RemoteSshChecklistMode;
    relayUrl: string;
    initialDraft?: Partial<SshCredentialsDraft>;
    initialInstallRelayRuntime?: boolean;
    startPersonalHome?: (input: PersonalHomeSshInput, secrets: PersonalHomeSshDraftSecrets) => Promise<string>;
    runner?: SystemTaskRunner;
    onWizardPrimaryChange?: (state: Readonly<{ label: string; disabled: boolean; onPress: (() => void) | (() => Promise<void>) }> | null) => void;
    onWizardBackChange?: (state: Readonly<{ hidden?: boolean; label?: React.ReactNode; onPress?: () => void }> | null) => void;
    onWizardSkipChange?: (state: Readonly<{ hidden?: boolean; label?: React.ReactNode; disabled?: boolean; onPress?: () => void }> | null) => void;
    onRequestAdvance?: () => void;
    onCompleted?: (payload: RemoteSshCompletion) => void;
    /**
     * A host that draws the step's head (the Add a Home sheet) takes each phase's title and subtitle here, and the phases
     * draw none; null while the step is still on its first form (credentials), which the host's own head names.
     */
    onHeadingChange?: (heading: Readonly<{ title: string; subtitle: string }> | null) => void;
}>) {
    // The step's title ("Create a Personal Home on a remote machine") reads on one line in the wide step column.
    useWideStepColumn();
    const styles = remoteSshChecklistStyles;
    const copy = React.useMemo(() => getRemoteSshChecklistCopy(props.mode), [props.mode]);
    const [phase, setPhase] = React.useState<RemoteSshChecklistPhase>('credentials');
    const [credentialEntryChosen, setCredentialEntryChosen] = React.useState(props.initialDraft != null);
    const supportedAuthModes = props.runner?.mode === 'native'
        ? (['keyfile', 'password'] as const)
        : undefined;
    const [draft, setDraft] = React.useState<SshCredentialsDraft>(() => ({
        ...createDefaultSshCredentialsDraft(props.runner?.mode === 'native' ? 'password' : 'agent'),
        ...(props.initialDraft ?? {}),
    }));
    const hostScope = useActiveServerAccountScope();
    const writeClipboard = useClipboardWrite(hostScope);
    const hostCatalog = useRemoteHostCatalogSnapshot(hostScope);
    const catalogHosts = hostCatalog?.data ?? EMPTY_REMOTE_HOSTS;
    const runner = props.runner ?? getSystemTasksRunner();
    const [selectedSavedRemoteHostId, setSelectedSavedRemoteHostId] = React.useState<string>(SAVED_REMOTE_HOST_NEW_ID);
    const savedDraftRef = React.useRef<SshCredentialsDraft>(draft);
    const completionHandledRef = React.useRef(false);
    const completionRelayAccessTargetRef = React.useRef<RelayAccessTaskTarget | null>(null);
    const runContextRef = React.useRef<Readonly<{
        selectedSavedRemoteHostId: string;
        saveHost: boolean;
        saveSecretMaterial: boolean;
        scope: ServerAccountScope | null;
        expectedRevision: number | 'absent' | null;
        host: RemoteHost | null;
        lifetime: ReturnType<typeof captureActiveServerAccountScopeLifetime>;
    }> | null>(null);

    React.useEffect(() => {
        if (props.runner?.mode !== 'native') {
            return;
        }
        setDraft((current) => current.authMode === 'agent'
            ? { ...current, authMode: 'password' }
            : current);
    }, [props.runner?.mode]);

    const remoteHostsManagementEnabled = useFeatureEnabled('remoteHosts.management');
    const remoteHostsSecretMaterialEnabled = useFeatureEnabled('remoteHosts.secretMaterial');
    const configuredHostSuggestions = useConfiguredSshHostSuggestions({ runner: props.runner });

    const usableRemoteHosts = React.useMemo(
        () => (remoteHostsManagementEnabled ? catalogHosts : EMPTY_REMOTE_HOSTS),
        [remoteHostsManagementEnabled, catalogHosts],
    );
    const filteredConfiguredHostSuggestions = React.useMemo(() => filterConfiguredSshHostSuggestions({
        suggestions: configuredHostSuggestions.suggestions,
        remoteHosts: usableRemoteHosts,
    }), [configuredHostSuggestions.suggestions, usableRemoteHosts]);
    const hasConfiguredHosts = filteredConfiguredHostSuggestions.length > 0;
    const choosingHost = !credentialEntryChosen && (hasConfiguredHosts || configuredHostSuggestions.loading
        || configuredHostSuggestions.refreshing || configuredHostSuggestions.error !== null);

    const [saveHost, setSaveHost] = React.useState(false);
    const saveHostInitializedRef = React.useRef(false);
    React.useEffect(() => {
        if (saveHostInitializedRef.current) return;
        if (!remoteHostsManagementEnabled) return;
        if (!isDesktopHost()) return;
        setSaveHost(true);
        saveHostInitializedRef.current = true;
    }, [remoteHostsManagementEnabled]);
    const [saveSecretMaterial, setSaveSecretMaterial] = React.useState(false);
    const [privateKeyMaterialDraft, setPrivateKeyMaterialDraft] = React.useState('');
    const [startErrorMessage, setStartErrorMessage] = React.useState<string | null>(null);

    React.useEffect(() => {
        // The secret-material toggle is auth-mode specific; clear it when switching modes.
        // Also clear any pasted private key content when leaving keyfile auth (avoid accidental persistence).
        setSaveSecretMaterial(false);
        if (draft.authMode !== 'keyfile') {
            setPrivateKeyMaterialDraft('');
        }
    }, [draft.authMode]);

    const remoteHostItems = React.useMemo((): ValueFieldSelectItem[] => ([
        { id: SAVED_REMOTE_HOST_NEW_ID, title: t('setupOnboarding.remoteHosts.newHostOption') },
        ...usableRemoteHosts.map((host) => ({
            id: host.id,
            title: host.name,
            subtitle: host.ssh.target,
        })),
    ]), [usableRemoteHosts]);

    const selectedSavedHost = React.useMemo(() => {
        if (selectedSavedRemoteHostId === SAVED_REMOTE_HOST_NEW_ID) return null;
        return usableRemoteHosts.find((host) => host.id === selectedSavedRemoteHostId) ?? null;
    }, [selectedSavedRemoteHostId, usableRemoteHosts]);
    const usingSavedHost = selectedSavedHost != null;

    const handleToggleSaveHost = React.useCallback(() => {
        setSaveHost((current) => {
            const next = !current;
            if (!next) {
                setSaveSecretMaterial(false);
            }
            return next;
        });
    }, []);

    const handleSelectSavedRemoteHostId = React.useCallback((itemId: string) => {
        if (itemId === SAVED_REMOTE_HOST_NEW_ID) {
            setSelectedSavedRemoteHostId(SAVED_REMOTE_HOST_NEW_ID);
            setDraft(savedDraftRef.current);
            return;
        }

        const selected = usableRemoteHosts.find((host) => host.id === itemId) ?? null;
        if (!selected) return;

        if (selectedSavedRemoteHostId === SAVED_REMOTE_HOST_NEW_ID) {
            savedDraftRef.current = draft;
        }

        setSelectedSavedRemoteHostId(itemId);
        setDraft(buildRemoteHostDraftFromHost(selected));
    }, [draft, selectedSavedRemoteHostId, usableRemoteHosts]);

    const handleSelectConfiguredHostSuggestion = React.useCallback((suggestion: SshConfiguredHostSuggestion) => {
        setCredentialEntryChosen(true);
        setSelectedSavedRemoteHostId(SAVED_REMOTE_HOST_NEW_ID);
        setDraft((current) => {
            const next = applyConfiguredSshHostSuggestionToDraft(current, suggestion);
            savedDraftRef.current = next;
            return next;
        });
    }, []);

    const [appSignInProgress, setAppSignInProgress] = React.useState<RemoteSshAppSignInProgress | null>(null);
    const {
        activeTaskId,
        activeTaskSnapshot,
        adoptTask,
        appSignInApproved,
        appSignInPrompt,
        answerPasswordPrompt,
        cancel,
        completedMachineId,
        continueAfterPrompt,
        declinePrompt,
        isStarting,
        prompt,
        resetPromptResolution,
        start,
    } = useRemoteSshBootstrapTask({
        ...(props.runner ? { runner: props.runner } : {}),
        relayUrl: props.relayUrl,
        serviceMode: props.mode === 'remoteRelayHost' ? 'none' : 'user',
        intent: props.mode === 'remoteRelayHost' ? 'personalHome.create' : 'machineSetup',
        signInInvokingApp: props.mode === 'remoteRelayHost' && runner.mode === 'tauri',
    });

    const runWithRemoteSshFormStateForExecution = React.useCallback(async <T,>(installRelayRuntime: boolean,
        run: (form: RemoteSshBootstrapFormState, startSpec?: (spec: SystemTaskSpec) => Promise<string>) => Promise<T>): Promise<T> => {
        if (selectedSavedRemoteHostId !== SAVED_REMOTE_HOST_NEW_ID) {
            if (!hostScope || !selectedSavedHost || !hostCatalog || hostCatalog.stale || hostCatalog.catalog.status !== 'ready'
                || hostCatalog.catalog.cleanup === 'pending' || typeof hostCatalog.catalog.revision !== 'number') {
                throw new Error('remote_host_catalog_unavailable');
            }
            const account = await captureLazyActionAccountContext(hostScope.serverId);
            try {
                if (account.accountId !== hostScope.accountId) throw new Error('action_account_scope_changed');
                return await withRemoteHostSshConfig(account, { hostId: selectedSavedHost.id, expectedRevision: hostCatalog.catalog.revision },
                    async ({ config, assertCurrent }) => {
                        const form = buildRemoteSshBootstrapFormStateFromSshConfig({ config: config.value, draft, installRelayRuntime });
                        assertCurrent();
                        return run(form, async spec => (await startAdmittedRemoteHostSystemTask({ runner, assertCurrent }, spec)).taskId);
                    });
            } finally { account.dispose(); }
        }
        const form = await resolveRemoteSshBootstrapFormState({
            draft,
            usingSavedHost,
            selectedSavedHost,
            privateKeyMaterialDraft,
            saveSecretMaterial,
            installRelayRuntime,
            remoteHostsSecretMaterialEnabled,
        });
        return run(form);
    }, [
        draft,
        privateKeyMaterialDraft,
        remoteHostsSecretMaterialEnabled,
        saveSecretMaterial,
        selectedSavedHost,
        usingSavedHost,
        selectedSavedRemoteHostId,
        hostCatalog,
        hostScope,
        runner,
    ]);

    const homeStepsReported = reportsRemoteHomeSteps(activeTaskSnapshot);
    const items = React.useMemo(() => buildRemoteSshChecklistItems({
        mode: props.mode,
        homeStepsReported,
    }), [homeStepsReported, props.mode]);
    const planItems = React.useMemo(() => items.map((item) => toPlanChecklistItem(item, {
        defaultSelected: item.id === 'install_relay_runtime'
            ? Boolean(props.initialInstallRelayRuntime ?? true)
            : undefined,
    })), [items, props.initialInstallRelayRuntime]);

    type RemoteSshChecklistExecutionPlan = Readonly<{ installRelayRuntime: boolean }>;

    const buildExecutionPlan = React.useCallback((selectedIds: readonly string[]): RemoteSshChecklistExecutionPlan => ({
        installRelayRuntime: selectedIds.includes('install_relay_runtime'),
    }), []);

    const { startPersonalHome } = props;
    const startAdmittedPersonalHome = React.useCallback(async () => {
        if (!startPersonalHome) throw new Error('action_account_scope_changed');
        let input: PersonalHomeSshInput;
        if (usingSavedHost) {
            const revision = runContextRef.current?.expectedRevision;
            if (typeof revision !== 'number') throw new Error('remote_host_catalog_unavailable');
            input = { method: 'ssh', savedHostId: selectedSavedHost.id, expectedHostRevision: revision };
        } else {
            const username = draft.username.trim();
            const port = parseSshPortNumber(draft.port.trim());
            const identityFilePath = draft.identityFilePath.trim();
            input = {
                method: 'ssh', host: draft.host.trim(), authMode: draft.authMode,
                ...(username ? { username } : {}), ...(port !== null ? { port } : {}),
                ...(identityFilePath ? { identityFilePath } : {}),
            };
        }
        return startPersonalHome(input, { password: draft.password, privateKey: privateKeyMaterialDraft });
    }, [draft, privateKeyMaterialDraft, selectedSavedHost, startPersonalHome, usingSavedHost]);

    const runExecutionPlan = React.useCallback(async (
        plan: RemoteSshChecklistExecutionPlan,
        _publishSnapshot: (snapshot: SystemTaskRunState | null) => void,
    ) => {
        if (startPersonalHome) {
            adoptTask(await startAdmittedPersonalHome());
            return;
        }
        await runWithRemoteSshFormStateForExecution(plan.installRelayRuntime, async (formState, startSpec) => {
            completionRelayAccessTargetRef.current = buildRelayAccessTargetFromResolvedFormState({ ...formState, addressOnly: true });
            await start(formState, startSpec);
        });
    }, [adoptTask, runWithRemoteSshFormStateForExecution, start, startAdmittedPersonalHome, startPersonalHome]);

    const mapExecutionSnapshotToRowState = React.useCallback((
        snapshot: SystemTaskRunState | null,
        runItems: readonly PlanChecklistItem[],
        selectedIds: readonly string[],
    ) => mapRemoteSshTaskToChecklistExecution({
        snapshot,
        items,
        selectedIds: withReportedRows(runItems, selectedIds),
        errorTitle: t('common.error'),
    }), [items]);

    const normalizePlanSelection = React.useCallback((selectedIds: readonly string[], nextItems: readonly PlanChecklistItem[]) => {
        return nextItems
            .filter((item) => selectedIds.includes(item.id) && !(item.satisfied && item.disabled))
            .map((item) => item.id);
    }, []);

    const checklist = usePlanChecklistController<RemoteSshChecklistExecutionPlan, SystemTaskRunState | null>({
        items: planItems,
        normalizeSelectedIds: normalizePlanSelection,
        buildExecutionPlan,
        runExecutionPlan,
        mapExecutionSnapshotToRowState,
        onCancelExecution: cancel,
    });

    const runSelectedIds = React.useMemo(() => withReportedRows(planItems, checklist.selectedIds), [checklist.selectedIds, planItems]);
    const installRelayRuntimeSelected = React.useMemo(
        () => checklist.selectedIds.includes('install_relay_runtime'),
        [checklist.selectedIds],
    );

    React.useEffect(() => {
        if (phase !== 'execution') {
            return;
        }
        checklist.publishSnapshot(activeTaskSnapshot);
    }, [activeTaskSnapshot, checklist.publishSnapshot, phase]);

    const currentAppSignIn = appSignInProgress?.taskId === activeTaskId ? appSignInProgress : null;
    React.useEffect(() => {
        if (phase !== 'execution' || (appSignInApproved && currentAppSignIn?.pending)) {
            return;
        }
        const taskResult = activeTaskSnapshot?.result;
        if (taskResult?.ok && !completionHandledRef.current) {
            completionHandledRef.current = true;
            const currentRun = runContextRef.current;
            const relayAccessRemoteHost = currentRun?.host && currentRun.scope && typeof currentRun.expectedRevision === 'number'
                ? { scope: currentRun.scope, hostId: currentRun.host.id, expectedRevision: currentRun.expectedRevision }
                : undefined;
            const completion = {
                machineId: completedMachineId,
                relayAccessTarget: completionRelayAccessTargetRef.current,
                relayAccessRemoteHost,
                runWithRelayAccessTarget: relayAccessRemoteHost ? undefined : async <T,>(run: (target: RelayAccessTaskTarget,
                    startSpec?: (spec: SystemTaskSpec) => Promise<string>, admittedUpstreamUrl?: string | null) => Promise<T>): Promise<T> => {
                    return runWithRemoteSshFormStateForExecution(installRelayRuntimeSelected, async form => {
                        const target = buildRelayAccessTargetFromResolvedFormState(form);
                        if (!target) throw new Error('relay_access_target_unavailable');
                        return run(target);
                    });
                },
                mode: props.mode,
            } as const;

            const homeName = currentRun?.host?.name ?? draft.host.trim();
            const homeReady = currentAppSignIn ? Promise.resolve(currentAppSignIn.home) : adoptCreatedPersonalHome(taskResult, homeName);
            const persistence = homeReady.then(async home => ({ home, result: await persistRemoteHostAfterRemoteSshCompletion({
                managementEnabled: remoteHostsManagementEnabled,
                secretMaterialEnabled: remoteHostsSecretMaterialEnabled,
                scope: currentRun?.scope ?? null,
                expectedRevision: currentRun?.expectedRevision ?? null,
                host: currentRun?.host ?? undefined,
                assertCurrent: () => { if (currentRun?.scope && !currentRun.lifetime?.isCurrent()) throw new Error('action_account_scope_changed'); },
                selectedSavedRemoteHostId,
                runContext: currentRun,
                newHostSentinelId: SAVED_REMOTE_HOST_NEW_ID,
                draft,
                privateKeyMaterialDraft,
                completion: {
                    machineId: completion.machineId,
                    relayRuntimeUrl: null,
                    home,
                },
            }) }));
            persistence.then(
                ({ home, result }) => {
                    // Signed out there is no Account to keep a host in, so nothing failed.
                    const savedHostNotice = result.ok || !remoteHostsManagementEnabled || !currentRun?.scope ? null
                        : currentRun.host ? t('setupOnboarding.remoteSshChecklist.savedHostNotUpdated', { host: currentRun.host.name })
                            : currentRun.saveHost ? t('setupOnboarding.remoteSshChecklist.hostNotSaved') : null;
                    setStartErrorMessage(savedHostNotice);
                    setPhase('complete');
                    if (result.ok && result.localOverrides !== 'retired' && currentRun?.scope) {
                        setDraft(current => ({ ...current, password: '' }));
                        setPrivateKeyMaterialDraft('');
                        props.onCompleted?.({ ...completion, home, savedHostNotice, runWithRelayAccessTarget: undefined,
                            relayAccessRemoteHost: { scope: currentRun.scope, hostId: result.hostId, expectedRevision: result.revision } });
                    } else {
                        props.onCompleted?.({ ...completion, home, savedHostNotice });
                    }
                },
                (error: unknown) => {
                    completionHandledRef.current = false;
                    setStartErrorMessage(error instanceof Error
                        ? error.message
                        : t('setupOnboarding.remoteSshChecklist.continueFailed'));
                },
            );
        }
    }, [
        activeTaskSnapshot?.result,
        appSignInApproved,
        completedMachineId,
        currentAppSignIn,
        draft,
        phase,
        privateKeyMaterialDraft,
        props.mode,
        props.onCompleted,
        remoteHostsManagementEnabled,
        remoteHostsSecretMaterialEnabled,
        runWithRemoteSshFormStateForExecution,
        installRelayRuntimeSelected,
        selectedSavedRemoteHostId,
    ]);

    const handleStartExecution = React.useCallback(async () => {
        setStartErrorMessage(null);
        resetPromptResolution();
        completionHandledRef.current = false;
        runContextRef.current = {
            selectedSavedRemoteHostId,
            saveHost,
            saveSecretMaterial,
            scope: hostScope,
            expectedRevision: hostCatalog && !hostCatalog.stale && hostCatalog.catalog.status === 'ready' && hostCatalog.catalog.cleanup !== 'pending'
                ? hostCatalog.catalog.revision : null,
            host: selectedSavedHost,
            lifetime: captureActiveServerAccountScopeLifetime(),
        };
        setPhase('execution');
        try {
            await checklist.continue();
        } catch (error) {
            setStartErrorMessage(error instanceof Error ? error.message : t('setupOnboarding.remoteSshChecklist.startFailed'));
            setPhase('plan');
            checklist.resetToSelect();
        }
    }, [
        checklist.continue,
        checklist.resetToSelect,
        completionHandledRef,
        resetPromptResolution,
        saveHost,
        saveSecretMaterial,
        selectedSavedRemoteHostId,
        selectedSavedHost,
        hostScope,
        hostCatalog,
    ]);

    const handleContinueAfterPrompt = React.useCallback(async () => {
        if (!prompt) return;
        setStartErrorMessage(null);
        try {
            await runWithRemoteSshFormStateForExecution(installRelayRuntimeSelected, async (formState, startSpec) => {
                if (prompt.kind === 'ssh.password') {
                    await answerPasswordPrompt(formState);
                    return;
                }
                await continueAfterPrompt(formState, startPersonalHome ? startAdmittedPersonalHome : startSpec);
            });
        } catch (error) {
            setStartErrorMessage(error instanceof Error ? error.message : t('setupOnboarding.remoteSshChecklist.continueFailed'));
        }
    }, [
        answerPasswordPrompt,
        continueAfterPrompt,
        installRelayRuntimeSelected,
        prompt,
        runWithRemoteSshFormStateForExecution,
        startAdmittedPersonalHome,
        startPersonalHome,
    ]);

    const handleCopyDiagnostics = React.useCallback(async (itemId: string): Promise<boolean> => {
        const item = items.find((entry) => entry.id === itemId);
        const execution = checklist.executionById[itemId];
        if (!item || !execution) {
            return false;
        }

        const lines = [
            `Remote SSH checklist diagnostics (${props.mode})`,
            `Item: ${item.title}`,
            `Status: ${execution.status}`,
            item.details,
            ...execution.logs.map((entry) => entry.message),
            execution.error?.message ? `Error: ${execution.error.message}` : null,
        ].filter((line): line is string => Boolean(line && line.trim().length > 0));

        const copied = await writeClipboard(lines.join('\n'));
        if (!copied) {
            await Modal.alert(t('common.error'), t('textSelection.failedToCopy'));
            return false;
        }
        return true;
    }, [checklist.executionById, items, props.mode, writeClipboard]);

    const runEnded = activeTaskSnapshot?.result != null;
    const runFailed = runEnded && !activeTaskSnapshot?.result?.ok;
    React.useEffect(() => {
        // Without password sign-in the form can't show a password typed for a server's question, so an ended run
        // doesn't leave it behind for the next one to send by itself.
        if (runFailed && draft.authMode !== 'password' && draft.password) setDraft((current) => ({ ...current, password: '' }));
    }, [draft.authMode, draft.password, runFailed]);
    const returnToPlan = React.useCallback(() => {
        setStartErrorMessage(null);
        adoptTask(null);
        checklist.resetToSelect();
        setPhase('plan');
    }, [adoptTask, checklist.resetToSelect]);
    /** A running setup is stopped and stays on screen until it ended; an ended one goes back to its plan. */
    const cancelPrompt = React.useCallback(() => {
        if (runEnded) returnToPlan();
        else cancel();
    }, [cancel, returnToPlan, runEnded]);

    // A server's host key is asked in the one trust sheet (lab af-ssh Kp), never inline: Trust continues
    // setup with that key, and backing out stops it, as the footer's Cancel did.
    const hostKeyPrompt = prompt && (prompt.kind === 'ssh.trustHost' || prompt.kind === 'ssh.replaceHostKey') ? prompt : null;
    useSshHostKeyTrustSheet(hostKeyPrompt ? { host: hostKeyPrompt.host, keyType: hostKeyPrompt.keyType,
        fingerprint: hostKeyPrompt.fingerprint, existingFingerprint: hostKeyPrompt.existingFingerprint } : null,
    (trusted) => { if (trusted) void handleContinueAfterPrompt(); else cancelPrompt(); });

    const promptBlock = prompt && !hostKeyPrompt ? (
        <RemoteSshChecklistPromptCard
            testID={props.testID ? `${props.testID}-prompt-password` : 'remote-ssh-checklist-prompt-password'}
            prompt={prompt}
            password={draft.password}
            isStarting={isStarting}
            onChangePassword={(nextPassword) => {
                setDraft((current) => ({ ...current, password: nextPassword }));
            }}
        />
    ) : null;

    const requestAdvanceRef = React.useRef(props.onRequestAdvance);
    React.useEffect(() => {
        requestAdvanceRef.current = props.onRequestAdvance;
    }, [props.onRequestAdvance]);

    React.useEffect(() => {
        if (phase === 'credentials') {
            props.onWizardBackChange?.(!choosingHost && hasConfiguredHosts
                ? { onPress: () => setCredentialEntryChosen(false) }
                : null);
            props.onWizardSkipChange?.(null);

            const credentialsReady = selectedSavedRemoteHostId !== SAVED_REMOTE_HOST_NEW_ID
                ? true
                : isSshCredentialsDraftReady(draft);
            props.onWizardPrimaryChange?.({
                label: t('common.continue'),
                disabled: choosingHost || !credentialsReady,
                onPress: () => setPhase('plan'),
            });
            return;
        }

        if (phase === 'plan') {
            props.onWizardBackChange?.({
                onPress: () => setPhase('credentials'),
            });
            props.onWizardSkipChange?.(null);
            props.onWizardPrimaryChange?.({
                label: t('common.continue'),
                disabled: !checklist.canContinue,
                onPress: async () => {
                    await handleStartExecution();
                },
            });
            return;
        }

        if (phase === 'complete') {
            props.onWizardBackChange?.({ hidden: true });
            props.onWizardSkipChange?.({ hidden: true });
            props.onWizardPrimaryChange?.({
                label: t('common.continue'),
                disabled: false,
                onPress: requestAdvanceRef.current ?? (() => undefined),
            });
            return;
        }

        // execution
        props.onWizardBackChange?.({ hidden: true });
        // A host key is answered in its sheet; the footer only waits.
        if (prompt && prompt.kind !== 'ssh.trustHost' && prompt.kind !== 'ssh.replaceHostKey') {
            props.onWizardSkipChange?.({
                hidden: false,
                // Declining either setup decision stops setup, so it is a
                // Cancel here exactly as in the SSH and this-computer modals.
                label: t('common.cancel'),
                disabled: isStarting,
                onPress: () => {
                    if (prompt.kind === 'daemon.replaceRemoteBackgroundServices'
                        || prompt.kind === 'releaseChannel.switchDefaultForSetup') {
                        void declinePrompt().catch((error) => {
                            setStartErrorMessage(error instanceof Error ? error.message : t('setupOnboarding.remoteSshChecklist.continueFailed'));
                        });
                        return;
                    }
                    cancelPrompt();
                },
            });

            const primaryLabel = prompt.kind === 'ssh.password'
                ? t('common.continue')
                : prompt.kind === 'auth.approveRemoteProvisioning'
                    ? t('settings.machineSetupRemotePromptApproveAction')
                    : prompt.kind === 'releaseChannel.switchDefaultForSetup'
                        ? t('common.continue')
                    : t('settings.machineSetupRemotePromptReplaceServicesAction');
            const passwordRequired = prompt.kind === 'ssh.password' && draft.password.length === 0;
            props.onWizardPrimaryChange?.({
                label: primaryLabel,
                disabled: isStarting || passwordRequired,
                onPress: async () => {
                    await handleContinueAfterPrompt();
                },
            });
            return;
        }

        props.onWizardSkipChange?.({ hidden: true });
        if (activeTaskSnapshot?.result && !activeTaskSnapshot.result.ok) {
            props.onWizardBackChange?.({ onPress: returnToPlan });
            props.onWizardPrimaryChange?.({
                label: t('common.retry'),
                disabled: isStarting,
                onPress: async () => {
                    setStartErrorMessage(null);
                    resetPromptResolution();
                    await checklist.retry();
                },
            });
            return;
        }
        props.onWizardPrimaryChange?.({
            label: t('common.continue'),
            disabled: true,
            onPress: () => undefined,
        });
    }, [
        activeTaskSnapshot?.result,
        checklist.canContinue,
        checklist.retry,
        choosingHost,
        cancelPrompt,
        declinePrompt,
        draft,
        hasConfiguredHosts,
        handleContinueAfterPrompt,
        handleStartExecution,
        isStarting,
        phase,
        prompt,
        selectedSavedRemoteHostId,
        props.onWizardBackChange,
        props.onWizardPrimaryChange,
        props.onWizardSkipChange,
        resetPromptResolution,
        returnToPlan,
    ]);

    React.useEffect(() => () => {
        props.onWizardPrimaryChange?.(null);
        props.onWizardBackChange?.(null);
        props.onWizardSkipChange?.(null);
    }, [props.onWizardBackChange, props.onWizardPrimaryChange, props.onWizardSkipChange]);

    // The phase drawn below, as its heading: the complete phase only once the run succeeded, else the run's.
    const shownPhase = phase === 'complete' && !activeTaskSnapshot?.result?.ok ? 'execution' : phase;
    const heading = shownPhase === 'credentials' ? null
        : shownPhase === 'plan' ? { title: copy.planTitle, subtitle: copy.planSubtitle }
            : shownPhase === 'execution' ? { title: copy.executionTitle, subtitle: copy.executionSubtitle }
                : { title: copy.completeTitle, subtitle: copy.completeSubtitle };
    const { onHeadingChange } = props;
    const showHeading = onHeadingChange === undefined;
    const headingTitle = heading?.title ?? null;
    const headingSubtitle = heading?.subtitle ?? '';
    React.useLayoutEffect(() => {
        onHeadingChange?.(headingTitle === null ? null : { title: headingTitle, subtitle: headingSubtitle });
    }, [headingSubtitle, headingTitle, onHeadingChange]);
    React.useLayoutEffect(() => (onHeadingChange ? () => onHeadingChange(null) : undefined), [onHeadingChange]);

    if (phase === 'complete' && activeTaskSnapshot?.result?.ok) {
        return (
            <RemoteSshChecklistCompletePhase
                testID={props.testID}
                copy={copy}
                planItems={planItems}
                selectedIds={runSelectedIds}
                savedHostNotice={startErrorMessage}
                showHeading={showHeading}
            />
        );
    }

    if (phase === 'credentials' && choosingHost) {
        const testID = props.testID ?? 'remote-ssh-checklist';
        return <View testID={props.testID} style={styles.root}>
            <SshConfiguredHostPicker
                presentation="suggestions"
                testID={`${testID}-configured-host-picker`}
                {...configuredHostSuggestions}
                suggestions={filteredConfiguredHostSuggestions}
                onRefresh={configuredHostSuggestions.refresh}
                onSelectSuggestion={handleSelectConfiguredHostSuggestion}
                trailingChip={<SshHostChip testID={`${testID}-new-host`} iconName="plus"
                    title={t('setupOnboarding.remoteHosts.newHostOption')} onPress={() => setCredentialEntryChosen(true)} />}
            />
        </View>;
    }

    if (phase === 'credentials') {
        return (
            <RemoteSshChecklistCredentialsPhase
                testID={props.testID}
                copy={copy}
                remoteHostsCount={usableRemoteHosts.length}
                hostPickerItems={remoteHostItems}
                selectedHostPickerId={selectedSavedRemoteHostId}
                onSelectHostPickerId={handleSelectSavedRemoteHostId}
                usingSavedHost={usingSavedHost}
                draft={draft}
                onChangeDraft={(next) => {
                    savedDraftRef.current = next;
                    setDraft(next);
                }}
                supportedAuthModes={supportedAuthModes}
                remoteHostsManagementEnabled={remoteHostsManagementEnabled}
                remoteHostsSecretMaterialEnabled={remoteHostsSecretMaterialEnabled}
                saveHost={saveHost}
                onToggleSaveHost={handleToggleSaveHost}
                saveSecretMaterial={saveSecretMaterial}
                onToggleSaveSecretMaterial={() => setSaveSecretMaterial((current) => !current)}
                privateKeyMaterialDraft={privateKeyMaterialDraft}
                onChangePrivateKeyMaterialDraft={setPrivateKeyMaterialDraft}
            />
        );
    }

    if (phase === 'plan') {
        return (
            <RemoteSshChecklistPlanPhase
                testID={props.testID}
                copy={copy}
                planItems={planItems}
                selectedIds={checklist.selectedIds}
                expandedIds={checklist.expandedIds}
                onToggleItem={checklist.toggleItem}
                onToggleExpanded={checklist.toggleExpanded}
                startErrorMessage={startErrorMessage}
                showHeading={showHeading}
            />
        );
    }

    return (
        <>
            {activeTaskId && appSignInPrompt && (!activeTaskSnapshot?.result || appSignInApproved) ? (
                <RemoteSshHomeAppSignIn
                    key={activeTaskId}
                    taskId={activeTaskId}
                    descriptor={appSignInPrompt.descriptor}
                    awaitingInput={appSignInPrompt.awaitingInput}
                    suggestedName={runContextRef.current?.host?.name ?? draft.host.trim()}
                    runner={runner}
                    onProgress={setAppSignInProgress}
                />
            ) : null}
            <RemoteSshChecklistExecutionPhase
                testID={props.testID}
                copy={copy}
                planItems={planItems}
                executionById={checklist.executionById}
                selectedIds={runSelectedIds}
                expandedIds={checklist.expandedIds}
                onToggleExpanded={checklist.toggleExpanded}
                onCopyDiagnostics={(item) => handleCopyDiagnostics(item.id)}
                promptBlock={promptBlock}
                startErrorMessage={startErrorMessage}
                activeTaskSnapshot={activeTaskSnapshot}
                showHeading={showHeading}
            />
        </>
    );
});
