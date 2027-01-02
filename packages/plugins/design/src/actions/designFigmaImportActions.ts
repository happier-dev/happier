import { z } from 'zod';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { designId } from '../artifacts/designMarkup.js';
import { convertFigmaImport, FigmaImportSource } from '../sources/figmaImport.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { createDesignWork, defineDesignAccountAction } from './designActions.js';

const input = z.strictObject({
    source: FigmaImportSource,
    title: z.string().trim().min(1).optional(),
    projectKey: z.optional(designId),
    projectSourceId: z.optional(designId),
});

export const designFigmaImportActions = {
    [DESIGN_ACTION_IDS.importFigma]: defineDesignAccountAction(DESIGN_ACTION_IDS.importFigma, { key: 'plugins.design.actions.import.figma', fallback: 'Import from Figma' }, input, true,
        async ({ source, title, projectKey, projectSourceId }, context) => {
            const imported = await convertFigmaImport(source, context.signal);
            context.signal.throwIfAborted();
            const saved = await createDesignWork(context, { title: title ?? imported.title, projectKey, projectSourceId, work: imported.work });
            if (isPluginActionApprovalRequestCreated(saved)) return saved;
            return { ...saved, designSystem: imported.designSystem, diagnostics: imported.diagnostics };
        }, { invokingUi: true }),
};
