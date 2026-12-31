import type { ToolCall } from '@happier-dev/session-core/messages';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { DesignBuildAddressV1Schema, DesignBuildSaveResultV1Schema,
    type DesignBuildActionResultReference } from '@happier-dev/plugins-design/build-result';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { isRecord, readHappierActionExecuteActionId, readHappierActionToolPayload, readHappierActionToolResultCandidates } from './happierActionToolResult';

const builtSave = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave });

export function isDesignBuildSaveCall(tool: ToolCall): boolean {
    return readHappierActionExecuteActionId(tool.name, tool.input, (id): id is typeof builtSave => id === builtSave) !== null;
}

export function readDesignBuildActionResultReference(tool: ToolCall): DesignBuildActionResultReference | null {
    if (tool.state !== 'completed' || !isDesignBuildSaveCall(tool)) return null;
    const payload = readHappierActionToolPayload(tool.input);
    const input = isRecord(payload) ? readHappierActionToolPayload(payload.input) : null;
    const address = DesignBuildAddressV1Schema.safeParse(isRecord(input) ? { designArtifactRef: input.designArtifactRef } : null);
    if (!address.success) return null;
    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        const output = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        const result = DesignBuildSaveResultV1Schema.safeParse(output);
        if (result.success) return { ...address.data, ...result.data };
    }
    return null;
}
