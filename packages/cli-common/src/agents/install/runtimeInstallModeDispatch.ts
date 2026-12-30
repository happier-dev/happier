import type { InstallAgentCliResult } from '../install.js';
import { runtimeInstallModeHandlerTable } from './runtimeInstallModeHandlerTable.js';
import type { RuntimeInstallModeHandlerParams } from './runtimeInstallModeTypes.js';
import {
    buildRuntimeInstallModeErrorResult,
} from './runtimeInstallModeResult.js';

export async function runRuntimeInstallModeDispatch(params: RuntimeInstallModeHandlerParams): Promise<InstallAgentCliResult> {
    const { runtimeSpec, plan, lifecycleContext } = params;
    const modeHandler = runtimeInstallModeHandlerTable[plan.installMode];
    const modeResult = modeHandler.matchesPlan(plan)
        ? await modeHandler.run(params)
        : null;
    if (modeResult) {
        return modeResult;
    }

    return buildRuntimeInstallModeErrorResult({
        plan,
        lifecycleContext,
        errorCode: 'no-recipe',
        errorMessage: `Unsupported install mode for ${runtimeSpec.id}`,
    });
}
