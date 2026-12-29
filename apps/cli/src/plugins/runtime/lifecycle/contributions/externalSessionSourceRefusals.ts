import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import type {
    ConfiguredExternalSessionSourceAgentContribution,
} from '@/session/external/configuredSourceMaterializer';
import type {
    ConfiguredExternalSessionSourceRefusal,
} from '@/session/external/configuredSourceRegistry';

/**
 * Names the Agents whose configured-source admission or provider refused an External
 * Sessions source, so a dropped candidate is author-visible instead of silent.
 *
 * The configured-source owner already isolated the refusal: every other Agent's
 * sources and every plugin's `sessions.external` keep projecting. This reuses the
 * per-plugin diagnostic seam the activation owner uses to isolate a throwing
 * `activate()` — the same `pluginDiagnosticsByPluginId` map, the same
 * `PluginCompatibilityDiagnostic` shape, scoped by the refused Agent's own
 * contribution identity.
 *
 * It deliberately does NOT reuse that owner's `plugin_activation_failed` code.
 * That code makes the plugin and its manifest dependents unavailable at the
 * readiness owner. A transient provider probe failure affects this configured
 * source only; the plugin's other capabilities remain admitted.
 *
 * An Agent with no contribution identity (a bundled in-code Agent) has no plugin
 * to attribute the refusal to and is skipped.
 */
export function projectExternalSessionSourceRefusalDiagnostics(
    agents: readonly ConfiguredExternalSessionSourceAgentContribution[],
    refusals: readonly ConfiguredExternalSessionSourceRefusal[],
): Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>> {
    if (refusals.length === 0) return Object.freeze({});
    const identitiesByAgentId = new Map(agents.flatMap((agent) => (
        agent.identity ? [[agent.id, agent.identity] as const] : []
    )));
    const diagnosticsByPluginId: Record<string, readonly PluginCompatibilityDiagnostic[]> = {};
    for (const refusal of refusals) {
        const identity = identitiesByAgentId.get(refusal.agentId);
        if (!identity) continue;
        const { providerCode, retryable } = refusal;
        const reason = providerCode ? `${refusal.code}, provider reason ${providerCode}` : refusal.code;
        const diagnostic: PluginCompatibilityDiagnostic = Object.freeze({
            code: 'plugin_external_session_source_refused',
            message:
                `Configured External Sessions source for Agent '${refusal.agentId}' was refused `
                + `(${reason}): ${refusal.message}`
                + (retryable ? ' The source will be checked again on the next request.' : ''),
            contribution: identity,
            ...((providerCode || retryable) ? {
                details: Object.freeze({
                    ...(providerCode ? { providerCode } : {}),
                    ...(retryable ? { retryable } : {}),
                }),
            } : {}),
        });
        const existing = diagnosticsByPluginId[identity.pluginId] ?? [];
        if (existing.some((entry) => (
            entry.code === diagnostic.code && entry.message === diagnostic.message
        ))) continue;
        diagnosticsByPluginId[identity.pluginId] = Object.freeze([...existing, diagnostic]);
    }
    return Object.freeze(diagnosticsByPluginId);
}
