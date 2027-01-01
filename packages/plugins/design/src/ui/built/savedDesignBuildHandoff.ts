import { z } from 'zod';
import { DesignBuildFailedLookV1Schema } from '@happier-dev/plugin-sdk/actions';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { designBuildSendSettlement, designBuildSendWasDefinitelyRefused, prepareSavedDesignBuildHandoff,
    readSavedDesignBuildRetry, savedDesignBuildProjection, type SavedDesignBuildRequest } from '../../actions/savedDesignBuildHandoff.js';
import { savedDesignBuildOrigin } from '../../artifacts/designBuildDecisionsV1.js';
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

const readResult = z.object({
    number: z.int().positive(), manifest: DesignBuildManifestV1Schema, failedLook: z.optional(DesignBuildFailedLookV1Schema),
});

type HandoffAttempt = {
    idempotencyKey: string;
    repairAt: number;
    sessionId?: string;
    inFlight?: Promise<SavedDesignBuildHandoffResult>;
};

export function createSavedDesignBuildHandoff(host: SavedDesignBuildHost) {
    // Replays of an unresolved press reuse the same admitted input.
    const pending = new Map<string, HandoffAttempt>();

    async function readBuild(request: SavedDesignBuildRequest, signal: AbortSignal) {
        const { designArtifactRef, number } = request;
        const build = readResult.safeParse(await host.executeAction(DESIGN_ACTION_IDS.builtRead,
            { designArtifactRef, number, projection: savedDesignBuildProjection(request) }, { signal }));
        if (!build.success || build.data.number !== number) throw new PluginError({ code: 'artifact_content_unavailable' });
        return build.data;
    }

    return async (
        request: SavedDesignBuildRequest,
        options: { signal: AbortSignal; destination?: 'new_session_draft' },
    ): Promise<SavedDesignBuildHandoffResult> => {
        const { destination, signal } = options;
        if (destination !== 'new_session_draft') {
            const requestKey = JSON.stringify(request);
            const attempt: HandoffAttempt = pending.get(requestKey) ?? { idempotencyKey: crypto.randomUUID(), repairAt: Date.now() };
            if (attempt.inFlight) return attempt.inFlight;
            pending.set(requestKey, attempt);
            const releaseAttempt = () => {
                if (pending.get(requestKey) === attempt) pending.delete(requestKey);
            };

            async function send(): Promise<SavedDesignBuildHandoffResult> {
                if (!attempt.sessionId) {
                    const { manifest, failedLook } = await readBuild(request, signal);
                    attempt.sessionId = readSavedDesignBuildRetry(request, manifest, failedLook)?.sessionId ?? savedDesignBuildOrigin(manifest);
                }
                const sessionId = attempt.sessionId;
                if (!sessionId) return { kind: 'origin_unavailable' };
                const { idempotencyKey, repairAt } = attempt;
                let result: unknown;
                try {
                    result = await host.executeAction(DESIGN_ACTION_IDS.mixHandoff, projectNativeJsonValueForTransport({
                        savedBuild: request, sessionId, idempotencyKey, repairAt,
                    }), { signal });
                } catch (error) {
                    if (isPluginError(error) && (error.code === 'session_target_unavailable' || error.code === 'design_build_origin_unavailable')) {
                        releaseAttempt();
                        if (savedDesignBuildProjection(request) !== 'failedLook') return { kind: 'origin_unavailable' };
                        throw error;
                    }
                    if (designBuildSendWasDefinitelyRefused(error)) releaseAttempt();
                    throw error;
                }
                const handoff = readDesignHandoff(result);
                // An approval receipt accounts for this press. Its continuation carries the admitted input.
                if (handoff.approvalPending || handoff.retractionFailure !== undefined || designBuildSendSettlement(result) !== 'pending') {
                    releaseAttempt();
                }
                return { kind: 'existing', handoff,
                    ...(handoff.retractionFailure === undefined ? {} : { retractionFailure: handoff.retractionFailure }) };
            }

            attempt.inFlight = send();
            try {
                return await attempt.inFlight;
            } finally {
                delete attempt.inFlight;
                if (!attempt.sessionId) releaseAttempt();
            }
        }
        if (savedDesignBuildProjection(request) === 'failedLook') throw new PluginError({ code: 'session_target_unavailable' });
        const { manifest } = await readBuild(request, signal);
        const { source, message } = prepareSavedDesignBuildHandoff(request, manifest);
        const folder = source?.workFolder?.trim();
        await host.openNewSession({
            prompt: folder ? message.text : `${message.text}\n\nChoose a folder for this build.`,
            attachments: message.attachments,
            ...(folder ? { directoryIntent: { kind: 'path', path: folder } } : {}),
        }, { signal });
        return { kind: 'new_draft_opened' };
    };
}
