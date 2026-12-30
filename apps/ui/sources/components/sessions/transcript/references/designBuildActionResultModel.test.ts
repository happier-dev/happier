import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { readDesignBuildActionResultReference } from './transcriptToolResultCardModel';

function saveCall(result: unknown): ToolCall {
    return {
        name: 'mcp__happier__action_execute',
        state: 'completed',
        createdAt: 1, startedAt: 1, completedAt: 2, description: null,
        input: {
            actionId: formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }),
            input: { designArtifactRef: { serverId: 'home', artifactId: 'design' } },
        },
        result,
    };
}

describe('Design Build transcript result', () => {
    it('recognizes a completed built/save from the recorded action envelope', () => {
        const tool = saveCall({ ok: true, result: { number: 7 } });
        expect(readDesignBuildActionResultReference(tool)).toEqual({
            designArtifactRef: { serverId: 'home', artifactId: 'design' }, number: 7,
        });
        expect(readDesignBuildActionResultReference({ ...tool, state: 'running' })).toBeNull();
    });

    it('keeps the original failed-look words from the saved row', () => {
        const failedLook = { title: 'The site did not open', reason: 'The route returned 404', viewIds: ['phone'] };
        const tool = saveCall({ structuredContent: { ok: true, result: { failedLook } } });
        expect(readDesignBuildActionResultReference(tool)).toEqual({
            designArtifactRef: { serverId: 'home', artifactId: 'design' }, failedLook,
        });
        expect(readDesignBuildActionResultReference(saveCall({ ok: false, errorCode: 'artifact_design_build_input_invalid' }))).toBeNull();
    });
});
