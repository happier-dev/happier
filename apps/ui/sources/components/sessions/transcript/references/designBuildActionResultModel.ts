import type { ToolCall } from '@happier-dev/session-core/messages';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { DESIGN_BUILD_SAVE_REQUIRES_PERSON, DesignBuildAddressV1Schema, DesignBuildSaveInputV1Schema, DesignBuildSaveResultV1Schema,
    hasDesignBuildPicturePair, type DesignBuildActionResultReference } from '@happier-dev/plugins-design/build-result';
import { readContributedActionCall } from '@happier-dev/protocol/actions/happierActionToolResult';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

import { isRecord, readHappierActionToolResultCandidates } from './happierActionToolResult';

export function isDesignBuildSaveAction(action: PluginContributionIdentityV1 | undefined): boolean {
    return action?.pluginId === DESIGN_PLUGIN_ID && action.localId === DESIGN_ACTION_IDS.builtSave;
}

type BuildSaveInput = ReturnType<typeof DesignBuildSaveInputV1Schema.parse>;
export type WaitingDesignBuildSave = Readonly<{
    kind: 'waiting';
    designArtifactRef: BuildSaveInput['designArtifactRef'];
    input: BuildSaveInput;
}>;

const requesterRefusal = refuseActionOnSessionWithoutRequesterSignInV1();

export function readDesignBuildActionResultReference(tool: ToolCall): DesignBuildActionResultReference | WaitingDesignBuildSave | null {
    if (tool.state !== 'completed' && tool.state !== 'error') return null;
    const call = readContributedActionCall(tool.name, tool.input);
    if (!call || !isDesignBuildSaveAction(call.action)) return null;
    const input = call.input;
    const address = DesignBuildAddressV1Schema.safeParse(isRecord(input) ? { designArtifactRef: input.designArtifactRef } : null);
    if (!address.success) return null;
    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        if (isRecord(candidate) && candidate.effectAttempted === false
            && (candidate.ok === false || (candidate.ok === undefined && typeof candidate.error === 'string'))
            && (candidate.errorCode === DESIGN_BUILD_SAVE_REQUIRES_PERSON
                || (candidate.errorCode === requesterRefusal.errorCode
                    && isRecord(candidate.failureCause)
                    && candidate.failureCause.nativeErrorReason === requesterRefusal.failureCause.nativeErrorReason))) {
            const save = DesignBuildSaveInputV1Schema.safeParse(input);
            if (save.success) return { kind: 'waiting', designArtifactRef: save.data.designArtifactRef, input: save.data };
        }
        if (tool.state === 'error') continue;
        const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        const result = DesignBuildSaveResultV1Schema.safeParse(output);
        if (!result.success) continue;
        if ('failedLook' in result.data && result.data.number !== undefined) {
            // The Agent's computer keeps only pairs it was handed; with none, the number is an older Build's.
            const save = DesignBuildSaveInputV1Schema.safeParse(input);
            if (save.success && hasDesignBuildPicturePair(save.data.views)) return { ...address.data, ...result.data, savedPair: true };
        }
        return { ...address.data, ...result.data };
    }
    return null;
}

/**
 * The Agent handed this save to the person, whose card offers it. The stored result keeps the Agent's refusal for good,
 * also once the person saved, so nobody may read it as a failed call.
 */
export function isDesignBuildSaveHandedToPerson(tool: ToolCall): boolean {
    const reference = readDesignBuildActionResultReference(tool);
    return reference !== null && 'input' in reference;
}
