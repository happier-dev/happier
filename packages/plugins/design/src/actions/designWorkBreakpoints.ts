import { z } from 'zod/v4';

import { DesignBreakpointsV1Schema, projectDesignBreakpoints } from '../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';

export const DesignPreferencesSchema = z.strictObject({
    breakpoints: z.optional(DesignBreakpointsV1Schema),
    alwaysIncludePersonalBreakpoints: z.boolean().optional(),
    redesignSessionId: z.string().trim().min(1).optional(),
});

/** Resolve the viewer's widths using an already opened Work and its exact Project Source. */
export async function readOpenedDesignBreakpoints(opened: Readonly<{
    artifact: { header: Readonly<Record<string, unknown>> };
    work: Pick<DesignWorkV1, 'breakpoints'>;
}>, read: Readonly<{
    readPreferences(): Promise<z.output<typeof DesignPreferencesSchema>>;
    readProjectBreakpoints(sourceId: string): Promise<readonly number[] | undefined>;
}>) {
    const { work, artifact: { header: { projectSourceId } } } = opened;
    const [account, project] = await Promise.all([
        read.readPreferences(),
        work.breakpoints === undefined && typeof projectSourceId === 'string'
            ? read.readProjectBreakpoints(projectSourceId) : undefined,
    ]);
    return projectDesignBreakpoints({ work: work.breakpoints, project,
        account: account.breakpoints, alwaysIncludePersonal: account.alwaysIncludePersonalBreakpoints });
}
