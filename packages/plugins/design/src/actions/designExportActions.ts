import { z } from 'zod';

import {
    DESIGN_CODE_EXPORT_FORMATS, DESIGN_TOKEN_EXPORT_FORMATS, exportDesignTokens,
} from '../artifacts/designExport.js';
import { DesignParameterBatchInputSchema } from '../artifacts/designParameters.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { defineDesignAccountAction, designArtifactRevision, designCodeFrameAddress, designRepoSaveBasis, designWorkRef,
    openDesignExportSource, readDesignFrameCode } from './designActions.js';

const codeInput = z.strictObject({
    ...designCodeFrameAddress,
    format: z.enum(DESIGN_CODE_EXPORT_FORMATS),
    /** Reads the frame as Fill shows it, before a design is made of it. */
    filledValues: DesignParameterBatchInputSchema.shape.rows.element.shape.values.optional(),
    filledAnswersOnly: z.literal(true).optional(),
});

const tokenInput = z.strictObject({
    ref: designWorkRef,
    revision: z.optional(designArtifactRevision),
    repoSaveBasis: designRepoSaveBasis.optional(),
    format: z.enum(DESIGN_TOKEN_EXPORT_FORMATS),
});

export const designExportActions = {
    [ids.exportCode]: defineDesignAccountAction(ids.exportCode, { key: 'plugins.design.actions.export.code', fallback: 'Export Design code' }, codeInput, false, readDesignFrameCode,
        { invokingUi: true, settings: true, returnsContent: 'files' }),
    [ids.exportTokens]: defineDesignAccountAction(ids.exportTokens, { key: 'plugins.design.actions.export.tokens', fallback: 'Export Design tokens' }, tokenInput, false, async (input, context) => {
        const source = await openDesignExportSource(context, input.ref, input.revision, input.repoSaveBasis);
        return source.kind === 'system'
            ? exportDesignTokens(input.format, source.system.tokenModes, source.system)
            : exportDesignTokens(input.format, source.tokenModes);
    }, { invokingUi: true, returnsContent: 'files' }),
};
