import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { EXTERNAL_SESSION_HOOKS_CATALOG_METADATA_KEY, type ExternalSessionsAutoLinkSourceResultV1, type ExternalSessionsAutoLinkSourceRowV1, type PluginSessionHookStatusInputV1 } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import {
    deriveExternalSessionsAutoLinkSourcePolicyIdV1,
    readExternalSessionsAutoLinkSourcePolicyV1,
    readExternalSessionsSettingsV1,
} from '@happier-dev/protocol/sessions/external/followLifecycleV1';
import { buildLinkedExternalSessionQualifiedIdentityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { materializeExternalSessionSourceInstances } from '@happier-dev/protocol/plugins/backendExternalSessionSourceInstances';
import { parseExternalSessionsSourceForDeclaration, resolveExternalSessionsSourceKeyForDeclaration } from '@happier-dev/protocol/sessions/external/sourceCatalog';

import { fetchAccountProfile } from '@/api/accountProfile';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readRequesterAccountActionContext, resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import { readStoredCredentials } from '@/persistence';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { readKnownServerProfileHomeIdentityIdSync } from '@/server/serverProfiles';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readConfiguredExternalSessionSettings } from '@/session/external/configuredSourceSettings';

export async function listExternalSessionsAutoLinkSources(input: Readonly<{
    target: Extract<PluginSessionHookStatusInputV1, { intent: 'passive_inventory' }>;
    registry: ResolvedExecutablePluginRuntimeRegistry;
    agentsWithCurrentHooks: ReadonlySet<string>;
    context?: RpcActionExecutorContext;
    signal?: AbortSignal;
}>): Promise<ExternalSessionsAutoLinkSourceResultV1> {
    const { context, registry, target, signal } = input;
    signal?.throwIfAborted();
    const authorization = context?.callerInputAuthorization ?? context?.externalActionExecutionAuthorization;
    const requester = resolveReceivedSessionRequester(context) ?? readRequesterAccountActionContext(authorization);
    if (requester === 'unavailable'
        || (authorization && !requester)
        || (requester && (!('accountSettingsContext' in requester) || !requester.accountSettingsContext
            || ('settingsWithheld' in requester && requester.settingsWithheld === true)))) {
        return { ok: false, diagnostic: { code: 'permission_denied', retryable: false } };
    }
    const settings = requester ? requester.savedSecretOperationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    if (requester && (!settings || settings.source === 'none')) {
        return { ok: false, diagnostic: { code: 'operation_failed', retryable: true } };
    }
    const agents = [...registry.contributes.agentDefinitionsById.values()].flatMap(definition => {
        const agent = definition.identity;
        if (!agent || (target.agent && buildQualifiedPluginContributionKey(agent) !== buildQualifiedPluginContributionKey(target.agent))) return [];
        const declaration = definition.richDefinition?.definition;
        if (declaration?.metadata?.[EXTERNAL_SESSION_HOOKS_CATALOG_METADATA_KEY] !== true
            && !input.agentsWithCurrentHooks.has(buildQualifiedPluginContributionKey(agent))) return [];
        const declarations = declaration?.surfaces?.externalSession?.sources.filter(source =>
            source.resumeOnly !== true) ?? [];
        return declarations.length > 0
            ? [{ id: definition.id, richDefinition: definition.richDefinition, identity: agent, declarations }]
            : [];
    });
    const useConnectedProfiles = agents.some(agent => agent.declarations.some(declaration =>
        declaration.instances?.some(instance => instance.kind === 'connectedServiceProfiles')));
    const readProfile = async () => {
        if (!useConnectedProfiles) return null;
        const credentials = requester?.credentials ?? await readStoredCredentials();
        return credentials ? await fetchAccountProfile({ token: credentials.token, projection: 'connected-accounts', signal }) : null;
    };
    const readSourceSettings = () => readConfiguredExternalSessionSettings({
        agents, registry, signal,
        ...(requester ? { source: createRequesterPluginSettingsSource({
            bootstrap: {
                ...requester,
                ensureAccountSettingsCurrent: 'ensureAccountSettingsCurrent' in requester
                    ? requester.ensureAccountSettingsCurrent
                    : requester.refreshAccountSettings,
            },
            signal,
        }) } : {}),
    });
    const [account, configuredSettings] = await (requester
        ? runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, () => Promise.all([readProfile(), readSourceSettings()]))
        : Promise.all([readProfile(), readSourceSettings()]));
    const policies = readExternalSessionsSettingsV1(settings?.settings.externalSessionsSettingsV1)?.autoLinkSourcePolicies ?? [];
    const canChange = settings !== null && settings.source !== 'none';
    const activeServerId = requester ? context?.serverId : configuration.activeServerId;
    const serverIdentityId = context?.serverIdentityId ?? (activeServerId && configuredSettings.size
        ? readKnownServerProfileHomeIdentityIdSync(activeServerId)
        : null);
    const rows = new Map<string, ExternalSessionsAutoLinkSourceRowV1>();
    for (const agent of agents) {
        const title = agent.richDefinition?.definition.title;
        const name = (typeof title === 'string' ? title : title?.fallback) || agent.identity.localId;
        for (const declaration of agent.declarations) {
            const { instances } = materializeExternalSessionSourceInstances({
                declaration, connectedServices: account?.connectedServicesV2,
                agentSettings: configuredSettings.get(agent.id),
                activeServerId,
                serverIdentityId,
            });
            for (const { source, origin } of instances) {
                const parsed = parseExternalSessionsSourceForDeclaration(declaration, source);
                if (!parsed) continue;
                const canonicalResolvedSourceKey = resolveExternalSessionsSourceKeyForDeclaration(declaration, parsed);
                const qualifiedIdentity = buildLinkedExternalSessionQualifiedIdentityV1({
                    agent: agent.identity, sourceKind: declaration.sourceKind,
                });
                const machineId = target.machineId;
                const sourcePolicyId = deriveExternalSessionsAutoLinkSourcePolicyIdV1({
                    machineId, qualifiedIdentity, canonicalResolvedSourceKey,
                });
                const identity = { machineId, qualifiedIdentity, sourcePolicyId };
                const detail = origin.kind === 'connectedServiceProfile' ? origin.profileId
                    : origin.kind === 'agentSetting' ? origin.settingId : null;
                rows.set(sourcePolicyId, {
                    ...identity, agent: agent.identity,
                    sourceDisplayLabel: detail ? `${name} · ${detail}` : name,
                    enabled: readExternalSessionsAutoLinkSourcePolicyV1(policies, identity) !== undefined,
                    canChange,
                });
            }
        }
    }
    signal?.throwIfAborted();
    return { ok: true, rows: [...rows.values()] };
}
