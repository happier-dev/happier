import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { z } from 'zod/v4';

import { DesignBreakpointsV1Schema, projectDesignBreakpoints } from '../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';

export const DesignPreferencesSchema = z.strictObject({
    breakpoints: z.optional(DesignBreakpointsV1Schema),
    alwaysIncludePersonalBreakpoints: z.boolean().optional(),
    redesignSessionId: z.string().trim().min(1).optional(),
});

export type OpenedDesignBreakpointBasis = Readonly<{
    artifact: { provenance?: ArtifactRevisionProvenanceV1 };
    work: Pick<DesignWorkV1, 'breakpoints'>;
}>;

export async function readOpenedDesignBaseWidths(
    { work, artifact: { provenance } }: OpenedDesignBreakpointBasis,
    readProjectBreakpoints: (sourceId: string) => Promise<readonly number[] | undefined>,
) {
    return work.breakpoints ?? (provenance?.projectSourceId ? readProjectBreakpoints(provenance.projectSourceId) : undefined);
}

/** Resolve the viewer's widths using an already opened Work and its exact Project Source. */
export async function readOpenedDesignBreakpoints(opened: OpenedDesignBreakpointBasis, read: Readonly<{
    readPreferences(): Promise<z.output<typeof DesignPreferencesSchema>>;
    readProjectBreakpoints(sourceId: string): Promise<readonly number[] | undefined>;
}>) {
    const [account, base] = await Promise.all([
        read.readPreferences(),
        readOpenedDesignBaseWidths(opened, sourceId => read.readProjectBreakpoints(sourceId)),
    ]);
    return { ...projectDesignBreakpoints({ work: base,
        account: account.breakpoints, alwaysIncludePersonal: account.alwaysIncludePersonalBreakpoints }),
        sharedBreakpoints: base ?? null };
}
