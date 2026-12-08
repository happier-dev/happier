import { join } from 'node:path';

import { createFeatureDecision, type PluginContributionIdentityV1 } from '@happier-dev/protocol';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';

import type { ResolvedExecutablePluginRuntimeRegistry } from '../../../../../../cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { ActivationTarget } from '../../../../../../cli/src/plugins/runtime/lifecycle/activation/targets';
import { createTargetAgentRuntimeRegistry } from '../../../../../../cli/src/plugins/runtime/lifecycle/contributions/targetAgents.testkit';
import { createUnavailablePluginServices } from '../../../../../../cli/src/plugins/runtime/invocation/services/unavailable';
import { createQualifiedExternalSessionHookIngress } from '../../../../../../cli/src/plugins/runtime/hooks/session/qualifiedExternalSessionHookIngress';
import { startQualifiedExternalSessionHookListener } from '../../../../../../cli/src/plugins/runtime/hooks/session/qualifiedExternalSessionHookTransport';
import { createCliPluginAdministrationActionDeps } from '../../../../../../cli/src/session/actions/cliActionDeps/pluginAdministration';
import { createPluginSessionHookManagementActionExecutor } from '../../../../../../cli/src/session/actions/externalSessions/pluginSessionHookManagementActionExecutor';
import { createPluginSessionHookManagementHost } from '../../../../../../cli/src/session/actions/externalSessions/pluginSessionHookManagementHost';

export async function createHookManagementComposition(input: Readonly<{
    agent: PluginContributionIdentityV1;
    machineId: string;
    directory: string;
    settingsPath: string;
}>) {
    const retirement = new AbortController();
    const agentId = input.agent.localId;
    const uses: Array<{ actionId: string; accountId?: string }> = [];
    const resolverAccounts: Array<string | undefined> = [];
    const unused = (): never => { throw new Error('Unexpected non-install hook operation'); };
    const agentDefinition = { id: agentId, pluginId: input.agent.pluginId, identity: input.agent };
    // The testkit admits this external Agent through its actual manifest, SDK and runtime registry.
    const agentRuntimesByAgentId = await createTargetAgentRuntimeRegistry({
        agents: [agentDefinition],
        activationTargets: [{ pluginId: input.agent.pluginId, manifest: { version: '1.0.0' } } as ActivationTarget],
        targetRegistrations: [{ pluginId: input.agent.pluginId, occurrenceId: 'fixture-generation', registration: {
            family: 'agents', localId: agentId, value: {
                externalSessions: { resolveSource: unused, listCandidates: unused, resolveLinkIdentity: unused,
                    resolveLinkedIdentity: unused, pageTranscript: unused, readAfterTranscript: unused },
                externalSessionHooks: {
                    installationVariants: [{ variantId: 'fixture-v1', targets: [{ targetId: 'settings',
                        format: 'hook_event_json_arrays_v1', collectionId: 'hooks' }], events: [{ eventId: 'session-start',
                        targetId: 'settings', nativeEventName: 'SessionStart', command: { kind: 'happier_observation_v1', shellDialect: 'posix' } }] }],
                    async resolveInstallation() { return { ok: true, value: { kind: 'supported', variantId: 'fixture-v1',
                        targets: [{ targetId: 'settings', absolutePath: input.settingsPath }], readiness: { kind: 'ready' } } }; },
                    mapHookEvent: unused,
                },
            },
        } }],
        isOccurrenceCurrent: () => !retirement.signal.aborted,
        retirementSignal: retirement.signal,
        onDuplicate: unused,
        async createAgentInvocationServices({ approvalContext }) {
            resolverAccounts.push(approvalContext?.externalActionExecutionAuthorization?.binding.accountId ?? approvalContext?.runtimeAccountId);
            return createUnavailablePluginServices();
        },
    });
    // Runtime selection is already admitted above. The only CLI discovery substituted is the external executable probe.
    const registry = { contributes: { agentDefinitionsById: new Map([[agentId, agentDefinition]]) }, agentRuntimesByAgentId,
        activateContributionsOnDemand: async () => [] } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const ingress = createQualifiedExternalSessionHookIngress({ acquireRuntime: unused, resolveCurrentLink: unused, admitFacts: unused,
        readAutoLinkPolicy: unused, isAutoLinkPolicyCurrent: unused, ensureLink: unused });
    const listener = await startQualifiedExternalSessionHookListener({ activeServerDir: input.directory, ingress,
        nodeExecutable: process.execPath, forwarderScript: join(input.directory, 'hook-forwarder.cjs') });
    const host = createPluginSessionHookManagementHost({ machineId: input.machineId, activeServerDir: input.directory,
        listener: Promise.resolve(listener), dependencies: { acquireRuntimeRegistryLease: async () => ({ registry, release: async () => {} }),
            detectCliSnapshot: async () => ({ path: input.directory, clis: { [agentId]: { available: true, resolvedPath: process.execPath,
                version: '1.0.0' } }, tmux: { available: false }, windowsTerminal: { available: false } }) } });
    const manager = createPluginSessionHookManagementActionExecutor({ machineId: input.machineId, host,
        readFeatureDecision: () => createFeatureDecision({ featureId: 'sessions.direct', state: 'enabled', blockedBy: null,
            blockerCode: 'none', diagnostics: [], evaluatedAt: Date.now(), scope: { scopeKind: 'runtime', machineId: input.machineId } }) });
    const { pluginSessionHookManagementAction } = createCliPluginAdministrationActionDeps({
        externalSessionPluginAdmissionOwner: { hookManagementAction: manager.execute },
    }, { approvalsStore: null, notSupported: unused, readRecord: unused, resolveCurrentSessionValue: unused });
    if (!pluginSessionHookManagementAction) throw new Error('Missing hook Management Action');
    const deps: Pick<ActionExecutorDeps, 'pluginSessionHookManagementAction'> = {
        async pluginSessionHookManagementAction(args) {
            uses.push({ actionId: args.actionId,
                accountId: args.context?.externalActionExecutionAuthorization?.binding.accountId ?? args.context?.runtimeAccountId });
            return await pluginSessionHookManagementAction(args);
        },
    };
    return { deps, uses, resolverAccounts, async dispose() {
        try { await host.dispose(); } finally { retirement.abort(); await listener.stop(); }
    } };
}
