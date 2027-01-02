import { MachineSetupEffectError, type MachineSetupApplyResultV1 } from '@happier-dev/cli-common/machineSetup';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';

import type { PinnedArchiveInstallResult } from '@/packagedRuntime/installables/sourceAdapters/pinnedArchive';

export function throwArchiveInstallFailure(result: Extract<PinnedArchiveInstallResult, { ok: false }>): never {
    switch (result.errorCode) {
        case 'verification-failed': throw new MachineSetupEffectError('validation_failed');
        case 'download-failed': throw new MachineSetupEffectError(result.errorCode);
        case 'rate-limited': throw new MachineSetupEffectError(result.errorCode, undefined,
            result.cause instanceof GitHubReleaseRateLimitError ? result.cause.message : undefined);
        default: throw new MachineSetupEffectError('native_effect_failed');
    }
}

export function readArchiveInstallFailure(result: MachineSetupApplyResultV1): ActionExecuteFailure | undefined {
    if (result.status !== 'failed' || (result.reason !== 'rate-limited' && result.reason !== 'download-failed')) return;
    return { ok: false, errorCode: result.reason, error: result.errorMessage ?? result.reason };
}
