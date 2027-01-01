import * as React from 'react';
import { hasAgentCliOverride } from '@happier-dev/protocol/plugins/contributions/agentCliMetadata';
import { getProfileDefaultBackendTarget } from '@happier-dev/protocol/profiles/profileCompatibility';
import { getMissingRequiredConfigEnvVarNames, getRequiredConfigEnvVarNames, getRequiredSecretEnvVarNames } from '@happier-dev/protocol/profiles/profileRequirements';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { readSessionStartSourceV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import type { HostSessionStartSetup, HostSessionStartSetupBlock } from '@happier-dev/plugin-ui/hostApi';

import { findMachineAgentForBackendTarget } from '@/agents/machineAgents/machineAgentCatalog';
import { useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { showAgentSetupSheet } from '@/components/machines/agents/AgentSetupSheet';
import { resolveAgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { useStartInstallsAgentDecision } from '@/components/machines/agents/useStartInstallsAgent';
import { useSavedSecretReferenceResolver } from '@/components/secrets/useSavedSecretCatalog';
import { openProfileCollectionHref } from '@/components/settings/profiles/ProfileCollectionList';
import { profileRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import { useMachineEnvPresence } from '@/hooks/machine/useMachineEnvPresence';
import { getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { resolveConnectedServiceProfileActionRoute } from '@/sync/domains/connectedServices/resolveConnectedServiceProfileActionRoute';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { getProfileEnvironmentVariables } from '@/sync/domains/profiles/profileCompatibility';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { projectCurrentSecretBindingsByProfileId } from '@/sync/domains/settings/secretBindings';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { createSessionStartProfileKeyRepair } from './SessionStartProfileKey';
import { resolveStrictV2ProfileSecretReadiness } from './modules/resolveStrictV2ProfileSecretReadiness';
import { useSessionStartMachineReadiness } from './useSessionStartMachineReadiness';

const NO_BLOCKS: readonly HostSessionStartSetupBlock[] = Object.freeze([]);
const NO_KEYS: string[] = [];
const NO_BINDINGS: Readonly<Record<string, string>> = Object.freeze({});

/** The Start owners' already-observable answers for a saved setup, before its draft or executable exists. */
export function useSessionStartSetupReadiness(
    lifetime: ServerAccountScopeLifetime | null,
    setup: HostSessionStartSetup | null,
): readonly HostSessionStartSetupBlock[] {
    const scope = setup && lifetime?.isCurrent() ? lifetime.scope : null;
    const profileId = scope ? setup?.profileId ?? null : null;
    const catalog = useHomeAiLaunchProfileCatalog(scope, profileId, profileId !== null);
    const raw = catalog.stale ? catalog.retainedProfile : catalog.selectedProfile;
    const profile = React.useMemo(() => raw ? projectAiLaunchProfileForLegacyUi(raw) : null, [raw]);
    const preset = raw && isLaunchProfileV2(raw) ? raw : null;
    const placement = profile?.placement;
    const target = setup?.machine ?? (placement && typeof placement === 'object' && 'fixed' in placement ? placement.fixed : null);
    const serverId = target && scope?.serverId === target.serverId ? target.serverId : null;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const machineId = profile && target && binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, scope)
        ? target.machineId : null;
    const { machine, readiness } = useSessionStartMachineReadiness(serverId, machineId);
    const onlineMachineId = readiness.status === 'ready' ? machineId : null;

    const requiredKeys = React.useMemo(() => profile ? [
        ...getRequiredSecretEnvVarNames(profile), ...getRequiredConfigEnvVarNames(profile),
    ] : NO_KEYS, [profile]);
    const presence = useMachineEnvPresence(onlineMachineId, requiredKeys, { serverId, ttlMs: 0, presenceOnly: true });
    const defaultBindings = React.useMemo(() => raw
        ? projectCurrentSecretBindingsByProfileId([raw])[raw.id] ?? NO_BINDINGS : NO_BINDINGS, [raw]);
    const refs = React.useMemo(() => Object.values(defaultBindings), [defaultBindings]);
    const references = useSavedSecretReferenceResolver({ scope, refs, includeMaterial: false });

    const backend = React.useMemo(() => raw && getProfileDefaultBackendTarget(raw), [raw]);
    const localAgent = backend !== null && !preset?.startsAs
        && readSessionStartSourceV1({ configuration: preset?.configuration ?? undefined }) === 'local';
    const inventory = useObservedMachineAgents({ serverId, machineId: localAgent ? onlineMachineId : null });
    const observedAgent = backend && inventory.status === 'ready' ? findMachineAgentForBackendTarget(inventory.agents, backend) : null;
    const startsPresetProgram = profile && observedAgent
        && hasAgentCliOverride(observedAgent.agentId, name => getProfileEnvironmentVariables(profile)[name]);
    const agent = startsPresetProgram ? null : observedAgent;
    const { startInstallsAgent, isResolved: startInstallResolved } = useStartInstallsAgentDecision({
        agent, machine, serverId, accountId: scope?.accountId ?? null,
    });
    const machinePresence = useMachinePresenceSummary(serverId, onlineMachineId, lifetime);
    const router = useRouter();
    const setupKey = scope && profile && machineId
        ? serverAccountScopedResourceKey(scope, JSON.stringify([profile.id, machineId])) : null;
    const settled = React.useRef<Readonly<{ key: string; blocks: readonly HostSessionStartSetupBlock[] }> | null>(null);
    const canRetainRows = catalog.canRetainProfile || presence.isLoading;
    // Keep the mounted controls across rereads and a temporary catalog outage.
    // A retained first answer can name what is missing before edits are available.
    const retained = canRetainRows && setupKey !== null && settled.current?.key === setupKey ? settled.current.blocks : null;
    const blocks = retained ?? readBlocks();
    React.useLayoutEffect(() => {
        if (setupKey === null || (canRetainRows && settled.current?.key !== setupKey)) settled.current = null;
        else if (!canRetainRows) settled.current = { key: setupKey, blocks };
    }, [blocks, canRetainRows, setupKey]);
    return blocks;

    function readBlocks(): readonly HostSessionStartSetupBlock[] {
        if (!profile || !scope || !lifetime) return NO_BLOCKS;

        const canOpenSettings = () => lifetime.isCurrent() && areServerAccountScopesEqual(getActiveServerAccountScope(), scope);
        const canEditAtRender = !catalog.stale && canOpenSettings() && !profile.isBuiltIn && !profile.viewOnly;
        const editProfile = canEditAtRender ? {
            label: t('profiles.editProfile'),
            onPress: () => {
                if (canOpenSettings()) openProfileCollectionHref(router, profileRoute(profile.id), false, 'SessionStartSetup.profile');
            },
        } : undefined;
        const machineName = machinePresence.sentenceName ?? machinePresence.name ?? t('common.machine');
        const blocks: HostSessionStartSetupBlock[] = [];
        const machineEnvReadyByName = onlineMachineId && presence.isPreviewEnvSupported && !presence.isLoading
            ? Object.fromEntries(Object.entries(presence.meta).map(([name, value]) => [name, value.isSet])) : null;
        const missingConfig = getMissingRequiredConfigEnvVarNames(profile, machineEnvReadyByName, { observedOnly: true });
        if (missingConfig.length) blocks.push({
            code: 'profile_requirement_missing',
            reason: t('profiles.requirements.missingConfigForProfile', { env: missingConfig.join(', ') }),
            repair: editProfile,
        });
        const secret = resolveStrictV2ProfileSecretReadiness({
            profile, defaultBindings, machineEnvReadyByName, observedOnly: true, resolveSavedSecretReference: references.resolve,
        });
        if (!secret.ok && secret.reason === 'saved_secret_selection_unavailable') blocks.push({
            code: secret.reason, reason: t('settingsProviders.errors.secretUnavailableTitle'), repair: editProfile,
        });
        if (!secret.ok && secret.reason === 'secret_requirement_unsatisfied') {
            const revision = canEditAtRender && catalog.source === 'destination' && preset && !profile.artifactId
                ? profile.profileRecordRevision : undefined;
            if (revision === undefined || setupKey === null) blocks.push({
                code: secret.reason,
                reason: t('profiles.requirements.machineEnvStatus.notFound', { env: secret.names.join(', '), machine: machineName }),
                repair: editProfile,
            });
            else for (const name of secret.names) blocks.push({
                code: secret.reason,
                reason: t('profiles.requirements.machineEnvStatus.notFound', { env: name, machine: machineName }),
                inlineRepair: createSessionStartProfileKeyRepair({ lifetime, name, profileId: profile.id, revision, setupKey }),
            });
        }
        if (!catalog.stale && agent && serverId && onlineMachineId) {
            // The inventory describes this requester's own accounts. A different saved route may supply credentials.
            const usesObservedAccount = !preset?.startsAs && !preset?.preferredModelSelection && preset?.connectedAccounts === undefined;
            const failure = usesObservedAccount ? agent.signIn.connectedAccountFailure : undefined;
            const connectedServicesRecoveryAction = failure && canOpenSettings() ? {
                label: t('connectedServices.detail.actions.reconnect'),
                onPress: () => {
                    if (canOpenSettings()) router.push(resolveConnectedServiceProfileActionRoute(failure, getConnectedServiceRegistrySnapshot().entries));
                },
            } : null;
            const line = resolveAgentSessionStartBlockLine({
                agent, startInstallsAgent, machineName, connectedServicesRecoveryAction,
                onSetUp: selected => {
                    if (lifetime.isCurrent() && binding?.isCurrent()) {
                        showAgentSetupSheet({ agent: selected, serverId, machineId: onlineMachineId, machineName });
                    }
                },
            });
            // A native sign-out alone doesn't settle a launch with a saved key, Provider or Team route.
            if ((startInstallResolved && line?.code === 'notInstalled') || (failure && line?.code === failure.code)) {
                blocks.push({ code: line.code, reason: line.detail ?? line.text, repair: line.action?.disabled ? undefined : line.action });
            }
        }
        return blocks.length ? blocks : NO_BLOCKS;
    }
}
