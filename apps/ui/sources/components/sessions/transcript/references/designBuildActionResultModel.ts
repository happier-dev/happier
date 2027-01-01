import type { ToolCall } from '@happier-dev/session-core/messages';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { DesignBuildAddressV1Schema, DesignBuildSaveResultV1Schema,
    type DesignBuildActionResultReference } from '@happier-dev/plugins-design/build-result';
import { readContributedActionCall } from '@happier-dev/protocol/actions/happierActionToolResult';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

import { isRecord, readHappierActionToolResultCandidates } from './happierActionToolResult';

export function isDesignBuildSaveAction(action: PluginContributionIdentityV1 | undefined): boolean {
    return action?.pluginId === DESIGN_PLUGIN_ID && action.localId === DESIGN_ACTION_IDS.builtSave;
}

export function readDesignBuildActionResultReference(tool: ToolCall): DesignBuildActionResultReference | null {
    if (tool.state !== 'completed') return null;
    const call = readContributedActionCall(tool.name, tool.input);
    if (!call || !isDesignBuildSaveAction(call.action)) return null;
    const input = call.input;
    const address = DesignBuildAddressV1Schema.safeParse(isRecord(input) ? { designArtifactRef: input.designArtifactRef } : null);
    if (!address.success) return null;
    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        const result = DesignBuildSaveResultV1Schema.safeParse(output);
        if (result.success) return { ...address.data, ...result.data };
    }
    return null;
}
