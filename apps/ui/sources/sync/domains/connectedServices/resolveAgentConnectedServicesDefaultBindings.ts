import {
    projectAgentConnectedAccountPurposeDefaultsToSessionBindings,
    resolveAgentConnectedAccountPurposeDefaults,
} from '@happier-dev/protocol/account/settings/connected-services';
import { ConnectedServiceBindingSelectionV2Schema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { resolveManagedSessionDefaults, type ManagedConnectedServiceDefaultV1, type ManagedDefaultDecision, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams';
import type { ConnectedServicesServiceBinding } from './connectedServicesAgentOptionStateBindings';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { prepareSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { readSessionStartConnectedAccountLayersV1, type SessionSetupConnectedAccountsV1, type SessionStartConnectedServiceFactsV1,
    type SessionStartConnectedServiceRefusalV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';

/** Resolve deliberate Account choices ahead of managed defaults, including saved native. */
export function resolveAgentConnectedServicesDefaultBindings(
    input: Parameters<typeof resolveAgentConnectedAccountPurposeDefaults>[0] & Readonly<{
        managedSessionDefaults?: ManagedSessionDefaultsContext;
        setup?: Readonly<{ preset?: SessionSetupConnectedAccountsV1; row?: SessionSetupConnectedAccountsV1;
            resources?: SessionStartConnectedServiceFactsV1['resources']; authoredConnectedServices: ConnectedServiceBindingsV2 | null }>;
        agentTargetKey?: string;
        /** Facets belong to the Agent already chosen by Session authoring. */
        agentTarget?: AgentExecutionTargetV1;
        /** Each present binding is authored intent, including native. */
        explicitBindings?: Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>;
    }>,
): ConnectedServiceBindingsV2 & Readonly<{
    activeServiceIds?: ReadonlySet<string>;
    /** Who decided each service's choice. */
    sourcesByServiceId?: Readonly<Record<string, ManagedDefaultDecision<unknown>['source']>>;
    setupRefusal?: SessionStartConnectedServiceRefusalV1;
}> {
    const accountDefaults = resolveAgentConnectedAccountPurposeDefaults(input);
    if ((!input.managedSessionDefaults && !input.setup) || !input.agentTargetKey) {
        const own = projectAgentConnectedAccountPurposeDefaultsToSessionBindings(accountDefaults);
        // Only a saved choice names an account here; without one the Agent signs in itself.
        return own ? { ...own, sourcesByServiceId: Object.fromEntries(Object.keys(own.bindingsByServiceId).map(service => [service, 'member' as const])) }
            : { v: 2, bindingsByServiceId: {} };
    }
    const explicitChoices = accountDefaults.flatMap((entry): ManagedConnectedServiceDefaultV1[] => {
        const binding = input.explicitBindings?.[buildQualifiedPluginContributionKey(entry.service)];
        if (binding === undefined) return [];
        const target = binding?.source === 'connected'
            ? binding.selection === 'group' && binding.groupId
                ? { kind: 'group' as const, service: entry.service, groupId: binding.groupId }
                : binding.profileId
                    ? { kind: 'account' as const, account: { service: entry.service, accountId: binding.profileId } }
                    : null
            : null;
        // Session Team bindings intentionally omit teamId. A null marker records
        // authored intent; only a shared decision selecting that explicit source
        // restores the original Session selection below, without inventing a Team.
        return [{ purpose: entry.purpose, service: entry.service, target, teamResource: null }];
    });
    const savedDefaults = resolveAgentConnectedAccountPurposeDefaults({ ...input, onlySavedDefaults: true });
    const routing = input.setup && input.agentTarget
        ? { target: input.agentTarget, key: buildBackendTargetKeyV2(input.agentTarget) } : undefined;
    const managed = {
        ...input.managedSessionDefaults,
        memberDefaults: {
            ...input.managedSessionDefaults?.memberDefaults,
            connectedServicesByAgentTargetKey: { [routing?.key ?? input.agentTargetKey]: savedDefaults },
        },
    };
    const selection = input.setup && routing ? prepareSessionStartV1({
        composer: { target: routing, connectedServices: explicitChoices },
        preset: input.setup.preset === undefined ? undefined : { id: 'preview', connectedAccounts: input.setup.preset },
        row: input.setup.row === undefined ? undefined : { connectedAccounts: input.setup.row },
        managed,
        account: { target: routing },
        routingFor: key => key === routing.key ? routing : undefined,
        setupConnectedAccounts: readSessionStartConnectedAccountLayersV1(input.setup.preset, input.setup.row),
        connectedServiceOverrides: { connectedServices: input.setup.authoredConnectedServices ?? undefined },
    }) : undefined;
    const prepared = selection?.ok ? selection.complete({ setupConnectedServiceFacts: {
        purposes: accountDefaults, resources: input.setup?.resources,
    } }) : selection;
    if (prepared && !prepared.ok) {
        if ('purpose' in prepared.refusal) return { v: 2, bindingsByServiceId: {}, setupRefusal: prepared.refusal };
        return { v: 2, bindingsByServiceId: {} };
    }
    const activeServiceIds = prepared?.connected.activeServiceIds;
    const decisions = prepared?.managed.connectedServices ?? resolveManagedSessionDefaults({
        ...managed,
        agentTargetKey: input.agentTargetKey,
        explicitChoices: {
            ...(input.agentTarget ? { defaultAgentTarget: input.agentTarget } : {}),
            connectedServicesByAgentTargetKey: { [input.agentTargetKey]: explicitChoices },
        },
    }).connectedServices;
    const decisionsByPurpose = new Map(decisions.flatMap(decision => decision.value
        ? [[qualifiedPurposeKey(decision.value.purpose), decision] as const] : []));
    const bindingsByServiceId: ConnectedServiceBindingsV2['bindingsByServiceId'] = {
        ...prepared?.connected.bindings?.bindingsByServiceId,
    };
    // Keep the existing Session projection rule: the first declared purpose
    // with a choice decides each service. Explicit native is also a choice.
    for (const entry of accountDefaults) {
        const serviceId = buildQualifiedPluginContributionKey(entry.service);
        if (serviceId in bindingsByServiceId || activeServiceIds && !activeServiceIds.has(serviceId)) continue;
        const decision = decisionsByPurpose.get(qualifiedPurposeKey(entry.purpose));
        if (!decision?.value) continue;
        const explicit = (decision.source === 'explicit' || decision.source === 'request') ? input.explicitBindings?.[serviceId] : undefined;
        const selected = explicit && explicit.source !== 'connected'
            ? explicit
            : projectAgentConnectedAccountPurposeDefaultsToSessionBindings([decision.value])?.bindingsByServiceId[serviceId];
        bindingsByServiceId[serviceId] = selected ?? { source: 'native' };
    }
    const sourcesByServiceId: Record<string, ManagedDefaultDecision<unknown>['source']> = {};
    for (const entry of accountDefaults) {
        const decision = decisionsByPurpose.get(qualifiedPurposeKey(entry.purpose));
        if (decision?.value) sourcesByServiceId[buildQualifiedPluginContributionKey(entry.service)] ??= decision.source;
    }
    // Retained undeclared service choices have no declared managed purpose.
    // Keep them through unrelated edits, just as the Session payload owner does.
    for (const [serviceId, binding] of Object.entries(input.explicitBindings ?? {})) {
        if (!(serviceId in bindingsByServiceId) && binding) {
            const parsed = ConnectedServiceBindingSelectionV2Schema.safeParse(binding);
            if (parsed.success) {
                bindingsByServiceId[serviceId] = parsed.data;
                sourcesByServiceId[serviceId] = 'explicit';
            }
        }
    }
    return { v: 2, bindingsByServiceId, activeServiceIds, sourcesByServiceId };
}
