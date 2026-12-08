import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { RenderStyleObservationV1Schema, type RenderTargetV1 } from '@happier-dev/plugin-sdk/ui/client';

import { designId } from '../artifacts/designMarkup.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designActionJsonSchema, designArtifactRef } from './designActions.js';
import { DesignRepoRefSchema, DesignRepoSaveBasisSchema } from './designRepoContracts.js';
import { designCheckoutAccess } from './designSourceActions.js';

export type RenderActionId = keyof typeof renderInput;

const scene = { frameId: designId, frameRevision: z.number().int().positive(), viewportId: designId, modeId: designId };
const artifactInput = z.strictObject({ ...scene, ref: designArtifactRef, revision: ArtifactRevisionV1Schema,
    clientId: z.string().trim().min(1).optional() });
const repoInput = z.strictObject({ ...scene, ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema });
const renderTargetInput = z.union([artifactInput, repoInput]);
const captureFields = { format: z.enum(['png', 'pdf']).optional(), destination: z.literal('artifact').optional() };
const captureInput = z.union([artifactInput.extend(captureFields), repoInput.extend(captureFields)]);
export type RepoRenderTarget = z.output<typeof repoInput>;
const stylesInput = artifactInput.extend({
    nodeIds: z.array(designId), properties: RenderStyleObservationV1Schema.shape.properties });

function artifactTarget({ clientId, ref: { serverId, artifactId }, ...scene }: z.output<typeof artifactInput>) {
    const target: RenderTargetV1 = { ...scene, ref: { serverId, artifactId } };
    return { source: 'artifact' as const, clientId, target };
}

function workTarget(input: z.output<typeof renderTargetInput>) {
    return 'revision' in input ? artifactTarget(input) : { source: 'repo' as const, target: input };
}

export const renderInput = {
    [DESIGN_ACTION_IDS.screenshot]: captureInput.transform(({ format, destination, ...target }) =>
        ({ ...workTarget(target), destination, operation: format === 'pdf' ? { kind: 'pdf' } as const : { kind: 'screenshot' } as const })),
    [DESIGN_ACTION_IDS.stylesRead]: stylesInput.transform(({ nodeIds, properties, ...target }) =>
        ({ ...artifactTarget(target), operation: { kind: 'styles', nodeIds, properties } as const })),
    [DESIGN_ACTION_IDS.lint]: renderTargetInput.transform(input =>
        ({ ...workTarget(input), operation: { kind: 'lint/geometry' } as const })),
};

function declaration(title: string, cli: string[], input: typeof renderTargetInput | typeof stylesInput | typeof captureInput) {
    return {
        title, cli: { path: ['design', ...cli] }, execution: { target: 'daemon' },
        scopes: ['global', 'session'], surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
        readOnly: true, dangerLevel: 'safe',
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
        ...declaration('Capture a Design frame', ['screenshot'], captureInput),
        readOnly: pdfRead, dangerLevel: 'writesRemote',
        confirmationWhen: { presentUserUi: false, default: { op: 'not', predicate: pdfRead }, cli: { op: 'not', predicate: pdfRead } },
        confirmation: { title: 'Save a Design screenshot?' },
    },
    [DESIGN_ACTION_IDS.stylesRead]: declaration('Read computed Design styles', ['styles', 'read'], stylesInput),
    [DESIGN_ACTION_IDS.lint]: declaration('Check a rendered Design frame', ['lint'], renderTargetInput),
} satisfies Record<RenderActionId, PluginActionDeclaration>;
