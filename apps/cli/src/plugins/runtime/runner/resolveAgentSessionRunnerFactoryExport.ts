import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';

import { PluginDiagnosticError } from '../moduleFailure';

export function resolveAgentSessionRunnerFactoryExport(
    moduleNamespace: Readonly<Record<string, unknown>>,
    exportName: string,
): AgentRuntimeFactory {
    const hasExport = Object.hasOwn(moduleNamespace, exportName);
    const factory = hasExport ? moduleNamespace[exportName] : undefined;
    if (typeof factory !== 'function') {
        throw new PluginDiagnosticError({
            code: 'plugin_activation_failed',
            message: `Runner Agent factory export '${exportName}' ${hasExport ? 'is not callable' : 'is missing'}`,
            details: { cause: {
                phase: 'activate',
                code: hasExport ? 'PLUGIN_ACTIVATION_EXPORT_INVALID' : 'PLUGIN_ACTIVATION_EXPORT_MISSING',
                retryable: false,
            } },
        });
    }
    return factory as AgentRuntimeFactory;
}

export function resolveAgentSessionRunnerExternalSessionsExport(
    moduleNamespace: Readonly<Record<string, unknown>>,
    exportName: string | undefined,
): AgentExternalSessionsContribution | undefined {
    if (exportName === undefined) return undefined;
    const companion = Object.hasOwn(moduleNamespace, exportName) ? moduleNamespace[exportName] : undefined;
    if (companion === undefined) {
        throw new PluginDiagnosticError({
            code: 'plugin_activation_failed',
            message: `External Sessions companion export is missing: '${exportName}'`,
            details: { cause: {
                phase: 'activate',
                code: 'PLUGIN_ACTIVATION_EXPORT_MISSING',
                retryable: false,
            } },
        });
    }
    return companion as AgentExternalSessionsContribution;
}
