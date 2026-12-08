import * as React from 'react';
import type { SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';

import type {
    PersonalHomeRelocationDestination,
    PersonalHomeRelocationRecovery,
    PersonalHomeRuntimeControlOperations,
} from '@/components/settings/server/localControl/PersonalHomeRuntimeControlSection';
import { createPersonalHomeRelocationTaskContinuation, resolveRelocationDirectoryPublication,
    type RelocationDirectoryPublication } from './personalHomeRelocationTaskContinuation';
import { isEligiblePersonalHomeRelocationHost } from '@/components/settings/server/localControl/personalHomeRelocationEligibility';
import { runRelayRuntimeUninstallTask } from '@/components/settings/server/localControl/useLocalRelayRuntimeControl';
import { getDefaultSystemTaskRunner } from '@/components/systemTasks';
import { buildRemoteSshManageHostSystemTaskSpec } from '@/components/systemTasks/specs/remoteSsh/buildRemoteSshManageHostSystemTaskSpec';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { randomUUID } from '@/platform/randomUUID';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useLocalRuntimeActionExecution } from '@/components/approvals/useLocalRuntimeActionExecution';
import { useRemoteHostCatalogSnapshot } from '@/sync/store/settings/remoteHostCatalogSnapshot';
import { withRemoteHostSshConfig } from '@/sync/ops/remoteHosts/remoteHostOperations';
import { createUiHomeRuntimeActionClient } from '@/sync/ops/actions/homeRuntimeActionClient';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import {
    findPersonalHomeBootstrapCompletedProfile,
    getAccountServiceEndpointSnapshot,
    listServerProfiles,
    resolveServerProfileScopeId,
    subscribeAccountServiceEndpoint,
    type AccountServiceEndpointV1,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { resolvePreferredPublicReleaseRingLabelForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { isDesktopHost, invokeDesktopHost } from '@/utils/platform/desktopHost';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

/** The uninstall path is also used by journeys that offer no other runtime controls. */
export function usePersonalHomeRuntimeUninstall(
    { requiresAction, execute, runSignedOutDraft }: ReturnType<typeof useLocalRuntimeActionExecution>,
    actionClient?: ReturnType<typeof createUiHomeRuntimeActionClient>,
): () => Promise<void> {
    const runtimeAction = React.useMemo(() => actionClient ?? createUiHomeRuntimeActionClient(undefined, execute), [actionClient, execute]);
    return React.useCallback(async () => {
        await runRelayRuntimeUninstallTask(getDefaultSystemTaskRunner(), requiresAction ? async () => {
            const outcome = await runtimeAction('relay.runtime.uninstall', {});
            if (!('status' in outcome) || outcome.status !== 'task_started') throw new Error('reason' in outcome ? outcome.reason : t('settings.systemTaskStartFailed'));
            return outcome.taskId;
        } : spec => runSignedOutDraft(() => getDefaultSystemTaskRunner().start(spec)));
    }, [runtimeAction, requiresAction, runSignedOutDraft]);
}

function useRelocationDirectoryPublication(enabled: boolean): RelocationDirectoryPublication | null {
    const [endpoint, setEndpoint] = React.useState<AccountServiceEndpointV1 | null>(getAccountServiceEndpointSnapshot);
    const [publication, setPublication] = React.useState<RelocationDirectoryPublication | null>(null);

    React.useEffect(() => subscribeAccountServiceEndpoint(setEndpoint), []);

    React.useEffect(() => {
        let cancelled = false;
        if (!enabled || !endpoint?.url.trim()) {
            setPublication(null);
            return undefined;
        }
        setPublication(null);
        void (async () => {
            const resolved = await resolveRelocationDirectoryPublication(endpoint);
            if (!cancelled) setPublication(resolved);
        })().catch(() => {
            if (!cancelled) setPublication(null);
        });
        return () => {
            cancelled = true;
        };
    }, [enabled, endpoint]);

    return publication;
}

export type PersonalHomeRuntimeOperations = Readonly<{
    /** This desktop's Personal Home profile (the receipt written at setup), when exactly one exists. */
    personalHomeProfile: ServerProfile | null;
    operations: PersonalHomeRuntimeControlOperations;
    searchApproval: ReturnType<typeof useMountedActionExecution>['approval'];
    approvalServerId: string;
}>;

/**
 * The operations the Personal Home runtime section runs on the desktop that hosts it: backups,
 * restore, relocation to a Remote host, search repair, logs and data location, uninstall (plan
 * `2026-09-26-home-owner-console` §3.7, AM-3 — one composition, rendered by the Home console's
 * Runtime and Data pages). Runtime-scoped operations follow the managed runtime itself; only
 * profile-scoped ones (search repair, relocation, profile removal) need the Personal Home receipt.
 */
export function usePersonalHomeRuntimeOperations(params: Readonly<{
    /** Removes the saved profile from this app; offered only where the surface owns profile removal. */
    removeProfile?: (profile: ServerProfile) => Promise<void>;
    /** The saved profiles the surface already holds; defaults to the profile store. */
    profiles?: readonly ServerProfile[];
    actionScope?: ServerAccountScope;
}> = {}): PersonalHomeRuntimeOperations {
    const { removeProfile, profiles } = params;
    const profilesGeneration = useServerProfilesGeneration();
    const personalHomeProfile = React.useMemo(
        () => findPersonalHomeBootstrapCompletedProfile(profiles ?? listServerProfiles()),
        [profiles, profilesGeneration],
    );
    const searchAction = useMountedActionExecution(params.actionScope ?? (personalHomeProfile ? resolveServerProfileScopeId(personalHomeProfile) : null));
    const runtimeExecution = useLocalRuntimeActionExecution(params.actionScope);
    const runtimeAction = React.useMemo(() => createUiHomeRuntimeActionClient(undefined, runtimeExecution.execute),
        [runtimeExecution.execute]);
    const uninstallRuntime = usePersonalHomeRuntimeUninstall(runtimeExecution, runtimeAction);
    // Relocation already admits the saved-host catalog's explicit captured scope.
    const relocationAction = React.useMemo(() => createUiHomeRuntimeActionClient(), []);
    const hostScope = useActiveServerAccountScope();
    const hostCatalog = useRemoteHostCatalogSnapshot(hostScope);
    const remoteHostsManagementEnabled = useFeatureEnabled('remoteHosts.management');
    const remoteHostsSecretMaterialEnabled = useFeatureEnabled('remoteHosts.secretMaterial');
    const relocationDirectoryPublication = useRelocationDirectoryPublication(personalHomeProfile !== null);
    const eligibleRelocationHosts = React.useMemo(
        () => (remoteHostsManagementEnabled ? (hostCatalog?.data ?? []).filter((host) => (
            isEligiblePersonalHomeRelocationHost(host, remoteHostsSecretMaterialEnabled)
        )) : []),
        [remoteHostsManagementEnabled, hostCatalog?.data, remoteHostsSecretMaterialEnabled],
    );
    const relocationDestinations = React.useMemo<readonly PersonalHomeRelocationDestination[]>(
        () => eligibleRelocationHosts.map((host) => ({
                id: host.id,
                title: host.name,
                subtitle: host.ssh.target,
            })),
        [eligibleRelocationHosts],
    );
    const prepareRelocation = React.useCallback(async (
        destinationId: string,
        recovery?: PersonalHomeRelocationRecovery,
    ) => {
        if (!personalHomeProfile?.serverIdentityId) {
            throw new Error(t('errors.operationFailed'));
        }
        const destination = eligibleRelocationHosts.find((host) => host.id === destinationId);
        if (!destination) {
            throw new Error(t('errors.operationFailed'));
        }
        if (!hostScope || !hostCatalog || hostCatalog.stale || hostCatalog.catalog.status !== 'ready' || hostCatalog.catalog.cleanup === 'pending'
            || typeof hostCatalog.catalog.revision !== 'number') throw new Error('remote_host_catalog_unavailable');
        const revision = hostCatalog.catalog.revision;
        const channel = resolvePreferredPublicReleaseRingLabelForCurrentApp();
        const operationId = recovery?.operationId ?? `relocation-${randomUUID()}`;
        const sourceDescriptorRevision = recovery?.sourceDescriptorRevision
            ?? personalHomeProfile.homeConnectionDescriptor?.revision
            ?? 1;
        // Resolve again at the commit boundary so a configured Directory wins
        // even when the screen's capability probe has not settled yet.
        const directoryPublication = relocationDirectoryPublication
            ?? await resolveRelocationDirectoryPublication(getAccountServiceEndpointSnapshot());
        const respondToPrompt = await createPersonalHomeRelocationTaskContinuation({
            operationId, profile: personalHomeProfile, directoryPublication,
        });
        return {
            withTaskSpec: async <T,>(run: (spec: SystemTaskSpec, startSpec?: (spec: SystemTaskSpec) => Promise<string>) => Promise<T>): Promise<T> => {
                const account = await captureLazyActionAccountContext(hostScope.serverId);
                try {
                    if (account.accountId !== hostScope.accountId) throw new Error('action_account_scope_changed');
                    return await withRemoteHostSshConfig(account, { hostId: destination.id, expectedRevision: revision }, async ({ config, assertCurrent }) => {
                        assertCurrent();
                        return run(buildRemoteSshManageHostSystemTaskSpec({
                            action: 'personalHome.relocate',
                            channel,
                            sshTarget: config.value.sshTarget,
                            sshPort: config.value.sshPort ? String(config.value.sshPort) : '',
                            sshAuth: config.value.sshAuth,
                            identityFilePath: config.value.identityFilePath,
                            identityPrivateKey: config.value.identityPrivateKey,
                            sshConfigFilePath: config.value.sshConfigFilePath,
                            sshPassword: config.value.password,
                            knownHostsMode: 'app',
                            serviceMode: 'user',
                            relayRuntime: { channel, mode: 'user' },
                            personalHomeRelocation: {
                                operationId,
                                destinationMachineId: destination.id,
                                sourceDescriptorRevision,
                                ...(recovery ? { recoveryAction: recovery.recoveryAction } : {}),
                            },
                        }), async () => {
                            assertCurrent();
                            const outcome = await relocationAction('relay.runtime.personal_home.relocate', {
                                hostId: destination.id, expectedRevision: revision,
                                sourceServerId: resolveServerProfileScopeId(personalHomeProfile),
                                operationId, sourceDescriptorRevision,
                                ...(recovery ? { recoveryAction: recovery.recoveryAction } : {}),
                            }, { serverId: hostScope.serverId, expectedAccountId: hostScope.accountId });
                            if (!('status' in outcome) || outcome.status !== 'task_started') throw new Error('reason' in outcome ? outcome.reason : t('settings.systemTaskStartFailed'));
                            return outcome.taskId;
                        });
                    });
                } finally { account.dispose(); }
            },
            respondToPrompt,
        };
    }, [eligibleRelocationHosts, hostCatalog, hostScope, personalHomeProfile, relocationDirectoryPublication, relocationAction]);
    const prepareRelocationRecovery = React.useCallback(async (recovery: PersonalHomeRelocationRecovery) => {
        return await prepareRelocation(recovery.destinationMachineId, recovery);
    }, [prepareRelocation]);
    // Runtime-scoped Personal Home operations follow the authoritative managed runtime, not a saved
    // profile receipt: removing the profile from this app must not disarm backup, restore, verify,
    // diagnostics, or safe runtime uninstall for the Home still running on this computer. Only
    // genuinely profile-scoped actions are withheld when no completed profile remains, because they
    // have no target rather than because the Home is gone.
    const personalHomeOperations = React.useMemo<PersonalHomeRuntimeControlOperations>(() => {
        const openPath = async (path: string) => {
            const normalizedPath = path.trim();
            if (!normalizedPath || !isDesktopHost()) throw new Error(t('settings.systemTaskOpenLogsFailed'));
            if (runtimeExecution.requiresAction) {
                const outcome = await runtimeAction('relay.runtime.open_path', { path: normalizedPath });
                if (!('status' in outcome) || outcome.status !== 'completed') throw new Error('reason' in outcome ? outcome.reason : t('settings.systemTaskOpenLogsFailed'));
                return;
            }
            await runtimeExecution.runSignedOutDraft(() => invokeDesktopHost('system_tasks_open_log_path', { path: normalizedPath }));
        };
        return {
            ...(personalHomeProfile ? {
                repairSearch: async () => {
                    const result = await searchAction.execute('home.search.rebuild', {});
                    if (!result.ok) {
                        if (isActionApprovalDeclinedErrorCode(result.errorCode)) return false;
                        throw new Error(resolveActionExecutionErrorMessage(result, t('errors.operationFailed')));
                    }
                    if (!getActionSpec('home.search.rebuild').outputSchema?.safeParse(result.result).success) throw new Error(t('errors.operationFailed'));
                    return true;
                },
                ...(removeProfile ? { removeProfile: async () => await removeProfile(personalHomeProfile) } : {}),
            } : {}),
            uninstallRuntime,
            openDataLocation: openPath,
            openLogs: openPath,
            revealBackupOutput: async (path: string) => {
                const normalizedPath = path.trim();
                if (!normalizedPath || !isDesktopHost()) throw new Error(t('settings.systemTaskOpenLogsFailed'));
                if (runtimeExecution.requiresAction) {
                    const outcome = await runtimeAction('relay.runtime.reveal_output', { path: normalizedPath });
                    if (!('status' in outcome) || outcome.status !== 'completed') throw new Error('reason' in outcome ? outcome.reason : t('settings.systemTaskOpenLogsFailed'));
                    return;
                }
                await runtimeExecution.runSignedOutDraft(() => invokeDesktopHost('system_tasks_reveal_output_path', { path: normalizedPath }));
            },
            selectBackupArchive: async () => {
                if (!isDesktopHost()) return null;
                if (runtimeExecution.requiresAction) {
                    const outcome = await runtimeAction('relay.runtime.personal_home.choose_archive', {});
                    if (!('path' in outcome)) throw new Error('reason' in outcome ? outcome.reason : t('errors.operationFailed'));
                    return outcome.path;
                }
                return await runtimeExecution.runSignedOutDraft(() => invokeDesktopHost<string | null>('desktop_pick_personal_home_backup_archive'));
            },
            selectBackupExportDestination: async () => {
                if (!isDesktopHost()) return null;
                if (runtimeExecution.requiresAction) {
                    const outcome = await runtimeAction('relay.runtime.personal_home.choose_backup_destination', {});
                    if (!('path' in outcome)) throw new Error('reason' in outcome ? outcome.reason : t('errors.operationFailed'));
                    return outcome.path;
                }
                return await runtimeExecution.runSignedOutDraft(() => invokeDesktopHost<string | null>('desktop_save_personal_home_backup_archive'));
            },
            // Relocation needs the adopted profile's stable Home identity and descriptor revision,
            // so it stays profile-scoped alongside search repair and profile removal.
            ...(personalHomeProfile && relocationDestinations.length > 0
                ? {
                    relocation: {
                        destinations: relocationDestinations,
                        prepare: prepareRelocation,
                        prepareRecovery: prepareRelocationRecovery,
                    },
                }
                : {}),
        };
    }, [runtimeExecution.requiresAction, runtimeExecution.runSignedOutDraft, removeProfile, personalHomeProfile, prepareRelocation, prepareRelocationRecovery, relocationDestinations, runtimeAction, searchAction.execute, uninstallRuntime]);

    const approval = runtimeExecution.approval.approvalPending ? runtimeExecution.approval : searchAction.approval;
    const approvalServerId = runtimeExecution.approval.approvalPending ? runtimeExecution.binding?.serverId ?? '' : searchAction.binding?.serverId ?? '';
    return React.useMemo(() => ({ personalHomeProfile, operations: personalHomeOperations, searchApproval: approval, approvalServerId }), [personalHomeProfile, personalHomeOperations, approval, approvalServerId]);
}
