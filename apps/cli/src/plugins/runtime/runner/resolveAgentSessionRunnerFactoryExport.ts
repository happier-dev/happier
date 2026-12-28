import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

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
