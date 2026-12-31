import type { InstallAgentCliResult, AgentCliInstallPlan } from '../install.js';
import type { RuntimeInstallLifecycleContext } from './runtimeInstallLifecycleContext.js';

type RuntimeInstallModeError = Pick<Extract<InstallAgentCliResult, { ok: false }>, 'errorCode' | 'errorMessage' | 'failureCause'>;

type RuntimeInstallModeResultInputs = Readonly<{
    plan: AgentCliInstallPlan;
    lifecycleContext: RuntimeInstallLifecycleContext;
}>;

export function buildRuntimeInstallModeOkResult(params: RuntimeInstallModeResultInputs): InstallAgentCliResult {
    return {
        ok: true,
        plan: params.plan,
        logPath: params.lifecycleContext.logPath,
        alreadyInstalled: false,
    };
}

export function buildRuntimeInstallModeErrorResult(params: RuntimeInstallModeResultInputs & RuntimeInstallModeError): InstallAgentCliResult {
    return {
        ok: false,
        plan: params.plan,
        logPath: params.lifecycleContext.logPath,
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
        ...(params.failureCause ? { failureCause: params.failureCause } : {}),
    };
}
