import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { RenderStyleObservationV1Schema } from '@happier-dev/plugin-sdk/ui/client';

import { designId } from '../artifacts/designMarkup.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';

export type RenderActionId = typeof DESIGN_ACTION_IDS.screenshot | typeof DESIGN_ACTION_IDS.stylesRead;

const target = {
    ref: z.strictObject({ serverId: designId, artifactId: designId }),
    revision: ArtifactRevisionV1Schema, frameId: designId,
    frameRevision: z.number().int().positive(), viewportId: designId, modeId: designId,
};
const screenshotInput = z.strictObject({ ...target, clientId: z.string().trim().min(1).optional() });
const stylesInput = z.strictObject({ ...target, clientId: screenshotInput.shape.clientId,
    nodeIds: z.array(designId), properties: RenderStyleObservationV1Schema.shape.properties });
export const renderInput = {
    [DESIGN_ACTION_IDS.screenshot]: screenshotInput.transform(({ clientId, ...target }) =>
        ({ clientId, target, operation: { kind: 'screenshot' } as const })),
    [DESIGN_ACTION_IDS.stylesRead]: stylesInput.transform(({ clientId, nodeIds, properties, ...target }) =>
        ({ clientId, target, operation: { kind: 'styles', nodeIds, properties } as const })),
};

function declaration(title: string, cli: string[], input: typeof screenshotInput | typeof stylesInput) {
    return {
        title, cli: { path: ['design', ...cli] }, execution: { target: 'daemon' },
        scopes: ['global', 'session'], surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
        readOnly: true, dangerLevel: 'safe',
        inputSchema: z.toJSONSchema(input, { target: 'draft-07', io: 'input' }) as PluginActionDeclaration['inputSchema'],
        run() {
            throw new PluginError({ code: 'design_renderer_unavailable', message: 'The Design renderer is unavailable on this host.' });
        },
    } as const satisfies PluginActionDeclaration & { run(): JsonValue };
}

export const designRenderActions = {
    [DESIGN_ACTION_IDS.screenshot]: declaration('Capture a Design frame', ['screenshot'], screenshotInput),
    [DESIGN_ACTION_IDS.stylesRead]: declaration('Read computed Design styles', ['styles', 'read'], stylesInput),
};
