import { admitAgentStartV1, type AgentStartContextV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { connectedEntitySubjectKeyV1, projectConnectedPresentationLabelsV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { isQualifiedConnectedAccountProfileActiveV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { FeaturesResponse } from '@happier-dev/protocol/features';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readRestrictedSpawnConnectedServiceSelectionV1, type RestrictedSpawnSelectedGrantV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { readConnectedMetadataCatalogInContext, readConnectedMetadataProfileInContext } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { nameQualifiedConnectedAccounts } from '@/sync/domains/connectedServices/qualifiedConnectedAccountServiceOptions';
import { isActionAccountScopeChangedError } from '@/sync/domains/scope/actionAccountScopeError';
import { isActionEnabledInState } from '@/sync/domains/settings/actionsSettings';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { createSessionStartAgentDefaultsReaderInContext, lendConnectedAccountsInContext } from './lendConnectedAccounts';

type HelperLoans = Readonly<{
    startValues: Pick<RestrictedSessionStartValuesV1, 'defaultsByAgentTargetKey' | 'providerDefaultModelSelectionsByAgentTargetKeyV1'>;
    accounts: QualifiedConnectedAccountRef[];
    accountNames: string[];
    grants: RestrictedSpawnSelectedGrantV1[];
}>;

export async function prepareSessionHelperLoans(input: Readonly<{
    account: LazyActionAccountContext;
    homeFeatures?: Pick<FeaturesResponse, 'features'>;
    machineCapabilities: unknown;
    machineId: string;
    sessionId: string;
    directory: string;
    leader: AgentExecutionTargetV1;
    permissionMode: AgentStartContextV1['callerPermissionCeiling'];
    starterDepth: number;
    readDefaults: ReturnType<typeof createSessionStartAgentDefaultsReaderInContext>;
    signal?: AbortSignal;
}>): Promise<HelperLoans | undefined> {
    if (!input.homeFeatures || readServerEnabledBit(input.homeFeatures, 'machines.sessionHelperAccountLoans') !== true
        || !supportsMachineOperationProtocolCapabilityV1(input.machineCapabilities, 'sessionHelperAccountLoans')) return;
    const { account, signal, machineId, leader, permissionMode } = input;
    const omitUnavailable = (error: unknown) => {
        if (signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
        return undefined;
    };
    try {
        const settings = await account.readSettings();
        if (!isActionEnabledInState({ settings }, EXECUTION_RUN_START_ACTION_ID_V1, { surface: 'agent' })) return;
        const projection = await loadDaemonMergedProjectionInputs({
            machineId, serverId: account.serverId, accountLifetime: account.accountLifetime,
            sections: DAEMON_AGENT_CATALOG_SECTIONS, signal,
        });
        if (!projection?.pluginProjectionV2) return;
        const reported = new Set(Object.values(projection.pluginProjectionV2.agentsById)
            .flatMap(agent => agent.identity ? [buildQualifiedPluginContributionKey(agent.identity)] : []));
        const entries = getResolvedBackendCatalogEntries({
            ...projection, enabledAgentIds: getEnabledAgentIds(settings), backendEnabledByTargetKey: settings.backendEnabledByTargetKey,
        }).filter(entry => entry.enabled && entry.backendTarget.kind === 'agent'
            && reported.has(buildQualifiedPluginContributionKey(entry.backendTarget.identity)));
        const context: AgentStartContextV1 = {
            caller: { kind: 'session', sessionId: input.sessionId, starterDepth: input.starterDepth, turnDepth: input.starterDepth },
            baseline: { machineId, directory: input.directory, configuration: { agentTarget: leader, permissionMode } },
            callerPermissionCeiling: permissionMode, ledSubtreeSessionIds: [], roles: {},
            workDepthLimit: settings.workDepthLimit, allowLists: settings.sessionAgentStartAllowListsV1,
            availableAgentTargetKeys: entries.map(entry => entry.backendTargetKey),
        };
        const candidates = entries.flatMap(({ backendTarget: target, backendTargetKey }) => {
            if (target.kind !== 'agent' || backendTargetKey === buildBackendTargetKeyV2(leader)) return [];
            const admission = admitAgentStartV1(settings.sessionAgentSpawnPolicyV1, {
                kind: 'execution_run', source: 'execution_run', intent: 'delegate', backendTargets: [target], facts: { agentTarget: target },
            }, context);
            return admission.ok ? [target] : [];
        });
        if (!candidates.length) return;
        const saved = await input.readDefaults(candidates);
        if (!Object.keys(saved).length) return;
        const scope = account.accountLifetime.scope;
        const { profile: retainedProfile, profileScope } = storage.getState();
        const retainedCatalog = getConnectedMetadataCatalog(scope);
        const [profile, presentation] = await Promise.all([
            retainedProfile.id === account.accountId && areServerAccountScopesEqual(profileScope, scope)
                ? retainedProfile : readConnectedMetadataProfileInContext(account),
            !retainedCatalog.presentationStale && (retainedCatalog.presentation.status === 'ready' || retainedCatalog.presentation.status === 'partial')
                ? retainedCatalog.presentation
                : readConnectedMetadataCatalogInContext(account, signal, undefined, false).then(catalog => catalog.presentation),
        ]);
        if (presentation.status !== 'ready' && presentation.status !== 'partial') return;
        const now = Date.now();
        const active = new Set(profile.connectedAccountsV4.filter(entry => isQualifiedConnectedAccountProfileActiveV4(entry, now))
            .map(({ ref }) => connectedEntitySubjectKeyV1({ kind: 'account', account: ref })));
        const accountReads = new Map<string, ReturnType<typeof lendConnectedAccountsInContext>>();
        const prepared = (await Promise.all(Object.entries(saved).map(async ([targetKey, bindings]) => {
            // A Pool or Team selection never becomes a personal account loan.
            if (Object.values(bindings.bindingsByServiceId).some(binding => binding.source !== 'connected')) return;
            const picks = readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: bindings });
            if (!picks?.length) return;
            const model = settings.providerDefaultModelSelectionsByAgentTargetKeyV1[targetKey];
            if (model && model.ref.providerConnectionId !== null) return;
            const opened = await Promise.all(picks.map(async ({ credential }) => {
                const { service, accountId } = credential;
                const ref = { service, accountId };
                const key = connectedEntitySubjectKeyV1({ kind: 'account', account: ref });
                if (!active.has(key)) return;
                let read = accountReads.get(key);
                if (!read) {
                    read = lendConnectedAccountsInContext(account, [ref], signal);
                    accountReads.set(key, read);
                }
                const records = await read.catch(omitUnavailable);
                const result = records?.[0]?.result;
                if (!result?.ok) return;
                const grant: RestrictedSpawnSelectedGrantV1 = { credential, optional: true, open: async () => result.content };
                return { ref, key, grant };
            }));
            const loans = opened.filter(loan => loan !== undefined);
            return loans.length === picks.length ? { targetKey, bindings, model, loans } : undefined;
        }))).filter(entry => entry !== undefined);
        if (!prepared.length) return;

        const names = nameQualifiedConnectedAccounts({
            accounts: profile.connectedAccountsV4,
            supportedServiceIds: [...new Set(profile.connectedAccountsV4.map(({ ref }) => buildQualifiedPluginContributionKey(ref.service)))],
            labelsByKey: projectConnectedPresentationLabelsV1(presentation),
        });
        const named = prepared.filter(({ loans }) => loans.every(({ key }) => names.has(key)));
        const loans = [...new Map(named.flatMap(entry => entry.loans).map(loan => [loan.key, loan])).values()];
        if (!loans.length) return;
        const accountNames = loans.map(({ key }) => {
            const name = names.get(key)!;
            return name.inlineLabel ?? name.primaryLabel;
        });
        return {
            startValues: {
                defaultsByAgentTargetKey: Object.fromEntries(named.map(({ targetKey, bindings }) => [targetKey, bindings])),
                providerDefaultModelSelectionsByAgentTargetKeyV1: Object.fromEntries(named.flatMap(({ targetKey, model }) => model ? [[targetKey, model]] : [])),
            },
            accounts: loans.map(({ ref }) => ref),
            accountNames,
            grants: loans.map(({ grant }) => grant),
        };
    } catch (error) {
        return omitUnavailable(error);
    }
}
