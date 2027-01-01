import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { DesignBuildRepairV1 } from '@happier-dev/plugin-sdk/actions';

import { savedDesignBuildOrigin } from '../artifacts/designBuildDecisionsV1.js';
import { isOlderDesignBuild, readDesignBuild, writeDesignBuildDecision } from './designBuildActions.js';
import { designBuildSendSettlement, designBuildSendWasDefinitelyRefused, prepareSavedDesignBuildHandoff, readSavedDesignBuildRetry, savedDesignBuildProjection, type SavedDesignBuildRequest } from './savedDesignBuildHandoff.js';

type Prepared = ReturnType<typeof prepareSavedDesignBuildHandoff>;

function repairUpdate(request: Prepared['savedBuild'], sessionId: string, at: number): DesignBuildRepairV1 | undefined {
    if (request.intent !== 'repair' && request.intent !== 'tell_agent') return;
    const { feedback, viewId } = request;
    if (!feedback) return;
    const address = { kind: 'repair' as const, sessionId, at };
    if (feedback.kind === 'observation') return { ...address, observationId: feedback.observation.id };
    const strokes = feedback.drawing.map(line => line.map(([x, y]) => ({ x, y })));
    if (!strokes.length) return;
    const place = strokes.flat().reduce(({ left, top, right, bottom }, { x, y }) => ({
        left: Math.min(left, x), top: Math.min(top, y), right: Math.max(right, x), bottom: Math.max(bottom, y),
    }), { left: 1, top: 1, right: 0, bottom: 0 });
    return { ...address, drawing: { viewId, strokes, place: {
        x: place.left, y: place.top, width: place.right - place.left, height: place.bottom - place.top,
    }, words: feedback.text } };
}

export async function sendSavedDesignBuildHandoff(input: { savedBuild: SavedDesignBuildRequest; repairAt?: number }, sessionId: string,
    context: PluginAccountActionContext, send: (message: Prepared['message']) => Promise<JsonValue>): Promise<JsonValue> {
    const { savedBuild: request } = input;
    const { manifest, failedLook } = await readDesignBuild({ ...request, projection: savedDesignBuildProjection(request) }, context);
    const retry = readSavedDesignBuildRetry(request, manifest, failedLook);
    const origin = retry?.sessionId ?? savedDesignBuildOrigin(manifest);
    if (!origin) throw new PluginError({ code: 'design_build_origin_unavailable' });
    if (sessionId !== origin) throw new PluginError({ code: 'session_target_unavailable' });
    const onOlderBuild = request.intent !== 'build_again' && request.feedback?.kind === 'drawing'
        && await isOlderDesignBuild(request, context);
    const retryRequest = request.intent === 'try_again' && retry && !retry.targets
        ? { designArtifactRef: request.designArtifactRef, number: request.number, viewId: request.viewId,
            intent: 'try_again' as const, viewIds: retry.viewIds } : request;
    const { message, savedBuild } = prepareSavedDesignBuildHandoff(retryRequest, manifest, { onOlderBuild, targets: retry?.targets });
    const update = repairUpdate(savedBuild, sessionId, input.repairAt ?? context.invokedAtMs);
    if (!update) return send(message);
    const record = { designArtifactRef: request.designArtifactRef, number: request.number, update };
    await writeDesignBuildDecision({ ...record, remove: false }, context);

    let handoff: JsonValue;
    try {
        handoff = await send(message);
    } catch (error) {
        if (context.signal.aborted || !designBuildSendWasDefinitelyRefused(error) || !isPluginError(error)) throw error;
        handoff = { kind: 'failed', phase: 'send', failure: {
            ok: false, errorCode: error.code, error: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
            ...(error.data.failureCause === undefined ? {} : { failureCause: error.data.failureCause }),
            ...(error.data.remediation === undefined ? {} : { remediation: error.data.remediation }),
            effectAttempted: false,
        } };
    }
    if (context.signal.aborted || designBuildSendSettlement(handoff) !== 'refused') return handoff;
    try {
        await writeDesignBuildDecision({ ...record, remove: true }, context);
        return handoff;
    } catch (error) {
        return { handoff, retractionFailure: projectActionFailureCauseV1(error, 'design.build.retract') };
    }
}
