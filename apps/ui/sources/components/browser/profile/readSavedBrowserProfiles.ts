import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import type { BrowserProfileV1 } from '@happier-dev/protocol/browser/profile/v1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { HappyError } from '@/utils/errors/errors';

/** The one Machine-addressed read of its saved browser profiles; a refusal throws with the owner's code. */
export async function readSavedBrowserProfiles(
    executeValue: ReturnType<typeof useMountedActionExecution>['executeValue'], machineId: string,
): Promise<readonly BrowserProfileV1[]> {
    const result = PUBLIC_ACTION_OUTPUT_SCHEMAS['browser.profile.list'].parse(await executeValue('browser.profile.list', { machineId },
        { externalActionTarget: { kind: 'machine', machineId }, retainEffectResult: true }));
    if (result.status !== 'ready') throw new HappyError(result.code, false, { code: result.code });
    return result.profiles;
}
