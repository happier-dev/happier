import { z } from 'zod/v4';

import {
    DESIGN_CODE_EXPORT_FORMATS, DESIGN_TOKEN_EXPORT_FORMATS, exportDesignTokens,
} from '../artifacts/designExport.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { defineDesignAccountAction, designArtifactRef, designArtifactRevision, designCodeFrameAddress,
    openDesignExportSource, openDesignWorkRevision, readDesignFrameCode } from './designActions.js';

const codeInput = z.strictObject({
    ...designCodeFrameAddress,
    format: z.enum(DESIGN_CODE_EXPORT_FORMATS),
});

const tokenInput = z.strictObject({
    ref: designArtifactRef,
    revision: z.optional(designArtifactRevision),
    format: z.enum(DESIGN_TOKEN_EXPORT_FORMATS),
});

export const designExportActions = {
    [ids.exportCode]: defineDesignAccountAction(ids.exportCode, 'Export Design code', codeInput, false, readDesignFrameCode, { settings: true }),
    [ids.exportTokens]: defineDesignAccountAction(ids.exportTokens, 'Export Design tokens', tokenInput, false, async (input, context) => {
        if (input.revision) {
            const { work } = await openDesignWorkRevision(context, input.ref, input.revision, { includeAssets: false });
            return exportDesignTokens(input.format, work.themeModes);
        }
        const source = await openDesignExportSource(context, input.ref);
        return source.kind === 'system'
            ? exportDesignTokens(input.format, source.system.tokenModes, source.system)
            : exportDesignTokens(input.format, source.work.themeModes);
    }),
};
