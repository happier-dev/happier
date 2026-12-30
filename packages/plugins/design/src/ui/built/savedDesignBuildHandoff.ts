import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { designBuildSendSettlement, designBuildSendWasDefinitelyRefused, prepareSavedDesignBuildHandoff,
    savedDesignBuildOrigin, type SavedDesignBuildRequest } from '../../actions/savedDesignBuildHandoff.js';
import { DesignBuildManifestV1Schema } from '../../artifacts/designBuildManifestV1.js';
import { readDesignHandoff, type DesignHandoff } from '../designMessages.js';

export type { SavedDesignBuildRequest } from '../../actions/savedDesignBuildHandoff.js';
export type SavedDesignBuildHandoffResult =
    | { kind: 'existing'; handoff: DesignHandoff; retractionFailure?: unknown }
    | { kind: 'origin_unavailable' }
    | { kind: 'new_draft_opened' };

type SavedDesignBuildHost = Pick<PluginUiHostApi, 'openNewSession'> & {
    executeAction(actionId: string, input: JsonValue, options: { signal: AbortSignal }): Promise<unknown>;
};

const readResult = z.object({ number: z.int().positive(), manifest: DesignBuildManifestV1Schema });

export function createSavedDesignBuildHandoff(host: SavedDesignBuildHost) {
    // Only unfinished sends retain the same admitted input on a second press.
    const pending = new Map<string, { idempotencyKey: string; repairAt: number }>();
    return async (
        request: SavedDesignBuildRequest,
        options: { signal: AbortSignal; destination?: 'new_session_draft' },
    ): Promise<SavedDesignBuildHandoffResult> => {
        const { destination, signal } = options;
        const { number, designArtifactRef } = request;
        const build = readResult.safeParse(await host.executeAction(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number, projection: 'manifest' }, { signal }));
        if (!build.success || build.data.number !== number) throw new PluginError({ code: 'artifact_content_unavailable' });
        if (destination !== 'new_session_draft') {
            const sessionId = savedDesignBuildOrigin(build.data.manifest);
            if (!sessionId) return { kind: 'origin_unavailable' };
            const requestKey = JSON.stringify([sessionId, request]);
            const attempt = pending.get(requestKey) ?? { idempotencyKey: crypto.randomUUID(), repairAt: Date.now() };
            pending.set(requestKey, attempt);
            let result: unknown;
            try {
                result = await host.executeAction(DESIGN_ACTION_IDS.mixHandoff, projectNativeJsonValueForTransport({
                    savedBuild: request, sessionId, ...attempt,
                }), { signal });
            } catch (error) {
                if (isPluginError(error) && (error.code === 'session_target_unavailable' || error.code === 'design_build_origin_unavailable')) {
                    pending.delete(requestKey);
                    return { kind: 'origin_unavailable' };
                }
                if (designBuildSendWasDefinitelyRefused(error)) pending.delete(requestKey);
                throw error;
            }
            const handoff = readDesignHandoff(result);
            if (handoff.retractionFailure !== undefined || designBuildSendSettlement(result) !== 'pending') pending.delete(requestKey);
            return { kind: 'existing', handoff,
                ...(handoff.retractionFailure === undefined ? {} : { retractionFailure: handoff.retractionFailure }) };
        }
        const { source, message } = prepareSavedDesignBuildHandoff(request, build.data.manifest);
        const folder = source?.workFolder?.trim();
        await host.openNewSession({
            prompt: folder ? message.text : `${message.text}\n\nChoose a folder for this build.`,
            attachments: message.attachments,
            ...(folder ? { directoryIntent: { kind: 'path', path: folder } } : {}),
        }, { signal });
        return { kind: 'new_draft_opened' };
    };
}
