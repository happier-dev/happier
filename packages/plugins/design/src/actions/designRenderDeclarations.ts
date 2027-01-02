import { z } from 'zod';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { RenderStyleObservationV1Schema, type RenderTargetV1 } from '@happier-dev/plugin-sdk/ui/client';

import { DesignParameterBatchInputSchema } from '../artifacts/designParameters.js';
import { DESIGN_RASTER_SCALES } from '../artifacts/designExport.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS, type DesignRenderActionId } from './designActionIds.js';
import { designActionJsonSchema, designArtifactRef } from './designActions.js';
import { DesignRepoRenderTargetSchema } from './designRepoContracts.js';
import { designCheckoutAccess } from './designSourceActions.js';

export type RenderActionId = DesignRenderActionId;

const scene = DesignRepoRenderTargetSchema.omit({ ref: true, repoSaveBasis: true }).shape;
const artifactInput = z.strictObject({ ...scene, ref: designArtifactRef, revision: ArtifactRevisionV1Schema,
    clientId: z.string().trim().min(1).optional() });
const repoInput = DesignRepoRenderTargetSchema;
const renderTargetInput = z.union([artifactInput, repoInput]);
const fillFields = {
    filledValues: DesignParameterBatchInputSchema.shape.rows.element.shape.values.optional(),
    filledAnswersOnly: z.literal(true).optional(),
};
const lintFields = { scale: z.literal(DESIGN_RASTER_SCALES).optional(), ...fillFields };
const lintInput = z.union([artifactInput.extend(lintFields), repoInput.extend(lintFields)]);
const pdfPage = z.strictObject(scene);
const captureFields = {
    format: z.enum(['png', 'pdf']).optional(), destination: z.literal('artifact').optional(),
    pages: z.array(pdfPage).optional(), ...fillFields, reportUnavailable: z.literal(true).optional(),
};
const captureInput = z.union([artifactInput.extend({
    ...captureFields, draftScene: DesignWorkV1Schema.optional(), preferManaged: z.literal(true).optional(),
}), repoInput.extend(captureFields)])
    .refine(input => input.pages === undefined || input.format === 'pdf')
    .refine(input => input.filledValues === undefined || input.format !== 'pdf')
    .refine(input => input.reportUnavailable === undefined || (input.format !== 'pdf' && input.destination === 'artifact'))
    .refine(input => !('draftScene' in input) || input.draftScene === undefined
        || (input.format !== 'pdf' && input.filledValues === undefined));
export type DesignPdfPage = z.output<typeof pdfPage>;
export type RepoRenderTarget = z.output<typeof repoInput>;
const stylesInput = artifactInput.extend({
    nodeIds: z.array(designId), properties: RenderStyleObservationV1Schema.shape.properties });

function artifactTarget({ clientId, ref: { serverId, artifactId }, revision, frameId, frameRevision, viewportId, modeId }: z.output<typeof artifactInput>) {
    const target: RenderTargetV1 = { ref: { serverId, artifactId }, revision, frameId, frameRevision, viewportId, modeId };
    return { source: 'artifact' as const, clientId, target };
}

function workTarget(input: z.output<typeof renderTargetInput>) {
    return 'revision' in input ? artifactTarget(input) : { source: 'repo' as const, target: input };
}

export const renderInput = {
    [DESIGN_ACTION_IDS.screenshot]: captureInput.transform(({ format, destination, pages, filledValues, filledAnswersOnly, reportUnavailable, ...target }) => {
        const draftScene = 'draftScene' in target ? target.draftScene : undefined;
        const preferManaged = 'preferManaged' in target ? target.preferManaged : undefined;
        return { ...workTarget(target), destination, pages, filledValues, filledAnswersOnly, reportUnavailable, preferManaged, operation: format === 'pdf'
            ? { kind: 'pdf' } as const : { kind: 'screenshot', ...(draftScene ? { draftScene } : {}) } as const };
    }),
    [DESIGN_ACTION_IDS.stylesRead]: stylesInput.transform(({ nodeIds, properties, ...target }) =>
        ({ ...artifactTarget(target), operation: { kind: 'styles', nodeIds, properties } as const })),
    [DESIGN_ACTION_IDS.lint]: lintInput.transform(({ scale, filledValues, filledAnswersOnly, ...target }) =>
        ({ ...workTarget(target), scale, filledValues, filledAnswersOnly, operation: { kind: 'lint/geometry' } as const })),
} satisfies Record<RenderActionId, z.ZodType>;

function declaration(title: PluginActionDeclaration['title'], cli: string[], input: typeof lintInput | typeof stylesInput | typeof captureInput) {
    return {
        title, cli: { path: ['design', ...cli] }, execution: { target: 'daemon' },
        scopes: ['global', 'session'], surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
        readOnly: true, dangerLevel: 'safe', returnsContent: 'none',
        ...(input === stylesInput ? {} : { hostAccess: [designCheckoutAccess.id] }),
        inputSchema: designActionJsonSchema(input),
        run() {
            throw new PluginError({ code: 'design_renderer_unavailable', message: 'The Design renderer is unavailable on this host.' });
        },
    } as const satisfies PluginActionDeclaration & { run(): JsonValue };
}

const pdfRead = { op: 'eq', path: 'format', value: 'pdf' } as const;
export const designRenderActions = {
    [DESIGN_ACTION_IDS.screenshot]: {
        ...declaration({ key: 'plugins.design.actions.screenshot', fallback: 'Capture a Design frame' }, ['screenshot'], captureInput),
        returnsContent: 'screen_capture',
        resultSchema: { type: 'object', additionalProperties: true },
        // The picture stays with the person who asked for it: their press on Export or Send to Social is the answer.
        readOnly: pdfRead, dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false, default: { op: 'not', predicate: pdfRead }, cli: { op: 'not', predicate: pdfRead } },
        confirmation: { title: { key: 'plugins.design.text.saveADesignScreenshotQuestion', fallback: 'Save a Design screenshot?' } },
    },
    [DESIGN_ACTION_IDS.stylesRead]: declaration({ key: 'plugins.design.actions.styles.read', fallback: 'Read computed Design styles' }, ['styles', 'read'], stylesInput),
    [DESIGN_ACTION_IDS.lint]: declaration({ key: 'plugins.design.actions.lint', fallback: 'Check a rendered Design frame' }, ['lint'], lintInput),
} satisfies Record<RenderActionId, PluginActionDeclaration>;
