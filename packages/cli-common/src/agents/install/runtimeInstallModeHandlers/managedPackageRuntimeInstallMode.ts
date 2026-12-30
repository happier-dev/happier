import type { AgentCliManagedInstallSpec } from '@happier-dev/agents';

import { installManagedPackageAgentCli } from '../managedInstall.js';
import { buildRuntimeInstallModeErrorResult, buildRuntimeInstallModeOkResult } from '../runtimeInstallModeResult.js';

import type { RuntimeInstallModeHandlerEntry, RuntimeInstallModeHandlerParams } from '../runtimeInstallModeTypes.js';

export const managedPackageRuntimeInstallModeHandler: RuntimeInstallModeHandlerEntry = {
    matchesPlan: (plan) => plan.managedInstall?.kind === 'managed_package',
    run: async (params: RuntimeInstallModeHandlerParams) => {
        const { runtimeSpec, plan, env, lifecycleContext, deps } = params;
        const refusal = await installManagedPackageAgentCli({
            runtimeSpec,
            managedInstall: plan.managedInstall as Extract<AgentCliManagedInstallSpec, { kind: 'managed_package' }>,
            platform: plan.platform,
            env,
            logPath: lifecycleContext.logPath,
            deps,
            signal: params.signal,
            onProgress: params.onProgress,
            canReplaceExistingCurrent: params.canReplaceExistingCurrent,
            appendCommandLog: lifecycleContext.appendCommandLog,
            appendLogLine: lifecycleContext.appendLogLine,
        });
        if (refusal) return buildRuntimeInstallModeErrorResult({ plan, lifecycleContext, ...refusal });
        return buildRuntimeInstallModeOkResult({ plan, lifecycleContext });
    },
};
