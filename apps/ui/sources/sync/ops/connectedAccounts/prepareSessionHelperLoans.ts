import { admitAgentStartV1, type AgentStartContextV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { resolveProfiledActionsSettingsV1, type BoundApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { connectedEntitySubjectKeyV1, projectConnectedPresentationLabelsV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { isQualifiedConnectedAccountProfileActiveV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { FeaturesResponse } from '@happier-dev/protocol/features';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { SESSION_HELPER_RUN_CHOICE_V1, type RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readRestrictedSpawnConnectedServiceSelectionV1, type RestrictedSpawnSelectedGrantV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { readConnectedMetadataCatalogInContext, readConnectedMetadataProfileInContext } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { nameQualifiedConnectedAccounts } from '@/sync/domains/connectedServices/qualifiedConnectedAccountServiceOptions';
import { isActionAccountScopeChangedError } from '@/sync/domains/scope/actionAccountScopeError';
import { isActionEnabledInState, resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { createSessionStartAgentDefaultsReaderInContext, lendConnectedAccountsInContext } from './lendConnectedAccounts';

type HelperLoans = Readonly<{
    startValues: Required<Pick<RestrictedSessionStartValuesV1, 'sessionHelperAdmissionV1'>>
        & Pick<RestrictedSessionStartValuesV1, 'defaultsByAgentTargetKey' | 'providerDefaultModelSelectionsByAgentTargetKeyV1'>;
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
    readSettings: LazyActionAccountContext['readSettings'];
    approvalProfileId?: string | null;
    readApprovalProfile: (id: string) => Promise<BoundApprovalProfileV1>;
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
    let withoutLoans: HelperLoans | undefined;
    try {
        const settings = await input.readSettings();
        const actionId = EXECUTION_RUN_START_ACTION_ID_V1;
        const caller = { kind: 'session' as const, sessionId: input.sessionId,
            starterDepth: input.starterDepth, turnDepth: input.starterDepth };
        if (!isActionEnabledInState({ settings }, actionId, { surface: 'agent' })) return undefined;
        const approvalProfile = input.approvalProfileId ? await input.readApprovalProfile(input.approvalProfileId) : undefined;
        if (approvalProfile?.profile === null) return undefined;
        const spec = getActionSpec(actionId);
        const actionsSettings = resolveExecutorActionsSettingsV1(settings);
        const actionContext = { surface: 'agent' as const, authority: 'account_automation' as const, actionCaller: caller,
            approvalProfileId: input.approvalProfileId, approvalProfile };
        if (approvalProfile && !isActionEnabledByActionsSettings(actionId,
            resolveProfiledActionsSettingsV1(actionsSettings, input.approvalProfileId, {
                actionId, boundProfile: approvalProfile, context: actionContext,
            }).settings,
            { surface: 'agent', actionDefinition: spec })) return undefined;
        if (resolveActionApprovalRouting({
            actionId, spec, settings: actionsSettings, context: actionContext,
            input: { sessionId: input.sessionId, ...SESSION_HELPER_RUN_CHOICE_V1 },
            approvalScope: { kind: 'machine', machineId },
        }).required) return undefined;
        const projection = await loadDaemonMergedProjectionInputs({
            machineId, serverId: account.serverId, accountLifetime: account.accountLifetime,
            sections: DAEMON_AGENT_CATALOG_SECTIONS, signal,
        }).catch(omitUnavailable);
        const leadKey = buildBackendTargetKeyV2(leader);
        // The start selects the lead. The optional daemon catalog supplies alternate Agents.
        const entries = [{ target: leader, backendTargetKey: leadKey }];
        if (projection?.pluginProjectionV2) {
            const reported = new Set(Object.values(projection.pluginProjectionV2.agentsById)
                .flatMap(agent => agent.identity ? [buildQualifiedPluginContributionKey(agent.identity)] : []));
            const catalog = getResolvedBackendCatalogEntries({
                ...projection, enabledAgentIds: getEnabledAgentIds(settings), backendEnabledByTargetKey: settings.backendEnabledByTargetKey,
            });
            for (const { enabled, backendTarget: target, backendTargetKey } of catalog) {
                if (enabled && target.kind === 'agent' && backendTargetKey !== leadKey
                    && reported.has(buildQualifiedPluginContributionKey(target.identity))) {
                    entries.push({ target, backendTargetKey });
                }
            }
        }
        const context: AgentStartContextV1 = {
            caller,
            baseline: { machineId, directory: input.directory, configuration: { agentTarget: leader, permissionMode } },
            callerPermissionCeiling: permissionMode, ledSubtreeSessionIds: [], roles: {},
            workDepthLimit: settings.workDepthLimit, allowLists: settings.sessionAgentStartAllowListsV1,
            availableAgentTargetKeys: entries.map(entry => entry.backendTargetKey),
        };
        const candidates = entries.flatMap(({ target, backendTargetKey }) => {
            const admission = admitAgentStartV1(settings.sessionAgentSpawnPolicyV1, {
                kind: 'execution_run', source: 'execution_run', intent: SESSION_HELPER_RUN_CHOICE_V1.intent, backendTargets: [target],
                facts: { agentTarget: target, permissionMode: executionRunPermissionIntentV1(SESSION_HELPER_RUN_CHOICE_V1.permissionMode) },
            }, context);
            return admission.ok ? [{ target, backendTargetKey, workDepth: admission.stamped.workDepth }] : [];
        });
        const first = candidates[0];
        if (!first) return undefined;
        const sessionHelperAdmissionV1 = { workDepth: first.workDepth,
            agentTargetKeys: candidates.map(({ backendTargetKey }) => backendTargetKey) };
        withoutLoans = { startValues: { sessionHelperAdmissionV1 }, accounts: [], accountNames: [], grants: [] };
        const loanTargets = candidates.filter(({ backendTargetKey }) => backendTargetKey !== leadKey);
        if (!loanTargets.length) return withoutLoans;
        const saved = await input.readDefaults(loanTargets.map(({ target }) => target));
        if (!Object.keys(saved).length) return withoutLoans;
        const scope = account.accountLifetime.scope;
        const { profile: retainedProfile, profileScope } = storage.getState();
        const retainedCatalog = getConnectedMetadataCatalog(scope);
        const [profile, presentation] = await Promise.all([
            retainedProfile.id === account.accountId && areServerAccountScopesEqual(profileScope, scope)
                ? retainedProfile : readConnectedMetadataProfileInContext(account),
            !retainedCatalog.presentationStale && (retainedCatalog.presentation.status === 'ready' || retainedCatalog.presentation.status === 'partial')
                ? retainedCatalog.presentation
                : readConnectedMetadataCatalogInContext(account, signal, { presentationOnly: true }).then(catalog => catalog.presentation),
        ]);
        if (presentation.status !== 'ready' && presentation.status !== 'partial') return withoutLoans;
        const now = Date.now();
        const active = new Set(profile.connectedAccountsV4.filter(entry => isQualifiedConnectedAccountProfileActiveV4(entry, now))
            .map(({ ref }) => connectedEntitySubjectKeyV1({ kind: 'account', account: ref })));
        const accountReads = new Map<string, ReturnType<typeof lendConnectedAccountsInContext>>();
        const prepared = (await Promise.all(loanTargets.map(async ({ backendTargetKey: targetKey }) => {
            const bindings = saved[targetKey];
            if (!bindings) return undefined;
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
                const content = records?.[0]?.content;
                if (!content || 'refusal' in content) return;
                const grant: RestrictedSpawnSelectedGrantV1 = { credential, optional: true, open: async () => content };
                return { ref, key, grant };
            }));
            const loans = opened.filter(loan => loan !== undefined);
            return loans.length === picks.length ? { targetKey, bindings, model, loans } : undefined;
        }))).filter(entry => entry !== undefined);
        if (!prepared.length) return withoutLoans;

        const names = nameQualifiedConnectedAccounts({
            accounts: profile.connectedAccountsV4,
            supportedServiceIds: [...new Set(profile.connectedAccountsV4.map(({ ref }) => buildQualifiedPluginContributionKey(ref.service)))],
            labelsByKey: projectConnectedPresentationLabelsV1(presentation),
        });
        const named = prepared.filter(({ loans }) => loans.every(({ key }) => names.has(key)));
        const loans = [...new Map(named.flatMap(entry => entry.loans).map(loan => [loan.key, loan])).values()];
        if (!loans.length) return withoutLoans;
        const accountNames = loans.map(({ key }) => {
            const name = names.get(key)!;
            return name.inlineLabel ?? name.primaryLabel;
        });
        return {
            startValues: {
                sessionHelperAdmissionV1,
                defaultsByAgentTargetKey: Object.fromEntries(named.map(({ targetKey, bindings }) => [targetKey, bindings])),
                providerDefaultModelSelectionsByAgentTargetKeyV1: Object.fromEntries(named.flatMap(({ targetKey, model }) => model ? [[targetKey, model]] : [])),
            },
            accounts: loans.map(({ ref }) => ref),
            accountNames,
            grants: loans.map(({ grant }) => grant),
        };
    } catch (error) {
        omitUnavailable(error);
        return withoutLoans;
    }
}
