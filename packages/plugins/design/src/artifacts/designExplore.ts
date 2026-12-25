import { z } from 'zod/v4';
import type { $ZodType } from 'zod/v4/core';
import { ArtifactRevisionV1Schema, CanvasArtifactRefV1Schema } from '@happier-dev/plugin-sdk/resources';

import { DESIGN_ACTION_IDS, designActionName } from '../actions/designActionIds.js';
import { DesignExplorationModeSchema, DesignPanelPreviousSchema, designPanelVariantRevisionKey } from '../workflows/designPanelResults.js';
import { designId } from './designMarkup.js';

// Keep declaration emit on public Zod types while reusing the SDK validator.
const artifactRef: $ZodType<z.output<typeof CanvasArtifactRefV1Schema>> = CanvasArtifactRefV1Schema;

export const DesignPinnedFrameSchema = z.strictObject({
    ref: artifactRef,
    revision: ArtifactRevisionV1Schema,
    frameId: designId,
    frameRevision: z.number().int().positive(),
});
type PinnedFrame = z.infer<typeof DesignPinnedFrameSchema>;

export const DesignPanelKeepSchema = DesignPinnedFrameSchema.extend({ nodeIds: z.array(designId).min(1) });
export const DesignExplorePartSchema = DesignPinnedFrameSchema.extend({ nodeId: designId, name: z.string().min(1), designName: z.string().min(1) });
export const DesignExploreAttachmentValueSchema = z.strictObject({
    intent: z.literal('explore'),
    mode: DesignExplorationModeSchema,
    previous: DesignPanelPreviousSchema,
    parts: z.array(DesignExplorePartSchema),
});
export type DesignExplorePart = z.infer<typeof DesignExplorePartSchema>;
export type DesignExploreAttachmentValue = z.infer<typeof DesignExploreAttachmentValueSchema>;

export function designExploreBadge(value: DesignExploreAttachmentValue) {
    const modeLabel = value.mode === 'styles' ? 'Styles' : 'Approaches';
    const count = value.parts.length;
    return {
        ...value,
        label: count ? `Explore · ${modeLabel} · ${count} ${count === 1 ? 'part' : 'parts'}` : `Explore · ${modeLabel}`,
        parts: value.parts.map(part => ({ ...part, key: designExplorePartKey(part) })),
    };
}

function pinnedFrameKey({ ref, revision, frameId, frameRevision }: PinnedFrame) {
    return JSON.stringify([designPanelVariantRevisionKey({ ...ref, revision }), frameId, frameRevision]);
}

/** Tells the Agent which Action the badge asks for: the message beside it often reads like a request to change files. */
const EXPLORE_REQUEST = `The person wants new designs side by side. Start a Design panel with the Action ${designActionName(DESIGN_ACTION_IDS.panelStart)}. `
    + 'Pass this mode, previous and, if present, keep, this sessionId, and their exact message as note. Leave project files as they are.';

/** New Session opens with this line below the brief, so its Agent leaves the drawing to the panel and the brief names the Session. */
const NEW_SESSION_PANEL_LINE = 'A Design panel is already drawing this brief on the Board. Don’t start another one or draw it yourself; wait until I choose a design.';

export function designPanelNewSessionPrompt(brief: string) {
    return `${brief}\n\n${NEW_SESSION_PANEL_LINE}`;
}

/** The brief in what the person sent, without that line when they left it there. */
export function readDesignPanelSentBrief(sent: string) {
    return sent.replace(NEW_SESSION_PANEL_LINE, '').trim();
}

export function designExploreDispatchContext(value: DesignExploreAttachmentValue) {
    const context = { request: EXPLORE_REQUEST, ...value };
    if (value.parts.length === 0) return context;
    const keepByFrame = new Map<string, z.infer<typeof DesignPanelKeepSchema>>();
    for (const part of value.parts) {
        const { ref, revision, frameId, frameRevision, nodeId } = part;
        const key = pinnedFrameKey(part);
        const frame = keepByFrame.get(key);
        if (frame) frame.nodeIds.push(nodeId);
        else keepByFrame.set(key, { ref, revision, frameId, frameRevision, nodeIds: [nodeId] });
    }
    return { ...context, keep: [...keepByFrame.values()] };
}

export function designExplorePartKey(part: DesignExplorePart) {
    return JSON.stringify([pinnedFrameKey(part), part.nodeId]);
}
